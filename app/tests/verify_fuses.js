#!/usr/bin/env node
// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

'use strict';

const path = require('node:path');
const repoRoot = path.resolve(__dirname, '../..');
require(path.join(repoRoot, 'tests', 'verify_fuses_and_install.js'));
