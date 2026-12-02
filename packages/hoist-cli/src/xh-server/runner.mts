/*
 * This file belongs to Hoist, an application development toolkit
 * developed by Extremely Heavy Industries (www.xh.io | info@xh.io)
 *
 * Copyright © 2026 Extremely Heavy Industries Inc.
 */

// Runs one dev server for xh-server: the steps in a spec file in order, then records the exit
// code. xh-server starts it detached, so it leads the process group of all the server's
// processes, with stdout and stderr in the server's log.
import {spawn, type ChildProcess} from 'node:child_process';
import fs from 'node:fs';
import {constants} from 'node:os';
import type {RunSpec, Step} from './procs.mts';

const spec: RunSpec = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const IS_WIN = process.platform === 'win32';
let child: ChildProcess | null = null;
let stopping = false;

for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
    process.on(sig, () => {
        // A stop from xh-server signals the whole group. Pass it on anyway, for a signal sent to
        // this process alone.
        stopping = true;
        child?.kill(sig);
    });
}

function runStep(step: Step): Promise<number> {
    return new Promise(resolve => {
        console.log(`[xh-server] ${step.cwd}$ ${[step.cmd, ...step.args].join(' ')}`);
        // Windows runs pnpm, gradlew.bat and the like through cmd.exe.
        child = spawn(step.cmd, step.args, {cwd: step.cwd, stdio: 'inherit', shell: IS_WIN});
        child.once('error', e => {
            console.log(`[xh-server] could not run ${step.cmd}: ${e.message}`);
            resolve(127);
        });
        child.once('exit', (code, signal) => {
            const signo = signal ? (constants.signals[signal] ?? 0) : 0;
            resolve(code ?? 128 + signo);
        });
    });
}

let code = 0;
for (const step of spec.steps) {
    if (stopping) break;
    code = await runStep(step);
    if (code !== 0) break;
}
console.log(`[xh-server] exited ${code}`);
fs.writeFileSync(spec.exitFile, JSON.stringify({code, at: new Date().toISOString()}) + '\n');
process.exit(code);
