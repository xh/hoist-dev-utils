/*
 * This file belongs to Hoist, an application development toolkit
 * developed by Extremely Heavy Industries (www.xh.io | info@xh.io)
 *
 * Copyright © 2026 Extremely Heavy Industries Inc.
 */
import os from 'node:os';
import {fail, type Env} from './util.mts';

/**
 * What --lan sets XH_DEV_HOST to: every interface. localhost keeps working, and a new network
 * needs no restart, because no address is fixed at start.
 */
export const LAN_HOST = '0.0.0.0';

/** Fail if --lan and --rsbuild-env both choose the host that Rsbuild listens on. */
export function checkLan(lan: boolean | null, rsbuildEnv: Env | null) {
    if (lan && rsbuildEnv && 'XH_DEV_HOST' in rsbuildEnv) {
        fail(
            `--lan and XH_DEV_HOST=${rsbuildEnv.XH_DEV_HOST} both set Rsbuild's host. ` +
                'Pass --no-lan, or drop the variable with --no-rsbuild-env or a new --rsbuild-env.'
        );
    }
}

/** The URLs that reach a port from another device, for this machine's addresses right now. */
export function lanUrls(port: number, interfaces = os.networkInterfaces()): string[] {
    return (
        Object.values(interfaces)
            .flatMap(list => list ?? [])
            // 169.254.x.x is self-assigned, on an interface with no network.
            .filter(a => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.'))
            .map(a => `http://${a.address}:${port}`)
    );
}
