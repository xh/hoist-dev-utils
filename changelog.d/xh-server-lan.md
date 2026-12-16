### 🎁 New Features

* Added `xh-server start --lan` to test an app on a phone. Rsbuild listens on every network
  interface, and `wait` and `status` show the URLs to open. `localhost` still works.
* Set `devHost` to `0.0.0.0` to serve on every network interface. The dev server then proxies to
  Grails on `localhost`.
