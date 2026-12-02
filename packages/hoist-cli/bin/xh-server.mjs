#!/usr/bin/env node
/*
 * This file belongs to Hoist, an application development toolkit
 * developed by Extremely Heavy Industries (www.xh.io | info@xh.io)
 *
 * Copyright © 2026 Extremely Heavy Industries Inc.
 */

// xh-server is written in TypeScript under src/. The published package holds the compiled
// dist/ only. A local checkout (linked into an app) runs src/ directly: Node strips the types
// of files outside node_modules, so there is nothing to rebuild.
import {existsSync} from 'node:fs';

const src = new URL('../src/xh-server/cli.mts', import.meta.url);
const dist = new URL('../dist/xh-server/cli.mjs', import.meta.url);
const runSrc = existsSync(src) && (process.features.typescript || !existsSync(dist));
const entry = runSrc ? src : dist;
const {main} = await import(entry.href);
process.exitCode = await main(process.argv.slice(2));
