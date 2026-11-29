### 💥 Breaking Changes

* **Requires hoist-react >= 92.** Builds against an earlier hoist-react fail fast. hoist-react 92
  removes Blueprint, and this release no longer stubs Blueprint's icons, so an earlier hoist-react
  would bundle the full `@blueprintjs/icons` set (about 0.5MB gzipped).
* Removed the Blueprint icon stubs and the `loadAllBlueprintJsIcons` option. Remove
  `loadAllBlueprintJsIcons` from `rsbuild.config.mjs`, which now logs it as an unknown option.

### ⚙️ Technical

* Builds against hoist-react 92 no longer log `Could not resolve @blueprintjs/icons`.
