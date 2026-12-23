// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_BOOSTS_ARC_BOOST_ITEM_H_
#define BRAVE_COMPONENTS_ARC_BOOSTS_ARC_BOOST_ITEM_H_

#include <optional>
#include <string>

#include "base/time/time.h"
#include "brave/components/arc/arc_export.h"
#include "brave/components/arc/storage/arc_database_types.h"

namespace brave {

class ARC_EXPORT ArcBoostItem {
 public:
  ArcBoostItem();
  explicit ArcBoostItem(const BoostRecord& record);
  ~ArcBoostItem();

  ArcBoostItem(const ArcBoostItem&) = delete;
  ArcBoostItem& operator=(const ArcBoostItem&) = delete;

  const std::string& id() const { return record_.id; }
  const std::optional<std::string>& space_id() const { return record_.space_id; }
  const std::string& domain_pattern() const { return record_.domain_pattern; }
  const std::string& css_content() const { return record_.css_content; }
  const std::string& js_content() const { return record_.js_content; }
  bool is_active() const { return record_.is_active; }
  base::Time created_at() const { return record_.created_at; }
  base::Time updated_at() const { return record_.updated_at; }

  void set_id(const std::string& id) { record_.id = id; }
  void set_space_id(const std::optional<std::string>& space_id) {
    record_.space_id = space_id;
  }
  void set_domain_pattern(const std::string& pattern) {
    record_.domain_pattern = pattern;
  }
  void set_css_content(const std::string& css) { record_.css_content = css; }
  void set_js_content(const std::string& js) { record_.js_content = js; }
  void set_active(bool active) { record_.is_active = active; }
  void set_created_at(base::Time t) { record_.created_at = t; }
  void set_updated_at(base::Time t) { record_.updated_at = t; }

  // Evaluates whether this boost applies to the given host and active space
  bool MatchesHost(const std::string& host) const;
  bool MatchesSpace(const std::optional<std::string>& current_space_id) const;
  bool AppliesTo(const std::string& host,
                 const std::optional<std::string>& current_space_id) const;

  // Wraps non-empty JS in a strict-mode IIFE with exception isolation suitable
  // for Chromium ExecuteJavaScriptInIsolatedWorld execution.
  std::string BuildIsolatedUserScript() const;

  const BoostRecord& ToRecord() const { return record_; }

 private:
  BoostRecord record_;
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_BOOSTS_ARC_BOOST_ITEM_H_
