#!/usr/bin/env bash
# Copyright (c) 2026 The Brave Authors. All rights reserved.
# Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
#
# Milestone 19.3 Challenger 2 Adversarial Runner for Closed Shadow DOM Inline Writing Assistant

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${REPO_ROOT}"

echo "======================================================================"
echo " ==> Executing Milestone 19.3 Challenger 2 Inline Writing Stress Tests"
echo "======================================================================"

node "${REPO_ROOT}/tests/adversarial_m19_3_inline_assistant_stress.js"
