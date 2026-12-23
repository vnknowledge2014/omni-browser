// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/live_folders/arc_live_folder_model.h"

#include <unordered_map>
#include <utility>

#include "brave/components/arc/importer/arc_json_value.h"

namespace brave {

namespace {

std::string ExtractIdField(const ArcJsonValue& obj) {
  for (const char* key : {"id", "item_id", "number"}) {
    const auto* node = obj.FindKey(key);
    if (!node) {
      continue;
    }
    if (node->is_string() && !node->GetString().empty()) {
      return node->GetString();
    }
    if (node->is_number()) {
      return std::to_string(node->GetInt64());
    }
  }
  return "";
}

std::string ExtractStringField(const ArcJsonValue& obj,
                               std::initializer_list<const char*> keys) {
  for (const char* key : keys) {
    const auto* node = obj.FindKey(key);
    if (node && node->is_string() && !node->GetString().empty()) {
      return node->GetString();
    }
  }
  return "";
}

std::string ExtractBadgeField(const ArcJsonValue& obj) {
  std::string explicit_badge =
      ExtractStringField(obj, {"badge", "status_badge"});
  if (!explicit_badge.empty()) {
    return explicit_badge;
  }

  const auto* merged_node = obj.FindKey("merged");
  if (merged_node && merged_node->is_bool() && merged_node->GetBool()) {
    return "merged";
  }

  const auto* draft_node = obj.FindKey("draft");
  if (draft_node && draft_node->is_bool() && draft_node->GetBool()) {
    return "draft";
  }

  std::string conclusion = ExtractStringField(obj, {"conclusion"});
  if (!conclusion.empty()) {
    return conclusion;
  }

  return ExtractStringField(obj, {"status", "state"});
}

const std::vector<ArcJsonValue>* ExtractFeedItemsArray(
    const ArcJsonValue& root) {
  if (root.is_array()) {
    return &root.GetArray();
  }
  if (root.is_object()) {
    for (const char* key :
         {"workflow_runs", "check_runs", "items", "entries"}) {
      const ArcJsonValue* arr = root.FindKey(key);
      if (arr && arr->is_array()) {
        return &arr->GetArray();
      }
    }
  }
  return nullptr;
}

}  // namespace

ArcLiveFolderModel::ArcLiveFolderModel(const std::string& folder_id,
                                       const std::string& title,
                                       const std::string& feed_url,
                                       LiveFolderFeedType feed_type)
    : folder_id_(folder_id),
      title_(title),
      feed_url_(feed_url),
      feed_type_(feed_type),
      last_polled_at_(base::Time::Now()) {}

ArcLiveFolderModel::~ArcLiveFolderModel() = default;

int ArcLiveFolderModel::unread_count() const {
  int count = 0;
  for (const auto& item : items_) {
    if (!item.is_read) {
      count++;
    }
  }
  return count;
}

void ArcLiveFolderModel::SetItems(std::vector<LiveFolderItemEntry> items) {
  items_ = std::move(items);
}

void ArcLiveFolderModel::MarkItemRead(const std::string& item_id) {
  for (auto& item : items_) {
    if (item.item_id == item_id) {
      item.is_read = true;
      break;
    }
  }
}

bool ArcLiveFolderModel::ReconcileFeedResponse(
    int http_status_code,
    const std::string& new_etag,
    const std::string& response_body) {
  const base::Time now = base::Time::Now();
  last_polled_at_ = now;

  // 1. ETag conditional optimization: 304 Not Modified -> zero allocations
  if (http_status_code == 304 || (!etag_.empty() && etag_ == new_etag)) {
    return false;
  }

  // 2. If 200 OK, parse & validate feed array BEFORE mutating ETag or items
  if (http_status_code == 200) {
    std::string err;
    ArcJsonValue parsed = ArcJsonValue::Parse(response_body, &err);
    if (!err.empty()) {
      return false;
    }
    const std::vector<ArcJsonValue>* feed_array = ExtractFeedItemsArray(parsed);
    if (!feed_array) {
      return false;
    }

    if (!new_etag.empty()) {
      etag_ = new_etag;
    }

    std::unordered_map<std::string, const LiveFolderItemEntry*> existing_by_id;
    existing_by_id.reserve(items_.size());
    for (const auto& existing : items_) {
      if (!existing.item_id.empty()) {
        existing_by_id[existing.item_id] = &existing;
      }
    }

    std::vector<LiveFolderItemEntry> new_items;
    new_items.reserve(feed_array->size());

    for (const auto& node : *feed_array) {
      LiveFolderItemEntry entry;
      bool explicit_read_flag = false;

      if (node.is_object()) {
        entry.item_id = ExtractIdField(node);
        entry.title = ExtractStringField(node, {"title", "name"});
        entry.url = ExtractStringField(node, {"url", "html_url"});
        entry.status_badge = ExtractBadgeField(node);

        if (entry.item_id.empty() && entry.title.empty() && entry.url.empty()) {
          continue;
        }

        const auto* read_node = node.FindKey("is_read");
        if (read_node && read_node->is_bool()) {
          entry.is_read = read_node->GetBool();
          explicit_read_flag = true;
        }
      } else if (node.is_string() && !node.GetString().empty()) {
        entry.item_id = node.GetString();
        entry.title = node.GetString();
        entry.url =
            "https://github.com/brave/re-arc/pull/" + node.GetString();
      } else {
        continue;
      }

      entry.updated_at = now;
      if (!explicit_read_flag && !entry.item_id.empty()) {
        auto prev_it = existing_by_id.find(entry.item_id);
        if (prev_it != existing_by_id.end()) {
          const LiveFolderItemEntry* prev = prev_it->second;
          if (prev->title == entry.title &&
              prev->status_badge == entry.status_badge &&
              prev->url == entry.url) {
            entry.is_read = prev->is_read;
            entry.updated_at = prev->updated_at;
          }
        }
      }

      new_items.push_back(std::move(entry));
    }

    items_ = std::move(new_items);
    return true;
  }

  return false;
}

}  // namespace brave
