### 💥 Breaking Changes

See [`docs/upgrade-notes/v17-upgrade-notes.md`](docs/upgrade-notes/v17-upgrade-notes.md) for
detailed, step-by-step upgrade instructions with before/after code examples.

* Requires Node 22.18 or later, up from 22.15.
* Local checkouts now come from one gitignored file per repo, `xh-checkouts.local.json`. The
  `inlineHoist` and `inlinePackages` options are removed, and the configs no longer read
  `XH_INLINE_HOIST`, `XH_HOIST_REACT_PATH` or `XH_INLINE_PACKAGES`. Apps replace their
  `startWithHoist` and `testWithHoist` scripts and any `runHoistInline` Gradle setup.

### 🎁 New Features

* `xh-checkouts.local.json` lists the local checkouts a repo builds against: hoist-react, hoist-core
  and companion packages. The dev server, Vitest, `xh-checkouts typecheck` and the app's
  `settings.gradle` all read it. The new `xh-checkouts` command sets, removes and shows entries,
  installs the checkouts' dependencies and type-checks against them.
* New `xh-server` command to start, stop, restart and check a Hoist app's local Rsbuild and Grails
  servers, in the background and with a port pair per worktree. An app can add an `xh-server.json`
  at its root with an agent login. See the README section "Dev servers with xh-server".
* Both commands ship in the new `@xh/hoist-cli` package, which devs install globally with
  `npm install -g @xh/hoist-cli`. Apps also get them through dev-utils.

### ⚙️ Technical

* `@xh/hoist-cli` lives in `packages/hoist-cli` and publishes with dev-utils at the same version.
  Its xh-server is TypeScript, compiled to `dist/` by `pnpm build` before publishing.

### 🐞 Bug Fixes

* Inline unit tests no longer fail with "Maximum call stack size exceeded" when hoist-react's
  checkout supplies a shared package the app does not install, such as `@codemirror/state`.
