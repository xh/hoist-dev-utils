### 🎁 New Features

* Added `inlineSingletons` to `configureRsbuild()` and `configureVitest()`: more packages to share
  as one copy with local checkouts. As for the built-in singletons, a name is shared only when the
  app installs it.

### 🐞 Bug Fixes

* Local checkouts now share `ag-grid-enterprise` with the app, as they do `ag-grid-react` and
  `ag-grid-community`. A library checkout that set the AG Grid license key set it on its own copy,
  so an app that registers enterprise modules showed the watermark and "License Key Not Found".
