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

## Included example modules

### `org.redfin.demo.hello` — app module (`kind = "app"`)

Installs a small polished Hello web app into `/data/redfin/apps/hello/`. It has no executable and does not require a reboot to appear in the launcher (the API daemon refreshes its app registry and emits an `apps.installed` event).

### `org.redfin.demo.service` — system extension (`kind = "extension"`)

Installs `/data/redfin/modules/org.redfin.demo.service/marker.sh` and declares `exec`, `args`, `env`, `provides`, and `requires` in `module.toml`. At boot `redfin-init` runs the script, which writes a harmless marker to `/run/redfin/demo-service.marker` and logs to `/run/redfin/logs/org.redfin.demo.service.log`. This demonstrates how modules can extend or change system boot behavior. Service modules take effect after a reboot.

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
