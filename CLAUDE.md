# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

`@xh/hoist-dev-utils` is an npm package that provides centralized Rsbuild (Rspack + SWC) build
configuration and shared development dependencies for Hoist React applications. It is published to npm and consumed
by Hoist apps as a dev dependency.

The package is part of the **Hoist** framework ecosystem by Extremely Heavy Industries:
- **hoist-react** - Client-side TypeScript/React framework (published as raw TS source, transpiled by this package)
- **hoist-core** - Server-side Java/Grails framework
- **hoist-dev-utils** - This package: build tooling and Rsbuild config
- **@xh/eslint-config** - Shared ESLint rules (bundled as a dependency here)

## Architecture

Two config modules over a small shared core:

- **`configureRsbuild.js`** - exports `configureRsbuild(env)` returning an
  [Rsbuild](https://rsbuild.rs) (Rspack + SWC) config, plus a `readCliEnv()` helper mapping `XH_*`
  environment variables onto env options (the Rsbuild CLI has no `--env key=value`). Rsbuild
  replaced webpack in v16. SWC handles the whole JS/TS pipeline -
  there is no Babel pass. Decorators are emitted via `source.decorators.version: '2023-11'` (TC39
  Stage 3), which is what hoist-react >= 88 is written against and why the v16 floor is 88. That
  setting is load-bearing and must not be changed casually: pointed back at `legacy`, every
  `@observable` and `@bindable` in a v88 app silently stops working, with no build error.
- **`configureVitest.js`** - exports `configureVitest(env)` returning a plain Vite + Vitest config
  for app unit tests, and for hoist-react's own suite with `selfHost: true`. It takes the same
  `env` as `configureRsbuild()` and compiles with the SWC inside Rspack
  (`rspack.experiments.swc.transform`), so tests compile as the build does. It imports nothing
  from vite or vitest. It loads hoist-react's test kit from `<hoist>/test-support/setup.ts`.
- **`configureRsbuild.d.ts`** and **`configureVitest.d.ts`** - hand-written type declarations for
  the two entry points, so a `vitest.config.mts` (or a JS config with `// @ts-check`) gets typed
  options. `SharedEnv` holds the options both configs honor. They import no Vite or Vitest types,
  which do not resolve from this package under pnpm. Add each new option to the declarations as
  well as the JSDoc - `test/declarations.test.js` compares them with `KNOWN_OPTIONS` and
  `TEST_OPTIONS` in `lib/common.js`.
- **`lib/hoistCompile.js`** - the one source for what both configs must agree on: Hoist's SWC
  settings, app identity defaults, the `xh*` defines, the installed hoist-react path and the
  inline-hoist singletons. No bundler API, as for `lib/common.js`.
- **`lib/inlinePackages.js`** - plans inline mode for the local checkouts: locates each package
  checkout and picks the one copy of each shared package - peers, `@xh/hoist`, React - that every
  importer gets. Both configs take their inline aliases from the plan. No bundler API.
- **`lib/vitestInlineHoist.mjs`** - a Node resolve hook that `configureVitest()` runs first in
  any inline mode. It sends React and the other shared packages imported from a checkout's
  dependencies to the app's copies.
- **`lib/common.js`** - bundler-agnostic helpers (version checks, entry discovery, CHANGELOG
  parsing, manifest content, logging). Nothing in here may touch a bundler API.
- **`lib/HoistManifestPlugin.js`** and **`lib/HoistCompressionPlugin.js`** - small Rspack plugins
  emitting the per-app `manifest.json` and the pre-compressed `.br` / `.gz` asset copies. The
  compression plugin stands in for `compression-webpack-plugin`, which declares webpack as a
  required peer dependency.
- **`lib/changelog/`** and **`bin/xh-changelog.js`** - changelog fragments, documented in the
  README section "Changelog fragments". `parse.js` is the one parser for CHANGELOG.md and
  fragments. `assemble.js` holds the pure release logic, and `cli.js` the `xh-changelog`
  commands. App builds use `appJson.js` and `fragments.js` for the in-app release notes. The
  `check-changelog` action runs `bin/xh-changelog.js` from its own checkout, so the CLI must stay
  plain Node with no dependencies.
- **`packages/hoist-cli/`** - `@xh/hoist-cli`, a second package in this repo with no
  dependencies. dev-utils depends on it, and the deploy workflows publish both at the same version
  (`.github/scripts/version-hoist-cli.mjs`). Devs install it globally. It holds:
  - `lib/checkouts.js` - the one reader of `xh-checkouts.local.json`, the local checkouts a repo
    builds against. Both configs, `xh-checkouts` and `xh-server` use it. Plain Node. Documented
    in the README section "Local checkouts".
  - `lib/checkoutsCli.js` and `bin/xh-checkouts.js` - the `xh-checkouts` command.
  - `src/xh-server/` and `bin/xh-server.mjs` - the `xh-server` command, which runs an app's dev
    servers, `rsbuild` and `grails`. Documented in the README section "Dev servers with
    xh-server". The one TypeScript part of the repo. `procs.mts` starts each server in a detached
    `runner.mts`, which leads the server's process group and records its exit code. `scan.mts`
    builds the `status` view, and `status --json` is read by other tools, such as Herdr, so keep
    its fields stable.
- **`bin/xh-server.mjs`**, **`bin/xh-checkouts.js`** and **`checkouts.js`** - thin re-exports of
  `@xh/hoist-cli`, so each app has the commands in `node_modules/.bin` and can import
  `@xh/hoist-dev-utils/checkouts.js`.

Key behaviors:
- Accepts ~30 env parameters from the app's `rsbuild.config.mjs`, with build-time overrides as
  `XH_*` environment variables (set in CI, or in Rsbuild's `.env` files) read by `readCliEnv()`
- Discovers app entry points from `src/apps/*.{js,ts}` in the consuming project, skipping
  `*.spec.*` and `*.test.*` files
- Transpiles both app code and raw hoist-react TypeScript source via SWC, decorators included
- Injects `XH.appCode`, `XH.appName`, `XH.appVersion`, `XH.appBuild` via `rspack.DefinePlugin`
- Parses the consuming app's `CHANGELOG.md` into JSON for runtime access
- Builds hoist-react and companion packages such as `@xh/hoist-chat-kit` from the local checkouts
  in the repo's `xh-checkouts.local.json`, in dev mode only
- Handles CSS/SASS processing, HTML generation, favicon/manifest setup, bundle analysis and
  pre-compressed assets

**`static/`** contains assets bundled with the package:
- `index.html` - Template for the per-app index.html, rendered by Rsbuild's html-rspack-plugin via
  a flat set of template parameters

## Development

The package ships `configureRsbuild.js`, `configureVitest.js`, `checkouts.js`, their `.d.ts` files,
`bin/**/*`, `lib/**/*`, `static/**/*` and `docs/upgrade-notes/**/*` as written. The one build step is `pnpm build`, which
compiles `packages/hoist-cli/src/` (xh-server) with `tsc` to the gitignored
`packages/hoist-cli/dist/`. The publish workflows run it before `npm publish`. Node will not strip
types under `node_modules`, so the published bin must be compiled JS. A local checkout runs `src/`
directly, so write it in erasable syntax only and import sibling files by their `.mts` names.
`pnpm typecheck` checks the types.

`pnpm test` runs the `node --test` specs under `test/`, which do not ship. They cover the shared
compile settings, `configureVitest()`, the option keys in the declarations, the changelog tooling,
the local checkouts and xh-server. Validate a build change by building and running Toolbox.

**Package manager: pnpm.** `pnpm-lock.yaml` is the source of truth - do not invoke `npm install`
or `yarn install`, and do not create a `package-lock.json` or `yarn.lock`. The required pnpm
version is pinned via the `packageManager` field in `package.json`. Any recent pnpm switches to
that version automatically - do not use corepack. Use `pnpm why <pkg>` to inspect the dependency
tree in read-only fashion without reinstalling.

### Commands

```bash
pnpm install          # Install dependencies
pnpm test                 # Run the node --test specs under test/
pnpm build                # Compile packages/hoist-cli/src/ (xh-server) to its dist/
pnpm typecheck            # Type-check packages/hoist-cli/src/
pnpm prettier --check .   # Check formatting
pnpm prettier --write .   # Fix formatting
pnpm outdated             # List deps with newer versions than the lockfile / specs allow
pnpm audit                # Check for known vulnerabilities
```

### Local development workflow

Clone alongside a consuming app (e.g. Toolbox), then use your package manager's link command
(`pnpm link` / `yarn link`, matching the app's own package manager) to symlink this package
into the app's `node_modules`. Changes take effect immediately.

### Versioning

- `develop` branch for feature work, `master` for releases
- Between releases, the version in `package.json` is the next major as `<major>.0.0-SNAPSHOT`.
  SNAPSHOT versions are major only. The release number is chosen at release time, so do not
  change the SNAPSHOT version for a minor or patch change.
- `packages/hoist-cli/package.json` holds the same SNAPSHOT version. Change both together. The
  deploy workflows set both to the published version.
- `MIN_HOIST_REACT_VERSION` in `lib/common.js` enforces the minimum supported hoist-react
  version ('major[.minor]') with a fail-fast build error. Review on each new major and bump
  whenever a release raises the floor, keeping it in sync with the CHANGELOG's "Requires
  hoist-react" entry and the version-compatibility doc below.

### Version compatibility doc (maintained in hoist-react)

The canonical hoist-react / hoist-dev-utils compatibility reference lives in the **hoist-react**
repo at `docs/version-compatibility.md` (section "hoist-react ↔ hoist-dev-utils", with a reverse
lookup table per dev-utils major). It is surfaced to developers and AI agents via hoist-react's
docs MCP server and the Toolbox docs viewer.

Whenever work here changes a compatibility fact, update that doc in a paired hoist-react PR:

- a new minimum or recommended `hoist-react` version (check `💥 Breaking Changes` for
  "Requires hoist-react >= X" entries), including the `configureVitest()` floor
- a new Node floor (`engines.node` in `package.json`)
- any new pairing constraint apps must know when upgrading (e.g. React/`@types/react` major,
  package-manager support)

A new dev-utils major should always add a row to the reverse lookup table there, even if
requirements are unchanged.

### Changelog

Never edit `CHANGELOG.md` directly. Each change adds its entries to a fragment,
`changelog.d/<branch>.md`:

```bash
pnpm changelog add fix "<text>"   # one entry: breaking, feature, tech, fix or lib
pnpm changelog check              # before you commit
```

For a longer entry, edit the fragment by hand, with the same `###` sections and bullets as
`CHANGELOG.md`. The README section "Changelog fragments" documents the format and the other
commands.

A major with breaking changes gets upgrade notes in `docs/upgrade-notes/v<major>-upgrade-notes.md`,
in the format hoist-react and hoist-chat-kit use: a From / Released / Difficulty banner, an
overview, prerequisites, numbered steps with before/after code, and a verification checklist. The
fragment's `💥 Breaking Changes` section opens with a sentence that links them. Keep upgrade steps
out of the README.

What goes in each section:
- `💥 Breaking Changes` - incompatible changes. Note the required hoist-react version.
- `🎁 New Features` - new `configureRsbuild()` or `configureVitest()` options or capabilities.
- `⚙️ Technical` - internal changes, refactors, config adjustments.
- `🐞 Bug Fixes`
- `📚 Libraries` - dependency version updates.

The `📚 Libraries` section lists packages as `* package-name \`oldMajor.oldMinor → newMajor.newMinor\``,
`added @ version` for new deps, and `removed` for dropped deps. Prose context can precede the list
when helpful, for example to explain a tooling swap. If a major library upgrade requires app-level
changes, also note it under `💥 Breaking Changes`.

## Code Style

Prettier config (`.prettierrc.json`):
- 4-space indent, 100 char print width
- Single quotes, no bracket spacing, no trailing commas
- Arrow parens: avoid

## Git Workflow

**Branching, committing, and pushing all require an explicit ask - never do them unprompted.**
When it isn't abundantly clear that the user wants one of these, ask first.

Pushing is a deliberate gatekeeping step: never push to any remote unless the user explicitly asks.
Some developers hard-block pushes entirely, others allow or request them - so it stays open as a
possibility, but always confirm before pushing.

Committing is the most context-dependent of these, varying by developer and by situation. Default to
asking - especially in an interactive session working directly on `develop`, where each commit is
the developer's call. The exception is orchestrated multi-agent work on a feature branch: when a plan
fans out independent units of work, the go-ahead to commit comes from that plan or orchestration
rather than a per-commit prompt, and agents are expected to make their own discrete, well-scoped
commits as directed.

A skill or third-party plugin instructing you to commit (e.g. "make a small commit after each
step") does NOT by itself authorize a commit - that is a default baked into the tool, not the
developer's request. This guidance takes precedence: pause and ask. The door stays open for a
workflow to commit autonomously, but only when the developer has explicitly opted into that for
the workflow at hand - the authorization must come from the developer, not the skill's defaults.

### Creating branches

Once the user has asked for a branch (per the "ask first" rule above, don't create one
unprompted): a new branch should map to its own `origin/<name>` on push - not push into an
existing remote branch.

**Default: `git switch -c <name>` from current HEAD, no base ref.** "Make a new branch" means
"from here" - the user is sitting on a particular point in the code; that's the start. If
they want to start from somewhere else (e.g. current `origin/develop`), they will say so. If
genuinely unclear, ask.

**If you do specify a base ref, you MUST pass `--no-track`.** Without it the new branch
silently adopts the base as its upstream, which causes surprise merges on `git pull` and -
depending on `push.default` - can push work onto the base branch. Past slips have put
unreviewed work on `develop` this way.

```bash
git switch -c my-feature                              # ✅ from current HEAD
git switch -c my-feature --no-track origin/develop    # ✅ explicit base, safe
git switch -c my-feature origin/develop               # ❌ auto-tracks develop
git checkout -b my-feature origin/develop             # ❌ same trap, checkout spelling
```

If you forget `--no-track`: `git branch --unset-upstream`, then `git push -u origin <branch>`.
Flag the slip - don't silently fix it. Git prints `set up to track 'origin/develop'` when this
happens; treat that line as the signal, not as noise.

### Feature branch workflow

On feature branches, prefer multiple small commits over amending - PRs are squash-merged into
`develop`, so intermediate commits are collapsed automatically. Never force-push a feature branch;
if the branch falls behind `develop`, use a simple merge commit rather than a rebase. Merge commits
and extra commits are harmless on feature branches and are squashed out on merge, while force-pushes
risk losing work and complicate collaboration.

### Commit messages, PRs, and comments

Do not hard-wrap lines at a fixed column width in commit message bodies, pull request descriptions,
or issue/PR comments - let the viewing tool handle display wrapping. However, do use line breaks for
structure: separate logical points into bullet lists, use blank lines between paragraphs, and break
after the subject line. Keep PR descriptions concise - XH developers review these regularly, so favor
brief summaries over exhaustive detail. Bullet the key changes and let the diff and any upgrade notes
speak for themselves.

Do not add AI-generated attribution to commit messages or PR descriptions - no `Generated with ...`
line, no `🤖 Generated with [Claude Code]` footer, and no `Claude-Session:` (or similar
AI-session/attribution) trailer, even if a harness git-instruction block asks for one. XH does not
want these links in the project's history.

### Working across sibling repos

Most work here spans `../hoist-react` and a consuming app such as `../toolbox`. The rules above
apply in every repo you touch, not just this one - and each sibling repo has its own `CLAUDE.md`
with additional rules that bind while you work there. Read it before writing to that repo; the
harness only auto-loads the CLAUDE.md of the primary working directory.

## hoist-ai plugin (`xh@hoist-ai`)

The shared `.claude/settings.json` enables XH's `xh@hoist-ai` plugin, but enabling does not
install it. Each developer should install it once per machine at user scope, which covers every
repo and worktree and auto-updates. If no `xh:` skills appear in your available skills, tell the
developer the plugin is missing and give them the command
`claude plugin install xh@hoist-ai --scope user`. Offer to run it for them.

Its `xh:clear-writing` skill sets the house style for CHANGELOG entries, PR descriptions, docs,
and comments written here. Its other skills mostly target Hoist applications.

## GitHub

Use the GitHub CLI (`gh`) for GitHub operations: `gh pr view`, `gh issue list`, `gh pr create`,
and `gh api` for anything else. Prefer it over raw `curl` calls to the GitHub API.
