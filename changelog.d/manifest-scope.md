### 🎁 New Features

* Each client app's `manifest.json` now lists `screenshot-wide.png` and `screenshot-narrow.png`
  from the app's `public` folder, if found. Chrome shows them in its install dialog.
* The build now warns when `favicon-192.png` or `favicon-512.png` is missing. Browsers will not
  install an app without both.

### ⚙️ Technical

* Each client app's `manifest.json` now sets an `id` matching its path, such as `/app/`, so an
  installed app keeps its identity if `start_url` changes.
* Client apps other than `app` now add their name to the manifest `name`, such as "Toolbox Admin",
  so installed apps can be told apart. `short_name` stays the app name.

### 🐞 Bug Fixes

* An installed Hoist app no longer shows Chrome's out-of-scope toolbar on its root URL, such as
  `/app`. Each app's `manifest.json` now sets `scope` to the app's path without a trailing slash.
  Users who installed an app before this fix may need to reinstall it.
