/* proxy-supervisor — local control service for the Redfin Proxy module.
 *
 * Owns the sing-box process on behalf of the Proxy web app:
 *   - bootstraps sing-box (downloads the official linux-arm64 tarball)
 *     on first run if the binary is missing
 *   - validates configs with `sing-box check` before applying them
 *   - spawns/kills sing-box, adopts a surviving sing-box after a restart
 *   - fetches subscription URLs device-side (curl/wget via shell)
 *   - exposes a tiny CORS-friendly HTTP API on 127.0.0.1 for the web app:
 *       GET  /status   {"running":bool,"pid":n|null,"singbox_present":bool,
 *                       "config_present":bool,"downloading":bool,"version":"..."}
 *       POST /apply    body: sing-box JSON config (validated, then sing-box restarted)
 *       POST /stop     stop sing-box
 *       POST /fetch    body: {"url":"..."} -> {"ok":true,"text":"..."}
 *       GET  /log      last bytes of the sing-box log (text/plain)
 *
 * usage: proxy-supervisor <sing-box-path> <config-path> <listen-ip:port> <sing-box-tarball-url>
 */
#define _POSIX_C_SOURCE 200809L
#define _DEFAULT_SOURCE 1

#include <arpa/inet.h>
#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <signal.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/select.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

#define PATHBUF 4096
#define MAX_REQUEST (2u * 1024u * 1024u)
#define MAX_BODY (1024u * 1024u)
#define MAX_FETCH (512u * 1024u)
#define LOG_TAIL 8192

static const char *g_singbox;
static const char *g_config;
static const char *g_url;
static char g_singbox_dir[PATHBUF];
static char g_log_path[PATHBUF];
static char g_pid_path[PATHBUF];
static pid_t g_child = -1;   /* sing-box pid (owned or adopted) */
static pid_t g_boot = -1;    /* bootstrap downloader pid */
static int g_listen_fd = -1;
static volatile sig_atomic_t g_quit = 0;
static char g_version[256] = "";

static void logmsg(const char *fmt, ...) {
    char buf[1024];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof(buf), fmt, ap);
    va_end(ap);
    fprintf(stderr, "[proxy-supervisor] %s\n", buf);
    fflush(stderr);
}

static void on_signal(int sig) { (void)sig; g_quit = 1; }

static bool path_exists(const char *path) { return access(path, F_OK) == 0; }
static bool path_executable(const char *path) { return access(path, X_OK) == 0; }

/* ---------- small string buffer ---------- */
struct buf { char *data; size_t len; size_t cap; };

static bool buf_reserve(struct buf *b, size_t extra) {
    if (b->len + extra + 1 <= b->cap) return true;
    size_t ncap = b->cap ? b->cap : 4096;
    while (ncap < b->len + extra + 1) ncap *= 2;
    char *nd = realloc(b->data, ncap);
    if (!nd) return false;
    b->data = nd; b->cap = ncap;
    return true;
}
static bool buf_add(struct buf *b, const void *p, size_t n) {
    if (!buf_reserve(b, n)) return false;
    memcpy(b->data + b->len, p, n);
    b->len += n;
    b->data[b->len] = '\0';
    return true;
}
static bool buf_adds(struct buf *b, const char *s) { return buf_add(b, s, strlen(s)); }
static bool buf_addf(struct buf *b, const char *fmt, ...) {
    char tmp[1024];
    va_list ap; va_start(ap, fmt);
    vsnprintf(tmp, sizeof(tmp), fmt, ap);
    va_end(ap);
    return buf_adds(b, tmp);
}
static bool buf_json_escape(struct buf *b, const char *s, size_t n) {
    for (size_t i = 0; i < n; i++) {
        unsigned char c = (unsigned char)s[i];
        switch (c) {
            case '"': if (!buf_adds(b, "\\\"")) return false; break;
            case '\\': if (!buf_adds(b, "\\\\")) return false; break;
            case '\n': if (!buf_adds(b, "\\n")) return false; break;
            case '\r': if (!buf_adds(b, "\\r")) return false; break;
            case '\t': if (!buf_adds(b, "\\t")) return false; break;
            case '\b': if (!buf_adds(b, "\\b")) return false; break;
            case '\f': if (!buf_adds(b, "\\f")) return false; break;
            default:
                if (c < 0x20) { if (!buf_addf(b, "\\u%04x", c)) return false; }
                else if (!buf_add(b, &c, 1)) return false;
        }
    }
    return true;
}

/* ---------- file helpers ---------- */
static bool write_file_atomic(const char *path, const char *data, size_t len) {
    char tmp[PATHBUF];
    snprintf(tmp, sizeof(tmp), "%s.tmp", path);
    int fd = open(tmp, O_WRONLY | O_CREAT | O_TRUNC, 0644);
    if (fd < 0) return false;
    size_t off = 0;
    while (off < len) {
        ssize_t w = write(fd, data + off, len - off);
        if (w <= 0) { close(fd); unlink(tmp); return false; }
        off += (size_t)w;
    }
    if (fsync(fd) != 0) { /* best effort */ }
    if (close(fd) != 0) { unlink(tmp); return false; }
    return rename(tmp, path) == 0;
}

static ssize_t read_tail(const char *path, char *out, size_t cap) {
    int fd = open(path, O_RDONLY);
    if (fd < 0) return -1;
    off_t size = lseek(fd, 0, SEEK_END);
    if (size < 0) { close(fd); return -1; }
    off_t want = size > (off_t)cap ? (off_t)cap : size;
    if (lseek(fd, size - want, SEEK_SET) < 0) { close(fd); return -1; }
    size_t got = 0;
    while (got < (size_t)want) {
        ssize_t r = read(fd, out + got, (size_t)want - got);
        if (r <= 0) break;
        got += (size_t)r;
    }
    close(fd);
    return (ssize_t)got;
}

/* ---------- sing-box process management ---------- */
static void refresh_version(void) {
    if (g_version[0] || !path_executable(g_singbox)) return;
    char cmd[PATHBUF * 2];
    snprintf(cmd, sizeof(cmd), "'%s' version 2>/dev/null", g_singbox);
    FILE *fp = popen(cmd, "r");
    if (!fp) return;
    if (fgets(g_version, sizeof(g_version), fp)) {
        g_version[strcspn(g_version, "\r\n")] = '\0';
    }
    pclose(fp);
}

static bool ensure_singbox_sync(void) {
    if (path_executable(g_singbox)) return true;
    char tarball[PATHBUF], cmd[PATHBUF * 2];
    snprintf(tarball, sizeof(tarball), "%s.tar.gz", g_singbox);
    logmsg("sing-box missing, downloading %s", g_url);
    snprintf(cmd, sizeof(cmd),
             "curl -fsSL --retry 2 --connect-timeout 10 -o '%s' '%s' || "
             "wget -q -O '%s' '%s'",
             tarball, g_url, tarball, g_url);
    if (system(cmd) != 0 || !path_exists(tarball)) {
        logmsg("download failed (need curl or wget with HTTPS on device)");
        return false;
    }
    logmsg("extracting sing-box tarball");
    snprintf(cmd, sizeof(cmd),
             "mkdir -p '%s/.sb-new' && tar -xzf '%s' -C '%s/.sb-new' && "
             "mv '%s'/.sb-new/sing-box-*-linux-arm64/sing-box '%s' && "
             "chmod +x '%s' && rm -rf '%s/.sb-new' '%s'",
             g_singbox_dir, tarball, g_singbox_dir,
             g_singbox_dir, g_singbox, g_singbox, g_singbox_dir, tarball);
    if (system(cmd) != 0) {
        logmsg("extract failed");
        return false;
    }
    logmsg("sing-box installed at %s", g_singbox);
    return path_executable(g_singbox);
}

static void reap_children(void) {
    if (g_child > 0) {
        int st;
        pid_t r = waitpid(g_child, &st, WNOHANG);
        if (r == g_child) {
            logmsg("sing-box exited (status=%d)", st);
            g_child = -1;
            unlink(g_pid_path);
        } else if (r < 0 && errno == ECHILD) {
            /* adopted child: poll liveness instead */
            if (kill(g_child, 0) != 0 && errno == ESRCH) {
                logmsg("sing-box (adopted) is gone");
                g_child = -1;
                unlink(g_pid_path);
            }
        }
    }
    if (g_boot > 0) {
        int st;
        pid_t r = waitpid(g_boot, &st, WNOHANG);
        if (r == g_boot) {
            g_boot = -1;
            if (path_executable(g_singbox)) {
                logmsg("sing-box bootstrap finished");
                refresh_version();
                if (path_exists(g_config) && g_child <= 0) {
                    /* fallthrough handled by caller via spawn check below */
                }
            } else {
                logmsg("sing-box bootstrap failed; see download errors above");
            }
        }
    }
}

static bool singbox_alive(void) {
    if (g_child <= 0) return false;
    reap_children();
    return g_child > 0;
}

static void write_pidfile(pid_t pid) {
    int fd = open(g_pid_path, O_WRONLY | O_CREAT | O_TRUNC, 0644);
    if (fd < 0) return;
    char buf[32];
    int n = snprintf(buf, sizeof(buf), "%ld\n", (long)pid);
    (void)!write(fd, buf, (size_t)n);
    close(fd);
}

static bool spawn_singbox(void) {
    if (g_child > 0) return true;
    if (!path_executable(g_singbox)) return false;
    pid_t pid = fork();
    if (pid < 0) return false;
    if (pid == 0) {
        /* child: sing-box run -c <config>, detached stdio */
        int logfd = open(g_log_path, O_WRONLY | O_CREAT | O_APPEND, 0644);
        int devnull = open("/dev/null", O_RDONLY);
        if (devnull >= 0) { dup2(devnull, 0); close(devnull); }
        if (logfd >= 0) { dup2(logfd, 1); dup2(logfd, 2); close(logfd); }
        if (g_listen_fd >= 0) close(g_listen_fd);
        execl(g_singbox, "sing-box", "run", "-c", g_config, (char *)NULL);
        _exit(127);
    }
    g_child = pid;
    write_pidfile(pid);
    logmsg("sing-box started pid=%ld", (long)pid);
    return true;
}

static void kill_singbox(void) {
    if (g_child <= 0) return;
    pid_t pid = g_child;
    logmsg("stopping sing-box pid=%ld", (long)pid);
    kill(pid, SIGTERM);
    for (int i = 0; i < 30; i++) {
        int st;
        pid_t r = waitpid(pid, &st, WNOHANG);
        if (r == pid || (r < 0 && errno == ECHILD)) {
            if (r < 0 && errno == ECHILD && kill(pid, 0) == 0) {
                /* adopted: still alive, keep waiting a bit */
                if (i < 29) { usleep(100000); continue; }
            } else {
                break;
            }
        }
        usleep(100000);
    }
    if (kill(pid, 0) == 0) {
        kill(pid, SIGKILL);
        int st;
        (void)!waitpid(pid, &st, 0);
    }
    g_child = -1;
    unlink(g_pid_path);
}

static void adopt_existing(void) {
    FILE *fp = fopen(g_pid_path, "r");
    if (!fp) return;
    long pid = -1;
    if (fscanf(fp, "%ld", &pid) == 1 && pid > 0) {
        char procpath[64];
        snprintf(procpath, sizeof(procpath), "/proc/%ld/cmdline", pid);
        int fd = open(procpath, O_RDONLY);
        if (fd >= 0) {
            char cmdline[PATHBUF];
            ssize_t n = read(fd, cmdline, sizeof(cmdline) - 1);
            close(fd);
            if (n > 0) {
                cmdline[n] = '\0';
                for (ssize_t i = 0; i < n; i++) if (cmdline[i] == '\0') cmdline[i] = ' ';
                if (strstr(cmdline, "sing-box") && strstr(cmdline, g_config)) {
                    g_child = (pid_t)pid;
                    logmsg("adopted running sing-box pid=%ld", pid);
                }
            }
        }
    }
    fclose(fp);
}

/* returns true if config passes `sing-box check`; captures combined output */
static bool check_config(const char *cfgpath, char *out, size_t outcap) {
    char capfile[PATHBUF], cmd[PATHBUF * 2];
    snprintf(capfile, sizeof(capfile), "%s.check", g_config);
    snprintf(cmd, sizeof(cmd), "'%s' check -c '%s' >'%s' 2>&1", g_singbox, cfgpath, capfile);
    int rc = system(cmd);
    ssize_t n = read_tail(capfile, out, outcap - 1);
    if (n < 0) n = 0;
    out[n] = '\0';
    unlink(capfile);
    return rc >= 0 && WIFEXITED(rc) && WEXITSTATUS(rc) == 0;
}

static void ensure_singbox_async(void) {
    if (path_executable(g_singbox) || g_boot > 0) return;
    pid_t pid = fork();
    if (pid == 0) {
        if (g_listen_fd >= 0) close(g_listen_fd);
        _exit(ensure_singbox_sync() ? 0 : 1);
    }
    if (pid > 0) {
        g_boot = pid;
        logmsg("sing-box bootstrap started in background (pid=%ld)", (long)pid);
    }
}

/* ---------- HTTP ---------- */
static const char *status_text(int code) {
    switch (code) {
        case 200: return "OK";
        case 204: return "No Content";
        case 400: return "Bad Request";
        case 404: return "Not Found";
        case 409: return "Conflict";
        default: return "Internal Server Error";
    }
}

static void send_response(int fd, int code, const char *ctype, const char *body, size_t len) {
    char head[1024];
    int hn = snprintf(head, sizeof(head),
        "HTTP/1.1 %d %s\r\n"
        "Access-Control-Allow-Origin: *\r\n"
        "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n"
        "Access-Control-Allow-Headers: Content-Type\r\n"
        "Content-Type: %s\r\n"
        "Content-Length: %zu\r\n"
        "Connection: close\r\n\r\n",
        code, status_text(code), ctype, len);
    struct buf out = {0};
    buf_add(&out, head, (size_t)hn);
    if (body && len) buf_add(&out, body, len);
    size_t off = 0;
    while (off < out.len) {
        ssize_t w = send(fd, out.data + off, out.len - off, 0);
        if (w <= 0) break;
        off += (size_t)w;
    }
    free(out.data);
}

static void send_json_error(int fd, int code, const char *err) {
    struct buf b = {0};
    buf_adds(&b, "{\"ok\":false,\"error\":\"");
    buf_json_escape(&b, err, strlen(err));
    buf_adds(&b, "\"}");
    send_response(fd, code, "application/json", b.data, b.len);
    free(b.data);
}

/* extract a JSON string value for `key` (minimal, for {"url":"..."} bodies) */
static bool json_get_string(const char *body, size_t len, const char *key, char *out, size_t outcap) {
    char pat[64];
    snprintf(pat, sizeof(pat), "\"%s\"", key);
    const char *p = memmem(body, len, pat, strlen(pat));
    if (!p) return false;
    size_t remain = len - (size_t)(p - body);
    p += strlen(pat); remain -= strlen(pat);
    while (remain && (*p == ' ' || *p == '\t' || *p == '\n' || *p == '\r' || *p == ':')) { p++; remain--; }
    if (!remain || *p != '"') return false;
    p++; remain--;
    size_t o = 0;
    while (remain) {
        char c = *p++;
        remain--;
        if (c == '"') break;
        if (c == '\\' && remain) {
            char e = *p++; remain--;
            switch (e) {
                case 'n': c = '\n'; break; case 't': c = '\t'; break; case 'r': c = '\r'; break;
                case 'b': c = '\b'; break; case 'f': c = '\f'; break;
                case '/': c = '/'; break; case '\\': c = '\\'; break; case '"': c = '"'; break;
                case 'u': {
                    if (remain < 4) return false;
                    unsigned cp = 0;
                    for (int i = 0; i < 4; i++) {
                        char h = *p++; remain--;
                        cp <<= 4;
                        if (h >= '0' && h <= '9') cp |= (unsigned)(h - '0');
                        else if (h >= 'a' && h <= 'f') cp |= (unsigned)(h - 'a' + 10);
                        else if (h >= 'A' && h <= 'F') cp |= (unsigned)(h - 'A' + 10);
                        else return false;
                    }
                    /* encode BMP codepoint as UTF-8 (surrogates not expected in URLs) */
                    char enc[4]; int en;
                    if (cp < 0x80) { enc[0] = (char)cp; en = 1; }
                    else if (cp < 0x800) { enc[0] = (char)(0xC0 | (cp >> 6)); enc[1] = (char)(0x80 | (cp & 0x3F)); en = 2; }
                    else { enc[0] = (char)(0xE0 | (cp >> 12)); enc[1] = (char)(0x80 | ((cp >> 6) & 0x3F)); enc[2] = (char)(0x80 | (cp & 0x3F)); en = 3; }
                    for (int i = 0; i < en; i++) { if (o + 1 < outcap) out[o++] = enc[i]; }
                    continue;
                }
                default: c = e; break;
            }
        }
        if (o + 1 < outcap) out[o++] = c;
    }
    out[o] = '\0';
    return true;
}

static bool url_is_shell_safe(const char *u) {
    if (!u || !*u) return false;
    for (const char *p = u; *p; p++) {
        unsigned char c = (unsigned char)*p;
        if (c <= 0x20 || c == '\'' || c == '"' || c == '\\' || c == '`' || c == '$' ||
            c == ';' || c == '|' || c == '<' || c == '>' || c == '(' || c == ')' ||
            c == '{' || c == '}' || c == '^' || c == '*')
            return false;
    }
    return strncmp(u, "http://", 7) == 0 || strncmp(u, "https://", 8) == 0;
}

static void handle_status(int fd) {
    reap_children();
    if (!g_version[0] && path_executable(g_singbox)) refresh_version();
    struct buf b = {0};
    buf_addf(&b, "{\"ok\":true,\"running\":%s,\"pid\":", singbox_alive() ? "true" : "false");
    if (g_child > 0) buf_addf(&b, "%ld", (long)g_child); else buf_adds(&b, "null");
    buf_addf(&b, ",\"singbox_present\":%s,\"config_present\":%s,\"downloading\":%s,\"version\":\"",
             path_executable(g_singbox) ? "true" : "false",
             path_exists(g_config) ? "true" : "false",
             g_boot > 0 ? "true" : "false");
    buf_json_escape(&b, g_version, strlen(g_version));
    buf_adds(&b, "\"}");
    send_response(fd, 200, "application/json", b.data, b.len);
    free(b.data);
}

static void handle_apply(int fd, const char *body, size_t len) {
    /* must look like a JSON object */
    size_t i = 0;
    while (i < len && isspace((unsigned char)body[i])) i++;
    if (i >= len || body[i] != '{' || len > MAX_BODY) {
        send_json_error(fd, 400, "expected a sing-box JSON config object");
        return;
    }
    reap_children();
    if (!path_executable(g_singbox)) {
        ensure_singbox_async();
        send_json_error(fd, 409, "sing-box is being downloaded, try again in a few seconds");
        return;
    }
    char tmpcfg[PATHBUF];
    snprintf(tmpcfg, sizeof(tmpcfg), "%s.tmp", g_config);
    if (!write_file_atomic(tmpcfg, body, len)) {
        /* write_file_atomic renames; write tmp manually instead */
        int tfd = open(tmpcfg, O_WRONLY | O_CREAT | O_TRUNC, 0644);
        if (tfd < 0) { send_json_error(fd, 500, "cannot write config"); return; }
        size_t off = 0;
        while (off < len) { ssize_t w = write(tfd, body + off, len - off); if (w <= 0) break; off += (size_t)w; }
        close(tfd);
    }
    /* write_file_atomic already renamed onto tmpcfg path semantics:
       it wrote <tmpcfg>.tmp -> renamed to tmpcfg. Either way tmpcfg holds the config now. */
    char detail[8192];
    if (!check_config(tmpcfg, detail, sizeof(detail))) {
        struct buf b = {0};
        buf_adds(&b, "{\"ok\":false,\"error\":\"sing-box check failed\",\"detail\":\"");
        buf_json_escape(&b, detail, strlen(detail));
        buf_adds(&b, "\"}");
        send_response(fd, 400, "application/json", b.data, b.len);
        free(b.data);
        unlink(tmpcfg);
        return;
    }
    kill_singbox();
    if (rename(tmpcfg, g_config) != 0) {
        send_json_error(fd, 500, "cannot install config");
        unlink(tmpcfg);
        return;
    }
    bool started = spawn_singbox();
    usleep(350000);
    reap_children();
    struct buf b = {0};
    buf_addf(&b, "{\"ok\":true,\"running\":%s,\"pid\":", singbox_alive() ? "true" : "false");
    if (g_child > 0) buf_addf(&b, "%ld", (long)g_child); else buf_adds(&b, "null");
    buf_adds(&b, started ? "}" : ",\"error\":\"spawn failed\"}");
    send_response(fd, 200, "application/json", b.data, b.len);
    free(b.data);
}

static void handle_fetch(int fd, const char *body, size_t len) {
    char url[2048];
    if (!json_get_string(body, len, "url", url, sizeof(url)) || !url_is_shell_safe(url)) {
        send_json_error(fd, 400, "missing or unsafe url");
        return;
    }
    char cmd[PATHBUF * 2];
    snprintf(cmd, sizeof(cmd),
             "curl -fsSL --max-time 15 '%s' 2>/dev/null || wget -qO- --timeout=15 '%s' 2>/dev/null",
             url, url);
    FILE *fp = popen(cmd, "r");
    if (!fp) { send_json_error(fd, 500, "cannot run curl/wget"); return; }
    struct buf content = {0};
    char chunk[8192];
    size_t nread;
    while ((nread = fread(chunk, 1, sizeof(chunk), fp)) > 0) {
        if (content.len >= MAX_FETCH) break;
        size_t take = nread;
        if (content.len + take > MAX_FETCH) take = MAX_FETCH - content.len;
        buf_add(&content, chunk, take);
    }
    int rc = pclose(fp);
    if (content.len == 0 && !(rc >= 0 && WIFEXITED(rc) && WEXITSTATUS(rc) == 0)) {
        send_json_error(fd, 502, "fetch failed (curl/wget error)");
        free(content.data);
        return;
    }
    struct buf b = {0};
    buf_adds(&b, "{\"ok\":true,\"text\":\"");
    buf_json_escape(&b, content.data, content.len);
    buf_adds(&b, "\"}");
    send_response(fd, 200, "application/json", b.data, b.len);
    free(b.data);
    free(content.data);
}

static void handle_log(int fd) {
    char tail[LOG_TAIL];
    ssize_t n = read_tail(g_log_path, tail, sizeof(tail));
    if (n < 0) n = 0;
    send_response(fd, 200, "text/plain; charset=utf-8", tail, (size_t)n);
}

static void handle_connection(int fd) {
    struct buf req = {0};
    char chunk[16384];
    size_t header_end = 0;
    long content_len = 0;
    bool have_len = false;
    while (req.len < MAX_REQUEST) {
        ssize_t r = recv(fd, chunk, sizeof(chunk), 0);
        if (r <= 0) break;
        buf_add(&req, chunk, (size_t)r);
        /* locate header terminator */
        header_end = 0;
        for (size_t i = 0; i + 3 < req.len; i++) {
            if (memcmp(req.data + i, "\r\n\r\n", 4) == 0) { header_end = i + 4; break; }
        }
        if (header_end) {
            if (!have_len) {
                /* parse Content-Length (case-insensitive scan) */
                char *cl = NULL;
                for (size_t i = 0; i + 15 < header_end; i++) {
                    if (strncasecmp(req.data + i, "content-length:", 15) == 0) { cl = req.data + i + 15; break; }
                }
                content_len = cl ? strtol(cl, NULL, 10) : 0;
                have_len = true;
            }
            if (req.len >= header_end + (size_t)content_len) break;
        }
    }
    if (!header_end || req.len < header_end) {
        if (req.len) send_json_error(fd, 400, "incomplete request");
        free(req.data);
        return;
    }
    /* method + path from request line */
    char method[16] = ""; char path[1024] = "";
    sscanf(req.data, "%15s %1023s", method, path);
    const char *body = req.data + header_end;
    size_t body_len = req.len - header_end;
    /* strip query string */
    char *qm = strchr(path, '?');
    if (qm) *qm = '\0';

    if (strcmp(method, "OPTIONS") == 0) {
        send_response(fd, 204, "text/plain", "", 0);
    } else if (strcmp(method, "GET") == 0 && strcmp(path, "/status") == 0) {
        handle_status(fd);
    } else if (strcmp(method, "GET") == 0 && strcmp(path, "/log") == 0) {
        handle_log(fd);
    } else if (strcmp(method, "POST") == 0 && strcmp(path, "/apply") == 0) {
        handle_apply(fd, body, body_len);
    } else if (strcmp(method, "POST") == 0 && strcmp(path, "/stop") == 0) {
        kill_singbox();
        send_response(fd, 200, "application/json", "{\"ok\":true}", 11);
    } else if (strcmp(method, "POST") == 0 && strcmp(path, "/fetch") == 0) {
        handle_fetch(fd, body, body_len);
    } else {
        send_json_error(fd, 404, "not found");
    }
    free(req.data);
}

/* ---------- main ---------- */
int main(int argc, char **argv) {
    if (argc < 5) {
        fprintf(stderr, "usage: %s <sing-box-path> <config-path> <ip:port> <tarball-url>\n", argv[0]);
        return 2;
    }
    g_singbox = argv[1];
    g_config = argv[2];
    const char *listen_arg = argv[3];
    g_url = argv[4];

    /* derive sibling paths: sing-box log next to the binary, pidfile next to the config */
    {
        const char *slash = strrchr(g_singbox, '/');
        if (slash) snprintf(g_singbox_dir, sizeof(g_singbox_dir), "%.*s", (int)(slash - g_singbox), g_singbox);
        else snprintf(g_singbox_dir, sizeof(g_singbox_dir), ".");
    }
    snprintf(g_log_path, sizeof(g_log_path), "%s/sing-box.log", g_singbox_dir);
    snprintf(g_pid_path, sizeof(g_pid_path), "%s.pid", g_config);

    signal(SIGPIPE, SIG_IGN);
    struct sigaction sa;
    memset(&sa, 0, sizeof(sa));
    sa.sa_handler = on_signal;
    sigaction(SIGINT, &sa, NULL);
    sigaction(SIGTERM, &sa, NULL);

    /* parse listen ip:port */
    const char *colon = strrchr(listen_arg, ':');
    if (!colon) { fprintf(stderr, "bad listen address\n"); return 2; }
    char ipbuf[64];
    size_t iplen = (size_t)(colon - listen_arg);
    if (iplen >= sizeof(ipbuf)) return 2;
    memcpy(ipbuf, listen_arg, iplen); ipbuf[iplen] = '\0';
    int port = atoi(colon + 1);

    g_listen_fd = socket(AF_INET, SOCK_STREAM, 0);
    if (g_listen_fd < 0) { perror("socket"); return 1; }
    int one = 1;
    setsockopt(g_listen_fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_port = htons((unsigned short)port);
    if (inet_pton(AF_INET, ipbuf, &addr.sin_addr) != 1) { fprintf(stderr, "bad listen ip\n"); return 2; }
    if (bind(g_listen_fd, (struct sockaddr *)&addr, sizeof(addr)) != 0) { perror("bind"); return 1; }
    if (listen(g_listen_fd, 8) != 0) { perror("listen"); return 1; }
    logmsg("listening on %s (sing-box=%s config=%s)", listen_arg, g_singbox, g_config);

    adopt_existing();

    if (!path_executable(g_singbox)) {
        ensure_singbox_async();
    } else {
        refresh_version();
        if (path_exists(g_config) && g_child <= 0) spawn_singbox();
    }

    while (!g_quit) {
        fd_set rfds;
        FD_ZERO(&rfds);
        FD_SET(g_listen_fd, &rfds);
        struct timeval tv = {1, 0};
        int sel = select(g_listen_fd + 1, &rfds, NULL, NULL, &tv);
        reap_children();
        if (sel > 0 && FD_ISSET(g_listen_fd, &rfds)) {
            int cfd = accept(g_listen_fd, NULL, NULL);
            if (cfd >= 0) {
                handle_connection(cfd);
                close(cfd);
            }
        }
        /* bootstrap finished meanwhile? autostart a waiting config */
        if (g_boot <= 0 && path_executable(g_singbox) && path_exists(g_config) && g_child <= 0 && !g_version[0]) {
            refresh_version();
        }
        if (!g_version[0]) refresh_version();
    }

    logmsg("shutting down");
    kill_singbox();
    close(g_listen_fd);
    return 0;
}
