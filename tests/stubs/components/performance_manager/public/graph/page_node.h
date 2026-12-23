// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_COMPONENTS_PERFORMANCE_MANAGER_PUBLIC_GRAPH_PAGE_NODE_H_
#define TESTS_STUBS_COMPONENTS_PERFORMANCE_MANAGER_PUBLIC_GRAPH_PAGE_NODE_H_

#include "base/memory/raw_ptr.h"
#include "base/time/time.h"

namespace content {
class WebContents;
}

namespace performance_manager {

enum class PageLifecycleState {
  kActive,
  kHidden,
  kFrozen,
  kDiscarded
};

class PageNode {
 public:
  virtual ~PageNode() = default;

  virtual content::WebContents* GetWebContents() const = 0;
  virtual bool IsVisible() const = 0;
  virtual bool IsAudible() const = 0;
  virtual bool IsLoading() const = 0;
  virtual PageLifecycleState GetLifecycleState() const = 0;
  virtual bool has_active_websockets() const = 0;
  virtual bool has_active_webrtc() const = 0;
  virtual bool had_form_interaction() const = 0;
  virtual base::TimeDelta GetTimeSinceLastVisibilityChange() const = 0;
};

class PageNodeObserver {
 public:
  virtual ~PageNodeObserver() = default;
  virtual void OnPageNodeAdded(const PageNode* page_node) { (void)page_node; }
  virtual void OnBeforePageNodeRemoved(const PageNode* page_node) { (void)page_node; }
  virtual void OnIsVisibleChanged(const PageNode* page_node) { (void)page_node; }
  virtual void OnIsAudibleChanged(const PageNode* page_node) { (void)page_node; }
  virtual void OnLoadingStateChanged(const PageNode* page_node) { (void)page_node; }
  virtual void OnPageLifecycleStateChanged(const PageNode* page_node) { (void)page_node; }
};

}  // namespace performance_manager

#endif  // TESTS_STUBS_COMPONENTS_PERFORMANCE_MANAGER_PUBLIC_GRAPH_PAGE_NODE_H_
