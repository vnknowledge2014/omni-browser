// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/boosts/arc_boost_item.h"

#include <algorithm>
#include <cctype>

namespace brave {

namespace {

std::string ToLowerAscii(const std::string& in) {
  std::string out = in;
  std::transform(out.begin(), out.end(), out.begin(), [](unsigned char c) {
    return static_cast<char>(std::tolower(c));
  });
  return out;
}

bool StartsWith(const std::string& str, const std::string& prefix) {
  return str.size() >= prefix.size() &&
         str.compare(0, prefix.size(), prefix) == 0;
}

bool EndsWith(const std::string& str, const std::string& suffix) {
  return str.size() >= suffix.size() &&
         str.compare(str.size() - suffix.size(), suffix.size(), suffix) == 0;
}

}  // namespace

ArcBoostItem::ArcBoostItem() = default;

ArcBoostItem::ArcBoostItem(const BoostRecord& record) : record_(record) {}

ArcBoostItem::~ArcBoostItem() = default;

bool ArcBoostItem::MatchesHost(const std::string& host) const {
  if (record_.domain_pattern == "*") {
    return true;
  }
  std::string lower_pattern = ToLowerAscii(record_.domain_pattern);
  std::string lower_host = ToLowerAscii(host);

  if (lower_pattern == lower_host) {
    return true;
  }

  // Handle *.domain.com wildcard
  if (StartsWith(lower_pattern, "*.")) {
    std::string root_domain = lower_pattern.substr(2);  // strip "*."
    if (lower_host == root_domain) {
      return true;
    }
    if (EndsWith(lower_host, "." + root_domain)) {
      return true;
    }
  }

  return false;
}

bool ArcBoostItem::MatchesSpace(
    const std::optional<std::string>& current_space_id) const {
  // Global boost (space_id is nullopt) applies across all spaces
  if (!record_.space_id.has_value()) {
    return true;
  }
  if (!current_space_id.has_value()) {
    return false;
  }
  return record_.space_id.value() == current_space_id.value();
}

bool ArcBoostItem::AppliesTo(
    const std::string& host,
    const std::optional<std::string>& current_space_id) const {
  if (!record_.is_active) {
    return false;
  }
  return MatchesHost(host) && MatchesSpace(current_space_id);
}

std::string ArcBoostItem::BuildIsolatedUserScript() const {
  if (record_.js_content.find_first_not_of(" \t\r\n") == std::string::npos) {
    return "";
  }

  std::string safe_id;
  safe_id.reserve(record_.id.size());
  for (char c : record_.id) {
    if (c == '\r' || c == '\n') {
      continue;
    }
    if (c == '/' && !safe_id.empty() && safe_id.back() == '*') {
      safe_id += ' ';
    }
    safe_id += c;
  }

  std::string bundle;
  bundle.reserve(record_.js_content.size() + 128);
  bundle += "/* Arc Boost UserScript: " + safe_id + " */\n";
  bundle += "(function() {\n'use strict';\ntry {\n";
  bundle += record_.js_content;
  bundle += "\n} catch (arcBoostError) {\n}\n})();\n";
  return bundle;
}

}  // namespace brave
