// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_COMPONENTS_PERFORMANCE_MANAGER_PUBLIC_GRAPH_PROCESS_NODE_H_
#define TESTS_STUBS_COMPONENTS_PERFORMANCE_MANAGER_PUBLIC_GRAPH_PROCESS_NODE_H_

#include <cstdint>

namespace performance_manager {

class ProcessNode {
 public:
  virtual ~ProcessNode() = default;

  virtual int64_t GetResidentSetKb() const = 0;
  virtual double GetCpuUsage() const = 0;
};

}  // namespace performance_manager

#endif  // TESTS_STUBS_COMPONENTS_PERFORMANCE_MANAGER_PUBLIC_GRAPH_PROCESS_NODE_H_
