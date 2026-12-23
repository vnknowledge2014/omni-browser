#!/usr/bin/env bash
# Copyright (c) 2026 The Brave Authors. All rights reserved.
# Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
#
# Milestone 19.3 Adversarial Challenger Runner for Preload Bridges, IPC Handlers & Inline Writing

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${REPO_ROOT}"

echo "======================================================================"
echo " ==> Executing Milestone 19.3 Preload Bridges & IPC Handlers Stress Tests"
echo "======================================================================"

node "${REPO_ROOT}/tests/adversarial_m19_3_preload_and_ipc_challenger.js"
node "${REPO_ROOT}/tests/adversarial_m19_3_ipc_and_preload_stress.js"

