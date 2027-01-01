#!/usr/bin/env node
'use strict';

process.exitCode = require('../lib/checkoutsCli').run(process.argv.slice(2));
