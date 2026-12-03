### 🐞 Bug Fixes

* The dev server now proxies only the API path and the paths below it to the Grails server, such as
  `/api` and `/api/...`. Before, it also proxied any app whose name began with `api`, such as
  `/apiDocs`.
