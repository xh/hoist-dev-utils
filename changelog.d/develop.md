### 🐞 Bug Fixes

* Capped `configureVitest()` test workers at 6 in CI. Vitest's default of one per CPU less one ran
  a 16-CPU CI runner out of memory. Local runs keep Vitest's default. Raise the cap with `--maxWorkers`, `VITEST_MAX_WORKERS` or
  `maxWorkers` via `mergeConfig()`.
