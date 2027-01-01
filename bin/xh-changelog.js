#!/usr/bin/env node
'use strict';

process.exitCode = require('../lib/changelog/cli').run(process.argv.slice(2));
