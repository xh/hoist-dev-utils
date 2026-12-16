---
name: refresh-dependencies
description: >-
  Refresh the npm dependencies of @xh/hoist-dev-utils — bumping package.json semver specs,
  revving pnpm-lock.yaml, and documenting the changes in a changelog fragment following project convention.
  Use this whenever the user wants to update, refresh, upgrade, or bump dependencies / libraries
  in this repo, run `pnpm update`, pull in newer minor/major versions, or prepare a batch of
  dependency updates ahead of a release — even if they don't name this skill explicitly. This is
  a recurring maintenance task; reach for the skill rather than improvising the steps.
---

# Refresh dependencies

This skill captures how we periodically refresh the dependencies of `@xh/hoist-dev-utils` and get
the batch ready to release to apps. The goal: pull in newer library versions safely, rev the
lockfile, and record in a changelog fragment (`changelog.d/`) exactly what the new release changes
for consuming apps. Never edit `CHANGELOG.md` directly. A release assembles the fragments into it.

The skill **stops before committing**. It leaves a clean, reviewed working tree plus a proposed
commit message so the user can eyeball the diff and commit on their own cadence. Releasing the
package to npm is a separate process — not part of this skill.

## What the CHANGELOG documents — and what it doesn't

This is the most important idea in the skill, so internalize it before touching anything.

The CHANGELOG audience is an **app developer taking a new `hoist-dev-utils` release**. It answers
one question: *"what does this release change for me?"* The answer is exactly the set of
**`package.json` semver specs we newly allow or require** — because that, and only that, is what a
new release of this package actually changes for a consuming app.

That means there are two mechanically-similar operations that are documented **completely
differently**:

1. **In-range refresh** (`pnpm update`): pulls the newest versions each existing spec allows, and
   raises the spec's floor to match. It keeps the operator, so `~` specs take patches and `^` specs
   take minors. An exact pin, such as `@rsbuild/core`, does not move.

2. **Spec edit** (edit `package.json`): move an exact pin, raise a tilde minor (`~2.0.1 → ~2.1.0`),
   or take a major (`^5.10.0 → ^6.0.0`).

Both can change `package.json`. A spec that crosses a minor or major **IS changelogged** under
`### 📚 Libraries`, whichever operation moved it. A patch-floor change is not. The exception is
`@rsbuild/core`: list its patches too, because the exact pin means only our release delivers them.

The `spec-diff.mjs` helper enforces exactly this rule, so you don't have to reason about it
by hand — see steps 5 and 6.

## Procedure

Work from the repo root: `/Users/amcclain/dev/hoist-dev-utils`. Track these as todos.

### 1. Pre-flight

- Confirm a clean working tree (`git status`) and check the branch (`git branch --show-current`).
  If `package.json` or `pnpm-lock.yaml` already has uncommitted changes, stop and ask —
  don't fold unrelated changes into a dep refresh. (Untracked files *outside* those two — e.g. a
  not-yet-committed copy of this skill under `.claude/skills/` — are fine to ignore.) The clean
  state of those two files matters because the changelog differ uses the committed `package.json`
  (`HEAD`) as its before-baseline.
- This repo uses **pnpm** (version pinned via the `packageManager` field in `package.json`).
  Never run `npm install` or `yarn install`, or create a `package-lock.json` or `yarn.lock`.
  `pnpm-lock.yaml` is the source of truth. Any recent pnpm switches to the pinned version
  automatically - do not use corepack.

### 2. See what's available

```bash
pnpm outdated              # everything with a newer release (Current vs Latest)
pnpm outdated --compatible # only updates already allowed by the current specs
```

Use the two views to plan:
- Listed under `--compatible` → an in-range update that `pnpm update` will pick up.
- Listed only in the full view → a newer version sits outside the current spec, or the dep is an
  exact pin. Reaching it requires a spec edit in `package.json`.
- `@types/node` stays on the major of our Node floor (`engines.node`). Do not take a newer major.

### 3. Apply in-range updates

```bash
pnpm update
```

Revs `pnpm-lock.yaml` to the newest version each existing spec allows, and raises the floors in
`package.json`. The comments in `pnpm-workspace.yaml` give the caret and tilde policy.

### 4. Edit specs to reach newer minors/majors

Decide which out-of-range updates to take, then edit `package.json` specs **preserving the spec
style of each entry** (see conventions below). After editing, run `pnpm install` to rev the lock.

- **Minor bumps**: raise the minor of a `~` dep and reset the patch to 0 (`~2.0.1 → ~2.1.0`).
- **Rsbuild**: read the release notes for each version between the pin and the target, and for the
  `@rspack/core` versions they bring in. Two Rspack patches broke production builds. If the new
  Rspack passes, update `SAFE_RSPACK_VERSION` in `lib/common.js`.
- **Major bumps**: do **not** apply blind — but do **not** silently defer them either. For each
  available major, research it, then **put the decision to the user explicitly** (an
  `AskUserQuestion` with a clear take-it / hold recommendation) and wait for their answer. Deciding
  on their behalf — applying *or* skipping without asking — is the main failure mode this step
  guards against. A major is exactly the kind of judgment call the user wants to make.

  Research each major against **our actual usage**, not just its changelog in the abstract — a
  "breaking" change is irrelevant if we don't touch the affected API. Gather:
  - its breaking-change notes (release notes / CHANGELOG — use Context7 or WebFetch);
  - whether anything in `configureRsbuild.js` or `lib/` actually relies on what changed (grep the
    plugin / rule config — a plugin dropping an option we never pass is moot);
  - any new **Node** floor it introduces (`npm view <pkg>@<version> engines.node`, read-only) and
    whether that exceeds our current floor;
  - any **hoist-react** implication (e.g. `@types/react` is runtime-coupled to React's major and must
    move in lockstep with hoist-react, not ahead of it).

  Present that synthesis in the question so the user is deciding on facts, not vibes. (History:
  `copy-webpack-plugin 14` and `webpack-cli 7` raised the Node floor to 20.9+ and were called out;
  `sass-loader 17` raised it to 22.11.)

- **Node floor**: if an approved bump raises the minimum Node version, update the `engines.node`
  field in `package.json` to the new floor and note it in the CHANGELOG (`⚙️ Technical`). Whether
  that floor is *also* a `💥 Breaking Changes` item is a judgment call — if every app on this
  dev-utils release is already expected to be at/above the floor (the repos track `lts/*`), it's just
  documentation, not a break. Confirm with the user rather than assuming.
- **Compatibility doc**: a changed Node floor or hoist-react minimum must also be reflected in the
  hoist-react repo's `docs/version-compatibility.md` ("hoist-react ↔ hoist-dev-utils" section) -
  see the "Version compatibility doc" section of this repo's CLAUDE.md. Flag it to the user as a
  paired hoist-react change; don't leave the table stale.

After spec edits:

```bash
pnpm install
```

### 5. Verify the install is healthy

- The install must complete with no resolution errors or peer-dependency failures that weren't
  there before.
- `git diff pnpm-lock.yaml` should look like version bumps, not duplicate-package explosions. A full
  refresh produces large line churn (the `pnpm update` sweep rewrites many version strings) — that
  alone is normal. A useful sanity check is the count of locked packages before vs after
  (`grep -c 'resolution:' pnpm-lock.yaml` vs the same on `git show HEAD:pnpm-lock.yaml`); it
  should hold roughly steady, not balloon.
- To confirm a specific dep resolved as expected, read its installed manifest directly —
  `node -p "require('./node_modules/<pkg>/package.json').version"` works for most, but packages that
  restrict `exports` (e.g. `sass-embedded`) will throw `ERR_PACKAGE_PATH_NOT_EXPORTED`. Read the file
  directly instead (`grep -m1 '"version"' node_modules/<pkg>/package.json`), which always works.
- Run `pnpm typecheck` and `pnpm test`. The tests include minifier regressions that run against the
  installed Rspack.
- For an Rsbuild, Rspack or Sass change, or any major, also run a production build of Toolbox
  against this package and load it in a browser. The past Rspack bugs built cleanly and failed at
  runtime.

### 6. Compute the CHANGELOG diff

The differ compares the committed `package.json` (`HEAD`) against your edited working copy, so it
reports **only spec changes** — never lockfile drift:

```bash
node .claude/skills/refresh-dependencies/scripts/spec-diff.mjs
```

It prints three groups:
- **CHANGELOG entries** — spec changes that crossed a minor/major, pre-formatted as
  `` `* pkg `old → new` `` (plus `added`/`removed`), alphabetized. Copy these into the fragment.
- **MAJOR spec bumps** — the subset that crossed a major; each needs breaking-change review and
  likely a `💥 Breaking Changes` note.
- **Spec edits below minor granularity** — e.g. a patch-floor bump; informational, **not** changelogged.

If it lists no entries, there is **nothing to changelog**. Skip to step 8 and propose a
`` Run `pnpm update` `` commit. Its list includes `devDependencies`. Leave those
out of the fragment, because apps never receive them. Add an `@rsbuild/core` patch by hand.

### 7. Write the changelog fragment

- Add the lines from step 6 to a fragment in `changelog.d/`, under `### 📚 Libraries`. Use the
  branch's fragment if it has one. Keep the list alphabetized.
- For each approved **major** bump that requires app-level changes, add a `### 💥 Breaking Changes`
  note, with the required `hoist-react >=` version or Node floor when relevant.
- Do not describe upstream fixes or features unless an app developer must act on them.
- Run `pnpm changelog check`.

See `references/conventions.md` for the line formats, and the README section "Changelog fragments"
for the fragment format.

### 8. Format and present

```bash
pnpm prettier --check .
```

Fix anything it flags with `pnpm prettier --write .`. Then show the user:
- The `package.json` diff and a summary of the `pnpm-lock.yaml` churn.
- The changelog fragment (or a note that there is nothing to changelog).
- Any majors deferred or applied, with their breaking-change implications.
- A **proposed commit message** following the conventions below.

Then stop. Let the user review and commit.

## Semver spec conventions

When editing `package.json`, match the existing style of each dependency — don't homogenize them.

| Style | Example | Used for | `pnpm update` pulls |
|-------|---------|----------|---------------------|
| exact | `@rsbuild/core: 2.3.10` | Rsbuild, which sets the Rspack version | nothing |
| `~X.Y.Z` (tilde) | `@rsbuild/plugin-sass: ~2.1.0` | Rsbuild plugins, by default | patches |
| `^X.Y.Z` (caret) | `@types/react: ^19.3.4`, `lodash: ^4.18.1` | deps that must resolve to one copy with the app or hoist-react | minors + patches |

## Commit message conventions

Past commits, smallest to largest scope:
- `` Run `pnpm update` `` — in-range updates only, with nothing to changelog.
- `Minor dependency update` / `Minor dependency updates` — minor spec bumps, with a short body
  listing them and a `` - Run `pnpm update` `` line when applicable.
- `Update dependencies to latest minor/major versions` — larger batch; body groups `Minor:` and
  `Major:` deps and notes any Node-floor changes.

Keep the body terse and factual. Per repo settings, **do not** add Claude/AI co-author attribution.

## References

- `references/conventions.md` — `📚 Libraries` / `💥 Breaking Changes` formats with worked examples.
- `scripts/spec-diff.mjs` — the spec differ used in step 6. Compares `HEAD:package.json` to the
  working copy (or two explicit files) and emits CHANGELOG-ready lines.
