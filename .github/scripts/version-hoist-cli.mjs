/*
 * This file belongs to Hoist, an application development toolkit
 * developed by Extremely Heavy Industries (www.xh.io | info@xh.io)
 *
 * Copyright © 2026 Extremely Heavy Industries Inc.
 */

// Give @xh/hoist-cli the version in the root package.json, and pin dev-utils' dependency on it to
// that version. The deploy workflows run this after they set the version, before they publish.
// npm publish does not rewrite pnpm's workspace: ranges, so the dependency must be exact here.
import fs from 'node:fs';

const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 4) + '\n');

const root = read('package.json'),
    cliFile = 'packages/hoist-cli/package.json',
    cli = read(cliFile);
cli.version = root.version;
root.dependencies['@xh/hoist-cli'] = root.version;
write(cliFile, cli);
write('package.json', root);
console.log(`@xh/hoist-cli ${root.version}`);
