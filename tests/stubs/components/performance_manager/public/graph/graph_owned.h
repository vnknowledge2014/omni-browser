// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_COMPONENTS_PERFORMANCE_MANAGER_PUBLIC_GRAPH_GRAPH_OWNED_H_
#define TESTS_STUBS_COMPONENTS_PERFORMANCE_MANAGER_PUBLIC_GRAPH_GRAPH_OWNED_H_

namespace performance_manager {

class Graph;

class GraphOwned {
 public:
  virtual ~GraphOwned() = default;
  virtual void OnPassedToGraph(Graph* graph) { (void)graph; }
  virtual void OnTakenFromGraph(Graph* graph) { (void)graph; }
};

}  // namespace performance_manager

#endif  // TESTS_STUBS_COMPONENTS_PERFORMANCE_MANAGER_PUBLIC_GRAPH_GRAPH_OWNED_H_
