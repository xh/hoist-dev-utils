# Hoist Dev Utils v17 Upgrade Notes

> **From:** v16.x → v17.0.0 | **Released:** 2026-12-07 | **Difficulty:** 🟢 LOW

## Overview

Dev-utils v17 gives every tool one source for local checkouts: `xh-checkouts.local.json`, a
gitignored file at the repo root. The dev server, Vitest, a local type check and Gradle all read
it. It replaces the `startWithHoist` and `testWithHoist` scripts, the `inlineHoist` and
`inlinePackages` options, the `XH_INLINE_HOIST`, `XH_HOIST_REACT_PATH` and `XH_INLINE_PACKAGES`
variables, and Gradle's `runHoistInline` flag.

The most significant app-level impacts are:

- **Node 22.18 or later (required)** - see Prerequisites.
- **Rspack override (required if the app pins `@rspack/core`)** - see Step 1.
- **Scripts (required)** - `start` installs the checkouts' dependencies, and the `*WithHoist`
  scripts go. See Step 2.
- **Rsbuild config (required if it sets `inlineHoist` or `inlinePackages`)** - see Step 3.
- **Gradle (required if the app builds hoist-core inline)** - see Step 5.

## Prerequisites

Before starting, make sure:

- [ ] **Node.js** is 22.18 or later, locally and in CI.
- [ ] Your package manager (**pnpm**, **yarn** or **npm**) is available and working.

## Upgrade Steps

### 1. Update `package.json`

Set `@xh/hoist-dev-utils` to `^17.0.0` in `client-app/package.json`.

If `client-app/pnpm-workspace.yaml` has an `@rspack/core` entry under `overrides`, delete it. If it
is the only override, delete the `overrides` key too. Dev-utils v16 releases advised this pin to
avoid Rspack minifier bugs. Dev-utils v17 needs a later Rspack that fixes them.

Before:

```yaml
overrides:
    '@rspack/core': 2.3.1
```

After: no `@rspack/core` override.

Then run `pnpm install`, `yarn install` or `npm install`. Dev-utils brings the new `xh-checkouts`
and `xh-server` commands into `client-app/node_modules/.bin`.

### 2. Update the Scripts

**File:** `client-app/package.json`

Install the checkouts' dependencies in `start`, and remove the scripts that the file replaces. Keep
a plain `tsc` for commit hooks and CI, and add a type check against the checkouts.

Before:

```json
"start": "pnpm install && rsbuild dev",
"startWithHoist": "(cd ${XH_HOIST_REACT_PATH:-../../hoist-react} && pnpm install) && pnpm install && rsbuild dev --env-mode inlineHoist",
"testWithHoist": "(cd ${XH_HOIST_REACT_PATH:-../../hoist-react} && pnpm install) && pnpm install && XH_INLINE_HOIST=true vitest",
"typecheck": "tsc --noEmit"
```

After:

```json
"start": "pnpm install && xh-checkouts install && rsbuild dev",
"typecheck": "tsc --noEmit",
"typecheck:local": "xh-checkouts typecheck"
```

Rebuild any other `startWithHoist...` variant, such as one that sets `XH_DEV_HOST`, on `start`.

The plain `tsc` checks against the installed packages. It fails while app code uses an API that
only a local checkout has, and a commit hook that runs it then blocks the commit. Publish a
snapshot of that package and install it first.

**Find affected scripts:**

```bash
grep -rn "WithHoist\|XH_INLINE\|XH_HOIST_REACT_PATH" client-app/package.json
```

### 3. Update `rsbuild.config.mjs` and `vitest.config.mts`

Remove the `inlineHoist` and `inlinePackages` options. Dev-utils no longer reads them, and warns
about them as unknown options.

Before:

```javascript
configureRsbuild({
    appCode: 'myApp',
    prodBuild: envMode === 'prod',
    inlineHoist: envMode === 'inlineHoist',
    ...readCliEnv()
});
```

After:

```javascript
configureRsbuild({
    appCode: 'myApp',
    prodBuild: envMode === 'prod',
    ...readCliEnv()
});
```

### 4. Update `.gitignore` and `tsconfig.json`

Add the checkouts file and the generated type-check config to `.gitignore`:

```
/xh-checkouts.local.json
/client-app/tsconfig.local.json
```

Remove any `paths` entry in `client-app/tsconfig.json` that points `@xh/hoist` or a companion
package at a sibling checkout. `xh-checkouts typecheck` writes those paths into
`tsconfig.local.json`.

### 5. Update the Gradle Build

Skip this step if the app never builds hoist-core inline.

**File:** `settings.gradle`

Before:

```groovy
if (parseBoolean(runHoistInline)) {
    def hoistCorePath = System.getenv('XH_HOIST_CORE_PATH') ?: '../hoist-core'
    includeBuild hoistCorePath
}
```

After:

```groovy
// Build against the local checkouts in xh-checkouts.local.json.
def checkouts = file('xh-checkouts.local.json')
if (checkouts.exists() && !'off'.equalsIgnoreCase(System.getenv('XH_CHECKOUTS'))) {
    new groovy.json.JsonSlurper().parse(checkouts).each { id, path ->
        if (id.contains(':')) {
            includeBuild(file(path))
            gradle.ext.xhCheckouts = true
        }
    }
}
```

In `build.gradle`, replace a `runHoistInline` test that skips strict dependency locking with
`gradle.ext.has('xhCheckouts')`. Remove `runHoistInline` from `gradle.properties`. A lock write
that passed `-PrunHoistInline=false` becomes `XH_CHECKOUTS=off ./gradlew dependencies
--write-locks`.

**Find affected files:**

```bash
grep -rn "runHoistInline\|XH_HOIST_CORE_PATH" --include=*.gradle --include=*.properties --include=*.yml --include=*.md .
```

### 6. Move Your Local Checkouts into the File

Each developer lists their own checkouts, once per checkout or worktree:

```bash
xh-checkouts set hoist-react       # a paired worktree, else ../hoist-react
xh-checkouts set hoist-core
xh-checkouts set @xh/hoist-chat-kit ../hoist-chat-kit-worktrees/my-feature
xh-checkouts show
```

`pnpm start` and `pnpm test` then build against them. `XH_CHECKOUTS=off` ignores the file for one
run. Production builds always ignore it.

### 7. Optional: Add `xh-server.json`

To let agents start the app with a throwaway login through `xh-server start --agent-login`, add
an `xh-server.json` at the repo root. See the README section "Dev servers with xh-server". Toolbox
has an example.

## Verification Checklist

- [ ] `pnpm install` / `yarn install` / `npm install` completes without errors.
- [ ] `client-app/pnpm-workspace.yaml` has no `@rspack/core` override.
- [ ] `pnpm start` runs the app against the installed packages, with no checkouts file.
- [ ] With `xh-checkouts set hoist-react`, the Rsbuild banner shows `@xh/hoist INLINE from` the
      checkout.
- [ ] `pnpm test` passes, with and without the checkouts file.
- [ ] `pnpm typecheck` and `pnpm typecheck:local` run.
- [ ] A production build ignores the checkouts file.
- [ ] No old patterns remain:
      `grep -rn "WithHoist\|inlineHoist\|runHoistInline\|XH_INLINE\|XH_HOIST_REACT_PATH" .`

## Reference

- README sections "Local checkouts" and "Dev servers with xh-server"
- [Toolbox on GitHub](https://github.com/xh/toolbox) - canonical example of a Hoist app
