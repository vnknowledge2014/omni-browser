#!/usr/bin/env bash
# Copyright (c) 2026 The Brave Authors. All rights reserved.
# Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.
#
# Milestone 18.2 Adversarial Challenger Runner for Arc Max 6 Features AI Migration

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${REPO_ROOT}"

echo "======================================================================"
echo " ==> Executing Milestone 18.2 Arc Max 6 Features Adversarial Stress Tests"
echo "======================================================================"

node "${REPO_ROOT}/tests/adversarial_m18_2_arc_max_features_stress.js"
