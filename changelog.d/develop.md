### 🐞 Bug Fixes

* Capped `configureVitest()` test workers at 6 in CI. Vitest's default of one per CPU less one ran
  a 16-CPU CI runner out of memory. Local runs keep Vitest's default. Raise the cap with `--maxWorkers`, `VITEST_MAX_WORKERS` or
  `maxWorkers` via `mergeConfig()`.
* Fixed a duplicate CodeMirror in inline-Hoist builds. An app's own CodeMirror extension, such as
  `@codemirror/autocomplete`, loaded a second `@codemirror/state` from the app's node_modules.
  Inline mode now shares `@codemirror/state`, `view` and `language` as one copy - the app's when it
  installs one, else Hoist's.
