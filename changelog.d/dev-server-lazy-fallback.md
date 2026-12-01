### 🎁 New Features

* New `devLazyCompilation` option (`XH_DEV_LAZY_COMPILATION`). Set it to `false` to compile every
  dynamic `import()` on dev-server start. By default Rsbuild compiles each one on first request and
  sends an update to every open page, which can break pages in e2e tests and other scripted browser
  runs.

### 🐞 Bug Fixes

* The dev server now returns a 404 for a missing asset whose name starts with an app name, such as
  `/app.<hash>.hot-update.js`. The history fallback answered it with the app's `index.html`, so the
  page logged `Unexpected token '<'`. Deep links such as `/app/grids` still load the app.
