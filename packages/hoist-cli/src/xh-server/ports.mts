/*
 * This file belongs to Hoist, an application development toolkit
 * developed by Extremely Heavy Industries (www.xh.io | info@xh.io)
 *
 * Copyright © 2026 Extremely Heavy Industries Inc.
 */
import type {Role} from './util.mts';

/** Each stack gets a slot n: Rsbuild on 3000+n and Grails on 8080+n. */
export const RSBUILD_BASE = 3000;
export const GRAILS_BASE = 8080;
export const SLOTS = 10;

export function portFor(role: Role, slot: number): number {
    return (role === 'grails' ? GRAILS_BASE : RSBUILD_BASE) + slot;
}

export function slotOf(port: number): number | null {
    for (const base of [RSBUILD_BASE, GRAILS_BASE]) {
        if (port >= base && port < base + SLOTS) return port - base;
    }
    return null;
}

export function inRange(port: number): boolean {
    return slotOf(port) !== null;
}

export function roleOfPort(port: number): Role {
    return port >= GRAILS_BASE ? 'grails' : 'rsbuild';
}

/**
 * The slot for a stack's next start, or null if none is free.
 *
 * current: the slot a server of this stack runs on now - the other must join it.
 * previous: the slot to keep if still free, so a restart leaves the stack's ports in place.
 * busy: ports in use or claimed by other stacks.
 */
export function pickSlot(opts: {
    current?: number | null;
    previous?: number | null;
    busy: Set<number>;
}): number | null {
    const {current, previous, busy} = opts;
    if (current != null) return current;
    const free = (n: number) => !busy.has(RSBUILD_BASE + n) && !busy.has(GRAILS_BASE + n);
    if (previous != null && previous >= 0 && previous < SLOTS && free(previous)) return previous;
    for (let n = 0; n < SLOTS; n++) {
        if (free(n)) return n;
    }
    return null;
}
