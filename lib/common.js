/*
 * This file belongs to Hoist, an application development toolkit
 * developed by Extremely Heavy Industries (www.xh.io | info@xh.io)
 *
 * Copyright © 2026 Extremely Heavy Industries Inc.
 */
'use strict';

/**
 * Bundler-agnostic helpers behind `configureRsbuild()` and `configureVitest()`: app / library
 * version resolution, entry-point discovery, CHANGELOG parsing, manifest content, and the console
 * banner. Nothing in here touches a bundler API - anything that does belongs in a config module
 * or a plugin under `lib/`.
 */

const path = require('path'),
    fs = require('fs'),
    crypto = require('crypto'),
    {execFileSync} = require('child_process'),
    {buildAppChangelogJson} = require('./changelog/appJson'),
    {changelogWithUnreleased} = require('./changelog/fragments'),
    devUtilsPkg = require('../package');

// Minimum hoist-react version supported by this release, as 'major[.minor]' - review on each
// new major, and keep in sync with CHANGELOG and hoist-react's docs/version-compatibility.md.
// v92 removes Blueprint. This build no longer stubs Blueprint's icons, so an earlier hoist-react
// would bundle the full icon set.
const MIN_HOIST_REACT_VERSION = '92';

// Browsers targeted by transpilation and CSS processing unless the app overrides `targetBrowsers`.
const DEFAULT_TARGET_BROWSERS = [
    'last 2 Chrome versions',
    'last 2 Safari versions',
    'last 2 iOS versions',
    'last 2 Edge versions'
];

/**
 * Resolve the consuming app's own copy of a package's package.json, from the app's directory.
 * Required under isolated/symlinked node_modules layouts (e.g. pnpm), where this package cannot
 * resolve undeclared siblings. Returns `{version: 'NOT_FOUND'}` when not resolvable - e.g. when
 * running a config locally to debug via `pnpm link` / `yarn link`.
 */
function resolveAppPackage(name, basePath) {
    try {
        return require(require.resolve(`${name}/package.json`, {paths: [basePath]}));
    } catch (e) {
        return {version: 'NOT_FOUND'};
    }
}

/**
 * Fail fast on an unsupported hoist-react pairing with the actual remedy, rather than letting
 * version drift surface as cryptic downstream build errors. Skipped when hoist-react is not
 * resolvable or is a local inline checkout.
 */
function checkHoistReactVersion(hoistReactPkg, inlineHoist) {
    if (!inlineHoist && isVersionBelow(hoistReactPkg.version, MIN_HOIST_REACT_VERSION)) {
        throw (
            `hoist-dev-utils v${devUtilsPkg.version} requires hoist-react >= ` +
            `${MIN_HOIST_REACT_VERSION} - found v${hoistReactPkg.version}. Upgrade @xh/hoist, ` +
            `or remain on an earlier dev-utils release.`
        );
    }
}

// Rspack releases that break Hoist builds, each with the reason. A published version never
// changes, so blocking an exact version is permanent and safe. Both bugs come from the SWC
// minifier with keep_classnames set, and production builds crash on load.
const BLOCKED_RSPACK_VERSIONS = {
    '2.3.2':
        'Its minifier breaks classes that reference themselves in a static initializer ' +
        '(web-infra-dev/rspack#16586, xh/hoist-dev-utils#85).',
    '2.3.3':
        'Its minifier can give a local variable the same name as a kept class name, so code ' +
        'inside the class reads the wrong value. Highcharts fails to render charts ' +
        '(web-infra-dev/rspack#16695, swc-project/swc#12770).'
};

// Newest Rspack release known to minify Hoist builds correctly, named in the blocked-version error.
const SAFE_RSPACK_VERSION = '2.3.7';

/**
 * Fail the build, or the dev server, on an Rspack release known to break Hoist builds. The dev
 * server fails too, even where it would run, so the problem shows up on the first local run rather
 * than in a production build.
 */
function checkRspackVersion(rspackVersion) {
    const detail = BLOCKED_RSPACK_VERSIONS[rspackVersion];
    if (detail) {
        throw (
            `@rspack/core v${rspackVersion} is not supported by hoist-dev-utils. ${detail} ` +
            `Pin "@rspack/core": "${SAFE_RSPACK_VERSION}" with a pnpm override in the app.`
        );
    }
}

/**
 * True if `version` is below a 'major[.minor]' minimum. Any suffix (`-SNAPSHOT.<ts>`) is ignored,
 * and a version with no numeric major (e.g. 'NOT_FOUND') is never below.
 */
function isVersionBelow(version, min) {
    const [minMajor, minMinor = 0] = min.split('.').map(Number),
        [major, minor = 0] = version.split('.').map(it => parseInt(it));
    if (isNaN(major)) return false;
    return major < minMajor || (major === minMajor && minor < minMinor);
}

/**
 * Check for and resolve the standard/expected favicons within the app's /public directory,
 * returning the manifest.json `icons` entries for those found plus an apple-touch-icon flag.
 */
function resolveIcons(publicAssetsPath, favicon, copyPublicAssets) {
    const manifestIcons = [];
    if (copyPublicAssets) {
        logSep();
        logMsg('🎨  Icons:');
        if (fs.existsSync(favicon)) {
            logMsg(`  > ${path.basename(favicon)}`);
        }
        [192, 512].forEach(size => {
            if (fs.existsSync(path.resolve(publicAssetsPath, `favicon-${size}.png`))) {
                manifestIcons.push({
                    src: `/public/favicon-${size}.png`,
                    sizes: `${size}x${size}`,
                    type: 'image/png'
                });
                logMsg(`  > favicon-${size}.png`);
            }
        });
    }
    const appleTouchIconExists =
        copyPublicAssets && fs.existsSync(path.resolve(publicAssetsPath, 'apple-touch-icon.png'));
    if (appleTouchIconExists) logMsg(`  > apple-touch-icon.png`);
    if (copyPublicAssets && manifestIcons.length < 2) {
        logMsg(
            '⚠️  Missing favicon-192.png or favicon-512.png - browsers will not install the app.'
        );
    }

    return {manifestIcons, appleTouchIconExists};
}

/**
 * Resolve the optional screenshots within the app's /public directory, returning manifest.json
 * `screenshots` entries for those found. Chrome shows them in its richer install dialog - a
 * `wide` one on desktop, a `narrow` one on mobile.
 */
function resolveScreenshots(publicAssetsPath, copyPublicAssets) {
    if (!copyPublicAssets) return [];
    const ret = [];
    ['wide', 'narrow'].forEach(formFactor => {
        const file = `screenshot-${formFactor}.png`,
            dims = pngSize(path.resolve(publicAssetsPath, file));
        if (!dims) return;
        ret.push({
            src: `/public/${file}`,
            sizes: `${dims.width}x${dims.height}`,
            type: 'image/png',
            form_factor: formFactor
        });
        logMsg(`  > ${file}`);
    });
    return ret;
}

// Width and height from a PNG's IHDR header, or null if the file is missing or not a PNG.
function pngSize(file) {
    try {
        const buf = fs.readFileSync(file);
        if (buf.toString('ascii', 12, 16) !== 'IHDR') return null;
        return {width: buf.readUInt32BE(16), height: buf.readUInt32BE(20)};
    } catch (e) {
        return null;
    }
}

/**
 * Parse the app's CHANGELOG.md and write it as JSON under node_modules/.xhtmp, if requested.
 * Always writes a file - either the parsed changelog or an empty object if disabled or parsing
 * fails - so callers can unconditionally alias the synthetic `@xh/app-changelog.json` import
 * consumed by `XH.changelogService` to the returned path.
 */
function writeChangelogJson(basePath, parseChangelog, appVersion) {
    const tmpPath = path.resolve(basePath, 'node_modules', '.xhtmp'),
        clDestPath = path.resolve(tmpPath, 'changelog.json');
    if (!fs.existsSync(tmpPath)) fs.mkdirSync(tmpPath);
    let clDestUpdated = false;
    if (parseChangelog) {
        logSep();
        logMsg('📜  Changelog:');
        const clSrcPath = path.resolve(basePath, '..', 'CHANGELOG.md');
        if (!fs.existsSync(clSrcPath)) {
            logMsg('  > CHANGELOG.md not found');
        } else {
            try {
                const unreleased = readChangelogWithUnreleased(clSrcPath, appVersion),
                    clJson = buildAppChangelogJson(unreleased.text),
                    versions = clJson.versions,
                    latestVer = versions.length > 0 ? versions[0].version : null;
                fs.writeFileSync(clDestPath, JSON.stringify(clJson));
                clDestUpdated = true;
                logMsg(`  > Parsed: ${versions.length} versions`);
                if (unreleased.count) {
                    logMsg(`  > Unreleased: ${unreleased.count} fragments from changelog.d/`);
                }
                unreleased.problems.forEach(p =>
                    logMsg(`  > ${p.level.toUpperCase()} ${p.file}:${p.line} - ${p.message}`)
                );
                if (unreleased.count && appVersion && !/snapshot/i.test(appVersion)) {
                    logMsg(
                        `  > WARNING - this is a build of release ${appVersion}, but ` +
                            `changelog.d/ still holds fragments. Users will see their entries ` +
                            `as unreleased. Run \`xh-changelog release ${appVersion}\` and ` +
                            `commit the result before you build a release.`
                    );
                }
                logMsg(`  > Latest: ${latestVer || '???'}`);
            } catch (e) {
                logMsg(`  > ERROR - exception parsing CHANGELOG.md: ${e}`);
            }
        }
    }
    if (!clDestUpdated) fs.writeFileSync(clDestPath, '{}');
    return clDestPath;
}

/**
 * Read CHANGELOG.md with the unreleased fragments in changelog.d/ added as the version under
 * development. If the fragments cannot be read, such as for a malformed changelog.d/config.json,
 * log the cause and return CHANGELOG.md alone, so the app still gets its released notes.
 */
function readChangelogWithUnreleased(clSrcPath, appVersion) {
    try {
        return changelogWithUnreleased(path.dirname(clSrcPath), {version: appVersion});
    } catch (e) {
        logMsg(`  > ERROR - could not read the fragments in changelog.d/: ${e.message ?? e}`);
        logMsg('  > Using CHANGELOG.md alone.');
        return {text: fs.readFileSync(clSrcPath, 'utf8'), count: 0, problems: []};
    }
}

/**
 * TS-only support: fail fast with a clear error if the app (or any custom package it asks us to
 * transpile) still contains .jsx source. Without this check, .jsx files surface as cryptic
 * module-resolution or parse errors.
 */
function checkNoJsxFiles(roots) {
    const jsxFiles = roots
        .filter(root => fs.existsSync(root))
        .flatMap(root =>
            findJsxFiles(root).map(f => path.join(path.basename(root), path.relative(root, f)))
        );
    if (jsxFiles.length) {
        throw (
            `Found .jsx file(s) - not supported by hoist-dev-utils v15+, which builds TypeScript ` +
            `apps only, with JSX carried by .tsx files. Rename to .tsx to proceed:\n` +
            jsxFiles.map(f => `  > ${f}`).join('\n')
        );
    }
}

/**
 * Resolve app entry points - one for each script within src/apps/. Unit tests there (`*.spec.*`,
 * `*.test.*`) are skipped, so a spec can sit next to the code it tests without becoming an app.
 */
function discoverClientApps(srcPath) {
    const appDirPath = path.resolve(srcPath, 'apps');
    return fs
        .readdirSync(appDirPath)
        .filter(f => (f.endsWith('.js') || f.endsWith('.ts')) && !/\.(?:spec|test)\./.test(f))
        .map(f => ({
            name: f.replace('.js', '').replace('.ts', ''),
            path: path.resolve(appDirPath, f)
        }));
}

/**
 * A proxy `pathFilter` matching a path prefix and the paths below it. A plain string filter in
 * http-proxy-middleware matches any path that starts with it, so `/api` would also proxy an app at
 * `/apiDocs`.
 */
function pathPrefixFilter(prefix) {
    return path => path === prefix || path.startsWith(`${prefix}/`);
}

/**
 * Content for a client-app-specific manifest.json. The icon choices here work with the favicon
 * provided to the HTML plugin to match the spec here:
 * https://evilmartians.com/chronicles/how-to-favicon-in-2021-six-files-that-fit-most-needs
 *
 * Default start_url to the clientApp's root, to bring user back to the clientApp from which they
 * added the bookmark without any need for redirects, respecting possible override. Scope omits the
 * trailing slash so the bare `/clientAppName` URL that Hoist's router shows stays within the
 * installed app - Chrome otherwise shows its out-of-scope toolbar there. A fixed `id` keeps the
 * installed app's identity if start_url changes. Client apps other than `app` add their name to
 * `name`, so an installed admin app reads "MyApp Admin".
 */
function manifestContent(
    clientAppName,
    {appName, appVersion, preloadBackgroundColor, icons, screenshots = []},
    overrides
) {
    const appLabel = clientAppName[0].toUpperCase() + clientAppName.slice(1);
    return {
        id: `/${clientAppName}/`,
        name: clientAppName === 'app' ? appName : `${appName} ${appLabel}`,
        short_name: appName,
        description: `${appName} - ${appVersion}`,
        display: 'standalone',
        orientation: 'any',
        background_color: preloadBackgroundColor, // ignored by Safari, but also used within index.html
        theme_color: '#212121', // off-black from default `--xh-black` CSS var
        icons,
        ...(screenshots.length ? {screenshots} : {}),
        start_url: `/${clientAppName}/`,
        scope: `/${clientAppName}`,
        ...overrides
    };
}

/**
 * Short content hash of a file, or null if it does not exist. Used to cache-bust static assets
 * copied into the build unbundled (e.g. hoist-react's preflight.js) from index.html.
 */
function fileHash(p) {
    try {
        return crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex').slice(0, 8);
    } catch (e) {
        return null;
    }
}

//------------------------------------------------------------------------------------
// Misc utils
//------------------------------------------------------------------------------------
// Recursively find .jsx files under a directory, skipping symlinks (which can cycle, or lead
// into package-manager stores) and nested node_modules (not the scanned package's own source).
function findJsxFiles(dir) {
    return fs.readdirSync(dir, {withFileTypes: true}).flatMap(e => {
        if (e.isSymbolicLink() || e.name === 'node_modules') return [];
        const p = path.join(dir, e.name);
        if (e.isDirectory()) return findJsxFiles(p);
        return e.isFile() && e.name.endsWith('.jsx') ? [p] : [];
    });
}

// Resolve any symlinks to a real path, falling back to the given path if it does not (yet)
// exist. No-op for flat/hoisted node_modules layouts. Required so that paths used within
// loader include/exclude rules match the real module paths produced by the bundler's default
// resolve.symlinks behavior under symlinking package managers (e.g. pnpm).
function safeRealpath(p) {
    try {
        return fs.realpathSync(p);
    } catch (e) {
        return p;
    }
}

// Normalize a boolean-ish env param. Params supplied as environment variables (`XH_FOO=false`, via
// `readCliEnv()`) arrive as the *string* 'false', which a bare truthiness check would read as
// enabled. Any other value - notably a config object - is passed through untouched.
function parseFlag(val, dflt) {
    if (val === undefined) return dflt;
    if (val === 'true') return true;
    if (val === 'false') return false;
    return val;
}

/**
 * Every `env` option `configureRsbuild()` understands. Keep in step with its JSDoc and with
 * `configureRsbuild.d.ts` - test/declarations.test.js checks the declared keys. Options it
 * rejects outright (`rejectUnsupported()` there) are deliberately absent.
 */
const KNOWN_OPTIONS = [
    // App identity + build mode
    'appCode',
    'appName',
    'appVersion',
    'appBuild',
    'prodBuild',
    'reactProdMode',
    'sourceMaps',
    'targetBrowsers',
    'minify',
    'buildCache',
    'logLevel',
    // Transpiler / minifier options
    'extraIncludePaths',
    'extraExcludePaths',
    'swcOptions',
    'minifyOptions',
    'resolveAliases',
    'inlineSingletons',
    'extraModuleRules',
    // Output
    'contextRoot',
    'baseUrl',
    'copyPublicAssets',
    'parseChangelog',
    'precompressAssets',
    'favicon',
    'manifestConfig',
    'preloadBackgroundColor',
    'preloadSpinnerColor',
    // Dev server
    'devClientOverlay',
    'devHost',
    'devGrailsPort',
    'devWebpackPort',
    'devServerOpenPage',
    'devOpenBrowser',
    'devHttps',
    'devLiveReload',
    'devFastRefresh',
    'devHmr',
    'devLazyCompilation',
    'devServerOptions'
];

// Options read by configureVitest() alone. Keep in step with its JSDoc and with
// `configureVitest.d.ts`, as for KNOWN_OPTIONS.
const TEST_OPTIONS = ['root', 'include', 'setupFiles', 'timeZone', 'selfHost'];

/**
 * Warn about `env` keys the config does not recognize. A misspelled or long-removed option is otherwise
 * ignored without a trace - one app carried a dead option for months this way. A warning rather than
 * an error: the build is not wrong, the developer just has not been told.
 */
function warnUnknownOptions(env) {
    const unknown = Object.keys(env).filter(key => !KNOWN_OPTIONS.includes(key));
    if (!unknown.length) return;
    logMsg(
        '⚠️  Unrecognized options - ignored (check for typos or options removed in a prior release):'
    );
    unknown.forEach(key => logMsg(`  > ${key}`));
    logSep();
}

function logSep() {
    console.log(':------------------------------------');
}

/**
 * The branch checked out at `dir`, a short commit hash if HEAD is detached, or null if `dir` is not
 * a git checkout or git is not available. Used to show which code an inline build runs against.
 */
function gitBranch(dir) {
    const git = args =>
        execFileSync('git', ['-C', dir, ...args], {
            encoding: 'utf8',
            stdio: 'pipe',
            timeout: 5000
        }).trim();
    try {
        return git(['branch', '--show-current']) || git(['rev-parse', '--short', 'HEAD']);
    } catch (e) {
        return null;
    }
}

function logMsg(msg) {
    console.log(`: ${msg}`);
}

module.exports = {
    MIN_HOIST_REACT_VERSION,
    KNOWN_OPTIONS,
    TEST_OPTIONS,
    DEFAULT_TARGET_BROWSERS,
    devUtilsPkg,
    resolveAppPackage,
    isVersionBelow,
    checkHoistReactVersion,
    checkRspackVersion,
    resolveIcons,
    resolveScreenshots,
    writeChangelogJson,
    checkNoJsxFiles,
    discoverClientApps,
    pathPrefixFilter,
    manifestContent,
    fileHash,
    safeRealpath,
    gitBranch,
    parseFlag,
    warnUnknownOptions,
    logSep,
    logMsg
};
