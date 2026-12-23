// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/browser/ui/arc/arc_command_bar_view.h"

#include <algorithm>
#include <utility>

#include "brave/components/arc/model/arc_sidebar_model.h"
#include "brave/components/arc/model/arc_space_model.h"
#include "brave/components/arc/model/arc_tab_item.h"
#include "brave/components/arc/rust/re_arc_rust_core.h"

namespace brave {

namespace {

std::string ToLower(std::string s) {
  std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) {
    return std::tolower(c);
  });
  return s;
}

double SubstringMatchScore(const std::string& text, const std::string& query) {
  if (query.empty()) return 0.5;
  int32_t score = 0;
  int32_t status = re_arc_fuzzy_match(query.c_str(), text.c_str(), nullptr, 0, &score);
  if (status == RE_ARC_OK && score > 0) {
    return std::min(1.0, 0.5 + (static_cast<double>(score) / 500.0));
  }
  // Fallback to substring matching if fuzzy match yields 0
  std::string lower_text = ToLower(text);
  std::string lower_query = ToLower(query);
  size_t pos = lower_text.find(lower_query);
  if (pos == 0) return 1.0;
  if (pos != std::string::npos) return 0.8;
  return 0.0;
}

}  // namespace

// ArcCommandBarController
ArcCommandBarController::ArcCommandBarController(
    ArcSidebarModel* sidebar_model,
    ArcStorageService* storage_service)
    : sidebar_model_(sidebar_model), storage_service_(storage_service) {}

ArcCommandBarController::~ArcCommandBarController() = default;

void ArcCommandBarController::Search(
    const std::string& query,
    std::function<void(std::vector<CommandBarMatch>)> callback) {
  std::vector<CommandBarMatch> all_matches;

  // 1. Open Tabs Provider
  auto tabs = QueryTabs(query);
  all_matches.insert(all_matches.end(), tabs.begin(), tabs.end());

  // 2. Internal Actions Provider
  auto actions = QueryActions(query);
  all_matches.insert(all_matches.end(), actions.begin(), actions.end());

  // 3. History Provider
  auto history = QueryHistory(query);
  all_matches.insert(all_matches.end(), history.begin(), history.end());

  // 4. Autocomplete Provider
  auto auto_comp = QueryAutocomplete(query);
  all_matches.insert(all_matches.end(), auto_comp.begin(), auto_comp.end());

  // 5. Extensions Provider
  auto exts = QueryExtensions(query);
  all_matches.insert(all_matches.end(), exts.begin(), exts.end());

  // Calculate tensor score for each match:
  // total_score = match * 0.40 + recency * 0.20 + adaptive * 0.40
  for (auto& m : all_matches) {
    auto u_it = usage_counts_.find(m.id);
    m.adaptive_score = (u_it != usage_counts_.end()) ? std::min(1.0, u_it->second * 0.5) : 0.0;
    m.total_score = (m.match_score * 0.40) + (m.recency_score * 0.20) + (m.adaptive_score * 0.40);
  }

  // Sort descending by total_score
  std::sort(all_matches.begin(), all_matches.end(), [](const CommandBarMatch& a, const CommandBarMatch& b) {
    return a.total_score > b.total_score;
  });

  if (callback) {
    callback(std::move(all_matches));
  }
}

void ArcCommandBarController::RecordSelection(const std::string& /*query*/, const std::string& match_id) {
  usage_counts_[match_id]++;
}

bool ArcCommandBarController::ExecuteMatch(const CommandBarMatch& match) {
  RecordSelection("", match.id);
  // Match execution logic
  return true;
}

std::vector<CommandBarMatch> ArcCommandBarController::QueryTabs(const std::string& query) const {
  std::vector<CommandBarMatch> results;
  if (!sidebar_model_) return results;

  for (const auto& sp : sidebar_model_->spaces()) {
    if (!sp) continue;

    auto collect_tab = [&](const ArcTabItem* tab, const std::string& kind_label, double recency) {
      if (!tab || tab->url().spec().empty()) return;
      double s1 = SubstringMatchScore(tab->title(), query);
      double s2 = SubstringMatchScore(tab->url().spec(), query);
      double score = std::max(s1, s2);
      if (score > 0.0 || query.empty()) {
        CommandBarMatch m;
        m.id = "tab:" + tab->id();
        m.title = tab->title();
        m.subtitle = "Switch to " + kind_label + " — " + sp->title();
        m.category = "tab";
        m.action_payload = tab->id();
        m.match_score = score;
        m.recency_score = recency;
        results.push_back(std::move(m));
      }
    };

    for (const auto& pinned : sp->pinned_items()) {
      collect_tab(pinned.get(), "Pinned Tab", 0.95);
    }
    for (const auto& tab : sp->today_tabs()) {
      collect_tab(tab.get(), "Tab", 0.90);
    }
  }
  return results;
}

std::vector<CommandBarMatch> ArcCommandBarController::QueryActions(const std::string& query) const {
  std::vector<CommandBarMatch> actions = {
      {"action_new_space", "New Space", "Arc Action", "action", "new_space", 0.0, 0.5, 0.0, 0.0},
      {"action_clear_tabs", "Clear Today Tabs", "Arc Action", "action", "clear_tabs", 0.0, 0.5, 0.0, 0.0},
      {"action_toggle_shields", "Toggle Brave Shields", "Arc Action", "action", "toggle_shields", 0.0, 0.5, 0.0, 0.0},
      {"action_split_right", "Split Right", "Arc Action", "action", "split_right", 0.0, 0.5, 0.0, 0.0},
      {"action_open_library", "Open Arc Library", "Arc Action", "action", "open_library", 0.0, 0.5, 0.0, 0.0},
      {"action_history", "View History", "Arc Action", "action", "history", 0.0, 0.5, 0.0, 0.0},
  };

  std::vector<CommandBarMatch> filtered;
  for (auto& act : actions) {
    double s1 = SubstringMatchScore(act.title, query);
    double s2 = SubstringMatchScore(act.id, query);
    double s3 = SubstringMatchScore(act.action_payload, query);
    double score = std::max({s1, s2, s3});
    if (score > 0.0 || query.empty()) {
      act.match_score = score;
      filtered.push_back(act);
    }
  }
  return filtered;
}

std::vector<CommandBarMatch> ArcCommandBarController::QueryHistory(const std::string& query) const {
  std::vector<CommandBarMatch> results;
  if (!query.empty()) {
    CommandBarMatch m;
    m.id = "hist:search";
    m.title = "Search History for \"" + query + "\"";
    m.subtitle = "History & Bookmarks";
    m.category = "history";
    m.match_score = 0.7;
    m.recency_score = 0.6;
    results.push_back(m);
  }
  return results;
}

std::vector<CommandBarMatch> ArcCommandBarController::QueryAutocomplete(const std::string& query) const {
  std::vector<CommandBarMatch> results;
  if (!query.empty()) {
    CommandBarMatch m;
    m.id = "search_" + query;
    m.title = query;
    m.subtitle = "Google Search or Enter URL";
    m.category = "search";
    m.match_score = 0.8;
    m.recency_score = 0.5;
    results.push_back(m);
  }
  return results;
}

std::vector<CommandBarMatch> ArcCommandBarController::QueryExtensions(const std::string& query) const {
  std::vector<CommandBarMatch> results;
  if (!query.empty() && SubstringMatchScore("Extensions", query) > 0.0) {
    CommandBarMatch m;
    m.id = "ext:manage";
    m.title = "Manage Extensions";
    m.subtitle = "Settings";
    m.category = "extension";
    m.match_score = 0.6;
    results.push_back(m);
  }
  return results;
}

// ArcCommandBarView
views::Widget* ArcCommandBarView::ShowCommandBar(
    ArcCommandBarController* controller,
    CommandBarMode mode,
    const std::string& initial_text) {
  auto widget = std::make_unique<views::Widget>();
  views::Widget::InitParams params;
  params.type = views::Widget::InitParams::TYPE_POPUP;
  params.bounds = gfx::Rect(300, 150, 680, 420);
  widget->Init(params);

  auto view = std::make_unique<ArcCommandBarView>(controller, mode, initial_text);
  widget->SetContentsView(std::move(view));
  widget->Show();
  return widget.release();
}

ArcCommandBarView::ArcCommandBarView(
    ArcCommandBarController* controller,
    CommandBarMode mode,
    const std::string& initial_text)
    : controller_(controller),
      mode_(mode),
      initial_text_(initial_text) {
  textfield_ = AddChildView(std::make_unique<views::Textfield>());
  if (mode_ == CommandBarMode::kOmnibox) {
    textfield_->SetText(initial_text_);
    textfield_->SelectAll();
  } else {
    textfield_->SetPlaceholderText("Search or enter URL...");
    if (!initial_text_.empty()) {
      textfield_->SetText(initial_text_);
    }
  }

  OnQueryChanged(textfield_->GetText());
}

void ArcCommandBarView::OnQueryChanged(const std::string& text) {
  if (controller_) {
    controller_->Search(text, [this](std::vector<CommandBarMatch> matches) {
      UpdateMatches(std::move(matches));
    });
  }
}

void ArcCommandBarView::UpdateMatches(std::vector<CommandBarMatch> matches) {
  current_matches_ = std::move(matches);
  selected_index_ = 0;

  for (auto* btn : match_buttons_) {
    (void)RemoveChildViewT(btn);
  }
  match_buttons_.clear();

  size_t max_visible = std::min(size_t{6}, current_matches_.size());
  for (size_t i = 0; i < max_visible; ++i) {
    auto btn = std::make_unique<views::Button>([this, i]() {
      selected_index_ = static_cast<int>(i);
      OnEnterPressed();
    });
    btn->SetText(current_matches_[i].title + " — " + current_matches_[i].subtitle);
    match_buttons_.push_back(AddChildView(std::move(btn)));
  }

  DeprecatedLayoutImmediately();
}

void ArcCommandBarView::SelectNextMatch() {
  if (!current_matches_.empty()) {
    selected_index_ = (selected_index_ + 1) % static_cast<int>(current_matches_.size());
  }
}

void ArcCommandBarView::SelectPrevMatch() {
  if (!current_matches_.empty()) {
    selected_index_ = (selected_index_ - 1 + static_cast<int>(current_matches_.size())) %
                      static_cast<int>(current_matches_.size());
  }
}

void ArcCommandBarView::OnEnterPressed() {
  if (!current_matches_.empty() && selected_index_ >= 0 &&
      selected_index_ < static_cast<int>(current_matches_.size())) {
    if (controller_) {
      controller_->ExecuteMatch(current_matches_[selected_index_]);
    }
    was_executed_ = true;
  }
  if (GetWidget()) {
    GetWidget()->Close();
  }
}

void ArcCommandBarView::OnEscapePressed() {
  if (GetWidget()) {
    GetWidget()->Close();
  }
}

bool ArcCommandBarView::OnKeyPressed(const ui::KeyEvent& event) {
  if (event.key_code() == ui::VKEY_RETURN) {
    OnEnterPressed();
    return true;
  }
  if (event.key_code() == ui::VKEY_ESCAPE) {
    OnEscapePressed();
    return true;
  }
  if (event.key_code() == ui::VKEY_DOWN) {
    SelectNextMatch();
    return true;
  }
  if (event.key_code() == ui::VKEY_UP) {
    SelectPrevMatch();
    return true;
  }
  return false;
}

void ArcCommandBarView::Layout(PassKey) {
  int pad = 12;
  int w = std::max(0, width() - 2 * pad);
  int input_h = 44;

  textfield_->SetBounds(pad, pad, w, input_h);

  int y = pad + input_h + 8;
  int row_h = 36;
  for (auto* btn : match_buttons_) {
    btn->SetBounds(pad, y, w, row_h);
    y += row_h + 4;
  }
}

gfx::Size ArcCommandBarView::GetPreferredSize() const {
  int h = 12 + 44 + 8 + static_cast<int>(match_buttons_.size()) * 40 + 12;
  return gfx::Size(680, std::max(120, h));
}

}  // namespace brave
