// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_IMPORTER_ARC_LEGACY_IMPORTER_H_
#define BRAVE_COMPONENTS_ARC_IMPORTER_ARC_LEGACY_IMPORTER_H_

#include <cstddef>
#include <memory>
#include <string>
#include <vector>

#include "base/files/file_path.h"
#include "brave/components/arc/arc_export.h"
#include "brave/components/arc/importer/arc_json_value.h"
#include "brave/components/arc/model/arc_space_model.h"
#include "brave/components/arc/model/arc_tab_item.h"
#include "brave/components/arc/storage/arc_database_types.h"

namespace brave {

class ArcDatabase;

struct ARC_EXPORT ArcImportStats {
  bool parse_success = false;
  bool committed_to_database = false;
  size_t spaces_count = 0;
  size_t folders_count = 0;
  size_t pinned_tabs_count = 0;
  size_t today_tabs_count = 0;
  size_t top_apps_count = 0;
  size_t split_views_count = 0;
  size_t archive_items_count = 0;
  size_t air_traffic_rules_count = 0;
  size_t windows_count = 0;

  // Aggregate statistical summary string (Guarantees zero PII / zero URLs)
  std::string summary() const;
  std::vector<std::string> validation_warnings;
};

struct ARC_EXPORT ArcImportOptions {
  base::FilePath source_directory;
  bool dry_run = true;
  ArcDatabase* target_database = nullptr;
};

class ARC_EXPORT ArcLegacyImporter {
 public:
  ArcLegacyImporter();
  ~ArcLegacyImporter();

  // Executes safe import or dry-run validation against target directory.
  // When options.dry_run is true (default), performs strictly zero writes.
  // When options.dry_run is false and options.target_database is non-null,
  // persists all parsed records inside a single atomic SQLite transaction.
  ArcImportStats Import(const ArcImportOptions& options);

  // Directly parse raw JSON strings (useful for unit tests and in-memory streams)
  ArcImportStats ImportFromRawJson(const std::string& sidebar_json,
                                   const std::string& windows_json = "",
                                   const std::string& archive_json = "",
                                   const std::string& routing_json = "");

  // Commits currently parsed in-memory entities into |target_db| inside a single
  // atomic ACID SQLite transaction; rolls back completely on any error.
  bool CommitToDatabase(ArcDatabase* target_db);

  // Extracted domain models
  std::vector<std::unique_ptr<ArcSpaceModel>> TakeImportedSpaces();
  std::vector<SidebarItemRecord> TakeImportedSidebarItems();
  std::vector<ArchivedItemRecord> TakeImportedArchive();
  std::vector<AirTrafficRuleRecord> TakeImportedAirTrafficRules();
  std::vector<WindowStateRecord> TakeImportedWindowStates();

  // Helper to expand tildes in path
  static base::FilePath ExpandTilde(const base::FilePath& path);

 private:
  bool ParseSidebar(const ArcJsonValue& root, ArcImportStats& stats);
  bool ParseWindows(const ArcJsonValue& root, ArcImportStats& stats);
  bool ParseArchive(const ArcJsonValue& root, ArcImportStats& stats);
  bool ParseLinkRouting(const ArcJsonValue& root, ArcImportStats& stats);

  std::vector<std::unique_ptr<ArcSpaceModel>> imported_spaces_;
  std::vector<SidebarItemRecord> imported_sidebar_items_;
  std::vector<ArchivedItemRecord> imported_archive_;
  std::vector<AirTrafficRuleRecord> imported_rules_;
  std::vector<WindowStateRecord> imported_windows_;
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_IMPORTER_ARC_LEGACY_IMPORTER_H_
