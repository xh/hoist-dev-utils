### ⚙️ Technical

* Rsbuild is no longer pinned to 2.3.1. Rspack 2.3.4 fixes the minifier bug that left Highcharts
  charts blank (web-infra-dev/rspack#16695), and Rsbuild 2.3.6 requires it. Remove the
  `@rspack/core` override from the app's `pnpm-workspace.yaml`. The build still fails fast on Rspack
  2.3.2 and 2.3.3.
* The npm package now includes the upgrade notes in `docs/upgrade-notes/`, so the CHANGELOG's links
  to them resolve in an installed copy.

### 🐞 Bug Fixes

* Capped `configureVitest()` test workers at 6 in CI. Vitest's default of one per CPU less one ran
  a 16-CPU CI runner out of memory. Local runs keep Vitest's default. Raise the cap with
  `--maxWorkers`, `VITEST_MAX_WORKERS` or `maxWorkers` via `mergeConfig()`. In CI, Vitest then
  rejects a config with a second project that does not extend the preset, as the two differ on
  `maxWorkers`. Give that project its own `sequence.groupOrder`.
* Fixed a duplicate CodeMirror in inline-Hoist builds. An app's own CodeMirror extension, such as
  `@codemirror/autocomplete`, loaded a second `@codemirror/state` from the app's node_modules.
  Inline mode now shares `@codemirror/state`, `view` and `language` as one copy - the app's when it
  installs one, else Hoist's. Inline unit tests load the same one copy.
* Fixed dev server URLs printed as `/./appName`. They now print as `/appName`.
* A dev server start on a busy port now fails with one clear message that names the port and how to
  change it. Rsbuild's own message could read "failed to find an available port after 2 attempts",
  as `strictPort` still probes the next port.
* Fixed a dev server start printing `port 3012 is in use, using port 3012` for a free port set
  with `XH_DEV_PORT`, as `xh-server` sets it.
* An inline package that lists `ag-grid-community` or `ag-grid-react` under `dependencies` no longer
  warns when the app does not list them too. The package then owns the one copy. The warning still
  shows when both list them.

### 📚 Libraries

* @xh/eslint-config `8.1 → 8.2`
* remove-markdown `0.6 → 0.8`
* type-fest `5.10 → 6.0`
