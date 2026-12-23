// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/ai/arc_max_offline_stub.h"

#include <algorithm>
#include <cctype>
#include <regex>
#include <sstream>

namespace brave {

namespace {

std::string ToLower(const std::string& in) {
  std::string out = in;
  std::transform(out.begin(), out.end(), out.begin(), [](unsigned char c) {
    return static_cast<char>(std::tolower(c));
  });
  return out;
}

std::string Trim(const std::string& s) {
  auto start = s.find_first_not_of(" \t\r\n");
  if (start == std::string::npos) return "";
  auto end = s.find_last_not_of(" \t\r\n");
  return s.substr(start, end - start + 1);
}

}  // namespace

ArcMaxOfflineStub::ArcMaxOfflineStub() = default;
ArcMaxOfflineStub::~ArcMaxOfflineStub() = default;

void ArcMaxOfflineStub::SetSimulateError(ArcMaxErrorCode error_code) {
  simulated_error_ = error_code;
}

void ArcMaxOfflineStub::SetChunkSize(size_t chunk_size) {
  chunk_size_ = chunk_size > 0 ? chunk_size : 12;
}

void ArcMaxOfflineStub::StreamResponse(ArcMaxRequestId req_id,
                                      const std::string& full_text,
                                      const std::vector<std::string>& bullets,
                                      ArcMaxStreamCallback stream_cb,
                                      ArcMaxCompleteCallback complete_cb) {
  if (simulated_error_ != ArcMaxErrorCode::kNone) {
    ArcMaxResponse err_resp;
    err_resp.request_id = req_id;
    err_resp.status = ArcMaxRequestStatus::kError;
    err_resp.error_code = simulated_error_;
    err_resp.error_message = "Simulated offline error";
    if (complete_cb) std::move(complete_cb).Run(err_resp);
    return;
  }

  // Stream text in small chunks to simulate token stream
  for (size_t i = 0; i < full_text.size(); i += chunk_size_) {
    std::string chunk = full_text.substr(i, chunk_size_);
    if (stream_cb) stream_cb.Run(chunk);
  }

  ArcMaxResponse resp;
  resp.request_id = req_id;
  resp.status = ArcMaxRequestStatus::kCompleted;
  resp.error_code = ArcMaxErrorCode::kNone;
  resp.text_content = full_text;
  resp.bullet_points = bullets;
  resp.latency = base::Milliseconds(15);

  if (complete_cb) std::move(complete_cb).Run(resp);
}

void ArcMaxOfflineStub::ExecutePreview(const ArcMaxPreviewRequest& request,
                                      ArcMaxStreamCallback stream_cb,
                                      ArcMaxCompleteCallback complete_cb) {
  std::string url_str = ToLower(request.url.spec());
  std::string title = request.page_title;
  std::string snippet = ToLower(request.page_snippet);

  std::vector<std::string> bullets;
  if (url_str.find("github") != std::string::npos || snippet.find("pull request") != std::string::npos) {
    bullets.push_back("• Pull request details code changes, review status, and branch targets.");
    bullets.push_back("• Continuous Integration (CI) checks and automated test suites passed.");
    bullets.push_back("• Discussion covers performance, architectural patterns, and approval notes.");
  } else if (url_str.find("docs") != std::string::npos || url_str.find("spec") != std::string::npos) {
    bullets.push_back("• Comprehensive technical specification and API contract documentation.");
    bullets.push_back("• Outlines architecture, state transitions, and integration invariants.");
    bullets.push_back("• Includes verification guidelines, test coverage requirements, and edge cases.");
  } else if (url_str.find("amazon") != std::string::npos || snippet.find("product") != std::string::npos) {
    bullets.push_back("• Detailed product overview, technical specifications, and key features.");
    bullets.push_back("• Pricing, customer reviews, ratings, and return policy details.");
    bullets.push_back("• Shipping availability, warranty information, and package contents.");
  } else {
    std::string b1 = "• Web resource located at " + (request.url.host().empty() ? "target domain" : request.url.host()) + ".";
    std::string b2 = "• " + (title.empty() ? "Primary content focus and navigational resources." : title);
    std::string b3 = "• Concise overview extracted under 150 words for fast 5-second preview.";
    bullets.push_back(b1);
    bullets.push_back(b2);
    bullets.push_back(b3);
  }

  std::ostringstream ss;
  for (const auto& b : bullets) {
    ss << b << "\n";
  }

  StreamResponse(request.request_id, ss.str(), bullets, stream_cb, std::move(complete_cb));
}

std::string ArcMaxOfflineStub::SanitizeTitleAlgorithmic(const std::string& raw_title,
                                                       const GURL& url) {
  if (raw_title.empty()) return "New Tab";

  std::string s = raw_title;

  // 1. Strip notification indicators: (12), [3], 5+ at start
  static const std::regex kNotifRegex(R"(^(\(\d+\)|\[\d+\]|\d+\+)\s*)");
  s = std::regex_replace(s, kNotifRegex, "");

  std::string url_str = ToLower(url.spec());

  // 2. Domain-specific heuristics
  if (url_str.find("github.com") != std::string::npos) {
    // E.g.: "Pull Request #1234 · brave/brave-browser · GitHub — Arc and Brave Integration Review"
    static const std::regex kGhPrRegex(R"(Pull Request #(\d+)[^—\-\|·]+[—\-\|·]\s*(.+))");
    std::smatch match;
    if (std::regex_search(s, match, kGhPrRegex) && match.size() >= 3) {
      std::string pr_num = match[1].str();
      std::string pr_title = Trim(match[2].str());
      auto gh_pos = pr_title.find(" · GitHub");
      if (gh_pos != std::string::npos) pr_title = pr_title.substr(0, gh_pos);
      return "PR #" + pr_num + ": " + pr_title.substr(0, 24);
    }
  }

  if (url_str.find("slack.com") != std::string::npos || s.find("Slack") != std::string::npos) {
    static const std::regex kSlackRegex(R"(Slack\s*[\|\-·—]\s*([^\|\-·—]+))");
    std::smatch match;
    if (std::regex_search(s, match, kSlackRegex) && match.size() >= 2) {
      return "Slack: " + Trim(match[1].str());
    }
  }

  if (url_str.find("amazon.") != std::string::npos || s.rfind("Amazon.com:", 0) == 0) {
    static const std::regex kAmzRegex(R"(Amazon\.com:\s*([^:\-\|·]+))");
    std::smatch match;
    if (std::regex_search(s, match, kAmzRegex) && match.size() >= 2) {
      std::string prod = Trim(match[1].str());
      return prod.substr(0, 26);
    }
  }

  if (s.rfind("Google Docs - ", 0) == 0) {
    return Trim(s.substr(14)).substr(0, 28);
  }

  // 3. General delimiter splitting: take first prominent segment
  std::vector<std::string> delims = {" — ", " - ", " | ", " · ", " : "};
  for (const auto& d : delims) {
    auto pos = s.find(d);
    if (pos != std::string::npos && pos > 3) {
      s = s.substr(0, pos);
      break;
    }
  }

  s = Trim(s);
  if (s.size() > 30) {
    s = s.substr(0, 27) + "...";
  }
  return s.empty() ? "Untitled Tab" : s;
}

void ArcMaxOfflineStub::ExecuteTidyTitle(const ArcMaxTidyTitleRequest& request,
                                        ArcMaxCompleteCallback complete_cb) {
  if (simulated_error_ != ArcMaxErrorCode::kNone) {
    ArcMaxResponse err_resp;
    err_resp.request_id = request.request_id;
    err_resp.status = ArcMaxRequestStatus::kError;
    err_resp.error_code = simulated_error_;
    err_resp.error_message = "Simulated offline error";
    if (complete_cb) std::move(complete_cb).Run(err_resp);
    return;
  }

  std::string cleaned = SanitizeTitleAlgorithmic(request.raw_title, request.url);

  ArcMaxResponse resp;
  resp.request_id = request.request_id;
  resp.status = ArcMaxRequestStatus::kCompleted;
  resp.error_code = ArcMaxErrorCode::kNone;
  resp.text_content = cleaned;
  resp.latency = base::Milliseconds(2);

  if (complete_cb) std::move(complete_cb).Run(resp);
}

void ArcMaxOfflineStub::ExecuteAskOnPage(const ArcMaxAskRequest& request,
                                        ArcMaxStreamCallback stream_cb,
                                        ArcMaxCompleteCallback complete_cb) {
  std::string q = ToLower(request.user_query);
  std::string answer;

  if (q.find("memory") != std::string::npos || q.find("ram") != std::string::npos) {
    answer = "Arc Max Service enforces 0-MB Idle RAM when inactive, allocating request-scoped buffers only during streaming.";
  } else if (q.find("boost") != std::string::npos) {
    answer = "Boosts 2.0 injects UserScript CSS/JS into isolated execution worlds with instant reload-free toggle.";
  } else if (q.find("price") != std::string::npos || q.find("cost") != std::string::npos) {
    answer = "Based on this page, the pricing options start with a free trial and standard tier at $20/month.";
  } else if (q.find("summary") != std::string::npos || q.find("what is") != std::string::npos) {
    answer = "This page provides an architectural blueprint for Re-Arc native C++ components and 0-MB idle RAM lifecycle.";
  } else if (q.find("author") != std::string::npos || q.find("who") != std::string::npos) {
    answer = "The content is authored by The Brave Authors under the Business Source License 1.1.";
  } else {
    answer = "According to the page text: '" + request.page_title + "', the system enforces strict invariants and Clean-Room isolation.";
  }

  StreamResponse(request.request_id, answer, {}, stream_cb, std::move(complete_cb));
}

}  // namespace brave
