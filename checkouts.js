/*
 * This file belongs to Hoist, an application development toolkit
 * developed by Extremely Heavy Industries (www.xh.io | info@xh.io)
 *
 * Copyright © 2026 Extremely Heavy Industries Inc.
 */
'use strict';

/**
 * The local checkouts a repo builds against, for a project's own Node scripts. See the README
 * section "Local checkouts". The code lives in @xh/hoist-cli.
 *
 *      import {checkoutPath} from '@xh/hoist-dev-utils/checkouts.js';
 *      const hoist = checkoutPath('@xh/hoist'); // null when Hoist comes from its release
 */
module.exports = require('@xh/hoist-cli/lib/checkouts');
