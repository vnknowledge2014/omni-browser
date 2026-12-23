// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/browser/ui/arc/arc_air_traffic_control_router.h"

#include <algorithm>
#include <regex>

#include "brave/components/arc/model/space_tab_model_coordinator.h"

namespace brave {

ArcAirTrafficControlRouter::ArcAirTrafficControlRouter(
    SpaceTabModelCoordinator* coordinator,
    ArcStorageService* storage_service)
    : coordinator_(coordinator), storage_service_(storage_service) {}

ArcAirTrafficControlRouter::~ArcAirTrafficControlRouter() = default;

void ArcAirTrafficControlRouter::SetRules(std::vector<AirTrafficRuleRecord> rules) {
  rules_ = std::move(rules);
  std::sort(rules_.begin(), rules_.end(), [](const AirTrafficRuleRecord& a, const AirTrafficRuleRecord& b) {
    return a.sort_order < b.sort_order;
  });
}

void ArcAirTrafficControlRouter::AddRule(AirTrafficRuleRecord rule) {
  rules_.push_back(std::move(rule));
  std::sort(rules_.begin(), rules_.end(), [](const AirTrafficRuleRecord& a, const AirTrafficRuleRecord& b) {
    return a.sort_order < b.sort_order;
  });
}

bool ArcAirTrafficControlRouter::MatchRule(const AirTrafficRuleRecord& rule, const GURL& url) const {
  std::string spec = url.spec();
  std::string host = url.host();
  const std::string& pat = rule.match_pattern;

  if (rule.match_type == "host") {
    if (pat.rfind("*.", 0) == 0) {
      std::string suffix = pat.substr(2);
      return host == suffix || (host.length() > suffix.length() &&
                                host.rfind("." + suffix) == host.length() - suffix.length() - 1);
    }
    return host == pat || host.find(pat) != std::string::npos;
  }
  if (rule.match_type == "contains") {
    return spec.find(pat) != std::string::npos;
  }
  if (rule.match_type == "equals") {
    return spec == pat;
  }
  if (rule.match_type == "regex") {
    try {
      std::regex re(pat);
      return std::regex_search(spec, re);
    } catch (...) {
      return false;
    }
  }

  // Fallback to substring
  return spec.find(pat) != std::string::npos;
}

RoutingDecision ArcAirTrafficControlRouter::Evaluate(const GURL& url) const {
  RoutingDecision decision;
  decision.destination = RoutingDestination::kLittleArc;

  for (const auto& rule : rules_) {
    if (MatchRule(rule, url)) {
      decision.matched_rule_id = rule.rule_id;
      bool is_space = (rule.destination_type == "space") ||
                      (rule.destination_type.empty() && rule.target_space_id.has_value() &&
                       !rule.target_space_id->empty());
      if (is_space && rule.target_space_id.has_value() && !rule.target_space_id->empty()) {
        decision.destination = RoutingDestination::kSpace;
        decision.target_space_id = *rule.target_space_id;
      } else {
        decision.destination = RoutingDestination::kLittleArc;
      }
      return decision;
    }
  }

  return decision;
}

bool ArcAirTrafficControlRouter::RouteURL(const GURL& url) {
  RoutingDecision decision = Evaluate(url);
  if (decision.destination == RoutingDestination::kSpace && !decision.target_space_id.empty()) {
    if (coordinator_) {
      coordinator_->ActivateSpace(decision.target_space_id);
    }
    return true;
  }
  // Routed to Little Arc (handled by caller or Little Arc window view)
  return true;
}

}  // namespace brave
