#!/usr/bin/env bash
# Copyright (c) 2026 The Brave Authors. All rights reserved.
# Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
#
# Milestone 19.2 Adversarial Challenger Runner for DiaAiEngine, Memory Vault & Classifier

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${REPO_ROOT}"

echo "======================================================================"
echo " ==> Executing Milestone 19.2 DiaAiEngine Adversarial Stress Tests"
echo "======================================================================"

node "${REPO_ROOT}/tests/adversarial_m19_2_dia_engine_challenger.js"
