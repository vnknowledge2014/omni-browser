// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_EASELS_ARC_NOTE_MODEL_H_
#define BRAVE_COMPONENTS_ARC_EASELS_ARC_NOTE_MODEL_H_

#include <cstddef>
#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "base/time/time.h"
#include "brave/components/arc/arc_export.h"

namespace brave {

class ARC_EXPORT ArcNoteModel {
 public:
  ArcNoteModel(const std::string& note_id,
               const std::string& title,
               const std::string& body = "");
  ~ArcNoteModel();

  ArcNoteModel(const ArcNoteModel&) = delete;
  ArcNoteModel& operator=(const ArcNoteModel&) = delete;

  const std::string& note_id() const { return note_id_; }
  const std::optional<std::string>& space_id() const { return space_id_; }
  const std::string& title() const { return title_; }
  const std::string& body() const { return body_; }
  const std::string& source_url() const { return source_url_; }
  bool is_pinned() const { return is_pinned_; }
  const std::vector<std::string>& tags() const { return tags_; }
  base::Time created_at() const { return created_at_; }
  base::Time updated_at() const { return updated_at_; }

  void set_space_id(const std::optional<std::string>& space_id);
  void set_title(const std::string& title);
  void set_body(const std::string& body);
  void AppendText(const std::string& text);
  void ClearBody();
  void set_source_url(const std::string& source_url);
  void set_pinned(bool pinned);

  bool AddTag(const std::string& tag);
  bool RemoveTag(const std::string& tag);
  bool HasTag(const std::string& tag) const;

  size_t WordCount() const;
  bool MatchesQuery(const std::string& query) const;

  std::string ToJson() const;
  static std::unique_ptr<ArcNoteModel> FromJson(const std::string& json_str);

 private:
  std::string note_id_;
  std::optional<std::string> space_id_;
  std::string title_;
  std::string body_;
  std::string source_url_;
  bool is_pinned_ = false;
  std::vector<std::string> tags_;
  base::Time created_at_;
  base::Time updated_at_;
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_EASELS_ARC_NOTE_MODEL_H_
