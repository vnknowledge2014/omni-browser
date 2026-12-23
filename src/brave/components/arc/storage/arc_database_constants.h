// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_STORAGE_ARC_DATABASE_CONSTANTS_H_
#define BRAVE_COMPONENTS_ARC_STORAGE_ARC_DATABASE_CONSTANTS_H_

#include "brave/components/arc/arc_export.h"

namespace brave {

ARC_EXPORT extern const int kArcDatabaseCurrentVersion;
ARC_EXPORT extern const int kArcDatabaseCompatibleVersion;

ARC_EXPORT extern const char kCreateProfilesTableSql[];
ARC_EXPORT extern const char kCreateSpacesTableSql[];
ARC_EXPORT extern const char kCreateSidebarItemsTableSql[];
ARC_EXPORT extern const char kCreateSplitViewPanesTableSql[];
ARC_EXPORT extern const char kCreateSplitViewCleanupTriggerSql[];
ARC_EXPORT extern const char kCreateArchivedItemsTableSql[];
ARC_EXPORT extern const char kCreateAirTrafficRulesTableSql[];
ARC_EXPORT extern const char kCreateWindowStatesTableSql[];
ARC_EXPORT extern const char kCreateIndexesSql[];
ARC_EXPORT extern const char kCreateBoostsTableSql[];
ARC_EXPORT extern const char kCreateBoostsIndexesSql[];

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_STORAGE_ARC_DATABASE_CONSTANTS_H_
