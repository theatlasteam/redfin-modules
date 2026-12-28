# Redfin Modules

Official module store catalog for **Project Redfin** (the Rust mobile OS with WPE WebKit web apps).

This repository is the default catalog consumed by `redfin-api-daemon`'s `org.redfin.modules` store API and the **Settings → Modules → Module store** page. The catalog is served straight from `main` via raw.githubusercontent.com:

- Catalog: <https://raw.githubusercontent.com/theatlasteam/redfin-modules/main/catalog.json>
- Base URL for module files: `https://raw.githubusercontent.com/theatlasteam/redfin-modules/main/`

## What is a Redfin module?

A downloadable module bundle can contain any combination of:

1. **Web apps** under `apps/<app-id>/` (each with `manifest.webmanifest`, HTML/JS/CSS, icons). On install these are copied into `/data/redfin/apps/<app-id>/` and appear in the launcher as regular Redfin apps.
2. **System functionality** specified by `module.toml` (`exec`, `args`, `env`, `provides`, `requires`, `restart`, `priority`) and executable/script/service files. These live under `/data/redfin/modules/<module-id>/` and are discovered and supervised by `redfin-init` at boot.
3. **App-only modules**: `kind = "app"` modules may omit `exec` (or leave it empty) because they only ship declarative web apps and have nothing to spawn.
4. **Shell extensions**: any app or extension module can declare an optional `[shell]` table with `script` and/or `style` to inject UI and behavior into the system shell without rebuilding `system.img`.

Installed files are owned by the module store and tracked in `/data/redfin/store-state.json`. Removing a module through the store deletes its module directory, every app directory it installed, and its ownership record.

## Repository layout

```text
catalog.json                         # store catalog (schema v1)
org.redfin.demo.hello/
  module.toml                        # kind = "app", no exec needed
  apps/hello/
    manifest.webmanifest
    index.html
    style.css
    app.js
    icon.svg
org.redfin.demo.service/
  module.toml                        # kind = "extension", exec + env + provides/requires
  marker.sh                          # executable boot hook
org.redfin.mod.navbuttons/           # [shell] extension, no exec
  module.toml
  shell.js
  shell.css
org.redfin.mod.battery/              # [shell] extension, no exec
  module.toml
  shell.js
  shell.css
org.redfin.mod.focus/                # app module
  module.toml
  apps/focus/
    manifest.webmanifest
    index.html
    app.js
    style.css
    icon.svg
org.redfin.mod.aurora/               # app + shell extension
  module.toml
  shell.js                           # animated layer injected into #wall
  shell.css
  apps/aurora/
    manifest.webmanifest
    index.html
    app.js                           # live canvas preview + studio controls
    style.css
    icon.svg

org.redfin.mod.pulse/                # shell extension only
  module.toml
  shell.js                           # notch-free activity pill in the status bar
  shell.css

org.redfin.mod.synth/                # app module (UIKit)
  module.toml
  apps/synth/
    manifest.webmanifest
    index.html
    app.js                           # WebAudio synth + oscilloscope
    style.css
    icon.svg
org.redfin.mod.serpent/              # app module (UIKit)
  module.toml
  apps/serpent/
    manifest.webmanifest
    index.html
    app.js                           # neon snake game
    style.css
    icon.svg
org.redfin.mod.proxy/                # app + supervisor service (sing-box TUN)
  module.toml                        # kind = "app" with exec (supervisor)
  binaries/
    proxy-supervisor                 # arm64 static supervisor (source in supervisor/)
  supervisor/
    proxy-supervisor.c               # control API: status/apply/stop/fetch/log
  apps/proxy/
    manifest.webmanifest
    index.html
    app.js                           # profile manager + sing-box config generator
    style.css
    icon.svg
```

## Catalog format

```json
{
  "schema": 1,
  "name": "Redfin Module Store",
  "description": "...",
  "updated": "2026-12-27",
  "base_url": "https://raw.githubusercontent.com/theatlasteam/redfin-modules/main/",
  "modules": [
    {
      "id": "org.redfin.demo.hello",
      "name": "Hello Store",
      "version": "1.0.0",
      "description": "...",
      "author": "theatlasteam",
      "kind": "app",
      "category": "Demo",
      "icon": "org.redfin.demo.hello/apps/hello/icon.svg",
      "apps": ["hello"],
      "service": false,
      "files": [
        {
          "path": "org.redfin.demo.hello/module.toml",
          "sha256": "<64 lowercase hex chars>",
          "executable": false
        }
      ]
    }
  ]
}
```

- `base_url` + each `files[].path` forms the download URL (an explicit per-file `url` may override it).
- `files[].sha256` is verified before anything is installed. A mismatch rejects the whole module.
- `files[].executable` (or a `.sh` extension) preserves executable permissions for service scripts.
- Every module must include a top-level `module.toml` whose `id` matches the catalog `id`.
- Only safe relative paths are accepted: absolute paths, `..`, backslashes, and NUL bytes are rejected.
- `kind = "app"` modules can omit `exec`. Service/extension modules must provide `exec`, and are started by `redfin-init` on the next boot.

## Included modules

### `org.redfin.demo.hello` — app module (`kind = "app"`)

Installs a small polished Hello web app into `/data/redfin/apps/hello/`. It has no executable and does not require a reboot to appear in the launcher (the API daemon refreshes its app registry and emits an `apps.installed` event).

### `org.redfin.demo.service` — system extension (`kind = "extension"`)

Installs `/data/redfin/modules/org.redfin.demo.service/marker.sh` and declares `exec`, `args`, `env`, `provides`, and `requires` in `module.toml`. At boot `redfin-init` runs the script, which writes a harmless marker to `/run/redfin/demo-service.marker` and logs to `/run/redfin/logs/org.redfin.demo.service.log`. This demonstrates how modules can extend or change system boot behavior. Service modules take effect after a reboot.

### `org.redfin.mod.navbuttons` — Navigation Buttons (`kind = "app"`, shell extension)

Injects a fixed 3-button navigation pill (Back, Home, Apps) into the system shell and hides the old `.gesture` swipe bar. Back closes the shade, an open app, or the drawer; Home returns to the launcher; Apps toggles the app drawer (closing an open app first). Uses the `window.RedfinShell` API and respects light/dark theme tokens and safe areas.

### `org.redfin.mod.battery` — Battery Percent (`kind = "app"`, shell extension)

Shows the numeric battery percentage next to the status bar battery icon and in the quick settings shade. Polls `redfin.power.getBattery()` and listens for `battery_changed` when available; if the power SDK is missing it quietly does nothing.

### `org.redfin.mod.focus` — Focus Timer (`kind = "app"`, web app)

Installs the standalone `focus` app under `/data/redfin/apps/focus/`. A polished Pomodoro timer with 25-minute focus / 5-minute break presets, start/pause/reset/switch controls, a progress ring, and daily completed-session tracking persisted in `localStorage`. Works entirely offline with no external requests.

### `org.redfin.mod.aurora` — Aurora Live Wallpaper (`kind = "app"`, shell extension + app)

The first module that combines both extension points. The shell extension injects a drifting aurora sky into the shell wallpaper (`#wall`), and the companion `aurora` app is a wallpaper studio: a live canvas preview you can stir with a drag (or arrow keys), five palettes (Aurora, Ember, Abyss, Sakura, Ultraviolet), and drift-speed, glow, starfield, and motion controls. Applying writes the shared same-origin `redfin.aurora.v1` key in `localStorage`, so the shell layer updates instantly via `storage` events (with a best-effort `redfin:aurora` postMessage to the shell window). The animation is transform-only and pauses while an app or the lock screen covers the wallpaper, while the document is hidden, on low battery (≤20% and unplugged), in the stock Reduce-effects (`fast`) profile, and for reduced-motion users; it honours the shell's animation-speed preference too. Uses `window.RedfinShell` state events when the store shell provides them and otherwise observes the stock shell DOM (`#device.app-active`, `#lock`). Works entirely offline.

### `org.redfin.mod.pulse` — Pulse (`kind = "app"`, shell extension)

A Dynamic-Island-style activity pill designed for notch-less hardware: instead of faking a camera cutout, it floats in the empty centre of the status bar (between the clock and the status icons) as a slim capsule, and stretches open for events — charging (with a fill ring and a persistent compact percentage), low battery, Wi-Fi connect/disconnect, and torch / Do Not Disturb changes observed from the stock shell's `#stFlags` indicators. Tapping it expands a detail line (battery voltage/temperature/technology, network name). Reads `redfin.power` (`getBattery`, `battery_changed`) and `redfin.wifi` (`getStatus`, `status_changed`) defensively, honours the `redfin.pulse.v1` settings key in `localStorage`, hides on the lock screen, and disables its transitions under the stock Reduce-effects (`fast`) profile and `prefers-reduced-motion`. Inherits the shell's `--font` (Medeo Sans), so it needs no UI kit or companion app.


### `org.redfin.mod.synth` — Pocket Synth (`kind = "app"`, web app)

Installs the standalone `synth` app under `/data/redfin/apps/synth/`, built on the shared UI kit (`/modules/org.redfin.uikit/ui/tokens.css` + `kit.css` + `theme.js`). A playable WebAudio synthesizer: a touch keyboard (one octave plus C, multi-touch with slide-to-glissando), waveform segmented control, log-scale cutoff and resonance sliders driving a shared lowpass filter, glide, volume, octave shift, four presets (Pluck, Pad, Bass, Lead), and a live oscilloscope. Settings persist in `localStorage`. Works entirely offline; degrades to a note-name keyboard when WebAudio is unavailable.

### `org.redfin.mod.serpent` — Serpent (`kind = "app"`, web app)

Installs the standalone `serpent` app under `/data/redfin/apps/serpent/`, built on the shared UI kit. A neon snake game on canvas: swipe the board, tap the direction pad, or use arrow keys/WASD; eating orbs grows the snake and speeds it up, and every fourth orb spawns a timed star bonus worth triple. Score HUD, pause, game-over sheet, and best-score persistence in `localStorage`. Works entirely offline.

### `org.redfin.mod.proxy` — Proxy (`kind = "app"`, web app + supervisor service)

Installs the `proxy` app under `/data/redfin/apps/proxy/` plus a supervised native service (`binaries/proxy-supervisor`, source in `supervisor/proxy-supervisor.c`). A Throne-style sing-box client: import a subscription URL (fetched device-side by the supervisor) or paste share links (VLESS, VMess, Trojan, Shadowsocks, Hysteria2, TUIC), manage profiles in `localStorage`, and connect — the app generates a full sing-box TUN config (`auto_route`, DNS hijack, mixed stack) and POSTs it to the supervisor on `127.0.0.1:17890`, which validates it with `sing-box check`, spawns sing-box, and serves status/log back to the app. QR *scanning* is not available (Redfin has no camera service yet); the button explains that and points at paste/import. On first run the supervisor downloads the official `sing-box` linux-arm64 tarball (needs `curl` or busybox `wget` with HTTPS and `tar` on the device, or sideload the binary to `binaries/sing-box`). Mobile-first tabbed UI (Profiles / Import / Tools) with a sticky Connect dock. v0.1.1 caveats: IPv4 TUN only, nftables `auto_redirect` not used, and the generated config is previewed in-app for debugging.

## Shared UI Kit module

The OS ships a built-in `org.redfin.uikit` module that serves the shared Redfin design system at `/modules/org.redfin.uikit/ui/`:

- `tokens.css` — color, surface, radius and motion variables (dark/light aware)
- `kit.css` — buttons, switches, sliders, selection, segmented controls, inputs, tiles, lists, progress, dialogs, sheets and toasts
- `app.css` — mobile app page scaffold (`main.body`, typography, cards, rows, fields, keys)
- `theme.js` — syncs the shell light/accent theme from `localStorage`
- `kit.js` — `window.RedfinUI` / `window.RedfinKit` helper API

Module apps should include the module assets instead of defining their own visual language:

```html
<link rel="stylesheet" href="/modules/org.redfin.uikit/ui/tokens.css">
<link rel="stylesheet" href="/modules/org.redfin.uikit/ui/kit.css">
<link rel="stylesheet" href="/modules/org.redfin.uikit/ui/app.css">
<script src="/modules/org.redfin.uikit/ui/theme.js"></script>
...
<script src="/modules/org.redfin.uikit/ui/kit.js"></script>
```

```js
RedfinUI.app("My Module", b => {
  b.append(RedfinUI.card(
    RedfinUI.row("Status", { sub: "Synced", value: "Ready" }),
    RedfinUI.switchRow("Enabled", { checked: true, onChange(v) {} }),
    RedfinUI.sliderRow("Level", { value: 60, onChange(v) {} }),
    RedfinUI.chips(["All", "Mine"], "All", v => {}),
    RedfinUI.segmented(["Day", "Week"], "Day", v => {}),
    RedfinUI.button("Save", { cls: "pri", wide: true, onClick() {} })
  ));
});
```

`RedfinUI` also exports `card`, `list`, `row`, `button`, `chips`, `segmented`, `switchRow`, `sliderRow`, `input`, `toast`, `modal`, `confirm`, `sheet`, `app`, plus the lower-level `watch`, `unwatch`, `slider`, `toggle`, and `palette` helpers. Use `RedfinUI.esc` when interpolating dynamic text.

## Shell extension contract

A module opts into shell customization in `module.toml`:

```toml
[shell]
script = "shell.js"   # optional, safe relative path
style = "shell.css"   # optional, safe relative path
```

- Both keys are optional; paths must be relative (`a-zA-Z0-9._-/`), without `..`, absolute paths, backslashes, or NUL bytes. The referenced files must exist in the module bundle.
- On install the module lives in `/data/redfin/modules/<module-id>/`; the API daemon serves declared shell assets at `GET /modules/<module-id>/<relative-path>` (only from `/data/redfin/modules`, with path-traversal and symlink checks).
- `org.redfin.modules.shell_extensions()` returns descriptors for enabled installed extensions: `{ module, name, version, script, style }`, where `script`/`style` are asset URLs or `null`.
- The system shell injects each extension's CSS and JS after boot, isolates load errors and runtime failures from shell startup, and reloads extensions on `modules.store_changed` / `modules.state_changed`. Before reloading or removing an extension it dispatches `window` event `redfin:shell-extensions-unload`, which extensions should use to remove their DOM and timers.
- Extension scripts use `window.RedfinShell`:

| Member | Behavior |
| --- | --- |
| `back()` | Close shade if open, else close the open app, else close the drawer. Returns whether handled. |
| `closeApp()` | Close the currently open app. |
| `home()` | Return to the launcher (closes shade, app, and drawer). |
| `toggleDrawer()` | Open/close the apps drawer; from an app view closes the app and opens the drawer. |
| `setDrawer(bool)` | Open or close the apps drawer. |
| `setShade(bool)` | Open or close quick settings. |
| `openApp(id)` | Launch an installed app by id; returns `false` if unknown. |
| `getState()` | `{ appOpen, appId, drawerOpen, shadeOpen, locked }`. |
| `on(event, fn)` | Subscribe to `app-open`, `app-close`, `drawer`, `state` (or `*`); returns an unsubscribe function. |

The shell also refreshes its app registry on `apps.installed` / `apps.uninstalled`, so apps from newly installed store modules appear without a reboot.

Store installs also reject reserved/system app ids, `system_app = true` in store apps, privileged capabilities (`system`, `modules.manage`, wildcards), stock module id collisions, missing SHA-256 checksums, and unsafe paths; directory swaps and store state are transactional with rollback on failure.

## Store RPC API

All operations require the `modules.manage` capability (Settings and the system shell already have it).

- `modules.store_catalog()` → `Vec<StoreModule>` — fetch `catalog.json` and merge installed state from `/data/redfin/store-state.json` (`installed`, `installed_version`, `update_available`).
- `modules.store_install(id)` → `StoreModule` — download all listed files, verify SHA-256 checksums, stage in a temp directory, validate `module.toml`, install the module and any bundled apps, refresh registries, and emit `modules.store_changed` plus `apps.installed`.
- `modules.store_remove(id)` → `bool` — remove only modules installed by the store (including owned apps) and emit `modules.store_changed` / `apps.uninstalled`.
- Event: `modules.store_changed(id, installed, version)`.

The catalog URL can be overridden on device or in tests with `REDFIN_MODULE_STORE_URL`.

## Publishing updates

1. Bump the module's `version` in `module.toml` and `catalog.json`.
2. Recompute SHA-256 checksums for every file listed under `files`:

   ```sh
   python3 - <<'PY'
   import hashlib, json, pathlib
   cat = json.loads(pathlib.Path('catalog.json').read_text())
   for m in cat['modules']:
       for f in m['files']:
           f['sha256'] = hashlib.sha256(pathlib.Path(f['path']).read_bytes()).hexdigest()
   pathlib.Path('catalog.json').write_text(json.dumps(cat, indent=2) + '\n')
   PY
   ```

3. Open a pull request or push to `main` and verify the raw catalog URL.
