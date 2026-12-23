// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_BROWSER_UI_ARC_ARC_AIR_TRAFFIC_CONTROL_ROUTER_H_
#define BRAVE_BROWSER_UI_ARC_ARC_AIR_TRAFFIC_CONTROL_ROUTER_H_

#include <string>
#include <vector>

#include "base/memory/raw_ptr.h"
#include "brave/components/arc/arc_export.h"
#include "brave/components/arc/storage/arc_database_types.h"
#include "url/gurl.h"

namespace brave {

class SpaceTabModelCoordinator;
class ArcStorageService;

enum class RoutingDestination {
  kLittleArc,
  kSpace
};

struct ARC_EXPORT RoutingDecision {
  RoutingDestination destination = RoutingDestination::kLittleArc;
  std::string target_space_id;
  std::string matched_rule_id;
};

class ARC_EXPORT ArcAirTrafficControlRouter {
 public:
  ArcAirTrafficControlRouter(SpaceTabModelCoordinator* coordinator,
                             ArcStorageService* storage_service);
  ~ArcAirTrafficControlRouter();

  // Rules Configuration
  void SetRules(std::vector<AirTrafficRuleRecord> rules);
  void AddRule(AirTrafficRuleRecord rule);
  const std::vector<AirTrafficRuleRecord>& rules() const { return rules_; }

  // Routing Evaluation
  RoutingDecision Evaluate(const GURL& url) const;
  bool RouteURL(const GURL& url);

 private:
  bool MatchRule(const AirTrafficRuleRecord& rule, const GURL& url) const;

  raw_ptr<SpaceTabModelCoordinator> coordinator_ = nullptr;
  raw_ptr<ArcStorageService> storage_service_ = nullptr;
  std::vector<AirTrafficRuleRecord> rules_;
};

}  // namespace brave

#endif  // BRAVE_BROWSER_UI_ARC_ARC_AIR_TRAFFIC_CONTROL_ROUTER_H_
