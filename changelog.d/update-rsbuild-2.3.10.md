### ⚙️ Technical

* Simplified the JSON built from an app's `CHANGELOG.md` for the in-app release notes. It no longer
  includes the plain-text `parsed` entries and `body`, which hoist-react >= 92 does not use.
* Removed the deprecated `babelIncludePaths` and `babelExcludePaths` options, renamed in v16. A
  build that still passes one now fails with an error that names its replacement.

### 📚 Libraries

* @rsbuild/core `2.3.6 → 2.3.10`
* @rsbuild/plugin-sass `2.0 → 2.1`
* remove-markdown `removed`
* sass-embedded `removed` as a direct dependency. `@rsbuild/plugin-sass` already installs it.
