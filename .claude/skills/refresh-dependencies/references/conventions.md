# CHANGELOG conventions for dependency refreshes

Reference for the `refresh-dependencies` skill. These are the exact formats used across the repo's
dependency-update history. Read this when writing the changelog fragment.

## Where the entry goes

In a fragment, `changelog.d/<branch>.md`, never in `CHANGELOG.md`. A fragment has no version
heading. See the README section "Changelog fragments".

## The `📚 Libraries` section

Heading is exactly:

```markdown
### 📚 Libraries
```

### Version-change lines

List direct `dependencies` whose `package.json` spec crossed a MAJOR or MINOR boundary, because the
CHANGELOG documents what this release newly allows or requires for apps. Skip patch-floor changes
and `devDependencies`. Render each spec to `major.minor`: strip the range operator and the patch, so
`~2.1.0 → 2.1`. Alphabetize. `@rsbuild/core` is an exact pin, so list its patches in full:
`2.3.6 → 2.3.10`.

```markdown
* @rsbuild/core `2.2 → 2.3`
* @rsbuild/plugin-react `2.1 → 3.0`
* @xh/eslint-config `8.0 → 8.1`
* sass-embedded `1.104 → 1.105`
* type-fest `5.10 → 6.0`
```

The `spec-diff.mjs` helper emits the minor and major lines ready to paste.

### Added / removed deps

```markdown
* type-fest `added @ 4.0`
* remove-markdown `removed`
```

### Spec-widening with a reason

When a change is worth a word of explanation — e.g. loosening a pin to allow future security
patches — keep a short parenthetical, as in v12.0.1:

```markdown
* lodash `4.17 → 4.x (allows update to 4.18 w/security fixes and future)`
```

### Prose context before the list

When a swap needs framing, prose can precede the bullet list (e.g. the v12.1.1 entry explaining why
`html-webpack-tags-plugin` was removed sat in the `⚙️ Technical` section, with the `📚 Libraries`
list below it). Don't force prose where a plain list says enough.

## `💥 Breaking Changes` for majors

A major bump that requires consuming apps to change anything also gets a `### 💥 Breaking Changes`
note in the same fragment — placed **above** `📚 Libraries`. Include the required framework
floors.

```markdown
### 💥 Breaking Changes

* Requires `hoist-react >= 83.0.2`.
* Upgrade from `@xh/eslint-config` v6.0 to v7.0 requires changes to apps' `eslint` configurations:
  rename `.eslintrc` to `eslint.config.js` ...
```

A Node-floor change introduced by a major (e.g. `copy-webpack-plugin 14` / `webpack-cli 7` needing
Node 20.9+) belongs here too if apps must act on it. If the major is purely internal to the build
with no app-facing impact, the `📚 Libraries` line alone is enough.

## Section ordering

When a fragment has more than one section, the order is:

1. `### 💥 Breaking Changes`
2. `### 🎁 New Features`
3. `### ⚙️ Technical`
4. `### 🐞 Bug Fixes`
5. `### 📚 Libraries`

A pure dependency refresh usually only touches `📚 Libraries` (and `💥 Breaking Changes` if a major
lands).
