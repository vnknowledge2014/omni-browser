// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/easels/arc_note_model.h"

#include <algorithm>
#include <cctype>
#include <sstream>
#include <utility>

#include "brave/components/arc/importer/arc_json_value.h"

namespace brave {

namespace {

std::string ToLowerAscii(const std::string& in) {
  std::string out = in;
  std::transform(out.begin(), out.end(), out.begin(), [](unsigned char c) {
    return static_cast<char>(std::tolower(c));
  });
  return out;
}

std::string TrimAscii(const std::string& s) {
  const auto start = s.find_first_not_of(" \t\r\n");
  if (start == std::string::npos) {
    return "";
  }
  const auto end = s.find_last_not_of(" \t\r\n");
  return s.substr(start, end - start + 1);
}

}  // namespace

ArcNoteModel::ArcNoteModel(const std::string& note_id,
                           const std::string& title,
                           const std::string& body)
    : note_id_(note_id),
      title_(title),
      body_(body),
      created_at_(base::Time::Now()),
      updated_at_(created_at_) {}

ArcNoteModel::~ArcNoteModel() = default;

void ArcNoteModel::set_space_id(const std::optional<std::string>& space_id) {
  space_id_ = space_id;
  updated_at_ = base::Time::Now();
}

void ArcNoteModel::set_title(const std::string& title) {
  title_ = title;
  updated_at_ = base::Time::Now();
}

void ArcNoteModel::set_body(const std::string& body) {
  body_ = body;
  updated_at_ = base::Time::Now();
}

void ArcNoteModel::AppendText(const std::string& text) {
  if (text.empty()) {
    return;
  }
  if (!body_.empty() && body_.back() != '\n' && text.front() != '\n') {
    body_ += "\n";
  }
  body_ += text;
  updated_at_ = base::Time::Now();
}

void ArcNoteModel::ClearBody() {
  body_.clear();
  updated_at_ = base::Time::Now();
}

void ArcNoteModel::set_source_url(const std::string& source_url) {
  source_url_ = source_url;
  updated_at_ = base::Time::Now();
}

void ArcNoteModel::set_pinned(bool pinned) {
  is_pinned_ = pinned;
  updated_at_ = base::Time::Now();
}

bool ArcNoteModel::AddTag(const std::string& tag) {
  const std::string cleaned = TrimAscii(tag);
  if (cleaned.empty() || HasTag(cleaned)) {
    return false;
  }
  tags_.push_back(cleaned);
  updated_at_ = base::Time::Now();
  return true;
}

bool ArcNoteModel::RemoveTag(const std::string& tag) {
  const std::string lower_target = ToLowerAscii(TrimAscii(tag));
  for (auto it = tags_.begin(); it != tags_.end(); ++it) {
    if (ToLowerAscii(*it) == lower_target) {
      tags_.erase(it);
      updated_at_ = base::Time::Now();
      return true;
    }
  }
  return false;
}

bool ArcNoteModel::HasTag(const std::string& tag) const {
  const std::string lower_target = ToLowerAscii(TrimAscii(tag));
  if (lower_target.empty()) {
    return false;
  }
  for (const auto& existing : tags_) {
    if (ToLowerAscii(existing) == lower_target) {
      return true;
    }
  }
  return false;
}

size_t ArcNoteModel::WordCount() const {
  std::istringstream ss(body_);
  std::string word;
  size_t count = 0;
  while (ss >> word) {
    ++count;
  }
  return count;
}

bool ArcNoteModel::MatchesQuery(const std::string& query) const {
  const std::string q = ToLowerAscii(TrimAscii(query));
  if (q.empty()) {
    return true;
  }
  if (ToLowerAscii(title_).find(q) != std::string::npos ||
      ToLowerAscii(body_).find(q) != std::string::npos ||
      ToLowerAscii(source_url_).find(q) != std::string::npos) {
    return true;
  }
  for (const auto& t : tags_) {
    if (ToLowerAscii(t).find(q) != std::string::npos) {
      return true;
    }
  }
  return false;
}

std::string ArcNoteModel::ToJson() const {
  ArcJsonValue root(ArcJsonValue::Type::kObject);
  root.SetObjectKey("note_id", ArcJsonValue(note_id_));
  root.SetObjectKey("title", ArcJsonValue(title_));
  root.SetObjectKey("body", ArcJsonValue(body_));
  root.SetObjectKey("source_url", ArcJsonValue(source_url_));
  root.SetObjectKey("is_pinned", ArcJsonValue(is_pinned_));
  if (space_id_.has_value()) {
    root.SetObjectKey("space_id", ArcJsonValue(*space_id_));
  } else {
    root.SetObjectKey("space_id", ArcJsonValue());
  }
  root.SetObjectKey(
      "created_at_ms",
      ArcJsonValue(created_at_.InMillisecondsSinceUnixEpoch()));
  root.SetObjectKey(
      "updated_at_ms",
      ArcJsonValue(updated_at_.InMillisecondsSinceUnixEpoch()));

  ArcJsonValue tags_arr(ArcJsonValue::Type::kArray);
  for (const auto& t : tags_) {
    tags_arr.AddToArray(ArcJsonValue(t));
  }
  root.SetObjectKey("tags", std::move(tags_arr));
  return root.Serialize();
}

std::unique_ptr<ArcNoteModel> ArcNoteModel::FromJson(
    const std::string& json_str) {
  std::string err;
  ArcJsonValue root = ArcJsonValue::Parse(json_str, &err);
  if (!err.empty() || !root.is_object()) {
    return nullptr;
  }

  const ArcJsonValue* id_val = root.FindKey("note_id");
  if (!id_val || !id_val->is_string() || id_val->GetString().empty()) {
    return nullptr;
  }

  const ArcJsonValue* title_val = root.FindKey("title");
  const ArcJsonValue* body_val = root.FindKey("body");
  const std::string title =
      (title_val && title_val->is_string()) ? title_val->GetString() : "";
  const std::string body =
      (body_val && body_val->is_string()) ? body_val->GetString() : "";

  auto model =
      std::make_unique<ArcNoteModel>(id_val->GetString(), title, body);

  const ArcJsonValue* space_val = root.FindKey("space_id");
  if (space_val && space_val->is_string()) {
    model->space_id_ = space_val->GetString();
  }

  const ArcJsonValue* url_val = root.FindKey("source_url");
  if (url_val && url_val->is_string()) {
    model->source_url_ = url_val->GetString();
  }

  const ArcJsonValue* pinned_val = root.FindKey("is_pinned");
  if (pinned_val && pinned_val->is_bool()) {
    model->is_pinned_ = pinned_val->GetBool();
  }

  const ArcJsonValue* tags_val = root.FindKey("tags");
  if (tags_val && tags_val->is_array()) {
    for (const auto& tag_node : tags_val->GetArray()) {
      if (tag_node.is_string()) {
        const std::string cleaned = TrimAscii(tag_node.GetString());
        if (!cleaned.empty() && !model->HasTag(cleaned)) {
          model->tags_.push_back(cleaned);
        }
      }
    }
  }

  const ArcJsonValue* created_ms_val = root.FindKey("created_at_ms");
  if (created_ms_val && created_ms_val->is_number()) {
    model->created_at_ =
        base::Time::FromMillisecondsSinceUnixEpoch(created_ms_val->GetInt64());
  } else {
    const ArcJsonValue* created_val = root.FindKey("created_at");
    if (created_val && created_val->is_number()) {
      model->created_at_ = base::Time::FromDoubleT(created_val->GetDouble());
    }
  }

  const ArcJsonValue* updated_ms_val = root.FindKey("updated_at_ms");
  if (updated_ms_val && updated_ms_val->is_number()) {
    model->updated_at_ =
        base::Time::FromMillisecondsSinceUnixEpoch(updated_ms_val->GetInt64());
  } else {
    const ArcJsonValue* updated_val = root.FindKey("updated_at");
    if (updated_val && updated_val->is_number()) {
      model->updated_at_ = base::Time::FromDoubleT(updated_val->GetDouble());
    }
  }

  return model;
}

}  // namespace brave
