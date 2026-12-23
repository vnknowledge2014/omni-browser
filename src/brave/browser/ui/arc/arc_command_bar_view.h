// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_BROWSER_UI_ARC_ARC_COMMAND_BAR_VIEW_H_
#define BRAVE_BROWSER_UI_ARC_ARC_COMMAND_BAR_VIEW_H_

#include <functional>
#include <map>
#include <memory>
#include <string>
#include <vector>

#include "base/memory/raw_ptr.h"
#include "brave/components/arc/arc_export.h"
#include "ui/views/button.h"
#include "ui/views/textfield.h"
#include "ui/views/view.h"
#include "ui/views/widget.h"

namespace brave {

class ArcSidebarModel;
class ArcStorageService;

enum class CommandBarMode {
  kNewTab,  // Cmd+T
  kOmnibox  // Cmd+L
};

struct ARC_EXPORT CommandBarMatch {
  std::string id;
  std::string title;
  std::string subtitle;
  std::string category;  // "tab", "history", "action", "search", "extension"
  std::string action_payload;
  double match_score = 0.0;
  double recency_score = 0.0;
  double adaptive_score = 0.0;
  double total_score = 0.0;
};

class ARC_EXPORT ArcCommandBarController {
 public:
  ArcCommandBarController(ArcSidebarModel* sidebar_model,
                          ArcStorageService* storage_service);
  ~ArcCommandBarController();

  void Search(const std::string& query,
              std::function<void(std::vector<CommandBarMatch>)> callback);
  void RecordSelection(const std::string& query, const std::string& match_id);
  bool ExecuteMatch(const CommandBarMatch& match);

 private:
  std::vector<CommandBarMatch> QueryTabs(const std::string& query) const;
  std::vector<CommandBarMatch> QueryActions(const std::string& query) const;
  std::vector<CommandBarMatch> QueryHistory(const std::string& query) const;
  std::vector<CommandBarMatch> QueryAutocomplete(const std::string& query) const;
  std::vector<CommandBarMatch> QueryExtensions(const std::string& query) const;

  raw_ptr<ArcSidebarModel> sidebar_model_ = nullptr;
  raw_ptr<ArcStorageService> storage_service_ = nullptr;
  std::map<std::string, int> usage_counts_;
};

class ARC_EXPORT ArcCommandBarView : public views::View {
 public:
  static views::Widget* ShowCommandBar(ArcCommandBarController* controller,
                                       CommandBarMode mode,
                                       const std::string& initial_text = "");

  ArcCommandBarView(ArcCommandBarController* controller,
                    CommandBarMode mode,
                    const std::string& initial_text = "");
  ~ArcCommandBarView() override = default;

  using views::View::Layout;
  void Layout(PassKey) override;
  gfx::Size GetPreferredSize() const override;

  void OnQueryChanged(const std::string& text);
  void OnEnterPressed();
  void OnEscapePressed();
  void SelectNextMatch();
  void SelectPrevMatch();

  bool OnKeyPressed(const ui::KeyEvent& event) override;

  CommandBarMode mode() const { return mode_; }
  views::Textfield* textfield() const { return textfield_; }
  const std::vector<CommandBarMatch>& current_matches() const { return current_matches_; }
  int selected_index() const { return selected_index_; }
  bool was_executed() const { return was_executed_; }

 private:
  void UpdateMatches(std::vector<CommandBarMatch> matches);

  raw_ptr<ArcCommandBarController> controller_ = nullptr;
  CommandBarMode mode_;
  std::string initial_text_;
  raw_ptr<views::Textfield> textfield_ = nullptr;
  std::vector<CommandBarMatch> current_matches_;
  std::vector<views::Button*> match_buttons_;
  int selected_index_ = 0;
  bool was_executed_ = false;
};

}  // namespace brave

#endif  // BRAVE_BROWSER_UI_ARC_ARC_COMMAND_BAR_VIEW_H_
