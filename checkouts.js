/*
 * This file belongs to Hoist, an application development toolkit
 * developed by Extremely Heavy Industries (www.xh.io | info@xh.io)
 *
 * Copyright © 2026 Extremely Heavy Industries Inc.
 */
'use strict';

/**
 * The local checkouts a repo builds against, for a project's own Node scripts. See the README
 * section "Local checkouts", and lib/checkouts.js for how they are resolved.
 *
 *      import {checkoutPath} from '@xh/hoist-dev-utils/checkouts';
 *      const hoist = checkoutPath('@xh/hoist'); // null when Hoist comes from its release
 */
const {RECORD_FILE, HOIST, HOIST_CORE, resolveCheckouts, checkoutPath} = require('./lib/checkouts');

module.exports = {RECORD_FILE, HOIST, HOIST_CORE, resolveCheckouts, checkoutPath};
