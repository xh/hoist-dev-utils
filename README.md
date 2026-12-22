# 🛠️ Hoist Dev Utils

Tooling for building and deploying web applications built on the Hoist React platform. This
repository is made available as the `@xh/hoist-dev-utils`
[package on npm](https://www.npmjs.com/package/@xh/hoist-dev-utils) for import and use by
applications.

## Shared development dependencies

The package.json file in this repository specifies a set of development dependencies required for
building Hoist React applications. Those applications can specify `@xh/hoist-dev-utils` as a dev
dependency and transitively bring in [Rsbuild](https://rsbuild.rs) (Rspack + SWC) and the plugins
used in app builds, including the Rsbuild dev server and Sass. SWC transpiles Hoist's TC39
(`2023-11`) decorators, so no Babel install is needed.

While Hoist Dev Utils provides most essential dev dependencies for Hoist React, apps typically also include:

* `husky` + `lint-staged` for pre-commit linting and other actions, such as running `tsc`.
* `prettier` + `eslint-config-prettier` for opinionated code formatting.
* `stylelint` + `stylelint-config-standard-scss` for SASS/SCSS linting.
* `typescript` + relevant `@types` definitions, specifically `@types/react` + `@types/react-dom`.

See the [Toolbox package.json](https://github.com/xh/toolbox/blob/develop/client-app/package.json) for examples of these
libraries in action.

## Rsbuild configuration

The `configureRsbuild.js` module exports a single `configureRsbuild()` function that returns a
complete [Rsbuild](https://rsbuild.rs) (Rspack + SWC) configuration. This includes transpiling and
bundling multiple client application entry points, styles (CSS/SASS), HTML index file generation,
and pre-compressed assets for production builds. See the docs within `configureRsbuild.js` for
supported arguments and additional details. The package ships type declarations for both config
modules. Add `// @ts-check` to the top of `rsbuild.config.mjs` to have the IDE check its options.

The generated configuration also sets the value of several XH globals within the built JS code, via
Rspack's DefinePlugin. These include `XH.appCode` and `XH.appName` (both required), `XH.appVersion`
(typically set as part of the build) and similar.

The intention is to reduce application build config files to a minimal and manageable subset of
options. An app's `rsbuild.config.mjs`:

```javascript
import configureRsbuild, {readCliEnv} from '@xh/hoist-dev-utils/configureRsbuild';

export default ({envMode}) =>
    configureRsbuild({
        appCode: 'myApp',
        appName: 'My Application',
        appVersion: '1.0-SNAPSHOT',
        favicon: './public/favicon.svg',
        devServerOpenPage: 'app/',
        prodBuild: envMode === 'prod',
        ...readCliEnv()
    });
```

Run with `rsbuild dev` / `rsbuild build --env-mode prod`. Build-time options reach
`configureRsbuild()` in three layers (Rsbuild's CLI has no `--env key=value` flag, and its own
`--env` means something else):

1. **Mode** - `--env-mode prod`, mapped in the app's config onto `prodBuild` as above.
2. **CI overrides** - `XH_*` environment variables mapped by `readCliEnv()`, e.g.
   `XH_APP_VERSION=1.2.3 XH_APP_BUILD=abc123 rsbuild build --env-mode prod`.
3. **Per-mode and per-developer defaults** - the same `XH_*` variables in dotenv files, which
   Rsbuild loads into `process.env` before evaluating the config: `.env`, `.env.local`,
   `.env.<mode>` and `.env.<mode>.local` in the app directory. A gitignored `.env.local` is where a
   developer's `XH_DEV_HOST` or `XH_DEV_LIVE_RELOAD=false` belongs, in place of one-off
   `startWith...` script variants. Only `PUBLIC_`-prefixed variables are exposed to client code;
   `XH_*` values stay build-time.

In dev, CSS edits hot-swap and React Fast Refresh hot-swaps components. Two variables change this
for a developer who prefers full reloads:

* `XH_DEV_FAST_REFRESH=false` - every JS/TS edit reloads the page. CSS edits still hot-swap.
* `XH_DEV_HMR=false` - every edit reloads the page, CSS included.

The dev server compiles each dynamic `import()` on first request, then sends an update to every
open page. Set `XH_DEV_LAZY_COMPILATION=false` to compile them all on start instead. Use it for
e2e tests and other scripted browser runs, where a rebuild mid-run can break open pages.

Set `XH_DEV_OPEN_BROWSER=false` to stop the dev server opening a browser tab on start. The bare
root `/` still redirects to `devServerOpenPage`.

Typical `package.json` scripts:

```json
"start": "pnpm install && xh-checkouts install && rsbuild dev",
"build": "rsbuild build --env-mode prod",
"buildAndAnalyze": "cross-env RSDOCTOR=true rsbuild build --env-mode prod"
```

Under pnpm, add `@rsbuild/core` to the app's `publicHoistPattern` so the `rsbuild` bin is on the
script path; yarn and npm hoist it with no configuration. Unrecognized options are reported in the
build banner. Options from v15 and earlier (`babelIncludePaths`, `babelExcludePaths`,
`babelPresetEnvOptions`, `terserOptions`, `stats`, `infrastructureLoggingLevel`, `analyzeBundles`)
are rejected with a pointer to their replacements (`extraIncludePaths`, `extraExcludePaths`,
`swcOptions`, `minifyOptions`, `logLevel`, `RSDOCTOR=true`).

Bundle analysis ships with Rsbuild, not with this package: add `@rsdoctor/rspack-plugin` to the app
and build with `RSDOCTOR=true`, and Rsbuild registers and launches
[Rsdoctor](https://rsdoctor.rs) for you.

See the [Hoist React docs](https://github.com/xh/hoist-react/blob/develop/docs/build-and-deploy-app.md)
for step-by-step details on the build process.

### Upgrading

Each major release with breaking changes has upgrade notes in
[`docs/upgrade-notes/`](docs/upgrade-notes/), linked from its Breaking Changes in the
[CHANGELOG](CHANGELOG.md).

## Local checkouts

A local checkout replaces an installed package with your copy of its source, so a change to a
library shows up in the app as you make it. This works for hoist-react, hoist-core and companion
packages such as `@xh/hoist-chat-kit` or a client library built on Hoist.

Each repo lists its checkouts in one file at its root, `xh-checkouts.local.json`. It maps a package
id to a checkout path, relative to the file:

```json
{
    "@xh/hoist": "../hoist-react-worktrees/my-feature",
    "io.xh:hoist-core": "../hoist-core",
    "@xh/hoist-chat-kit": "../hoist-chat-kit"
}
```

An id is an npm package name, or a Gradle `group:name` for a Grails library. The file is local to
one machine, so keep it out of git. Every tool that builds the app reads the same file:

| Reader | What it does with the file |
|---|---|
| `rsbuild dev` | Builds each npm package from its checkout |
| `vitest` | Runs the tests against each npm checkout, as the dev server does |
| `xh-checkouts typecheck` | Type-checks against each npm checkout |
| `settings.gradle` | Includes each Gradle checkout, with the block below |
| `xh-server status` | Reports the file, and the checkouts each server started with |

Production builds ignore the file. Set `XH_CHECKOUTS=off` to ignore it for one run.

### Edit the checkouts

Use `xh-checkouts` from `@xh/hoist-cli`. Each app has it in `client-app/node_modules/.bin`,
through dev-utils. Run it from anywhere in the repo, or pass `--dir <folder>`.

```sh
xh-checkouts set hoist-react                 # the default checkout, see below
xh-checkouts set @xh/hoist-chat-kit ../hoist-chat-kit-worktrees/my-feature
xh-checkouts remove hoist-react              # back to the installed release
xh-checkouts show                            # each checkout, its path and its branch
```

`hoist-react` and `hoist-core` stand for the ids `@xh/hoist` and `io.xh:hoist-core`. Without a path,
`set` uses a paired worktree: in a worktree `<repo>-worktrees/<name>`, the library's worktree
`<lib>-worktrees/<name>` beside it, if it exists. Otherwise it uses the sibling `<lib>` of the main
checkout. `set` checks that the path holds the package, and fails with one line if it does not.

A running dev server keeps the checkouts it started with. Restart it after a change.

The file belongs to one checkout of the app, so every person or agent that works in that checkout
shares it. A change one of them makes applies to the next start or restart by any of them. To work
against different library checkouts at the same time, give each its own worktree of the app.

### Set up an app

1. Add `xh-checkouts.local.json` and `client-app/tsconfig.local.json` to `.gitignore`.
2. Install the checkouts' dependencies in the `start` script, and add a script to type-check
   against them:

   ```json
   "start": "pnpm install && xh-checkouts install && rsbuild dev",
   "typecheck:local": "xh-checkouts typecheck"
   ```

3. Read the Gradle checkouts in `settings.gradle`:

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

   Gradle then builds the checkout in place of the published artifact with the same `group:name`.
   If `build.gradle` locks dependencies, skip the strict lock when a checkout is included, as with
   `if (!gradle.ext.has('xhCheckouts'))`.

To move an app from the old `startWithHoist` scripts and `inlineHoist` option, see the
[v17 upgrade notes](docs/upgrade-notes/v17-upgrade-notes.md).

`xh-checkouts install` runs `pnpm install` in each npm checkout, or yarn or npm where the
checkout's lockfile says so. It does nothing when the file lists no npm checkouts.

`xh-checkouts typecheck` writes `tsconfig.local.json` and runs the project's `tsc` with it. That
file extends `tsconfig.json` and maps each npm checkout in `paths`. It also carries over the base
config's `paths` and `references`, because `extends` does not inherit them. It turns off emit, and
resets `composite`, `declarationDir` and `rootDir`, so a library's config only checks types and
writes nothing into a checkout. Keep a plain `tsc` for commit hooks and CI, so a check there never
passes against code that has no release.

For a companion checkout, `tsconfig.local.json` also maps `@xh/hoist` and each of the checkout's
peers to the copy the build shares, as described below. A peer with no types of its own, such as
React, maps to its `@types` package. Without these paths, the checkout would take its types from
its own copies of Hoist and React, and tsc would report errors between the two copies.

### How the build shares packages

A checkout installs its own dependencies, which hold a second copy of Hoist and React for its tests
and type checks. Two copies of either break the app, so the build shares one copy of these with the
app:

- every `peerDependency` of a checkout
- `@xh/hoist`, from the hoist-react checkout when the file lists one
- React, react-dom and ag-Grid (`ag-grid-community`, `ag-grid-react` and `ag-grid-enterprise`), if
  the app has them
- each package in the `inlineSingletons` option, if the app has it

A shared package resolves to a checkout if it is one, else to the app's copy. A peer that the app
does not install resolves to Hoist's own copy. All other dependencies of the package resolve from
its checkout, as its lockfile lays them out. A companion package must declare Hoist, React and any
other library it shares with the app as `peerDependencies`.

Use `inlineSingletons` for a package that a checkout lists under `dependencies` or
`devDependencies` but that must still be one copy, because it holds global state. AG Grid's
license key is an example, and the build shares `ag-grid-enterprise` by default for this reason:

```js
configureRsbuild({appCode: 'myApp', inlineSingletons: ['highcharts']});
```

The build fails fast if a checkout is missing, holds another package, has no `node_modules`, or
lacks a required peer. It warns if a peer range does not match the version the app runs, or if a
shared library is under `dependencies`. The build banner shows the path and branch of each checkout
and the packages it shares.

The build aliases each shared package to its directory, which bypasses the `exports` map in that
package's `package.json`. The directory then resolves through its `main`, `module` or `browser`
field. React, react-dom, ag-Grid and Hoist resolve correctly this way. A peer that has no such
field, or maps subpaths only through `exports`, fails to resolve, and the build reports the error.

An app alias for a shared package, such as an older hand-written alias to a checkout, gives way to
the shared copy. The build and `configureVitest()` log a warning that names it.

Rsbuild compiles TypeScript from any directory, `node_modules` included. An installed companion
package that ships only TypeScript therefore needs no `extraIncludePaths` entry. Add one only for a
package that also ships plain `.js` source.

For a project's own Node scripts, `@xh/hoist-dev-utils/checkouts.js` exports `checkoutPath(id)`.
It returns the checkout's path, or null for an installed package. Keep the `.js` in the import: an
ES module needs the full file name, as the package has no `exports` map.

## Unit tests with Vitest

The `configureVitest.js` module exports `configureVitest()`, a [Vitest](https://vitest.dev) preset
for app unit tests. It compiles specs with the SWC inside Rspack and the same settings as
`configureRsbuild()`, so tests run the code the app ships. It also sets the same `XH` constants and
loads hoist-react's test setup, which starts a fake hoist-core server for each test file.

This package does not bring the test runners. Add them to the app as devDependencies:

```bash
pnpm add -D vitest jsdom msw @testing-library/react @testing-library/dom
```

Take the latest versions that fit the optional peer ranges in the `package.json` of `@xh/hoist`.
pnpm warns about any version outside those ranges. Then add scripts:

```json
"scripts": {
    "test": "vitest run",
    "test:watch": "vitest"
}
```

hoist-react's test setup unmounts rendered components after each test, so it needs React Testing
Library even if the app's specs never render. Then add a `vitest.config.mts` next to
`rsbuild.config.mjs`:

```typescript
import configureVitest from '@xh/hoist-dev-utils/configureVitest';
import {defineConfig} from 'vitest/config';

export default defineConfig(configureVitest({appCode: 'myApp'}));
```

Import the preset by package name. Vite bundles a relative import of this CommonJS file, and the
bundled copy fails. The preset's type declarations let the IDE check its options. Put specs next to the code they test, as `src/**/*.spec.ts`. The build skips
`*.spec.*` and `*.test.*` files in `src/apps/`, so a spec there does not become an app entry.
See hoist-react's `docs/unit-testing.md` for how to write specs.

To add Vitest settings, wrap the result in `mergeConfig()` from `vitest/config`. A scalar setting
from the app wins. `mergeConfig()` joins arrays, so it cannot narrow a list: pass `include` and
`setupFiles` to the preset instead.

`configureVitest()` takes the same `env` object as `configureRsbuild()`, so an app can share one
object between its two configs. Add the test-only keys in the Vitest config alone, as in
`configureVitest({...env, setupFiles: ['./src/test-support/setup.ts']})`. `configureRsbuild()`
warns about keys it does not know.

| Option | In tests |
|---|---|
| `appCode` (required), `appName`, `appVersion`, `appBuild`, `baseUrl` | Set in `XH`, with the build defaults |
| `extraIncludePaths`, `extraExcludePaths`, `resolveAliases`, `inlineSingletons`, `swcOptions` | As in the build. An alias value that starts with `.` is relative to the root. `swcOptions` drops any `env` key, which SWC rejects with `jsc.target`. |
| `extraModuleRules` | Ignored, with a warning. Rspack rules cannot run under Vite. |
| Other build options | Ignored |
| `root` | Project root. Default: the current directory. |
| `include` | Spec globs. Default: `['src/**/*.spec.{ts,tsx}']`. |
| `setupFiles` | App setup files, run after hoist-react's `test-support/setup.ts`. Default: `[]`. |
| `timeZone` | Sets `TZ` for the run. Default: `'America/New_York'`. `null` keeps the machine zone. |
| `selfHost` | For hoist-react's own config only. Aliases `@xh/hoist` to the project root. |

The preset gives hoist-react's test kit a fixed setup. `XH.isDevelopmentMode` is false, and client
app names come from `src/apps`, or `['app']` without that folder. Each test file runs isolated in
jsdom, with mocks, env stubs and global stubs restored after each test. Stylesheet imports resolve to
an empty module, and with `?inline`, `?raw` or `?url` to an empty string. `@xh/app-changelog.json`
resolves to `{}`, and a `.md` import to its text.

In CI, with the `CI` environment variable set, the preset runs at most 6 test workers. Vitest's
own default is one per CPU less one, and Hoist test workers use a lot of memory, so a CI runner with
many CPUs can run out of memory. Local runs keep Vitest's default. On a runner with the memory to
spare, raise the cap with `--maxWorkers`, the `VITEST_MAX_WORKERS` environment variable, or
`maxWorkers` set through `mergeConfig()`.

A run with `--no-isolate`, or in the `vmThreads` or `vmForks` pool, fails, because each test file
boots its own `XH`. If the installed `@xh/hoist` declares a `vitest` peer dependency, the preset also
fails on a Vitest major outside that range.

Tests run against the [local checkouts](#local-checkouts) in `xh-checkouts.local.json`, as the
dev server does. With a hoist-react checkout, the preset aliases `@xh/hoist` to it. It dedupes
React, ag-Grid, msw, React Testing Library and MobX to the app's own copies, if the app has them. A
Node resolve hook does the same for the checkouts' dependencies, which Vitest loads outside Vite.
This works under pnpm. It is untested under yarn and npm. The preset does not collect a checkout's
own specs, because `include` globs match under the project root only.

The name matches Vitest's own `configureVitest` plugin hook. The two are unrelated: this one is a
config factory, like `configureRsbuild()`.

## Dev servers with xh-server

`xh-server` runs a Hoist app's two local dev servers: Rsbuild, through the app's `start` script in
`client-app`, and Grails, through `./gradlew bootRun`. It starts each one in the background, so it
outlives the shell or agent that started it, and logs its output to a file. Each app checkout or
worktree gets its own port pair: the first free of 3000/8080, 3001/8081 and so on. A server that
starts while its other server runs joins that pair. A restart keeps the pair the stack runs on, so
open browser tabs still reach it. Rsbuild proxies to the Grails server of its
own pair.

It works for any repo or worktree with a Grails `build.gradle` at its root and a
`client-app/package.json` on `@xh/hoist`, set up for [local checkouts](#local-checkouts). It runs
on macOS and Linux. Windows may work, but nobody has tested it.

### Install

`xh-server` and `xh-checkouts` ship in `@xh/hoist-cli`, a package with no dependencies. Install it
once per machine to put both commands on your `PATH`:

```sh
npm install -g @xh/hoist-cli
```

A Node version manager such as nvm keeps global packages per Node version, so install it again
after you switch versions. Each app also has both commands in `client-app/node_modules/.bin`,
through dev-utils, at the version the app uses. Run them from anywhere in the app, or pass
`--dir <folder>`.

### Commands

```sh
xh-server status [--all] [--json]     # this app's stack, or every stack with --all
xh-server start [rsbuild|grails]      # start what is not running, and return at once
xh-server wait [rsbuild|grails]       # wait until up. Fails fast if a server exits.
xh-server restart [rsbuild|grails]
xh-server stop [rsbuild|grails]
xh-server logs rsbuild|grails [-n 80] [--grep RE] [-f]   # -f streams new lines, across restarts
```

Leave out `rsbuild` or `grails` to act on both. `xh-server --help` lists every option. The main
ones:

| Option | Effect |
|--------|--------|
| `--agent-login` | Run Grails with the app's throwaway agent login. |
| `--rsbuild-port PORT` | Run Rsbuild on this port, or fail. See [Require a port](#require-a-port). |
| `--lan` | Serve the app to other devices on your network. See [Test on a phone](#test-on-a-phone). |
| `--grails-env KEY=VAL` | Set a variable for Grails, for that run only. |
| `--rsbuild-env KEY=VAL` | Set a variable for Rsbuild, for that run only, for example `XH_DEV_LAZY_COMPILATION=false`. Not `XH_DEV_PORT` or `XH_DEV_GRAILS_PORT`, which come from the stack's port pair. |
| `--owner ID` | Tag the servers with who started them. `XH_SERVER_OWNER` sets it when the flag is not given. |

`restart` keeps each setting a server last ran with unless a flag changes it. Each has a `--no-`
form to drop it. `start` uses only the flags given.

Both servers build against the checkouts in `xh-checkouts.local.json`. To change them, run
`xh-checkouts set` or `remove`, then `xh-server restart`.

A tool that groups servers by who started them, such as an agents panel, can set
`XH_SERVER_OWNER` in each agent's shell. A start with no owner, such as one from a status bar,
keeps the stack's last owner.

Every Grails server runs with `APP_<APP>_MULTI_INSTANCE_ENABLED=false`, so two local servers of
one app never join one Hazelcast cluster.

### Require a port

Some apps work on one frontend port only, usually 3000, because of CORS rules or a registered OAuth
callback. By default `start` takes the first free pair, which may not be 3000. Pass
`--rsbuild-port` to require the port:

```sh
xh-server start --rsbuild-port 3000
```

If the port is in use, the command starts nothing, exits with code 1 and says what holds the port.
It never stops the other process.

The port can be 3000 to 3009. Grails takes the matching port of the pair, so `--rsbuild-port 3000`
needs 8080 free too. If this app already runs on another pair, move both servers with
`xh-server restart --rsbuild-port 3000`.

`restart` keeps the requirement, and checks the ports before it stops anything.
`--no-rsbuild-port` drops it.

### Test on a phone

Start Rsbuild with `--lan` to open the app on a phone on the same network:

```sh
xh-server start --lan --agent-login
xh-server wait
# up: rsbuild 3000, grails 8080
# LAN http://192.168.1.20:3000
```

`--lan` makes Rsbuild listen on every network interface, and `localhost` still works. `wait` and
`status` show one URL for each of the machine's current addresses, such as Wi-Fi and a VPN. Use the
one on the phone's network.

An OAuth login fails at these URLs unless they are registered as callbacks. `--agent-login` avoids
OAuth, if the app has one set up.

If the app limits `grails.cors.allowedOriginPatterns` to `localhost` in local development, add a
pattern for the LAN URL. Otherwise Grails can reject the phone's POST requests.

Anyone on those networks can reach the app while it runs with `--lan`. `restart` keeps `--lan`, and
`xh-server restart rsbuild --no-lan` turns it off. That covers Rsbuild only: Grails listens on every
interface with or without `--lan`. Before you join a network you do not trust, stop both servers
with `xh-server stop`.

`--lan` sets `XH_DEV_HOST`, so you cannot also set that variable with `--rsbuild-env`.

### App settings

An app can add an `xh-server.json` at its repo root, to set up `--agent-login`:

```json
{
    "agentLogin": {
        "user": "agent@xh.io",
        "password": "localDevOnly",
        "note": "in-memory H2 db, no OAuth",
        "grailsEnv": {"APP_TOOLBOX_USE_H2": "true", "APP_TOOLBOX_OAUTH_PROVIDER": "NONE"}
    }
}
```

`grailsEnv` holds the Grails settings the login needs. xh-server adds the hoist-core bootstrap
admin variables from `user` and `password`. It fails on any other key. Status output shows these
values, so the file must hold no secrets.

### State and logs

xh-server keeps a folder per stack under `~/.local/state/xh-server/stacks` (`$XDG_STATE_HOME` if
set, `%LOCALAPPDATA%` on Windows, or `XH_SERVER_STATE_DIR`). It holds each server's state and its
log. `status --all` reads every folder, so it lists the stacks of all checkouts and worktrees.

It also finds servers started some other way, such as from IntelliJ, if they listen on a port in
3000-3009 or 8080-8089. It counts a Java process as Grails and an Rsbuild or webpack process as
Rsbuild, and ignores anything else on those ports. This needs `lsof` or `ss`. `status` marks
these servers as external. You can stop them, but `restart` and `logs` do not work for them.

If an app folder is deleted while its servers run, such as a removed worktree, `status` marks the
stack as an orphan. Pass the old path to stop it: `xh-server stop --dir <path>`.

`status --json` gives each stack's `root`, `app`, `name`, `orphan` and `agentLoginAvailable`. It
also gives the checkouts file as `record`, each entry with `id`, `path`, `branch` and `problem`, and
`recordProblem` when the file cannot be read. `defaults` gives the `path` and any `problem` of what
`xh-checkouts set` would pick for `@xh/hoist` and `io.xh:hoist-core`. Each server, under `rsbuild`
and `grails`, has its `state`, `port`, `pid`, `external`, `startedAt`, `env`, `owner`, `log`,
`exitCode` and `stoppedByRequest`, plus `checkouts`: the `id`, `path` and `branch` of each checkout
it started with. Grails adds `agentLogin`. Rsbuild adds `lanUrls`, which is null without `--lan`.
Other tools read this output, so keep these fields stable.

## Favicons

To include a favicon with your app, provide the `favicon` option to `configureRsbuild()`. This can be either
a `png` or an `svg` file:

```javascript
return configureRsbuild({
    ...,
    favicon: './public/favicon.svg',
    ...
});
```

If your app is intended to be used on mobile devices, you may want to also include a wider variety of favicons.
The following files will be automatically bundled in your app's `manifest.json` if they are found in your project's
`/client-app/public` folder:

+ `favicon-192.png` (192px x 192px)
+ `favicon-512.png` (512px x 512px)
+ `apple-touch-icon.png` (180px x 180px)
+ `screenshot-wide.png` and `screenshot-narrow.png` - optional. Chrome shows them in its install
  dialog, the wide one on desktop and the narrow one on mobile.

Browsers will not install an app as a desktop or home-screen app without both `favicon-192.png`
and `favicon-512.png`, and the build warns when either is missing.

Each client app gets its own `manifest.json`, scoped to its path (such as `/app`) with a matching
`id`. Client apps other than `app` add their name to the manifest `name`, such as "Toolbox Admin".
Override any of these with `manifestConfig`.

### Generating favicons with the Toolbox Favicon Designer

Use the [Favicon Designer](https://toolbox.xh.io/favicons/) example app in Toolbox to create a
full favicon set. Pick any Font Awesome Pro glyph, choose colors, a backdrop shape and padding, and
preview the result in browser tabs and on a phone home screen. Download a zip of `favicon.svg`,
`favicon-192.png`, `favicon-512.png` and `apple-touch-icon.png`, unzip it into your app's
`client-app/public` folder, and paste the generated `configureRsbuild()` snippet into
`rsbuild.config.mjs`. The design is encoded in the page URL, and in a comment within the generated
`favicon.svg`, so you can reopen and tweak it later.

## ESLint Configuration

✨ This package includes a development dependency on the `@xh/eslint-config` package.
[That package](https://github.com/xh/eslint-config) exports an eslint configuration object with
XH's recommended coding conventions and best practices for Hoist React based development.

Applications that already have `@xh/hoist-dev-utils` as a dependency can use these rules for their
own ESLint config with an `eslint.config.js` file similar to:

```javascript
const {defineConfig, globalIgnores} = require('eslint/config'),
    xhEslintConfig = require('@xh/eslint-config'),
    prettier = require('eslint-config-prettier');

module.exports = defineConfig([
    {
        extends: [xhEslintConfig, prettier]
    },
    globalIgnores(['build/**/*', '.yarn/**/*', 'node_modules/**/*'])
]);
```

This example file:

* Requires and specifies XH's recommended presets.
* Overlays with Prettier-specific linter rules (assuming the project is using Prettier)
* Ignores build outputs, bundled `.yarn` (if included in your project) and `node_modules`.

If required, rules and other settings extended from this base configuration can be overridden at the
app level.

## Changelog fragments

Hoist libraries and apps keep a curated `CHANGELOG.md`. When every pull request edits the top of
that one file, two things go wrong. Parallel pull requests conflict over it. And a pull request
that merges after a release can put its entries under the version that just shipped, because git
merges the lines into the renamed release block without a conflict.

Changelog fragments fix both. Each pull request writes its entries in a new file in `changelog.d/`,
next to `CHANGELOG.md`. A release assembles the fragments into `CHANGELOG.md` under the real version
number and deletes them. People still write and review every entry, and still curate each release
in `CHANGELOG.md` before they commit it.

The `xh-changelog` command in this package does the work. It runs on plain Node with no other
dependencies, from anywhere inside the repo. In an app, run it from `client-app/`. It works on the
nearest `CHANGELOG.md` above the current directory.

A repo without a `package.json`, such as hoist-core, can still use it. CI runs the
`check-changelog` action, which needs no install. Locally, run
`node <hoist-dev-utils checkout>/bin/xh-changelog.js`, or `npx -p @xh/hoist-dev-utils xh-changelog`,
which downloads the whole package.

### Write a fragment

A fragment is the body of a release without its `##` heading. It uses the same `###` sections and
bullets as `CHANGELOG.md`. Bullets can wrap, and they can hold sub-bullets.

```markdown
### 🎁 New Features

* Added `Callout.dismissible`, which shows a close button. The dismissed state persists with
  `persistWith`.

### 🐞 Bug Fixes

* Fixed `GridModel` losing its sort when its store reloaded with a filter applied.
```

For a one-line entry, run `add` with a short section name, such as `fix`, `feature`, `tech` or
`lib`:

```bash
xh-changelog add fix "Fixed GridModel losing its sort when its store reloaded with a filter."
```

For a longer entry, edit the file that `add` writes, or create one in `changelog.d/` with any
name. You can leave the emoji off a heading, as in `### Bug Fixes`. The release writes the
configured title.

A pull request can add more than one fragment, and it can edit a fragment that another pull request
added.

Fragments hold entries only. Leave release-level notes out of them: an upgrade difficulty rating in
the `💥 Breaking Changes` heading, an upgrade-notes link, and `####` topic groups. Add those when you
curate the release.

### Commands

| Command | What it does |
|---|---|
| `xh-changelog add <section> <text>` | Adds one entry to this branch's fragment, creating the file or the section if needed, and wraps it at `maxLineLength`. `<section>` is a section title or part of one. Takes `--name <fragment>`. |
| `xh-changelog check` | Validates every fragment, and checks that `CHANGELOG.md` has no entries under its unreleased heading. Add `--base <ref>` to warn when the branch adds no fragment. |
| `xh-changelog check --release <version>` | For a release build. Fails unless `CHANGELOG.md` holds `<version>` and no fragments are left. |
| `xh-changelog preview` | Prints the next release as it would be assembled. Add `--base <ref>` to print only the entries this branch adds. |
| `xh-changelog release <version>` | Assembles the fragments into `CHANGELOG.md` and deletes them. Takes `--date`, `--dry-run` and `--allow-breaking`. |
| `xh-changelog notes <version>` | Prints the notes of a release in `CHANGELOG.md`, ready for a GitHub release. Takes `--link-base <url>`. |
| `xh-changelog snapshot [--version <v>]` | Writes the assembled fragments under the unreleased heading, for a snapshot build. Never commit the result. |
| `xh-changelog init` | Sets up `changelog.d/` in a repo. |

`check` fails on a version heading in a fragment, a section that is not in the config, a heading
suffix, a `####` group, an empty fragment or bullet, and entries written straight into
`CHANGELOG.md`. It also fails on a file in `changelog.d/` that is not a fragment, such as one saved
without `.md`, because a release would leave its entries out. It warns on lines longer than
`maxLineLength`.

### Set up a repo

1. Run `xh-changelog init`. It does the following, and skips any part that is already there:
    - Creates `changelog.d/config.json`, inferred from recent releases: the sections and their
      usual order, the heading format and the line length.
    - Creates `changelog.d/README.md`, a short note that points here.
    - Moves any entries under an unreleased heading in `CHANGELOG.md` to
      `changelog.d/unreleased.md`.
    - Adds a `changelog` script to `package.json`, so the team runs `pnpm changelog`.
    - Adds `.github/workflows/changelog.yml`, which runs the shared
      [`check-changelog`](.github/README.md) action on pull requests. It does this only in a repo
      that has a `.github/workflows` folder. Pass `--no-ci` to skip it.
2. Check the section list and order in `changelog.d/config.json`.
3. Keep a bare unreleased heading, such as `## 92.0.0-SNAPSHOT - unreleased`, at the top of
   `CHANGELOG.md`. It shows the version under development. Nothing is written under it.
4. Point your contributor docs, `CLAUDE.md` and pull request template at `changelog.d/`. Check the
   header comment of `CHANGELOG.md` too. An app's header often says to write each bullet as one
   line, which no longer applies.

`changelog.d/config.json` takes these keys:

| Key | Default | Description |
|---|---|---|
| `sections` | Inferred from recent releases | `###` section titles, in release order. Fragments may use only these. |
| `headingFormat` | `## {version} - {date}` | Release heading. `init` uses `## v{version} - {date}` if the latest release heading has a `v`. |
| `maxLineLength` | None | Warn on longer fragment lines, and wrap entries that `add` writes. `init` sets `100` if recent releases keep to it. |
| `compactHeadings` | Inferred | Write no blank line between a `###` heading and its first bullet. On by default in a changelog that is written that way. |
| `allowOtherSections` | `false` | Accept sections that are not in `sections`, for apps that add one-off sections. They go after the listed sections. |

### Release

Run `xh-changelog release 92.1.0`, review and edit the new block in `CHANGELOG.md`, then commit.

- Sections follow the config order. Within a section, bullets follow fragment file name order.
  Prose that opens a fragment's section goes above the bullets. Prose that follows a bullet, such
  as a code block, stays with that bullet.
- The release drops duplicate bullets. Two bumps of one library in a `Libraries` section merge
  into one bullet.
- The block goes above the newest release with a lower version, so a hotfix to an older line lands
  in version order.
- A `Breaking Changes` section blocks a release that is not a major (`N.0.0` or `N.0`), unless you
  pass `--allow-breaking`.
- Releasing the major that the unreleased heading names rolls the heading forward, for example
  from `92.0.0-SNAPSHOT` to `93.0.0-SNAPSHOT`.
- Entries still written under the unreleased heading stop the release, as they fail `check`.

Add `xh-changelog check --release <version>` to the release build, or pass `release` to the
`check-changelog` action. The build then fails if someone starts a release before running
`xh-changelog release`.

For a hotfix on a release branch, add the fragment there and run `release`. When you merge the
hotfix back, delete the matching fragment on `develop` if the same fix landed there too. Otherwise
the next release lists it twice.

### GitHub release notes

The `create-tag-and-github-release` action puts a version's `CHANGELOG.md` notes at the top of its
GitHub release, above the notes that GitHub generates. Nobody writes the notes twice.

It gets them from `xh-changelog notes <version>`, which changes two things for the release page:

- It joins each wrapped bullet into one line. GitHub shows a line break for every newline in a
  release body, so a bullet wrapped at 100 characters would show as ragged lines.
- With `--link-base <url>`, it points relative links at that URL. The action passes the URL of
  the tagged tree, so a link to `docs/upgrade-notes/...` opens the file as it was at the release.

To publish by hand:

```bash
xh-changelog notes 2.1.0 | gh release create v2.1.0 --title v2.1.0 --notes-file -
```

### Snapshot builds

A snapshot should show what it holds.

- **Apps** need no setup. The build reads the fragments and shows them in the in-app release notes
  under the unreleased heading, or under the app version if `CHANGELOG.md` has no unreleased
  heading. A build of a release version that still finds fragments logs a warning, because its
  users would see those entries as unreleased. Run `xh-changelog release` before a release build.
- **Libraries** run `xh-changelog snapshot` in the snapshot publish job, after checkout and before
  `npm publish`. It writes the fragments under the unreleased heading of the package's
  `CHANGELOG.md`.

### In-app release notes

The build turns an app's `CHANGELOG.md` into the JSON that hoist-react's `ChangelogService` shows
in-app. It reads the file with the same parser as `xh-changelog`, so a bullet keeps all of its
lines. App changelogs can wrap bullets and nest sub-bullets the way library changelogs do.

Each release's entries are markdown, grouped by `###` section. hoist-react renders them with code
spans, links and nested lists.

## Shared GitHub Actions

This repository provides a set of reusable [composite GitHub Actions](https://docs.github.com/en/actions/sharing-automations/creating-actions/creating-a-composite-action)
for CI/CD across the Hoist ecosystem. These actions standardize release validation, snapshot
versioning, and tag/release creation for all `xh` repositories - including npm-based projects
(hoist-react, hoist-dev-utils) and Gradle-based projects (hoist-core).

Available actions under `.github/actions/`:

* **`validate-release-version`** - Ensures a proposed release version is valid semver and a strict
  single increment from the latest tag. Supports hotfix releases.
* **`prepare-npm-snapshot-version`** - Resolves and writes a SNAPSHOT version to `package.json`
  with an optional uniqueness timestamp.
* **`prepare-gradle-snapshot-version`** - Resolves and writes a SNAPSHOT version to
  `gradle.properties` for Java/Grails projects.
* **`create-tag-and-github-release`** - Tags a commit, pushes the tag, and creates a GitHub Release
  with the version's notes from `CHANGELOG.md` and auto-generated notes.
* **`check-changelog`** - Validates the changelog fragments a pull request adds. See
  [Changelog fragments](#changelog-fragments).

Because this is a public repository, these actions can be referenced by any GitHub repository.
They are used by Hoist ecosystem projects and are available to any Hoist application or library.
Consuming repos reference them at `xh/hoist-dev-utils/.github/actions/<name>@master`. Changes to these actions will be
documented in `CHANGELOG.md` and reflected in semantic versioning alongside other updates to this
package. See [`.github/README.md`](.github/README.md) for full documentation, inputs/outputs, and
usage examples.

## Hoist Dev Utils Development

To develop improvements to this library, clone its repo into your workspace alongside a project
that uses Hoist-React, like [Toolbox](https://github.com/xh/toolbox). Then link this repo into the
app's `node_modules` with your package manager's link command - e.g.
[pnpm link](https://pnpm.io/cli/link) or
[yarn link](https://classic.yarnpkg.com/lang/en/docs/cli/link/), matching whichever package
manager the app itself uses.

This repo itself is managed with [pnpm](https://pnpm.io) - run `pnpm install` to install its
dependencies. The `packageManager` field in `package.json` pins the exact pnpm version. Install
any recent pnpm (see [pnpm.io/installation](https://pnpm.io/installation)), and it switches to the
pinned version automatically. Run `pnpm test` for the `node --test` specs under `test/`.

`@xh/hoist-cli` lives in `packages/hoist-cli`, a pnpm workspace package. dev-utils depends on it,
and the deploy workflows publish both at the same version. Its resolver for local checkouts,
`lib/checkouts.js`, is plain Node, which the build configs also load. `xh-server` is TypeScript
under `src/`. `pnpm build` compiles it to `dist/`, which the publish workflows do before
`npm publish`. A linked checkout needs no build: `bin/xh-server.mjs` runs the `src/` files, and
Node strips their types. Both packages need Node 22.18 or later. Keep the sources to erasable syntax, so no
enums, namespaces or parameter properties. Run `pnpm typecheck` to check the types.

------------------------------------------

☎️ info@xh.io | <https://xh.io>

Copyright © 2026 Extremely Heavy Industries Inc.
