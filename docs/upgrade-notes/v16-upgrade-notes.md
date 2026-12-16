# Hoist Dev Utils v16 Upgrade Notes

> **From:** v15.x → v16.6.0 | **Released:** 2026-09-29 | **Difficulty:** 🟠 MEDIUM

## Overview

Dev-utils v16 is Rsbuild only: `configureWebpack()` is gone. `configureRsbuild()` builds the same
output from the same options, and SWC compiles hoist-react 88's TC39 decorators with no Babel.
v16 requires hoist-react 88 or later, so upgrade both together.

The v17 upgrade notes later replace the `--env-mode inlineHoist` setup below with local checkouts.

## Upgrade Steps

1. Take `@xh/hoist-dev-utils` 16 **and `@xh/hoist` 88 together, in one commit** - v16 emits TC39
   (`2023-11`) decorators and v88 is the first hoist-react written against them. See hoist-react's
   v88 upgrade notes for the app-side codemods (`accessor` keywords, `makeObservable(this)`
   removal, `@persist` ordering). Under pnpm, replace the `webpack`, `webpack-cli` and
   `webpack-dev-server` entries in `publicHoistPattern` with `@rsbuild/core`.
2. Replace `webpack.config.js` with an `rsbuild.config.mjs`, as the README section "Rsbuild
   configuration" shows. Options carry over 1:1, except: `babelPresetEnvOptions` becomes
   `swcOptions`, `terserOptions` becomes `minifyOptions`, `stats` / `infrastructureLoggingLevel`
   become `logLevel`, `babelIncludePaths` / `babelExcludePaths` become `extraIncludePaths` /
   `extraExcludePaths` (v16 and v17.0 accept the old names with a deprecation warning, v17.1
   rejects them), and `devServerOptions.proxy` entries use http-proxy-middleware v3 names
   (`pathFilter`, not `context`). `analyzeBundles` has no replacement option and is rejected - drop
   it and use Rsdoctor, as that README section describes. The renamed options are rejected too, each
   with a pointer to its replacement, so nothing carries over silently.
3. Update scripts: `webpack-dev-server` becomes `rsbuild dev`, `webpack --env prodBuild` becomes
   `rsbuild build --env-mode prod`, `--env inlineHoist` becomes `--env-mode inlineHoist`, and
   `--no-live-reload` becomes `XH_DEV_LIVE_RELOAD=false` (a gitignored `.env.local` is the place
   for it). Drop the `NODE_OPTIONS=--max_old_space_size=3072` bump - it is no longer needed.
4. Update CI: `pnpm build --env appVersion="$VERSION" --env appBuild="$TAG"` becomes
   `XH_APP_VERSION="$VERSION" XH_APP_BUILD="$TAG" pnpm build`.
5. Build and compare. Output lands in `build/` with the same layout (JS and CSS at the root, media
   under `static/media`, per-app `index.html` and `public/<app>/manifest.json`), plus `.br` / `.gz`
   twins of compressible assets. Chunk boundaries differ from webpack's, so per-file names and sizes
   will not line up.

## Reference

- hoist-react's v88 upgrade notes, for the app-side decorator codemods
- [Toolbox on GitHub](https://github.com/xh/toolbox) - canonical example of a Hoist app
