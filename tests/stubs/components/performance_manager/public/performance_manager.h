// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_COMPONENTS_PERFORMANCE_MANAGER_PUBLIC_PERFORMANCE_MANAGER_H_
#define TESTS_STUBS_COMPONENTS_PERFORMANCE_MANAGER_PUBLIC_PERFORMANCE_MANAGER_H_

#include "components/performance_manager/public/graph/graph.h"

namespace performance_manager {

class PerformanceManager {
 public:
  static Graph* GetGraph() { return current_graph_; }
  static void SetGraphForTesting(Graph* graph) { current_graph_ = graph; }

 private:
  inline static Graph* current_graph_ = nullptr;
};

}  // namespace performance_manager

#endif  // TESTS_STUBS_COMPONENTS_PERFORMANCE_MANAGER_PUBLIC_PERFORMANCE_MANAGER_H_
