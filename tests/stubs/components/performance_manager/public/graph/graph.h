// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_COMPONENTS_PERFORMANCE_MANAGER_PUBLIC_GRAPH_GRAPH_H_
#define TESTS_STUBS_COMPONENTS_PERFORMANCE_MANAGER_PUBLIC_GRAPH_GRAPH_H_

#include <memory>
#include <vector>
#include "components/performance_manager/public/graph/graph_owned.h"
#include "components/performance_manager/public/graph/page_node.h"

namespace performance_manager {

class Graph {
 public:
  virtual ~Graph() = default;

  virtual void PassToGraph(std::unique_ptr<GraphOwned> graph_owned) {
    (void)graph_owned;
  }
  virtual std::unique_ptr<GraphOwned> TakeFromGraph(GraphOwned* graph_owned) {
    (void)graph_owned;
    return nullptr;
  }

  virtual void AddPageNodeObserver(PageNodeObserver* observer) {
    (void)observer;
  }
  virtual void RemovePageNodeObserver(PageNodeObserver* observer) {
    (void)observer;
  }

  virtual std::vector<const PageNode*> GetAllPageNodes() const {
    return {};
  }
};

}  // namespace performance_manager

#endif  // TESTS_STUBS_COMPONENTS_PERFORMANCE_MANAGER_PUBLIC_GRAPH_GRAPH_H_
