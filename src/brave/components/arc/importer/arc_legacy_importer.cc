// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/importer/arc_legacy_importer.h"

#include <cstdlib>
#include <fstream>
#include <functional>
#include <map>
#include <optional>
#include <set>
#include <sstream>
#include <utility>
#include <vector>

#include "brave/components/arc/storage/arc_database.h"
#include "url/gurl.h"

namespace brave {

namespace {

std::string ReadFileToString(const std::string& path) {
  std::ifstream in(path, std::ios::in | std::ios::binary);
  if (!in.is_open()) return "";
  std::ostringstream ss;
  ss << in.rdbuf();
  return ss.str();
}

void ForEachItemOrPair(
    const ArcJsonValue* val,
    const std::function<void(const std::string& key, const ArcJsonValue& item)>& cb) {
  if (!val) return;
  if (val->is_object()) {
    for (const auto& pair : val->GetObject()) {
      cb(pair.first, pair.second);
    }
  } else if (val->is_array()) {
    const auto& arr = val->GetArray();
    if (arr.empty()) return;
    if (arr[0].is_object()) {
      // Standard JSON array of objects
      for (size_t i = 0; i < arr.size(); ++i) {
        std::string key = std::to_string(i);
        const ArcJsonValue* id_prop = arr[i].FindKey("id");
        if (id_prop && id_prop->is_string()) key = id_prop->GetString();
        cb(key, arr[i]);
      }
    } else {
      // Swift pair array: [key0, val0, key1, val1, ...]
      for (size_t i = 0; i + 1 < arr.size(); i += 2) {
        std::string key = arr[i].is_string() ? arr[i].GetString() : arr[i].Serialize();
        cb(key, arr[i + 1]);
      }
    }
  }
}

}  // namespace

std::string ArcImportStats::summary() const {
  std::ostringstream ss;
  ss << "Parsed " << spaces_count << " spaces, "
     << (pinned_tabs_count + today_tabs_count + top_apps_count) << " tabs ("
     << pinned_tabs_count << " pinned, "
     << today_tabs_count << " today, "
     << top_apps_count << " top apps), "
     << folders_count << " folders, "
     << split_views_count << " split views, "
     << archive_items_count << " archive items, "
     << air_traffic_rules_count << " ATC rules, "
     << windows_count << " windows";
  return ss.str();
}

ArcLegacyImporter::ArcLegacyImporter() = default;
ArcLegacyImporter::~ArcLegacyImporter() = default;

base::FilePath ArcLegacyImporter::ExpandTilde(const base::FilePath& path) {
  std::string p = path.value();
  if (p.rfind("~/", 0) == 0) {
    const char* home = std::getenv("HOME");
    if (home) {
      return base::FilePath(std::string(home) + p.substr(1));
    }
  }
  return path;
}

ArcImportStats ArcLegacyImporter::Import(const ArcImportOptions& options) {
  ArcImportStats stats;
  base::FilePath dir = ExpandTilde(options.source_directory);

  std::string sidebar_path = dir.AppendASCII("StorableSidebar.json").value();
  std::string windows_path = dir.AppendASCII("StorableWindows.json").value();
  std::string archive_path = dir.AppendASCII("StorableArchiveItems.json").value();
  std::string archive_alt = dir.AppendASCII("StorableArchive.json").value();
  std::string routing_path = dir.AppendASCII("StorableLinkRouting.json").value();

  std::string sidebar_json = ReadFileToString(sidebar_path);
  std::string windows_json = ReadFileToString(windows_path);
  std::string archive_json = ReadFileToString(archive_path);
  if (archive_json.empty()) {
    archive_json = ReadFileToString(archive_alt);
  }
  std::string routing_json = ReadFileToString(routing_path);

  if (sidebar_json.empty() && windows_json.empty() && archive_json.empty()) {
    stats.parse_success = false;
    stats.validation_warnings.push_back("Source directory inaccessible or missing core Arc JSON files");
    return stats;
  }

  stats = ImportFromRawJson(sidebar_json, windows_json, archive_json, routing_json);

  if (!options.dry_run && options.target_database != nullptr && stats.parse_success) {
    if (CommitToDatabase(options.target_database)) {
      stats.committed_to_database = true;
    } else {
      stats.committed_to_database = false;
      stats.validation_warnings.push_back(
          "Atomic SQLite transaction rolled back during target_database commit");
    }
  }

  return stats;
}

ArcImportStats ArcLegacyImporter::ImportFromRawJson(const std::string& sidebar_json,
                                                   const std::string& windows_json,
                                                   const std::string& archive_json,
                                                   const std::string& routing_json) {
  imported_spaces_.clear();
  imported_sidebar_items_.clear();
  imported_archive_.clear();
  imported_rules_.clear();
  imported_windows_.clear();

  ArcImportStats stats;
  stats.parse_success = true;

  if (!sidebar_json.empty()) {
    std::string err;
    ArcJsonValue root = ArcJsonValue::Parse(sidebar_json, &err);
    if (!root.is_null()) {
      ParseSidebar(root, stats);
    } else {
      stats.validation_warnings.push_back("Failed to parse StorableSidebar.json");
    }
  }

  if (!windows_json.empty()) {
    std::string err;
    ArcJsonValue root = ArcJsonValue::Parse(windows_json, &err);
    if (!root.is_null()) {
      ParseWindows(root, stats);
    }
  }

  if (!archive_json.empty()) {
    std::string err;
    ArcJsonValue root = ArcJsonValue::Parse(archive_json, &err);
    if (!root.is_null()) {
      ParseArchive(root, stats);
    }
  }

  if (!routing_json.empty()) {
    std::string err;
    ArcJsonValue root = ArcJsonValue::Parse(routing_json, &err);
    if (!root.is_null()) {
      ParseLinkRouting(root, stats);
    }
  }

  return stats;
}

bool ArcLegacyImporter::ParseSidebar(const ArcJsonValue& root, ArcImportStats& stats) {
  // Structure: root -> sidebar -> containers
  const ArcJsonValue* sidebar = root.FindKey("sidebar");
  if (!sidebar) sidebar = &root;

  const ArcJsonValue* containers_val = sidebar->FindKey("containers");
  std::vector<const ArcJsonValue*> target_containers;

  if (containers_val && containers_val->is_array()) {
    for (const auto& elem : containers_val->GetArray()) {
      if (elem.is_object() && (elem.FindKey("spaces") || elem.FindKey("items"))) {
        target_containers.push_back(&elem);
      }
    }
    if (target_containers.empty()) {
      for (const auto& elem : containers_val->GetArray()) {
        if (elem.is_object()) {
          target_containers.push_back(&elem);
        }
      }
    }
  } else if (containers_val && containers_val->is_object()) {
    target_containers.push_back(containers_val);
  }

  if (target_containers.empty()) {
    target_containers.push_back(sidebar);
  }

  // Track space containers: container_id -> (space_id, is_pinned)
  std::map<std::string, std::pair<std::string, bool>> container_to_space;
  std::set<std::string> top_apps_containers;
  std::map<std::string, ArcSpaceModel*> space_map;

  for (const ArcJsonValue* container : target_containers) {
    // 1. Parse spaces
    const ArcJsonValue* spaces_val = container->FindKey("spaces");
    if (spaces_val) {
      ForEachItemOrPair(spaces_val, [&](const std::string& key, const ArcJsonValue& val) {
        std::string space_id = key;
        const ArcJsonValue* id_prop = val.FindKey("id");
        if (id_prop && id_prop->is_string()) space_id = id_prop->GetString();

        std::string title = "Space";
        const ArcJsonValue* title_val = val.FindKey("title");
        if (title_val && title_val->is_string()) title = title_val->GetString();

        std::string profile_id = "Default";
        const ArcJsonValue* profile_val = val.FindKey("profile");
        if (profile_val) {
          if (profile_val->is_string()) {
            profile_id = profile_val->GetString();
          } else if (profile_val->is_object()) {
            const ArcJsonValue* custom = profile_val->FindKey("custom");
            if (custom) {
              const ArcJsonValue* zero = custom->FindKey("_0");
              if (zero) {
                const ArcJsonValue* dir_basename = zero->FindKey("directoryBasename");
                if (dir_basename && dir_basename->is_string()) {
                  profile_id = dir_basename->GetString();
                }
              }
            }
          }
        }

        auto space_model = std::make_unique<ArcSpaceModel>(
            space_id, profile_id, title, "", "", "", static_cast<int>(stats.spaces_count));

        // Theme & Icon
        const ArcJsonValue* custom_info = val.FindKey("customInfo");
        if (custom_info) {
          const ArcJsonValue* window_theme = custom_info->FindKey("windowTheme");
          if (window_theme) {
            space_model->SetThemeJson(window_theme->Serialize());
          } else {
            const ArcJsonValue* theme = custom_info->FindKey("theme");
            if (theme) {
              space_model->SetThemeJson(theme->is_string() ? theme->GetString() : theme->Serialize());
            }
          }

          const ArcJsonValue* icon_val = custom_info->FindKey("icon");
          if (icon_val && icon_val->is_string()) {
            space_model->SetIcon("emoji", icon_val->GetString());
          } else {
            const ArcJsonValue* icon_type = custom_info->FindKey("iconType");
            if (icon_type && icon_type->is_object()) {
              const ArcJsonValue* emoji = icon_type->FindKey("emoji_v2");
              if (emoji && emoji->is_string()) {
                space_model->SetIcon("emoji", emoji->GetString());
              }
            }
          }
        }

        // Container IDs
        const ArcJsonValue* container_ids = val.FindKey("containerIDs");
        if (container_ids) {
          ForEachItemOrPair(container_ids, [&](const std::string& c_key, const ArcJsonValue& c_val) {
            if (c_val.is_string()) {
              std::string c_uuid = c_val.GetString();
              bool is_pinned = (c_key == "pinned");
              container_to_space[c_uuid] = {space_id, is_pinned};
            }
          });
        }

        space_map[space_id] = space_model.get();
        imported_spaces_.push_back(std::move(space_model));
        stats.spaces_count++;
      });
    }

    // 2. Parse topAppsContainerIDs
    const ArcJsonValue* top_apps_val = container->FindKey("topAppsContainerIDs");
    if (top_apps_val) {
      if (top_apps_val->is_array()) {
        for (const auto& elem : top_apps_val->GetArray()) {
          if (elem.is_string()) {
            top_apps_containers.insert(elem.GetString());
          }
        }
      } else if (top_apps_val->is_object()) {
        for (const auto& pair : top_apps_val->GetObject()) {
          if (pair.second.is_string()) {
            top_apps_containers.insert(pair.second.GetString());
          }
        }
      }
    }

    // 3. Parse items
    const ArcJsonValue* items_val = container->FindKey("items");
    if (items_val) {
      ForEachItemOrPair(items_val, [&](const std::string& key, const ArcJsonValue& val) {
        std::string item_id = key;
        const ArcJsonValue* id_prop = val.FindKey("id");
        if (id_prop && id_prop->is_string()) item_id = id_prop->GetString();

        std::string parent_id;
        const ArcJsonValue* parent_val = val.FindKey("parentID");
        if (!parent_val) parent_val = val.FindKey("parentItemGuid");
        if (parent_val && parent_val->is_string()) {
          parent_id = parent_val->GetString();
        }

        std::string title;
        const ArcJsonValue* title_val = val.FindKey("title");
        if (title_val && title_val->is_string()) {
          title = title_val->GetString();
        }

        const ArcJsonValue* data_val = val.FindKey("data");
        if (!data_val) data_val = val.FindKey("item");
        if (!data_val) return;

        const ArcJsonValue* tab_val = data_val->FindKey("tab");
        const ArcJsonValue* list_val = data_val->FindKey("list");
        if (!list_val) list_val = data_val->FindKey("folder");
        const ArcJsonValue* split_val = data_val->FindKey("splitView");

        // Resolve owning Space and section
        std::string resolved_space_id;
        std::string resolved_profile_id = "Default";
        bool is_top_app = (top_apps_containers.count(parent_id) > 0);
        bool is_pinned = false;
        if (!is_top_app) {
          auto c_it = container_to_space.find(parent_id);
          if (c_it != container_to_space.end()) {
            resolved_space_id = c_it->second.first;
            is_pinned = c_it->second.second;
          } else if (space_map.count(parent_id)) {
            resolved_space_id = parent_id;
            is_pinned = true;
          } else if (!imported_spaces_.empty()) {
            resolved_space_id = imported_spaces_.front()->space_id();
            is_pinned = false;
          }
        }
        ArcSpaceModel* target_space =
            resolved_space_id.empty() ? nullptr : space_map[resolved_space_id];
        if (target_space) {
          resolved_profile_id = target_space->profile_id();
        } else if (!imported_spaces_.empty()) {
          resolved_profile_id = imported_spaces_.front()->profile_id();
        }

        // Only keep parent_id as a SidebarItem parent if it is neither a Space ID
        // nor a container root UUID.
        std::optional<std::string> item_parent_id;
        if (!parent_id.empty() && !is_top_app &&
            container_to_space.find(parent_id) == container_to_space.end() &&
            space_map.find(parent_id) == space_map.end()) {
          item_parent_id = parent_id;
        }

        SidebarItemRecord db_item;
        db_item.item_id = item_id;
        if (!is_top_app && !resolved_space_id.empty()) {
          db_item.space_id = resolved_space_id;
        }
        db_item.profile_id = resolved_profile_id;
        db_item.parent_id = item_parent_id;
        db_item.sort_order = static_cast<int>(imported_sidebar_items_.size());
        db_item.time_last_active = base::Time::Now();
        db_item.created_at = base::Time::Now();

        if (list_val) {
          stats.folders_count++;
          if (title.empty()) {
            const ArcJsonValue* ft = list_val->FindKey("title");
            if (ft && ft->is_string()) title = ft->GetString();
          }
          db_item.item_type = "folder";
          db_item.section = "pinned";
          db_item.title = title;
          imported_sidebar_items_.push_back(std::move(db_item));

          if (target_space) {
            auto folder_item = std::make_unique<ArcTabItem>(
                item_id, resolved_space_id, resolved_profile_id,
                ArcTabType::kPinned, GURL(), title);
            if (item_parent_id.has_value()) {
              folder_item->set_parent_id(*item_parent_id);
            }
            target_space->AddPinnedTab(std::move(folder_item));
          }
        } else if (split_val) {
          stats.split_views_count++;
          db_item.item_type = "split_view";
          db_item.section = is_pinned ? "pinned" : "unpinned";
          db_item.title = title.empty() ? std::string("Split View") : title;
          imported_sidebar_items_.push_back(std::move(db_item));

          if (target_space) {
            target_space->CreateSplitView(item_id);
          }
        } else if (tab_val) {
          // Tab item
          std::string url_str;
          const ArcJsonValue* url_val = tab_val->FindKey("savedURL");
          if (url_val && url_val->is_string()) {
            url_str = url_val->GetString();
          }

          std::string saved_title;
          const ArcJsonValue* saved_title_val = tab_val->FindKey("savedTitle");
          if (saved_title_val && saved_title_val->is_string()) {
            saved_title = saved_title_val->GetString();
          }
          if (title.empty()) title = saved_title;

          db_item.item_type = "tab";
          db_item.title = title;
          db_item.saved_title = saved_title;
          db_item.url = url_str;

          // Classify tab section & hydrate live ArcSpaceModel
          if (is_top_app) {
            stats.top_apps_count++;
            db_item.section = "top_apps";
          } else if (is_pinned) {
            stats.pinned_tabs_count++;
            db_item.section = "pinned";
            if (target_space) {
              auto tab_item = std::make_unique<ArcTabItem>(
                  item_id, resolved_space_id, resolved_profile_id,
                  ArcTabType::kPinned, GURL(url_str), title);
              if (item_parent_id.has_value()) {
                tab_item->set_parent_id(*item_parent_id);
              }
              target_space->AddPinnedTab(std::move(tab_item));
            }
          } else {
            stats.today_tabs_count++;
            db_item.section = "unpinned";
            if (target_space) {
              auto tab_item = std::make_unique<ArcTabItem>(
                  item_id, resolved_space_id, resolved_profile_id,
                  ArcTabType::kToday, GURL(url_str), title);
              if (item_parent_id.has_value()) {
                tab_item->set_parent_id(*item_parent_id);
              }
              target_space->AddTodayTab(std::move(tab_item));
            }
          }
          imported_sidebar_items_.push_back(std::move(db_item));
        }
      });
    }
  }

  return true;
}

bool ArcLegacyImporter::ParseWindows(const ArcJsonValue& root, ArcImportStats& stats) {
  const ArcJsonValue* windows_arr = root.FindKey("windows");
  if (!windows_arr && root.is_array()) windows_arr = &root;

  std::string default_mode;
  int default_width = 260;
  const ArcJsonValue* prefs = root.FindKey("sidebarViewPreferences");
  if (prefs) {
    const ArcJsonValue* mode = prefs->FindKey("sidebarMode");
    if (mode && mode->is_string()) default_mode = mode->GetString();
    const ArcJsonValue* width = prefs->FindKey("sidebarWidth");
    if (width && width->is_number()) default_width = static_cast<int>(width->GetDouble());
  }

  std::string last_focused_space;
  const ArcJsonValue* last_sp = root.FindKey("lastFocusedSpaceID");
  if (last_sp && last_sp->is_string()) last_focused_space = last_sp->GetString();

  if (windows_arr && windows_arr->is_array()) {
    for (const auto& win_val : windows_arr->GetArray()) {
      WindowStateRecord rec;
      rec.window_id = "win_" + std::to_string(stats.windows_count);
      const ArcJsonValue* id_prop = win_val.FindKey("id");
      if (id_prop && id_prop->is_string()) rec.window_id = id_prop->GetString();

      rec.sidebar_mode = default_mode;
      const ArcJsonValue* mode = win_val.FindKey("sidebarMode");
      if (mode && mode->is_string()) rec.sidebar_mode = mode->GetString();

      rec.sidebar_width = default_width;
      const ArcJsonValue* width = win_val.FindKey("sidebarWidth");
      if (width && width->is_number()) rec.sidebar_width = static_cast<int>(width->GetDouble());

      rec.focused_space_id = last_focused_space;
      const ArcJsonValue* focused_space = win_val.FindKey("focusedSpaceID");
      if (!focused_space) focused_space = win_val.FindKey("activeSpaceId");
      if (focused_space && focused_space->is_string()) {
        rec.focused_space_id = focused_space->GetString();
      }

      imported_windows_.push_back(rec);
      stats.windows_count++;
    }
  } else if (root.is_object()) {
    // Single window document
    WindowStateRecord rec;
    rec.window_id = "win_0";
    const ArcJsonValue* id_prop = root.FindKey("id");
    if (id_prop && id_prop->is_string()) rec.window_id = id_prop->GetString();

    rec.sidebar_mode = default_mode;
    const ArcJsonValue* mode = root.FindKey("sidebarMode");
    if (mode && mode->is_string()) rec.sidebar_mode = mode->GetString();

    rec.sidebar_width = default_width;
    const ArcJsonValue* width = root.FindKey("sidebarWidth");
    if (width && width->is_number()) rec.sidebar_width = static_cast<int>(width->GetDouble());

    rec.focused_space_id = last_focused_space;
    const ArcJsonValue* focused_space = root.FindKey("focusedSpaceID");
    if (!focused_space) focused_space = root.FindKey("activeSpaceId");
    if (focused_space && focused_space->is_string()) {
      rec.focused_space_id = focused_space->GetString();
    }

    imported_windows_.push_back(rec);
    stats.windows_count++;
  }

  return true;
}

bool ArcLegacyImporter::ParseArchive(const ArcJsonValue& root, ArcImportStats& stats) {
  const ArcJsonValue* items_val = root.FindKey("items");
  if (!items_val) items_val = root.FindKey("archive");
  if (!items_val && root.is_array()) items_val = &root;
  if (!items_val) return false;

  ForEachItemOrPair(items_val, [&](const std::string& key, const ArcJsonValue& val) {
    ArchivedItemRecord record;
    record.archive_id = key;

    const ArcJsonValue* id_prop = val.FindKey("id");
    if (id_prop && id_prop->is_string()) record.archive_id = id_prop->GetString();

    const ArcJsonValue* space_id_prop = val.FindKey("spaceId");
    if (space_id_prop && space_id_prop->is_string()) {
      record.space_id = space_id_prop->GetString();
    } else {
      const ArcJsonValue* src = val.FindKey("source");
      if (src) {
        const ArcJsonValue* sp = src->FindKey("space");
        if (sp) {
          const ArcJsonValue* zero = sp->FindKey("_0");
          if (zero && zero->is_string()) record.space_id = zero->GetString();
        }
      }
    }

    const ArcJsonValue* url_prop = val.FindKey("url");
    if (url_prop && url_prop->is_string()) {
      record.url = url_prop->GetString();
    }

    const ArcJsonValue* title_prop = val.FindKey("title");
    if (title_prop && title_prop->is_string()) {
      record.title = title_prop->GetString();
    }

    const ArcJsonValue* reason = val.FindKey("reason");
    if (reason && reason->is_string()) record.reason = reason->GetString();

    const ArcJsonValue* sidebar_item = val.FindKey("sidebarItem");
    if (sidebar_item) {
      const ArcJsonValue* s_id = sidebar_item->FindKey("id");
      if (s_id && s_id->is_string()) record.item_id = s_id->GetString();

      const ArcJsonValue* data = sidebar_item->FindKey("data");
      if (!data) data = sidebar_item->FindKey("item");
      if (data) {
        const ArcJsonValue* tab = data->FindKey("tab");
        if (tab) {
          const ArcJsonValue* url_val = tab->FindKey("savedURL");
          if (url_val && url_val->is_string()) record.url = url_val->GetString();

          const ArcJsonValue* t_val = tab->FindKey("savedTitle");
          if (t_val && t_val->is_string()) record.title = t_val->GetString();
        }
      }
      record.item_snapshot_json = sidebar_item->Serialize();
    }

    imported_archive_.push_back(record);
    stats.archive_items_count++;
  });

  return true;
}

bool ArcLegacyImporter::ParseLinkRouting(const ArcJsonValue& root, ArcImportStats& stats) {
  const ArcJsonValue* rules_val = root.FindKey("rules");
  if (!rules_val && root.is_array()) rules_val = &root;
  if (!rules_val) return false;

  if (rules_val->is_array()) {
    int sort_idx = 0;
    for (const auto& r_val : rules_val->GetArray()) {
      AirTrafficRuleRecord rule;
      const ArcJsonValue* id_prop = r_val.FindKey("id");
      if (id_prop && id_prop->is_string()) rule.rule_id = id_prop->GetString();

      // Check flat fields first
      const ArcJsonValue* match_val = r_val.FindKey("match");
      if (match_val && match_val->is_string()) {
        rule.match_pattern = match_val->GetString();
      }

      const ArcJsonValue* type_val = r_val.FindKey("type");
      if (type_val && type_val->is_string()) {
        rule.match_type = type_val->GetString();
      }

      const ArcJsonValue* target_val = r_val.FindKey("targetSpaceId");
      if (target_val && target_val->is_string()) {
        rule.destination_type = "space";
        rule.target_space_id = target_val->GetString();
      }

      // Check nested Swift sourceComponents
      const ArcJsonValue* src_components = r_val.FindKey("sourceComponents");
      if (src_components && src_components->is_array() && !src_components->GetArray().empty()) {
        const auto& comp = src_components->GetArray()[0];
        const ArcJsonValue* comp_type = comp.FindKey("componentType");
        if (comp_type) {
          const ArcJsonValue* url_match = comp_type->FindKey("urlMatch");
          if (url_match) {
            const ArcJsonValue* zero = url_match->FindKey("_0");
            if (zero && zero->is_object()) {
              for (const auto& pair : zero->GetObject()) {
                rule.match_type = pair.first;
                break;
              }
            }
            const ArcJsonValue* one = url_match->FindKey("_1");
            if (one && one->is_string()) rule.match_pattern = one->GetString();
          }
        }
      }

      const ArcJsonValue* dest = r_val.FindKey("destination");
      if (dest) {
        const ArcJsonValue* sp = dest->FindKey("space");
        if (sp) {
          const ArcJsonValue* zero = sp->FindKey("_0");
          if (zero) {
            rule.destination_type = "space";
            if (zero->is_string()) {
              rule.target_space_id = zero->GetString();
            } else if (zero->is_object()) {
              for (const auto& p : zero->GetObject()) {
                rule.target_space_id = p.first;  // e.g. "mostRecent"
                break;
              }
            }
          }
        } else if (dest->FindKey("littleArc")) {
          rule.destination_type = "little_arc";
        }
      }

      rule.sort_order = sort_idx++;
      imported_rules_.push_back(rule);
      stats.air_traffic_rules_count++;
    }
  }

  return true;
}

bool ArcLegacyImporter::CommitToDatabase(ArcDatabase* target_db) {
  if (!target_db || !target_db->IsOpen()) {
    return false;
  }

  if (!target_db->BeginTransaction()) {
    return false;
  }

  auto fail_and_rollback = [&]() {
    target_db->RollbackTransaction();
    return false;
  };

  // 1. Collect and insert distinct ProfileRecords
  std::set<std::string> inserted_profiles;
  auto ensure_profile = [&](const std::string& profile_id) -> bool {
    const std::string pid = profile_id.empty() ? "Default" : profile_id;
    if (inserted_profiles.count(pid) > 0) {
      return true;
    }
    if (!target_db->GetProfile(pid).has_value()) {
      ProfileRecord prof;
      prof.profile_id = pid;
      prof.directory_name = pid;
      prof.display_name = pid;
      prof.created_at = base::Time::Now();
      if (!target_db->InsertProfile(prof)) {
        return false;
      }
    }
    inserted_profiles.insert(pid);
    return true;
  };

  if (!ensure_profile("Default")) {
    return fail_and_rollback();
  }

  // 2. Insert Spaces
  std::set<std::string> known_spaces;
  for (const auto& sp : imported_spaces_) {
    if (!sp) continue;
    if (!ensure_profile(sp->profile_id())) {
      return fail_and_rollback();
    }
    SpaceRecord rec;
    rec.space_id = sp->space_id();
    rec.profile_id = sp->profile_id().empty() ? "Default" : sp->profile_id();
    rec.title = sp->title();
    rec.icon_type = sp->icon_type().empty() ? "emoji" : sp->icon_type();
    rec.icon_value = sp->icon_value();
    rec.theme_json = sp->theme_json().empty() ? "{}" : sp->theme_json();
    rec.sort_order = sp->sort_order();
    rec.created_at = sp->created_at();
    if (!target_db->InsertSpace(rec)) {
      return fail_and_rollback();
    }
    known_spaces.insert(rec.space_id);
  }

  // 3. Insert SidebarItems in topological parent-first order
  std::set<std::string> all_item_ids;
  for (const auto& item : imported_sidebar_items_) {
    all_item_ids.insert(item.item_id);
  }

  std::set<std::string> inserted_item_ids;
  std::vector<SidebarItemRecord> pending_items = imported_sidebar_items_;
  while (!pending_items.empty()) {
    std::vector<SidebarItemRecord> next_round;
    bool progress = false;

    for (auto item : pending_items) {
      if (item.profile_id.has_value() && !ensure_profile(*item.profile_id)) {
        return fail_and_rollback();
      }
      if (item.space_id.has_value() && known_spaces.count(*item.space_id) == 0) {
        item.space_id = std::nullopt;
      }
      if (item.parent_id.has_value()) {
        if (all_item_ids.count(*item.parent_id) == 0) {
          item.parent_id = std::nullopt;
        } else if (inserted_item_ids.count(*item.parent_id) == 0) {
          next_round.push_back(std::move(item));
          continue;
        }
      }

      if (!target_db->InsertSidebarItem(item)) {
        return fail_and_rollback();
      }
      inserted_item_ids.insert(item.item_id);
      progress = true;
    }

    if (!progress) {
      // Break cyclic parent references safely by detaching unresolved parent_id
      for (auto& orphan : next_round) {
        orphan.parent_id = std::nullopt;
        if (!target_db->InsertSidebarItem(orphan)) {
          return fail_and_rollback();
        }
        inserted_item_ids.insert(orphan.item_id);
      }
      break;
    }
    pending_items = std::move(next_round);
  }

  // 4. Insert Archived Items
  int arch_idx = 0;
  for (auto arch : imported_archive_) {
    if (arch.archive_id.empty()) {
      arch.archive_id = "arch_" + std::to_string(arch_idx);
    }
    if (arch.item_id.empty()) {
      arch.item_id = arch.archive_id;
    }
    if (arch.space_id.empty() && !known_spaces.empty()) {
      arch.space_id = *known_spaces.begin();
    } else if (arch.space_id.empty()) {
      arch.space_id = "unassigned";
    }
    if (arch.reason.empty()) {
      arch.reason = "auto";
    }
    if (arch.item_snapshot_json.empty()) {
      arch.item_snapshot_json = "{}";
    }
    ++arch_idx;
    if (!target_db->InsertArchivedItem(arch)) {
      return fail_and_rollback();
    }
  }

  // 5. Insert Air Traffic Control Rules
  int rule_idx = 0;
  for (auto rule : imported_rules_) {
    if (rule.rule_id.empty()) {
      rule.rule_id = "rule_" + std::to_string(rule_idx);
    }
    if (rule.match_type.empty()) {
      rule.match_type = "contains";
    }
    if (rule.destination_type.empty()) {
      rule.destination_type = rule.target_space_id.has_value() ? "space" : "little_arc";
    }
    if (rule.target_space_id.has_value() &&
        known_spaces.count(*rule.target_space_id) == 0) {
      if (*rule.target_space_id == "mostRecent" && !known_spaces.empty()) {
        rule.target_space_id = *known_spaces.begin();
      } else {
        rule.target_space_id = std::nullopt;
        rule.destination_type = "little_arc";
      }
    }
    ++rule_idx;
    if (!target_db->InsertAirTrafficRule(rule)) {
      return fail_and_rollback();
    }
  }

  // 6. Upsert Window States
  for (auto win : imported_windows_) {
    if (win.sidebar_mode.empty()) {
      win.sidebar_mode = "anchored";
    }
    if (win.focused_space_id.has_value() &&
        (win.focused_space_id->empty() || known_spaces.count(*win.focused_space_id) == 0)) {
      win.focused_space_id = std::nullopt;
    }
    if (!target_db->UpsertWindowState(win)) {
      return fail_and_rollback();
    }
  }

  if (!target_db->CommitTransaction()) {
    return fail_and_rollback();
  }
  return true;
}

std::vector<std::unique_ptr<ArcSpaceModel>> ArcLegacyImporter::TakeImportedSpaces() {
  return std::move(imported_spaces_);
}

std::vector<SidebarItemRecord> ArcLegacyImporter::TakeImportedSidebarItems() {
  return std::move(imported_sidebar_items_);
}

std::vector<ArchivedItemRecord> ArcLegacyImporter::TakeImportedArchive() {
  return std::move(imported_archive_);
}

std::vector<AirTrafficRuleRecord> ArcLegacyImporter::TakeImportedAirTrafficRules() {
  return std::move(imported_rules_);
}

std::vector<WindowStateRecord> ArcLegacyImporter::TakeImportedWindowStates() {
  return std::move(imported_windows_);
}

}  // namespace brave
