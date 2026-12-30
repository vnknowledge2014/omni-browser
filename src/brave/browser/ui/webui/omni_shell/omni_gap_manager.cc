// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/browser/ui/webui/omni_shell/omni_gap_manager.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <set>
#include <utility>

#include "base/base64.h"
#include "base/functional/bind.h"
#include "base/functional/callback_helpers.h"
#include "base/json/json_reader.h"
#include "base/json/json_writer.h"
#include "base/strings/strcat.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/string_split.h"
#include "base/strings/string_util.h"
#include "base/strings/stringprintf.h"
#include "base/task/sequenced_task_runner.h"
#include "base/time/time.h"
#include "base/uuid.h"
#include "brave/browser/ui/webui/omni_shell/omni_state_store.h"
#include "chrome/browser/profiles/profile.h"
#include "content/public/browser/storage_partition.h"
#include "net/base/address_list.h"
#include "net/base/host_port_pair.h"
#include "net/base/ip_address.h"
#include "net/base/ip_endpoint.h"
#include "net/base/net_errors.h"
#include "net/base/network_anonymization_key.h"
#include "net/http/http_connection_info.h"
#include "net/http/http_request_headers.h"
#include "net/http/http_response_headers.h"
#include "net/traffic_annotation/network_traffic_annotation.h"
#include "services/network/public/cpp/resource_request.h"
#include "services/network/public/cpp/shared_url_loader_factory.h"
#include "services/network/public/cpp/simple_host_resolver.h"
#include "services/network/public/cpp/simple_url_loader.h"
#include "services/network/public/cpp/simple_url_loader_stream_consumer.h"
#include "services/network/public/mojom/fetch_api.mojom-shared.h"
#include "services/network/public/mojom/host_resolver.mojom.h"
#include "services/network/public/mojom/url_response_head.mojom.h"

namespace omni_shell {

namespace {

const void* const kOmniGapManagerKey = &kOmniGapManagerKey;
constexpr base::TimeDelta kOriginProbeCacheTtl = base::Minutes(5);
constexpr size_t kMaxGapBodyBytes = 4 * 1024 * 1024;

constexpr net::NetworkTrafficAnnotationTag kGapClientTrafficAnnotation =
    net::DefineNetworkTrafficAnnotation("omni_gap_client_request", R"(
      semantics {
        sender: "Omni Browser GraphProtocol Client"
        description:
          "Executes GraphProtocol (GAP v2.2.0) GraphQL, MCP, AG-UI, A2A, "
          "System-1 routing, or origin well-known discovery requests."
        trigger: "User action, AI chat @gap mention, or auto-probe on navigation."
        data: "GAP query/tool payloads or origin /.well-known discovery GETs."
        destination: OTHER
      }
      policy {
        cookies_allowed: NO
        setting: "Configured in Omni Settings -> GraphProtocol (GAP)."
      })");

bool HasRuntimeTuningPatch(const base::DictValue& partial) {
  return partial.contains("responseCache") ||
         partial.contains("runtimeProfile") ||
         partial.contains("fastPath") ||
         partial.contains("microBatch") ||
         partial.contains("adaptiveEngine") ||
         partial.contains("localPeers") ||
         partial.contains("cua");
}

base::DictValue BuildRuntimeExtraConfig(const base::DictValue* gap) {
  base::DictValue extra;
  if (!gap) {
    base::DictValue default_sub;
    default_sub.Set("enabled", true);
    default_sub.Set("socketPath", "");
    extra.Set("subgraphUds", std::move(default_sub));
    return extra;
  }
  if (const base::DictValue* sub =
          gap->FindDictByDottedPath("transportModes.subgraphUds")) {
    extra.Set("subgraphUds", sub->Clone());
  } else {
    base::DictValue default_sub;
    default_sub.Set("enabled", true);
    default_sub.Set("socketPath", "");
    extra.Set("subgraphUds", std::move(default_sub));
  }
  if (const base::DictValue* rt_prof = gap->FindDict("runtimeProfile")) {
    extra.Set("runtimeProfile", rt_prof->Clone());
  }
  if (const base::DictValue* fp = gap->FindDict("fastPath")) {
    extra.Set("fastPath", fp->Clone());
  }
  if (const base::DictValue* mb = gap->FindDict("microBatch")) {
    extra.Set("microBatch", mb->Clone());
  }
  if (const base::DictValue* eng = gap->FindDict("adaptiveEngine")) {
    extra.Set("adaptiveEngine", eng->Clone());
  }
  if (const base::ListValue* peers = gap->FindList("localPeers")) {
    extra.Set("localPeers", peers->Clone());
  }
  if (const base::DictValue* cua = gap->FindDict("cua")) {
    extra.Set("cua", cua->Clone());
  }
  return extra;
}

std::string NormalizeOriginString(const GURL& url) {
  if (!url.is_valid() || !url.SchemeIsHTTPOrHTTPS()) {
    return "";
  }
  std::string origin = url.DeprecatedGetOriginAsURL().spec();
  while (origin.size() > 1 && origin.back() == '/') {
    origin.pop_back();
  }
  return origin;
}

std::string NormalizeBaseUrl(std::string raw) {
  std::string trimmed(base::TrimWhitespaceASCII(raw, base::TRIM_ALL));
  while (trimmed.size() > 1 && trimmed.back() == '/') {
    trimmed.pop_back();
  }
  return trimmed;
}

std::string HttpProtocolFromResponseHead(
    const network::mojom::URLResponseHead* head) {
  if (!head) {
    return "http/1.1";
  }
  switch (net::HttpConnectionInfoToCoarse(head->connection_info)) {
    case net::HttpConnectionInfoCoarse::kQUIC:
      return "h3";
    case net::HttpConnectionInfoCoarse::kHTTP2:
      return "h2";
    case net::HttpConnectionInfoCoarse::kHTTP1:
      return "http/1.1";
    case net::HttpConnectionInfoCoarse::kOTHER:
      break;
  }
  std::string alpn = base::ToLowerASCII(head->alpn_negotiated_protocol);
  if (base::StartsWith(alpn, "h3")) {
    return "h3";
  }
  if (alpn == "h2") {
    return "h2";
  }
  return "http/1.1";
}

bool IsPubliclyRoutableRemoteIp(const net::IPAddress& raw_ip) {
  if (!raw_ip.IsValid()) {
    return false;
  }
  net::IPAddress ip = raw_ip.IsIPv4MappedIPv6()
                          ? net::ConvertIPv4MappedIPv6ToIPv4(raw_ip)
                          : raw_ip;
  if (ip.IsLoopback() || ip.IsZero() || ip.IsLinkLocal() ||
      ip.IsMulticast() || ip.IsUniqueLocalIPv6() || !ip.IsPubliclyRoutable()) {
    return false;
  }
  if (ip.IsIPv6()) {
    const net::IPAddressBytes& b = ip.bytes();
    if (b.size() != 16) {
      return false;
    }
    // Reject IPv4-compatible ::/96, discard 100::/64, doc 2001:db8::/32,
    // Teredo 2001::/32, site-local fec0::/10.
    bool first_12_zero = true;
    for (size_t i = 0; i < 12; ++i) {
      if (b[i] != 0) {
        first_12_zero = false;
        break;
      }
    }
    if (first_12_zero) {
      return false;
    }
    if (b[0] == 0x20 && b[1] == 0x01 && b[2] == 0x0d && b[3] == 0xb8) {
      return false;
    }
    if (b[0] == 0x20 && b[1] == 0x01 && b[2] == 0x00 && b[3] == 0x00) {
      return false;
    }
    if (b[0] == 0xfe && (b[1] & 0xc0) == 0xc0) {
      return false;
    }
    if (b[0] == 0x01 && b[1] == 0x00 && b[2] == 0x00 && b[3] == 0x00) {
      return false;
    }
    // 6to4 (2002::/16): validate embedded IPv4 in bytes 2..5.
    if (b[0] == 0x20 && b[1] == 0x02) {
      net::IPAddress v4(b[2], b[3], b[4], b[5]);
      return IsPubliclyRoutableRemoteIp(v4);
    }
    // NAT64 (64:ff9b::/96 or 64:ff9b:1::/48): validate embedded IPv4 in 12..15.
    if (b[0] == 0x00 && b[1] == 0x64 && b[2] == 0xff && b[3] == 0x9b) {
      net::IPAddress v4(b[12], b[13], b[14], b[15]);
      return IsPubliclyRoutableRemoteIp(v4);
    }
  }
  return true;
}

bool IsBlockedHostLiteral(std::string_view raw_host) {
  std::string h = base::ToLowerASCII(raw_host);
  while (!h.empty() && h.back() == '.') {
    h.pop_back();
  }
  if (h.empty() || h == "localhost" || h == "ip6-localhost" ||
      h == "ip6-loopback" || h == "localhost.localdomain" ||
      base::EndsWith(h, ".localhost") || base::EndsWith(h, ".local") ||
      base::EndsWith(h, ".internal")) {
    return true;
  }
  return false;
}

std::string JsonStringifyDict(const base::DictValue& d) {
  std::string out;
  base::JSONWriter::Write(d, &out);
  return out;
}

std::vector<std::string> TokenizeBm25(std::string_view text) {
  std::vector<std::string> tokens;
  std::string cur;
  for (char c : text) {
    if (base::IsAsciiAlpha(c) || base::IsAsciiDigit(c)) {
      cur.push_back(base::ToLowerASCII(c));
    } else if (!cur.empty()) {
      if (cur.size() >= 2) {
        tokens.push_back(cur);
      }
      cur.clear();
    }
  }
  if (cur.size() >= 2) {
    tokens.push_back(std::move(cur));
  }
  return tokens;
}

struct NormalizedCandidate {
  std::string id;
  std::string text;
};

std::vector<NormalizedCandidate> ExtractCandidates(const base::Value* raw) {
  std::vector<NormalizedCandidate> out;
  const base::ListValue* list = raw ? raw->GetIfList() : nullptr;
  if (!list) {
    return out;
  }
  for (const base::Value& v : *list) {
    if (v.is_string()) {
      NormalizedCandidate c;
      c.id = v.GetString();
      c.text = v.GetString();
      if (!c.id.empty()) {
        out.push_back(std::move(c));
      }
    } else if (const base::DictValue* d = v.GetIfDict()) {
      std::string id =
          d->FindString("id") ? *d->FindString("id")
                              : (d->FindString("name") ? *d->FindString("name")
                                                       : "");
      if (id.empty()) {
        continue;
      }
      std::string name =
          d->FindString("name") ? *d->FindString("name") : id;
      std::string desc = d->FindString("description")
                             ? *d->FindString("description")
                             : "";
      NormalizedCandidate c;
      c.id = id;
      c.text = base::StrCat({id, " ", name, " ", desc});
      out.push_back(std::move(c));
    }
  }
  return out;
}

base::DictValue RunDeterministicBm25Fallback(
    const std::string& intent,
    const std::vector<NormalizedCandidate>& candidates,
    double threshold,
    int64_t latency_ms,
    bool degraded,
    std::string provider_label) {
  base::DictValue out;
  out.Set("ok", true);
  out.Set("provider", provider_label);
  out.Set("degraded", degraded);
  out.Set("latencyMs", static_cast<double>(latency_ms));

  if (candidates.empty()) {
    out.Set("outcome", "ABSTAINED");
    out.Set("chosen", "");
    out.Set("scores", base::DictValue());
    return out;
  }

  std::vector<std::string> q_tokens = TokenizeBm25(intent);
  const size_t n_docs = candidates.size();
  std::vector<std::vector<std::string>> docs_tokens(n_docs);
  double avg_dl = 0.0;
  for (size_t i = 0; i < n_docs; ++i) {
    docs_tokens[i] = TokenizeBm25(candidates[i].text);
    avg_dl += static_cast<double>(docs_tokens[i].size());
  }
  avg_dl = std::max(1.0, avg_dl / static_cast<double>(n_docs));

  std::vector<double> raw_scores(n_docs, 0.0);
  const std::string intent_lower = base::ToLowerASCII(intent);
  for (size_t i = 0; i < n_docs; ++i) {
    const auto& d_toks = docs_tokens[i];
    double dl = static_cast<double>(d_toks.size());
    double score = 0.0;
    for (const std::string& qt : q_tokens) {
      size_t df = 0;
      for (size_t j = 0; j < n_docs; ++j) {
        if (std::find(docs_tokens[j].begin(), docs_tokens[j].end(), qt) !=
            docs_tokens[j].end()) {
          ++df;
        }
      }
      double idf =
          std::log((static_cast<double>(n_docs) - static_cast<double>(df) + 0.5) /
                       (static_cast<double>(df) + 0.5) +
                   1.0);
      size_t tf = static_cast<size_t>(
          std::count(d_toks.begin(), d_toks.end(), qt));
      if (tf > 0) {
        constexpr double k1 = 1.2;
        constexpr double b = 0.75;
        double num = static_cast<double>(tf) * (k1 + 1.0);
        double den =
            static_cast<double>(tf) + k1 * (1.0 - b + b * (dl / avg_dl));
        score += idf * (num / den);
      }
    }
    if (!intent_lower.empty() &&
        base::ToLowerASCII(candidates[i].id).find(intent_lower) !=
            std::string::npos) {
      score += 1.5;
    }
    raw_scores[i] = score;
  }

  double max_s = *std::max_element(raw_scores.begin(), raw_scores.end());
  std::vector<double> probs(n_docs, 0.0);
  double sum_exp = 0.0;
  for (size_t i = 0; i < n_docs; ++i) {
    probs[i] = std::exp(raw_scores[i] - max_s);
    sum_exp += probs[i];
  }
  base::DictValue scores_dict;
  size_t best_idx = 0;
  double best_p = -1.0;
  double second_p = 0.0;
  for (size_t i = 0; i < n_docs; ++i) {
    probs[i] = sum_exp > 0.0 ? (probs[i] / sum_exp) : (1.0 / n_docs);
    scores_dict.Set(candidates[i].id, probs[i]);
    if (probs[i] > best_p) {
      second_p = std::max(second_p, best_p);
      best_p = probs[i];
      best_idx = i;
    } else if (probs[i] > second_p) {
      second_p = probs[i];
    }
  }

  std::string outcome = "ABSTAINED";
  std::string chosen;
  if (max_s > 0.0 && best_p >= threshold &&
      (n_docs == 1 || (best_p - second_p) >= 0.10)) {
    outcome = "CONFIDENT";
    chosen = candidates[best_idx].id;
  } else if (max_s > 0.0 && best_p >= threshold * 0.6) {
    outcome = "AMBIGUOUS";
    chosen = candidates[best_idx].id;
  }
  out.Set("outcome", outcome);
  out.Set("chosen", chosen);
  out.Set("scores", std::move(scores_dict));
  return out;
}

constexpr char kDefaultOllamaSystem1Url[] = "http://127.0.0.1:11434";
constexpr char kDefaultOllamaSystem1Model[] = "laya:322m-multilingual-bf16";

bool IsAutoSystem1Provider(std::string_view p) {
  return p == "auto";
}

bool IsOllamaProvider(std::string_view p) {
  return p == "ollama" || p == "ollama_decision" || p == "ollama_laya";
}

bool IsLayaServeProvider(std::string_view p) {
  return p == "laya_serve" || p == "laya_v06" || p == "laya_vega";
}

bool IsReceptronLayaProvider(std::string_view p) {
  return p == "receptron_laya" || p == "laya";
}

bool IsJevLtsProvider(std::string_view p) {
  return p == "jev_lts" || p == "jev_1_16" || p == "jev_ltsafe";
}

bool IsJevProvider(std::string_view p) {
  return p == "jev" || IsJevLtsProvider(p);
}

bool IsGeminiDecision2Provider(std::string_view p) {
  return p == "gemini_decisions" || p == "gemini_decision_2";
}

bool IsGeminiProvider(std::string_view p) {
  return p == "gemini" || p == "gemini_decision_1" ||
         IsGeminiDecision2Provider(p);
}

std::string NormalizeOllamaBaseUrl(std::string url) {
  url = NormalizeBaseUrl(std::move(url));
  for (std::string_view suffix : {"/api/tags", "/v1/systemone", "/systemone",
                                  "/systemOne", "/v1"}) {
    if (base::EndsWith(url, suffix)) {
      url = NormalizeBaseUrl(url.substr(0, url.size() - suffix.size()));
      break;
    }
  }
  return url;
}

struct ParsedOllamaDecisionModel {
  std::string name;
  std::string family;
  std::optional<double> size_bytes;
  std::vector<std::string> capabilities;
  int rank = 4;
};

int ComputeOllamaDecisionRank(const std::string& name) {
  const std::string low = base::ToLowerASCII(name);
  if (base::EndsWith(low, ":cloud") || base::EndsWith(low, "-cloud")) {
    return 5;
  }
  if (base::StartsWith(low, "laya:") || low == "laya") {
    return 0;
  }
  if (base::StartsWith(low, "kev:") || low == "kev") {
    return 1;
  }
  if (base::StartsWith(low, "d3:") || low == "d3") {
    return 2;
  }
  if (base::StartsWith(low, "tev1:") || low == "tev1") {
    return 3;
  }
  return 4;
}

base::ListValue ParseOllamaTagsDecisionModels(std::string_view raw_json,
                                              std::string* first_model_out) {
  base::ListValue out;
  if (first_model_out) {
    first_model_out->clear();
  }
  auto doc = base::JSONReader::ReadDict(raw_json,
                                        base::JSON_PARSE_CHROMIUM_EXTENSIONS);
  if (!doc) {
    return out;
  }
  const base::ListValue* models = doc->FindList("models");
  if (!models) {
    return out;
  }
  std::vector<ParsedOllamaDecisionModel> parsed;
  for (const base::Value& entry_val : *models) {
    const base::DictValue* entry = entry_val.GetIfDict();
    if (!entry) {
      continue;
    }
    const std::string* name_ptr = entry->FindString("name");
    if (!name_ptr || name_ptr->empty()) {
      name_ptr = entry->FindString("model");
    }
    if (!name_ptr || name_ptr->empty()) {
      continue;
    }
    std::string name;
    base::TrimWhitespaceASCII(*name_ptr, base::TRIM_ALL, &name);
    if (name.empty()) {
      continue;
    }

    std::vector<std::string> caps;
    if (const base::ListValue* caps_list = entry->FindList("capabilities")) {
      for (const base::Value& cap_val : *caps_list) {
        if (const std::string* cap_s = cap_val.GetIfString()) {
          if (!cap_s->empty()) {
            caps.push_back(*cap_s);
          }
        }
      }
    }

    const std::string low_name = base::ToLowerASCII(name);
    bool has_decision = false;
    if (!caps.empty()) {
      for (const std::string& cap : caps) {
        if (base::EqualsCaseInsensitiveASCII(cap, "decision")) {
          has_decision = true;
          break;
        }
      }
    } else {
      has_decision = base::StartsWith(low_name, "laya:") ||
                     base::StartsWith(low_name, "kev:") ||
                     base::StartsWith(low_name, "d3:") ||
                     base::StartsWith(low_name, "tev1:") ||
                     base::StartsWith(low_name, "jev:");
    }
    if (!has_decision) {
      continue;
    }

    ParsedOllamaDecisionModel info;
    info.name = std::move(name);
    if (const std::string* fam =
            entry->FindStringByDottedPath("details.family")) {
      info.family = *fam;
    }
    info.size_bytes = entry->FindDouble("size");
    info.capabilities = std::move(caps);
    info.rank = ComputeOllamaDecisionRank(info.name);
    parsed.push_back(std::move(info));
  }

  std::sort(parsed.begin(), parsed.end(),
            [](const ParsedOllamaDecisionModel& a,
               const ParsedOllamaDecisionModel& b) {
              if (a.rank != b.rank) {
                return a.rank < b.rank;
              }
              const double sa = a.size_bytes.value_or(1e30);
              const double sb = b.size_bytes.value_or(1e30);
              if (sa != sb) {
                return sa < sb;
              }
              return a.name < b.name;
            });

  if (!parsed.empty() && first_model_out) {
    *first_model_out = parsed[0].name;
  }

  for (const auto& info : parsed) {
    base::DictValue item;
    item.Set("name", info.name);
    if (!info.family.empty()) {
      item.Set("family", info.family);
    } else {
      item.Set("family", base::Value());
    }
    if (info.size_bytes.has_value()) {
      item.Set("sizeBytes", *info.size_bytes);
    } else {
      item.Set("sizeBytes", base::Value());
    }
    base::ListValue cap_list;
    for (const std::string& cap : info.capabilities) {
      cap_list.Append(cap);
    }
    item.Set("capabilities", std::move(cap_list));
    out.Append(std::move(item));
  }
  return out;
}

std::string CanonicalSystem1Provider(std::string_view p) {
  if (IsAutoSystem1Provider(p)) {
    return "auto";
  }
  if (IsOllamaProvider(p)) {
    return "ollama";
  }
  if (IsLayaServeProvider(p)) {
    return "laya_serve";
  }
  if (IsReceptronLayaProvider(p)) {
    return "receptron_laya";
  }
  if (IsJevLtsProvider(p)) {
    return "jev_lts";
  }
  if (p == "jev") {
    return "jev";
  }
  if (IsGeminiDecision2Provider(p)) {
    return "gemini_decisions";
  }
  if (p == "gemini" || p == "gemini_decision_1") {
    return "gemini_decision_1";
  }
  return "laya_serve";
}

std::string DefaultModelForSystem1Provider(std::string_view p) {
  if (IsOllamaProvider(p) || IsAutoSystem1Provider(p)) {
    return kDefaultOllamaSystem1Model;
  }
  if (IsJevLtsProvider(p)) {
    return "jev-1.16.0";
  }
  if (IsJevProvider(p)) {
    return "jev-latest";
  }
  if (IsGeminiDecision2Provider(p)) {
    return "gemini-decision-2";
  }
  if (IsGeminiProvider(p)) {
    return "gemini-decision-1";
  }
  return "convaiinnovations/laya";
}

std::string ResolveSystem1PostUrl(std::string endpoint,
                                  std::string_view provider) {
  if (IsOllamaProvider(provider) || IsAutoSystem1Provider(provider)) {
    std::string base = NormalizeOllamaBaseUrl(std::move(endpoint));
    if (base.empty()) {
      base = kDefaultOllamaSystem1Url;
    }
    return base + "/v1/systemone";
  }
  endpoint = NormalizeBaseUrl(std::move(endpoint));
  if (endpoint.empty()) {
    return "";
  }
  if (IsLayaServeProvider(provider) || IsJevProvider(provider)) {
    if (base::EndsWith(endpoint, "/v1/systemone")) {
      return endpoint;
    }
    return endpoint + "/v1/systemone";
  }
  if (IsReceptronLayaProvider(provider)) {
    if (base::EndsWith(endpoint, "/systemOne") ||
        base::EndsWith(endpoint, "/v1/systemone")) {
      return endpoint;
    }
    return endpoint + "/systemOne";
  }
  if (IsGeminiProvider(provider)) {
    if (base::EndsWith(endpoint, "/v1beta/decisions") ||
        base::EndsWith(endpoint, "/decisions")) {
      return endpoint;
    }
    return endpoint + "/v1beta/decisions";
  }
  return endpoint;
}

base::DictValue CalibrateSystem1Probabilities(
    const std::vector<NormalizedCandidate>& candidates,
    const std::vector<double>& raw_probs,
    double threshold,
    double temperature,
    std::string_view provider,
    int64_t latency_ms) {
  const size_t n = candidates.size();
  const double safe_temp =
      (std::isfinite(temperature) && temperature > 0.05) ? temperature : 1.0;
  std::vector<double> logits(n, 0.0);
  double max_l = -1e9;
  for (size_t i = 0; i < n; ++i) {
    double p = (i < raw_probs.size()) ? raw_probs[i] : 1e-6;
    double z = std::log(std::clamp(p, 1e-6, 1.0)) / safe_temp;
    logits[i] = z;
    max_l = std::max(max_l, z);
  }
  std::vector<double> probs(n, 0.0);
  double sum = 0.0;
  for (size_t i = 0; i < n; ++i) {
    probs[i] = std::exp(logits[i] - max_l);
    sum += probs[i];
  }
  base::DictValue scores_dict;
  size_t best_idx = 0;
  double best_p = -1.0;
  double second_p = 0.0;
  for (size_t i = 0; i < n; ++i) {
    probs[i] = sum > 0.0 ? probs[i] / sum : (1.0 / std::max<size_t>(1, n));
    scores_dict.Set(candidates[i].id, probs[i]);
    if (probs[i] > best_p) {
      second_p = std::max(second_p, best_p);
      best_p = probs[i];
      best_idx = i;
    } else if (probs[i] > second_p) {
      second_p = probs[i];
    }
  }

  std::string outcome = "ABSTAINED";
  std::string chosen;
  if (best_p >= threshold && (n == 1 || (best_p - second_p) >= 0.10)) {
    outcome = "CONFIDENT";
    chosen = candidates[best_idx].id;
  } else if (best_p >= threshold * 0.6) {
    outcome = "AMBIGUOUS";
    chosen = candidates[best_idx].id;
  }

  base::DictValue out;
  out.Set("ok", true);
  out.Set("outcome", outcome);
  out.Set("chosen", chosen);
  out.Set("scores", std::move(scores_dict));
  out.Set("provider", provider);
  out.Set("degraded", false);
  out.Set("latencyMs", static_cast<double>(latency_ms));
  return out;
}

void ApplyAuthHeaders(network::ResourceRequest* req,
                      std::string_view auth_token,
                      std::string_view auth_type) {
  if (!req || auth_token.empty() || auth_type == "none") {
    return;
  }
  if (auth_type == "apiKey") {
    req->headers.SetHeader("X-API-Key", auth_token);
  } else {
    req->headers.SetHeader(net::HttpRequestHeaders::kAuthorization,
                           base::StrCat({"Bearer ", auth_token}));
  }
}

std::string ExtractSseJsonPayload(std::string_view raw_text) {
  std::string trimmed(base::TrimWhitespaceASCII(raw_text, base::TRIM_ALL));
  if (trimmed.empty() || trimmed.starts_with('{')) {
    return trimmed;
  }
  std::string last_json;
  for (std::string_view line : base::SplitStringPiece(
           trimmed, "\r\n", base::TRIM_WHITESPACE, base::SPLIT_WANT_NONEMPTY)) {
    if (line.starts_with("data:")) {
      std::string_view data_part =
          base::TrimWhitespaceASCII(line.substr(5), base::TRIM_ALL);
      if (data_part.starts_with('{')) {
        last_json = std::string(data_part);
      }
    }
  }
  return last_json.empty() ? trimmed : last_json;
}

void ParseSseFrame(std::string_view raw_block,
                   std::string* event_out,
                   std::string* raw_data_out) {
  *event_out = "message";
  std::vector<std::string_view> data_lines;
  for (std::string_view line : base::SplitStringPiece(
           raw_block, "\r\n", base::KEEP_WHITESPACE, base::SPLIT_WANT_NONEMPTY)) {
    if (line.starts_with(':')) {
      continue;
    }
    size_t colon = line.find(':');
    std::string_view field =
        (colon == std::string_view::npos) ? line : line.substr(0, colon);
    std::string_view value = (colon == std::string_view::npos)
                                 ? std::string_view()
                                 : line.substr(colon + 1);
    if (value.starts_with(' ')) {
      value.remove_prefix(1);
    }
    if (field == "event") {
      *event_out = std::string(value);
    } else if (field == "data") {
      data_lines.push_back(value);
    }
  }
  *raw_data_out = base::JoinString(data_lines, "\n");
}

base::DictValue BuildDiscoveryEvent(const std::string& tab_id,
                                    const base::DictValue& disc) {
  base::DictValue evt;
  for (const auto [k, v] : disc) {
    evt.Set(k, v.Clone());
  }
  evt.Set("type", "discovery");
  if (!tab_id.empty()) {
    evt.Set("tabId", tab_id);
  }
  evt.Set("discovery", disc.Clone());
  return evt;
}

}  // namespace

// Handles streaming SSE responses for /graphql/stream and /ag-ui.
class OmniGapManager::GapStreamJob
    : public network::SimpleURLLoaderStreamConsumer {
 public:
  enum class Mode { kGraphQlSse, kAgUiSse };

  GapStreamJob(std::string stream_id,
               Mode mode,
               std::string gateway_id,
               std::string thread_id,
               std::string public_key_b64,
               scoped_refptr<network::SharedURLLoaderFactory> url_factory,
               base::WeakPtr<OmniGapManager> owner,
               base::OnceCallback<void(base::DictValue)> agui_cb)
      : stream_id_(std::move(stream_id)),
        mode_(mode),
        gateway_id_(std::move(gateway_id)),
        thread_id_(std::move(thread_id)),
        public_key_b64_(std::move(public_key_b64)),
        url_factory_(std::move(url_factory)),
        owner_(std::move(owner)),
        agui_cb_(std::move(agui_cb)) {}

  ~GapStreamJob() override { loader_.reset(); }

  void Start(std::unique_ptr<network::ResourceRequest> req,
             std::string body_json) {
    loader_ = network::SimpleURLLoader::Create(std::move(req),
                                               kGapClientTrafficAnnotation);
    loader_->AttachStringForUpload(std::move(body_json), "application/json");
    loader_->SetAllowHttpErrorResults(true);
    loader_->SetOnResponseStartedCallback(base::BindOnce(
        [](base::WeakPtr<GapStreamJob> self,
           const GURL& final_url,
           const network::mojom::URLResponseHead& head) {
          if (self) {
            self->http_protocol_ = HttpProtocolFromResponseHead(&head);
          }
        },
        weak_factory_.GetWeakPtr()));
    loader_->DownloadAsStream(url_factory_.get(), this);
  }

  void MarkCanceled() { canceled_ = true; }

  const std::string& http_protocol() const { return http_protocol_; }

  // network::SimpleURLLoaderStreamConsumer:
  void OnDataReceived(std::string_view string_piece,
                      base::OnceClosure resume) override {
    for (char c : string_piece) {
      if (c != '\r') {
        buffer_.push_back(c);
      }
    }
    size_t sep = 0;
    while ((sep = buffer_.find("\n\n")) != std::string::npos) {
      std::string block = buffer_.substr(0, sep);
      buffer_.erase(0, sep + 2);
      ProcessBlock(block);
    }
    std::move(resume).Run();
  }

  void OnComplete(bool success) override {
    if (!buffer_.empty()) {
      ProcessBlock(buffer_);
      buffer_.clear();
    }
    if (!owner_) {
      return;
    }
    if (mode_ == Mode::kGraphQlSse) {
      base::DictValue evt;
      evt.Set("type", "stream-done");
      evt.Set("streamId", stream_id_);
      if (!thread_id_.empty()) {
        evt.Set("threadId", thread_id_);
      }
      evt.Set("ok", success && !canceled_);
      evt.Set("canceled", canceled_);
      evt.Set("httpProtocol", http_protocol_);
      if (!last_receipt_verification_.empty()) {
        evt.Set("receiptVerification", last_receipt_verification_.Clone());
      }
      owner_->EmitEvent(std::move(evt));
    } else if (agui_cb_) {
      base::DictValue res;
      res.Set("ok", success && !canceled_);
      res.Set("runId", stream_id_);
      res.Set("threadId", thread_id_);
      res.Set("events", std::move(agui_events_));
      res.Set("outcome", std::move(agui_outcome_));
      res.Set("interrupts", std::move(agui_interrupts_));
      res.Set("httpProtocol", http_protocol_);
      std::move(agui_cb_).Run(std::move(res));
    }

    std::string sid = stream_id_;
    base::WeakPtr<OmniGapManager> mgr = owner_;
    base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
        FROM_HERE,
        base::BindOnce(
            [](base::WeakPtr<OmniGapManager> m, std::string id) {
              if (m) {
                m->active_streams_.erase(id);
              }
            },
            std::move(mgr), std::move(sid)));
  }

  void OnRetry(base::OnceClosure start_retry) override {
    buffer_.clear();
    std::move(start_retry).Run();
  }

 private:
  void ProcessBlock(const std::string& block) {
    std::string trimmed(base::TrimWhitespaceASCII(block, base::TRIM_ALL));
    if (trimmed.empty() || !owner_) {
      return;
    }
    std::string ev_name;
    std::string raw_data;
    ParseSseFrame(trimmed, &ev_name, &raw_data);

    std::optional<base::DictValue> parsed_dict;
    if (!raw_data.empty()) {
      parsed_dict = base::JSONReader::ReadDict(
          raw_data, base::JSON_PARSE_CHROMIUM_EXTENSIONS);
    }

    if (mode_ == Mode::kGraphQlSse) {
      base::DictValue evt;
      evt.Set("type", "stream-chunk");
      evt.Set("streamId", stream_id_);
      evt.Set("event", ev_name);
      evt.Set("rawData", raw_data);
      if (parsed_dict) {
        if (const base::Value* rcpt =
                parsed_dict->FindByDottedPath("extensions.gap.receipt");
            rcpt && rcpt->is_dict()) {
          base::DictValue ver =
              VerifyGapExecutionReceipt(*rcpt, public_key_b64_);
          last_receipt_verification_ = ver.Clone();
          evt.Set("receiptVerification", ver.Clone());
          base::DictValue rcpt_evt;
          rcpt_evt.Set("type", "receipt-recorded");
          rcpt_evt.Set("streamId", stream_id_);
          rcpt_evt.Set("runId", stream_id_);
          rcpt_evt.Set("gatewayId", gateway_id_);
          if (!thread_id_.empty()) {
            rcpt_evt.Set("threadId", thread_id_);
          }
          rcpt_evt.Set("receipt", rcpt->Clone());
          rcpt_evt.Set("verification", std::move(ver));
          owner_->EmitEvent(std::move(rcpt_evt));
        }
        evt.Set("data", std::move(*parsed_dict));
      }
      owner_->EmitEvent(std::move(evt));
      return;
    }

    // AG-UI SSE frame handling
    if (parsed_dict) {
      agui_events_.Append(parsed_dict->Clone());

      base::DictValue agui_evt;
      agui_evt.Set("type", "agui-event");
      agui_evt.Set("runId", stream_id_);
      agui_evt.Set("gatewayId", gateway_id_);
      if (!thread_id_.empty()) {
        agui_evt.Set("threadId", thread_id_);
      }
      agui_evt.Set("event", parsed_dict->Clone());
      owner_->EmitEvent(std::move(agui_evt));

      const std::string* ev_type = parsed_dict->FindString("type");
      if (ev_type && *ev_type == "STATE_DELTA") {
        if (const base::Value* rcpt = parsed_dict->Find("receipt");
            rcpt && rcpt->is_dict()) {
          base::DictValue rcpt_evt;
          rcpt_evt.Set("type", "receipt-recorded");
          rcpt_evt.Set("runId", stream_id_);
          rcpt_evt.Set("streamId", stream_id_);
          rcpt_evt.Set("gatewayId", gateway_id_);
          if (!thread_id_.empty()) {
            rcpt_evt.Set("threadId", thread_id_);
          }
          rcpt_evt.Set("receipt", rcpt->Clone());
          rcpt_evt.Set("verification",
                       VerifyGapExecutionReceipt(*rcpt, public_key_b64_));
          owner_->EmitEvent(std::move(rcpt_evt));
        }
      }
      if (ev_type && *ev_type == "RUN_FINISHED") {
        if (const base::DictValue* out = parsed_dict->FindDict("outcome")) {
          agui_outcome_ = out->Clone();
          if (const base::ListValue* intrs = out->FindList("interrupts")) {
            agui_interrupts_ = intrs->Clone();
            for (const base::Value& iv : *intrs) {
              const base::DictValue* idict = iv.GetIfDict();
              if (!idict) {
                continue;
              }
              base::DictValue appr_evt;
              appr_evt.Set("type", "approval-required");
              appr_evt.Set("runId", stream_id_);
              appr_evt.Set("gatewayId", gateway_id_);
              appr_evt.Set("approvalId",
                           idict->FindString("id") ? *idict->FindString("id")
                                                   : "");
              appr_evt.Set("reason", idict->FindString("reason")
                                         ? *idict->FindString("reason")
                                         : "APPROVAL_REQUIRED");
              if (const base::Value* pl = idict->Find("payload")) {
                if (const base::DictValue* pl_dict = pl->GetIfDict()) {
                  for (std::string_view key :
                       {"operation", "action", "sideEffectLevel", "sideEffect",
                        "summary", "argsSummary", "origin"}) {
                    if (const std::string* s = pl_dict->FindString(key)) {
                      appr_evt.Set(key, *s);
                    }
                  }
                  if (!appr_evt.FindString("action")) {
                    if (const std::string* op =
                            appr_evt.FindString("operation")) {
                      appr_evt.Set("action", *op);
                    }
                  } else if (!appr_evt.FindString("operation")) {
                    if (const std::string* act = appr_evt.FindString("action")) {
                      appr_evt.Set("operation", *act);
                    }
                  }
                  if (const base::DictValue* ts = pl_dict->FindDict("taintState")) {
                    appr_evt.Set("taintState", ts->Clone());
                  }
                  if (std::optional<int> exp = pl_dict->FindInt("expiresInMs")) {
                    appr_evt.Set("expiresInMs", *exp);
                  }
                }
                appr_evt.Set("payload", pl->Clone());
              }
              owner_->EmitEvent(std::move(appr_evt));
            }
          }
        }
      }
    }
  }

  std::string stream_id_;
  Mode mode_;
  std::string gateway_id_;
  std::string thread_id_;
  std::string public_key_b64_;
  scoped_refptr<network::SharedURLLoaderFactory> url_factory_;
  std::unique_ptr<network::SimpleURLLoader> loader_;
  std::string buffer_;
  std::string http_protocol_ = "http/1.1";
  bool canceled_ = false;
  base::DictValue last_receipt_verification_;
  base::ListValue agui_events_;
  base::DictValue agui_outcome_;
  base::ListValue agui_interrupts_;
  base::WeakPtr<OmniGapManager> owner_;
  base::OnceCallback<void(base::DictValue)> agui_cb_;
  base::WeakPtrFactory<GapStreamJob> weak_factory_{this};
};

OmniGapManager::OriginCacheEntry::OriginCacheEntry() = default;
OmniGapManager::OriginCacheEntry::OriginCacheEntry(OriginCacheEntry&&) =
    default;
OmniGapManager::OriginCacheEntry&
OmniGapManager::OriginCacheEntry::operator=(OriginCacheEntry&&) = default;
OmniGapManager::OriginCacheEntry::~OriginCacheEntry() = default;

// static
OmniGapManager* OmniGapManager::GetForProfile(Profile* profile) {
  if (!profile) {
    return nullptr;
  }
  auto* existing =
      static_cast<OmniGapManager*>(profile->GetUserData(kOmniGapManagerKey));
  if (existing) {
    return existing;
  }
  auto created = std::make_unique<OmniGapManager>(profile);
  OmniGapManager* ptr = created.get();
  profile->SetUserData(kOmniGapManagerKey, std::move(created));
  return ptr;
}

OmniGapManager::OmniGapManager(Profile* profile)
    : profile_(profile),
      local_server_(std::make_unique<OmniGapServer>(profile, this)),
      rust_runtime_(std::make_unique<OmniGapRuntimeBridge>()) {
  if (profile_) {
    host_resolver_ = network::SimpleHostResolver::Create(base::BindRepeating(
        [](Profile* p) -> network::mojom::NetworkContext* {
          return (p && p->GetDefaultStoragePartition())
                     ? p->GetDefaultStoragePartition()->GetNetworkContext()
                     : nullptr;
        },
        base::Unretained(profile_.get())));
  }
  EnsureStartupInitialized();
}

OmniGapManager::~OmniGapManager() {
  active_streams_.clear();
  host_resolver_.reset();
  if (rust_runtime_) {
    rust_runtime_->Shutdown();
    rust_runtime_.reset();
  }
  if (local_server_) {
    local_server_->Stop();
  }
}

void OmniGapManager::DispatchBridgeHostOp(
    const std::string& op_name,
    base::DictValue args,
    base::OnceCallback<void(bool ok, base::Value result)> cb) {
  if (!local_server_) {
    base::DictValue err;
    err.Set("error", "Local browser GAP server unavailable");
    std::move(cb).Run(false, base::Value(std::move(err)));
    return;
  }
  local_server_->ExecuteBrowserOperationForBridge(op_name, std::move(args),
                                                  std::move(cb));
}

void OmniGapManager::EnsureStartupInitialized() {
  if (startup_initialized_ || !profile_ || profile_->IsOffTheRecord()) {
    startup_initialized_ = true;
    return;
  }
  startup_initialized_ = true;

  if (rust_runtime_ && !rust_runtime_->IsLoaded()) {
    base::DictValue snap =
        OmniStateStore::GetInstance()->GetCachedStateSnapshot();
    const base::DictValue* gap = snap.FindDict("gap");
    const bool cache_enabled =
        gap && gap->FindBoolByDottedPath("responseCache.enabled")
                   .value_or(false);
    rust_runtime_->Initialize(
        profile_->GetPath().AppendASCII("omni_gap_v13"), "", cache_enabled,
        base::BindRepeating(&OmniGapManager::DispatchBridgeHostOp,
                            weak_factory_.GetWeakPtr()),
        BuildRuntimeExtraConfig(gap));
  }

  OmniStateStore::GetInstance()->LoadGapConfigRedactedAsync(base::BindOnce(
      [](base::WeakPtr<OmniGapManager> self, base::DictValue gap_cfg) {
        if (!self) {
          return;
        }
        const base::DictValue* ls = gap_cfg.FindDict("localServer");
        const base::DictValue* tm = gap_cfg.FindDict("transportModes");
        const bool any_tm =
            tm && (tm->FindDict("subgraphUds") != nullptr ||
                   tm->FindBoolByDottedPath("localIpc.enabled").value_or(false) ||
                   tm->FindBoolByDottedPath("offlineLan.enabled").value_or(false) ||
                   tm->FindBoolByDottedPath("httpServer.enabled").value_or(false));
        if ((ls && ls->FindBool("enabled").value_or(false)) || any_tm) {
          self->SyncLocalServerWithConfig(gap_cfg);
        }
      },
      weak_factory_.GetWeakPtr()));
}

uint64_t OmniGapManager::AddEventObserver(EventCallback cb) {
  uint64_t id = next_observer_id_++;
  observers_[id] = std::move(cb);
  return id;
}

void OmniGapManager::RemoveEventObserver(uint64_t id) {
  observers_.erase(id);
}

void OmniGapManager::EmitEvent(base::DictValue event) {
  std::vector<EventCallback> copy;
  copy.reserve(observers_.size());
  for (const auto& [id, cb] : observers_) {
    if (cb) {
      copy.push_back(cb);
    }
  }
  for (const EventCallback& cb : copy) {
    cb.Run(event.Clone());
  }
}

void OmniGapManager::OnGapServerEvent(base::DictValue event) {
  EmitEvent(std::move(event));
}

void OmniGapManager::SealGapArtifactAsync(
    base::DictValue request,
    base::OnceCallback<void(base::DictValue)> cb) {
  if (!rust_runtime_ || !rust_runtime_->IsLoaded()) {
    base::DictValue res;
    res.Set("ok", false);
    res.Set("error",
            "Rust GAP v2.2.0 runtime not loaded for ArtifactRef sealing");
    std::move(cb).Run(std::move(res));
    return;
  }
  rust_runtime_->SealArtifactAsync(std::move(request), std::move(cb));
}

base::DictValue OmniGapManager::BuildServerStatusDict() const {
  return local_server_ ? local_server_->GetStatusDict() : base::DictValue();
}

base::DictValue OmniGapManager::BuildDiscoveriesByTabDict() const {
  base::DictValue out;
  for (const auto& [tid, disc] : discoveries_by_tab_) {
    out.Set(tid, disc.Clone());
  }
  return out;
}

void OmniGapManager::GetState(base::OnceCallback<void(base::DictValue)> cb) {
  OmniStateStore::GetInstance()->LoadGapConfigRedactedAsync(base::BindOnce(
      [](base::WeakPtr<OmniGapManager> self,
         base::OnceCallback<void(base::DictValue)> done,
         base::DictValue cfg) {
        if (!self) {
          base::DictValue res;
          res.Set("ok", true);
          res.Set("gapVersion", "2.2.0");
          res.Set("config", std::move(cfg));
          std::move(done).Run(std::move(res));
          return;
        }
        if (self->rust_runtime_ && self->rust_runtime_->IsLoaded()) {
          self->rust_runtime_->GetStatusAsync(base::BindOnce(
              [](base::WeakPtr<OmniGapManager> s2,
                 base::DictValue c,
                 base::OnceCallback<void(base::DictValue)> fin,
                 base::DictValue runtime_status) {
                base::DictValue res;
                res.Set("ok", true);
                res.Set("gapVersion", "2.2.0");
                res.Set("config", std::move(c));
                res.Set("serverStatus",
                        s2 ? s2->BuildServerStatusDict() : base::DictValue());
                res.Set("discoveriesByTab",
                        s2 ? s2->BuildDiscoveriesByTabDict()
                           : base::DictValue());
                res.Set("runtime", std::move(runtime_status));
                std::move(fin).Run(std::move(res));
              },
              self, std::move(cfg), std::move(done)));
          return;
        }
        base::DictValue res;
        res.Set("ok", true);
        res.Set("gapVersion", "2.2.0");
        res.Set("config", std::move(cfg));
        res.Set("serverStatus", self->BuildServerStatusDict());
        res.Set("discoveriesByTab", self->BuildDiscoveriesByTabDict());
        base::DictValue fallback_rt;
        fallback_rt.Set("ok", true);
        fallback_rt.Set("gapVersion", "2.2.0");
        fallback_rt.Set("runtimeEngine", "cpp-fallback-v2.0");
        res.Set("runtime", std::move(fallback_rt));
        std::move(done).Run(std::move(res));
      },
      weak_factory_.GetWeakPtr(), std::move(cb)));
}

void OmniGapManager::SaveConfig(base::DictValue partial,
                                base::OnceCallback<void(base::DictValue)> cb) {
  const bool reinit_runtime = HasRuntimeTuningPatch(partial);
  OmniStateStore::GetInstance()->SaveGapConfigAsync(
      std::move(partial),
      base::BindOnce(
          [](base::WeakPtr<OmniGapManager> self,
             bool need_reinit,
             base::OnceCallback<void(base::DictValue)> done,
             base::DictValue redacted_cfg) {
            if (!self) {
              return;
            }
            if (need_reinit && self->rust_runtime_ && self->profile_ &&
                !self->profile_->IsOffTheRecord()) {
              const bool cache_enabled =
                  redacted_cfg.FindBoolByDottedPath("responseCache.enabled")
                      .value_or(false);
              self->rust_runtime_->Initialize(
                  self->profile_->GetPath().AppendASCII("omni_gap_v13"), "",
                  cache_enabled,
                  base::BindRepeating(&OmniGapManager::DispatchBridgeHostOp,
                                      self->weak_factory_.GetWeakPtr()),
                  BuildRuntimeExtraConfig(&redacted_cfg));
            }
            self->SyncLocalServerWithConfig(redacted_cfg);
            if (self->rust_runtime_ && self->rust_runtime_->IsLoaded()) {
              self->rust_runtime_->GetStatusAsync(base::BindOnce(
                  [](base::WeakPtr<OmniGapManager> s2,
                     base::DictValue c,
                     base::OnceCallback<void(base::DictValue)> fin,
                     base::DictValue runtime_status) {
                    base::DictValue res;
                    res.Set("ok", true);
                    res.Set("gapVersion", "2.2.0");
                    res.Set("config", std::move(c));
                    res.Set("serverStatus", s2 ? s2->BuildServerStatusDict()
                                               : base::DictValue());
                    res.Set("discoveriesByTab",
                            s2 ? s2->BuildDiscoveriesByTabDict()
                               : base::DictValue());
                    res.Set("runtime", std::move(runtime_status));
                    std::move(fin).Run(std::move(res));
                  },
                  self, std::move(redacted_cfg), std::move(done)));
              return;
            }
            base::DictValue res;
            res.Set("ok", true);
            res.Set("gapVersion", "2.2.0");
            res.Set("config", std::move(redacted_cfg));
            res.Set("serverStatus", self->BuildServerStatusDict());
            res.Set("discoveriesByTab", self->BuildDiscoveriesByTabDict());
            std::move(done).Run(std::move(res));
          },
          weak_factory_.GetWeakPtr(), reinit_runtime, std::move(cb)));
}

void OmniGapManager::SyncLocalServerWithConfig(const base::DictValue& gap_cfg) {
  if (!local_server_ || !profile_ || profile_->IsOffTheRecord()) {
    return;
  }
  if (rust_runtime_ && rust_runtime_->IsLoaded()) {
    if (const base::DictValue* tm = gap_cfg.FindDict("transportModes")) {
      rust_runtime_->SetTransportModesAsync(tm->Clone(), base::DoNothing());
    }
  }
  const base::DictValue* ls = gap_cfg.FindDict("localServer");
  if (!ls) {
    return;
  }
  const bool want_enabled = ls->FindBool("enabled").value_or(false);
  const int req_port = ls->FindInt("port").value_or(0);
  const bool req_approval =
      ls->FindBool("requireApprovalForReversible").value_or(true);
  std::vector<std::string> allowed;
  if (const base::ListValue* list = ls->FindList("allowedOrigins")) {
    for (const base::Value& v : *list) {
      if (v.is_string() && !v.GetString().empty()) {
        allowed.push_back(v.GetString());
      }
    }
  }

  if (!want_enabled) {
    if (local_server_->is_running()) {
      local_server_->Stop();
    }
    return;
  }

  OmniStateStore::GetInstance()->GetOrCreateGapLocalServerRuntimeAsync(
      false,
      base::BindOnce(
          [](base::WeakPtr<OmniGapManager> self, int port,
             std::vector<std::string> origins, bool req_appr,
             OmniStateStore::GapLocalServerRuntime rt) {
            if (!self || !self->local_server_) {
              return;
            }
            if (!self->local_server_->is_running() ||
                (port > 0 && port != self->local_server_->port())) {
              self->local_server_->StartAsync(
                  port, std::move(origins), req_appr, rt.bearer_token,
                  rt.signing_seed_b64, base::DoNothing());
            } else {
              self->local_server_->UpdateConfig(
                  std::move(origins), req_appr, rt.bearer_token,
                  rt.signing_seed_b64);
            }
          },
          weak_factory_.GetWeakPtr(), req_port, std::move(allowed),
          req_approval));
}

void OmniGapManager::ServerControl(
    base::DictValue opts,
    base::OnceCallback<void(base::DictValue)> cb) {
  std::string action =
      opts.FindString("action") ? *opts.FindString("action") : "start";
  if (!local_server_) {
    base::DictValue res;
    res.Set("ok", false);
    res.Set("error", "Local server unavailable");
    std::move(cb).Run(std::move(res));
    return;
  }

  if (action == "stop") {
    local_server_->Stop();
    base::DictValue patch;
    base::DictValue ls_patch;
    ls_patch.Set("enabled", false);
    patch.Set("localServer", std::move(ls_patch));
    OmniStateStore::GetInstance()->SaveGapConfigAsync(
        std::move(patch),
        base::BindOnce(
            [](base::WeakPtr<OmniGapManager> self,
               base::OnceCallback<void(base::DictValue)> done,
               base::DictValue) {
              base::DictValue res;
              res.Set("ok", true);
              res.Set("status", self ? self->BuildServerStatusDict()
                                     : base::DictValue());
              std::move(done).Run(std::move(res));
            },
            weak_factory_.GetWeakPtr(), std::move(cb)));
    return;
  }

  const bool rotate = (action == "rotate-token");
  std::optional<int> port_opt = opts.FindInt("port");
  const base::ListValue* origins_opt = opts.FindList("allowedOrigins");

  base::DictValue patch;
  base::DictValue ls_patch;
  if (action == "start" || action == "restart") {
    ls_patch.Set("enabled", true);
  }
  if (port_opt.has_value()) {
    ls_patch.Set("port", *port_opt);
  }
  if (origins_opt) {
    ls_patch.Set("allowedOrigins", origins_opt->Clone());
  }
  patch.Set("localServer", std::move(ls_patch));

  OmniStateStore::GetInstance()->SaveGapConfigAsync(
      std::move(patch),
      base::BindOnce(
          [](base::WeakPtr<OmniGapManager> self, std::string act,
             bool rotate_tok, base::OnceCallback<void(base::DictValue)> done,
             base::DictValue) {
            if (!self) {
              return;
            }
            OmniStateStore::GetInstance()
                ->GetOrCreateGapLocalServerRuntimeAsync(
                    rotate_tok,
                    base::BindOnce(
                        [](base::WeakPtr<OmniGapManager> s2, std::string act2,
                           base::OnceCallback<void(base::DictValue)> done2,
                           OmniStateStore::GapLocalServerRuntime rt) {
                          if (!s2 || !s2->local_server_) {
                            return;
                          }
                          int port = rt.config.FindInt("port").value_or(0);
                          bool req_appr =
                              rt.config.FindBool("requireApprovalForReversible")
                                  .value_or(true);
                          std::vector<std::string> origins;
                          if (const base::ListValue* l =
                                  rt.config.FindList("allowedOrigins")) {
                            for (const base::Value& v : *l) {
                              if (v.is_string() && !v.GetString().empty()) {
                                origins.push_back(v.GetString());
                              }
                            }
                          }
                          if (act2 == "rotate-token") {
                            s2->local_server_->UpdateConfig(
                                std::move(origins), req_appr, rt.bearer_token,
                                rt.signing_seed_b64);
                            base::DictValue status = s2->BuildServerStatusDict();
                            base::DictValue evt;
                            evt.Set("type", "server-status");
                            evt.Set("status", status.Clone());
                            s2->EmitEvent(std::move(evt));
                            base::DictValue res;
                            res.Set("ok", true);
                            res.Set("status", std::move(status));
                            std::move(done2).Run(std::move(res));
                            return;
                          }
                          s2->local_server_->StartAsync(
                              port, std::move(origins), req_appr,
                              rt.bearer_token, rt.signing_seed_b64,
                              base::BindOnce(
                                  [](base::OnceCallback<void(base::DictValue)>
                                         cb3,
                                     bool ok, base::DictValue status,
                                     std::string err) {
                                    base::DictValue res;
                                    res.Set("ok", ok);
                                    res.Set("status", std::move(status));
                                    if (!err.empty()) {
                                      res.Set("error", err);
                                    }
                                    std::move(cb3).Run(std::move(res));
                                  },
                                  std::move(done2)));
                        },
                        self, act, std::move(done)));
          },
          weak_factory_.GetWeakPtr(), action, rotate, std::move(cb)));
}

void OmniGapManager::GetLocalServerToken(
    base::OnceCallback<void(base::DictValue)> cb) {
  OmniStateStore::GetInstance()->GetOrCreateGapLocalServerRuntimeAsync(
      false,
      base::BindOnce(
          [](base::WeakPtr<OmniGapManager> self,
             base::OnceCallback<void(base::DictValue)> done,
             OmniStateStore::GapLocalServerRuntime rt) {
            base::DictValue status =
                self ? self->BuildServerStatusDict() : base::DictValue();
            std::string base_url = status.FindString("baseUrl")
                                       ? *status.FindString("baseUrl")
                                       : "http://127.0.0.1:0";
            std::string mcp_url = base_url + "/mcp";
            std::string gql_url = base_url + "/graphql";

            base::DictValue headers;
            headers.Set("Authorization", "Bearer " + rt.bearer_token);
            headers.Set("MCP-Protocol-Version", "2026-07-28");

            base::DictValue entry;
            entry.Set("type", "http");
            entry.Set("url", mcp_url);
            entry.Set("headers", std::move(headers));

            base::DictValue servers;
            servers.Set("omni-browser", std::move(entry));
            base::DictValue mcp_cfg;
            mcp_cfg.Set("mcpServers", std::move(servers));

            std::string cfg_pretty;
            base::JSONWriter::WriteWithOptions(
                mcp_cfg, base::JSONWriter::OPTIONS_PRETTY_PRINT, &cfg_pretty);

            base::DictValue res;
            res.Set("ok", true);
            res.Set("token", rt.bearer_token);
            res.Set("baseUrl", base_url);
            res.Set("mcpUrl", mcp_url);
            res.Set("graphqlUrl", gql_url);
            res.Set("mcpConfigJson", cfg_pretty);
            res.Set("claudeConfigJson", cfg_pretty);
            std::move(done).Run(std::move(res));
          },
          weak_factory_.GetWeakPtr(), std::move(cb)));
}

void OmniGapManager::ResolveEndpointFromOpts(
    const base::DictValue& opts,
    base::OnceCallback<void(ResolvedEndpoint)> cb) {
  std::string gw_id =
      opts.FindString("gatewayId") ? *opts.FindString("gatewayId") : "";
  std::string explicit_url =
      opts.FindString("baseUrl") ? NormalizeBaseUrl(*opts.FindString("baseUrl"))
                                 : "";
  std::string explicit_tok =
      opts.FindString("authToken") ? *opts.FindString("authToken") : "";
  std::string explicit_type =
      opts.FindString("authType") ? *opts.FindString("authType") : "bearer";

  if (gw_id == "local" && local_server_ && local_server_->is_running()) {
    ResolvedEndpoint ep;
    ep.ok = true;
    ep.gateway_id = "local";
    ep.base_url =
        base::StringPrintf("http://127.0.0.1:%d", local_server_->port());
    ep.auth_token = local_server_->bearer_token();
    ep.public_key_b64 = local_server_->public_key_base64();
    std::move(cb).Run(std::move(ep));
    return;
  }

  if (!gw_id.empty()) {
    OmniStateStore::GetInstance()->ResolveGapGatewayRuntimeAsync(
        gw_id,
        base::BindOnce(
            [](base::WeakPtr<OmniGapManager> self, std::string gid,
               std::string fb_url, std::string fb_tok, std::string fb_type,
               base::OnceCallback<void(ResolvedEndpoint)> done,
               OmniStateStore::GapGatewayRuntime rt) {
              ResolvedEndpoint ep;
              if (rt.found) {
                ep.gateway_id = gid;
                const std::string* u = rt.gateway.FindString("baseUrl");
                ep.base_url =
                    !fb_url.empty() ? fb_url : NormalizeBaseUrl(u ? *u : "");
                ep.auth_token = !fb_tok.empty() ? fb_tok : rt.auth_token;
                const std::string* at = rt.gateway.FindString("authType");
                ep.auth_type = at && !at->empty() ? *at : fb_type;
                if (const std::string* pk =
                        rt.gateway.FindStringByDottedPath(
                            "agentCard.publicKeyBase64")) {
                  ep.public_key_b64 = *pk;
                }
                ep.ok = !ep.base_url.empty();
                if (!ep.ok) {
                  ep.error = "Gateway has empty baseUrl";
                }
              } else if (!fb_url.empty()) {
                ep.ok = true;
                ep.gateway_id = gid;
                ep.base_url = fb_url;
                ep.auth_token = fb_tok;
                ep.auth_type = fb_type;
              } else {
                ep.error = "Gateway not found: " + gid;
              }
              if (ep.ok && self && self->local_server_ &&
                  self->local_server_->is_running() &&
                  ep.base_url ==
                      base::StringPrintf("http://127.0.0.1:%d",
                                         self->local_server_->port())) {
                ep.public_key_b64 = self->local_server_->public_key_base64();
              }
              std::move(done).Run(std::move(ep));
            },
            weak_factory_.GetWeakPtr(), gw_id, explicit_url, explicit_tok,
            explicit_type, std::move(cb)));
    return;
  }

  if (!explicit_url.empty()) {
    ResolvedEndpoint ep;
    ep.ok = true;
    ep.base_url = explicit_url;
    ep.auth_token = explicit_tok;
    ep.auth_type = explicit_type;
    if (local_server_ && local_server_->is_running() &&
        explicit_url ==
            base::StringPrintf("http://127.0.0.1:%d", local_server_->port())) {
      ep.public_key_b64 = local_server_->public_key_base64();
      if (ep.auth_token.empty()) {
        ep.auth_token = local_server_->bearer_token();
      }
    }
    std::move(cb).Run(std::move(ep));
    return;
  }

  if (local_server_ && local_server_->is_running()) {
    ResolvedEndpoint ep;
    ep.ok = true;
    ep.gateway_id = "local";
    ep.base_url =
        base::StringPrintf("http://127.0.0.1:%d", local_server_->port());
    ep.auth_token = local_server_->bearer_token();
    ep.public_key_b64 = local_server_->public_key_base64();
    std::move(cb).Run(std::move(ep));
    return;
  }

  ResolvedEndpoint err_ep;
  err_ep.error = "No gatewayId or baseUrl provided";
  std::move(cb).Run(std::move(err_ep));
}

void OmniGapManager::TestGateway(
    base::DictValue opts,
    base::OnceCallback<void(base::DictValue)> cb) {
  ResolveEndpointFromOpts(
      opts,
      base::BindOnce(
          [](base::WeakPtr<OmniGapManager> self,
             base::OnceCallback<void(base::DictValue)> done,
             ResolvedEndpoint ep) {
            if (!self || !self->profile_) {
              return;
            }
            if (!ep.ok) {
              base::DictValue out;
              out.Set("ok", false);
              out.Set("reachable", false);
              out.Set("error", ep.error);
              std::move(done).Run(std::move(out));
              return;
            }
            GURL health_url(ep.base_url + "/healthz");
            if (!health_url.is_valid() || !health_url.SchemeIsHTTPOrHTTPS()) {
              base::DictValue out;
              out.Set("ok", false);
              out.Set("reachable", false);
              out.Set("error", "Invalid gateway URL");
              std::move(done).Run(std::move(out));
              return;
            }

            struct TestGather : public base::RefCounted<TestGather> {
              base::WeakPtr<OmniGapManager> mgr;
              ResolvedEndpoint endpoint;
              base::OnceCallback<void(base::DictValue)> callback;
              base::TimeTicks started_at = base::TimeTicks::Now();
              int remaining = 5;
              bool reachable = false;
              int64_t latency_ms = 0;
              std::string http_protocol = "http/1.1";
              std::string error;
              base::Value healthz;
              base::Value meta_graph;
              base::Value agent_card;
              base::Value agui_caps;
              int mcp_tool_count = 0;

              void FinishOne() {
                if (--remaining > 0 || !mgr || !callback) {
                  return;
                }
                base::DictValue out;
                out.Set("ok", reachable);
                out.Set("reachable", reachable);
                out.Set("httpProtocol", http_protocol);
                out.Set("latencyMs", static_cast<double>(latency_ms));
                if (!healthz.is_none()) {
                  out.Set("healthz", healthz.Clone());
                }
                if (!meta_graph.is_none()) {
                  out.Set("metaGraphSummary", meta_graph.Clone());
                }
                if (!agent_card.is_none()) {
                  out.Set("agentCard", agent_card.Clone());
                }
                if (!agui_caps.is_none()) {
                  out.Set("aguiCapabilities", agui_caps.Clone());
                }
                out.Set("mcpToolCount", mcp_tool_count);
                if (!reachable && !error.empty()) {
                  out.Set("error", error);
                }

                if (!endpoint.gateway_id.empty() &&
                    endpoint.gateway_id != "local") {
                  base::DictValue patch;
                  patch.Set("status", reachable ? "online" : "offline");
                  patch.Set("httpProtocol", http_protocol);
                  if (!meta_graph.is_none()) {
                    patch.Set("metaGraphSummary", meta_graph.Clone());
                  }
                  if (!agent_card.is_none()) {
                    patch.Set("agentCard", agent_card.Clone());
                  }
                  if (!agui_caps.is_none()) {
                    patch.Set("aguiCapabilities", agui_caps.Clone());
                  }
                  patch.Set("mcpToolCount", mcp_tool_count);
                  OmniStateStore::GetInstance()->UpdateGapGatewayMetadataAsync(
                      endpoint.gateway_id, std::move(patch), base::DoNothing());
                }
                std::move(callback).Run(std::move(out));
              }

             private:
              friend class base::RefCounted<TestGather>;
              ~TestGather() = default;
            };

            auto g = base::MakeRefCounted<TestGather>();
            g->mgr = self;
            g->endpoint = ep;
            g->callback = std::move(done);

            auto factory = self->profile_->GetDefaultStoragePartition()
                               ->GetURLLoaderFactoryForBrowserProcess();

            auto launch_get = [&](const std::string& path,
                                  base::OnceCallback<void(
                                      int code,
                                      const std::string& proto,
                                      std::optional<std::string> body)> cb_get) {
              auto req = std::make_unique<network::ResourceRequest>();
              req->url = GURL(ep.base_url + path);
              req->method = "GET";
              req->credentials_mode = network::mojom::CredentialsMode::kOmit;
              ApplyAuthHeaders(req.get(), ep.auth_token, ep.auth_type);
              auto loader = network::SimpleURLLoader::Create(
                  std::move(req), kGapClientTrafficAnnotation);
              loader->SetAllowHttpErrorResults(true);
              loader->SetTimeoutDuration(base::Seconds(5));
              auto* raw = loader.get();
              raw->DownloadToString(
                  factory.get(),
                  base::BindOnce(
                      [](std::unique_ptr<network::SimpleURLLoader> owned,
                         base::OnceCallback<void(int, const std::string&,
                                                 std::optional<std::string>)>
                             inner,
                         std::optional<std::string> body) {
                        int code = 0;
                        std::string proto = "http/1.1";
                        if (owned->ResponseInfo()) {
                          proto =
                              HttpProtocolFromResponseHead(owned->ResponseInfo());
                          if (owned->ResponseInfo()->headers) {
                            code =
                                owned->ResponseInfo()->headers->response_code();
                          }
                        }
                        std::move(inner).Run(code, proto, std::move(body));
                      },
                      std::move(loader), std::move(cb_get)),
                  kMaxGapBodyBytes);
            };

            // 1. /healthz
            launch_get(
                "/healthz",
                base::BindOnce(
                    [](scoped_refptr<TestGather> st, int code,
                       const std::string& proto,
                       std::optional<std::string> body) {
                      st->latency_ms =
                          (base::TimeTicks::Now() - st->started_at)
                              .InMilliseconds();
                      if (code >= 200 && code < 300 && body) {
                        st->reachable = true;
                        st->http_protocol = proto;
                        if (auto v = base::JSONReader::Read(
                                *body, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
                          st->healthz = std::move(*v);
                        }
                      } else if (code > 0) {
                        st->error = "HTTP " + base::NumberToString(code);
                      } else {
                        st->error = "Gateway unreachable";
                      }
                      st->FinishOne();
                    },
                    g));

            // 2. /.well-known/agent-card.json
            launch_get(
                "/.well-known/agent-card.json",
                base::BindOnce(
                    [](scoped_refptr<TestGather> st, int code,
                       const std::string& proto,
                       std::optional<std::string> body) {
                      if (code >= 200 && code < 300 && body) {
                        if (auto d = base::JSONReader::ReadDict(
                                *body, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
                          st->agent_card = base::Value(std::move(*d));
                        }
                      }
                      st->FinishOne();
                    },
                    g));

            // 3. /ag-ui/capabilities
            launch_get(
                "/ag-ui/capabilities",
                base::BindOnce(
                    [](scoped_refptr<TestGather> st, int code,
                       const std::string& proto,
                       std::optional<std::string> body) {
                      if (code >= 200 && code < 300 && body) {
                        if (auto d = base::JSONReader::ReadDict(
                                *body, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
                          st->agui_caps = base::Value(std::move(*d));
                        }
                      }
                      st->FinishOne();
                    },
                    g));

            // 4. POST /mcp tools/list
            {
              base::DictValue mcp_opts;
              mcp_opts.Set("baseUrl", ep.base_url);
              mcp_opts.Set("authToken", ep.auth_token);
              mcp_opts.Set("authType", ep.auth_type);
              mcp_opts.Set("method", "tools/list");
              self->McpCall(
                  std::move(mcp_opts),
                  base::BindOnce(
                      [](scoped_refptr<TestGather> st, base::DictValue res) {
                        if (res.FindBool("ok").value_or(false)) {
                          if (const base::ListValue* tools =
                                  res.FindListByDottedPath("result.tools")) {
                            st->mcp_tool_count = static_cast<int>(tools->size());
                          }
                        }
                        st->FinishOne();
                      },
                      g));
            }

            // 5. POST /graphql __metaGraph
            {
              auto req = std::make_unique<network::ResourceRequest>();
              req->url = GURL(ep.base_url + "/graphql");
              req->method = "POST";
              req->credentials_mode = network::mojom::CredentialsMode::kOmit;
              req->headers.SetHeader(
                  net::HttpRequestHeaders::kAccept,
                  "application/graphql-response+json, application/json");
              ApplyAuthHeaders(req.get(), ep.auth_token, ep.auth_type);
              base::DictValue gql_body;
              gql_body.Set("query",
                           "{ __metaGraph { name branches { id name protocol } } }");
              auto loader = network::SimpleURLLoader::Create(
                  std::move(req), kGapClientTrafficAnnotation);
              loader->AttachStringForUpload(JsonStringifyDict(gql_body),
                                            "application/json");
              loader->SetAllowHttpErrorResults(true);
              loader->SetTimeoutDuration(base::Seconds(5));
              auto* raw = loader.get();
              raw->DownloadToString(
                  factory.get(),
                  base::BindOnce(
                      [](std::unique_ptr<network::SimpleURLLoader> owned,
                         scoped_refptr<TestGather> st,
                         std::optional<std::string> body) {
                        if (body) {
                          if (auto d = base::JSONReader::ReadDict(
                                  *body, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
                            if (const base::DictValue* mg =
                                    d->FindDictByDottedPath("data.__metaGraph")) {
                              st->meta_graph = base::Value(mg->Clone());
                            } else if (const base::DictValue* mg2 =
                                           d->FindDictByDottedPath(
                                               "data.gap.metaGraph")) {
                              st->meta_graph = base::Value(mg2->Clone());
                            }
                          }
                        }
                        st->FinishOne();
                      },
                      std::move(loader), g),
                  kMaxGapBodyBytes);
            }
          },
          weak_factory_.GetWeakPtr(), std::move(cb)));
}

void OmniGapManager::Query(base::DictValue opts,
                           base::OnceCallback<void(base::DictValue)> cb) {
  std::string query_str =
      opts.FindString("query") ? *opts.FindString("query") : "";
  std::string trimmed(
      base::TrimWhitespaceASCII(query_str, base::TRIM_ALL));
  if (trimmed.empty() || trimmed.starts_with('[')) {
    base::DictValue res;
    res.Set("ok", false);
    res.Set("error", trimmed.empty()
                         ? "Missing GraphQL query"
                         : "GraphQL JSON batch arrays are rejected (GQL-063)");
    std::move(cb).Run(std::move(res));
    return;
  }

  const bool want_stream_early = opts.FindBool("stream").value_or(false);
  const std::string* req_gw = opts.FindString("gatewayId");
  const std::string* req_url = opts.FindString("baseUrl");
  const bool use_embedded =
      opts.FindBool("useEmbedded").value_or(false) ||
      (req_gw && (*req_gw == "embedded" || *req_gw == "local" ||
                  *req_gw == "local-browser")) ||
      ((!req_gw || req_gw->empty()) && (!req_url || req_url->empty()));
  if (!want_stream_early && use_embedded && rust_runtime_ &&
      rust_runtime_->IsLoaded()) {
    base::DictValue exec_req;
    exec_req.Set("query", query_str);
    if (const base::DictValue* vars = opts.FindDict("variables")) {
      exec_req.Set("variables", vars->Clone());
    }
    if (const std::string* op = opts.FindString("operationName");
        op && !op->empty()) {
      exec_req.Set("operationName", *op);
    }
    rust_runtime_->ExecuteAsync(std::move(exec_req), std::move(cb));
    return;
  }

  ResolveEndpointFromOpts(
      opts,
      base::BindOnce(
          [](base::WeakPtr<OmniGapManager> self, base::DictValue q_opts,
             base::OnceCallback<void(base::DictValue)> done,
             ResolvedEndpoint ep) {
            if (!self || !self->profile_) {
              return;
            }
            if (!ep.ok) {
              base::DictValue res;
              res.Set("ok", false);
              res.Set("error", ep.error);
              std::move(done).Run(std::move(res));
              return;
            }

            base::DictValue payload;
            payload.Set("query", *q_opts.FindString("query"));
            if (const base::DictValue* vars = q_opts.FindDict("variables")) {
              payload.Set("variables", vars->Clone());
            }
            if (const std::string* op = q_opts.FindString("operationName");
                op && !op->empty()) {
              payload.Set("operationName", *op);
            }

            base::DictValue ext = q_opts.FindDict("extensions")
                                      ? q_opts.FindDict("extensions")->Clone()
                                      : base::DictValue();
            base::DictValue* gap_ext = ext.FindDict("gap");
            if (!gap_ext) {
              ext.Set("gap", base::DictValue());
              gap_ext = ext.FindDict("gap");
            }
            if (!gap_ext->contains("version")) {
              gap_ext->Set("version", "gap/0.1");
            }
            if (!gap_ext->FindList("features")) {
              base::ListValue features;
              features.Append("tokensEstimate");
              features.Append("executionReceipt");
              gap_ext->Set("features", std::move(features));
            }
            payload.Set("extensions", std::move(ext));

            const bool want_stream = q_opts.FindBool("stream").value_or(false);
            auto factory = self->profile_->GetDefaultStoragePartition()
                               ->GetURLLoaderFactoryForBrowserProcess();

            const std::string q_thread_id =
                q_opts.FindString("threadId") ? *q_opts.FindString("threadId")
                                              : "";
            const std::string q_stream_id =
                q_opts.FindString("streamId") ? *q_opts.FindString("streamId")
                                              : "";
            const std::string q_run_id =
                q_opts.FindString("runId") ? *q_opts.FindString("runId") : "";

            if (want_stream) {
              std::string stream_id =
                  !q_stream_id.empty()
                      ? q_stream_id
                      : "gap_stream_" +
                            base::Uuid::GenerateRandomV4()
                                .AsLowercaseString()
                                .substr(0, 12);
              auto req = std::make_unique<network::ResourceRequest>();
              req->url = GURL(ep.base_url + "/graphql/stream");
              req->method = "POST";
              req->credentials_mode = network::mojom::CredentialsMode::kOmit;
              req->headers.SetHeader(net::HttpRequestHeaders::kAccept,
                                     "text/event-stream");
              ApplyAuthHeaders(req.get(), ep.auth_token, ep.auth_type);
              auto job = std::make_unique<GapStreamJob>(
                  stream_id, GapStreamJob::Mode::kGraphQlSse, ep.gateway_id,
                  q_thread_id, ep.public_key_b64, factory, self,
                  base::NullCallback());
              job->Start(std::move(req), JsonStringifyDict(payload));
              self->active_streams_[stream_id] = std::move(job);

              base::DictValue res;
              res.Set("ok", true);
              res.Set("streamId", stream_id);
              res.Set("streaming", true);
              res.Set("httpProtocol", "http/1.1");
              std::move(done).Run(std::move(res));
              return;
            }

            auto req = std::make_unique<network::ResourceRequest>();
            req->url = GURL(ep.base_url + "/graphql");
            req->method = "POST";
            req->credentials_mode = network::mojom::CredentialsMode::kOmit;
            req->headers.SetHeader(
                net::HttpRequestHeaders::kAccept,
                "application/graphql-response+json, application/json");
            ApplyAuthHeaders(req.get(), ep.auth_token, ep.auth_type);

            auto loader = network::SimpleURLLoader::Create(
                std::move(req), kGapClientTrafficAnnotation);
            loader->AttachStringForUpload(JsonStringifyDict(payload),
                                          "application/json");
            loader->SetAllowHttpErrorResults(true);
            loader->SetTimeoutDuration(base::Seconds(15));
            auto* raw = loader.get();
            raw->DownloadToString(
                factory.get(),
                base::BindOnce(
                    [](base::WeakPtr<OmniGapManager> s2,
                       std::unique_ptr<network::SimpleURLLoader> owned,
                       std::string pubkey,
                       std::string gateway_id_arg,
                       std::string stream_id_arg,
                       std::string run_id_arg,
                       std::string thread_id_arg,
                       base::OnceCallback<void(base::DictValue)> cb2,
                       std::optional<std::string> body) {
                      base::DictValue res;
                      std::string proto = HttpProtocolFromResponseHead(
                          owned->ResponseInfo());
                      int code = 0;
                      if (owned->ResponseInfo() &&
                          owned->ResponseInfo()->headers) {
                        code = owned->ResponseInfo()->headers->response_code();
                      }
                      res.Set("httpProtocol", proto);
                      if (!body) {
                        res.Set("ok", false);
                        res.Set("error", "GraphQL network request failed");
                        std::move(cb2).Run(std::move(res));
                        return;
                      }
                      std::optional<base::DictValue> doc =
                          base::JSONReader::ReadDict(
                              *body, base::JSON_PARSE_CHROMIUM_EXTENSIONS);
                      if (!doc) {
                        res.Set("ok", false);
                        res.Set("error", "Invalid GraphQL JSON response (HTTP " +
                                             base::NumberToString(code) + ")");
                        std::move(cb2).Run(std::move(res));
                        return;
                      }
                      const base::ListValue* errs = doc->FindList("errors");
                      const bool ok =
                          (code == 0 || (code >= 200 && code < 300)) &&
                          (!errs || errs->empty());
                      res.Set("ok", ok);
                      if (const base::Value* data = doc->Find("data")) {
                        res.Set("data", data->Clone());
                      }
                      if (errs) {
                        res.Set("errors", errs->Clone());
                      }
                      if (const base::DictValue* ext_out =
                              doc->FindDict("extensions")) {
                        res.Set("extensions", ext_out->Clone());
                        if (const base::Value* rcpt =
                                ext_out->FindByDottedPath("gap.receipt");
                            rcpt && rcpt->is_dict()) {
                          base::DictValue ver =
                              VerifyGapExecutionReceipt(*rcpt, pubkey);
                          res.Set("receiptVerification", ver.Clone());
                          if (s2) {
                            base::DictValue rcpt_evt;
                            rcpt_evt.Set("type", "receipt-recorded");
                            const base::DictValue* rcpt_dict = rcpt->GetIfDict();
                            std::string effective_run_id = run_id_arg;
                            if (effective_run_id.empty() && rcpt_dict) {
                              if (const std::string* r =
                                      rcpt_dict->FindString("runId")) {
                                effective_run_id = *r;
                              }
                            }
                            std::string effective_stream_id = stream_id_arg;
                            if (effective_stream_id.empty() && rcpt_dict) {
                              if (const std::string* s =
                                      rcpt_dict->FindString("streamId")) {
                                effective_stream_id = *s;
                              }
                            }
                            if (effective_run_id.empty()) {
                              effective_run_id = effective_stream_id;
                            }
                            if (effective_stream_id.empty()) {
                              effective_stream_id = effective_run_id;
                            }
                            if (!effective_run_id.empty()) {
                              rcpt_evt.Set("runId", effective_run_id);
                            }
                            if (!effective_stream_id.empty()) {
                              rcpt_evt.Set("streamId", effective_stream_id);
                            }
                            if (!gateway_id_arg.empty()) {
                              rcpt_evt.Set("gatewayId", gateway_id_arg);
                            }
                            if (!thread_id_arg.empty()) {
                              rcpt_evt.Set("threadId", thread_id_arg);
                            }
                            rcpt_evt.Set("receipt", rcpt->Clone());
                            rcpt_evt.Set("verification", std::move(ver));
                            s2->EmitEvent(std::move(rcpt_evt));
                          }
                        }
                      }
                      std::move(cb2).Run(std::move(res));
                    },
                    self, std::move(loader), ep.public_key_b64, ep.gateway_id,
                    q_stream_id, q_run_id, q_thread_id, std::move(done)),
                kMaxGapBodyBytes);
          },
          weak_factory_.GetWeakPtr(), std::move(opts), std::move(cb)));
}

void OmniGapManager::McpCall(base::DictValue opts,
                             base::OnceCallback<void(base::DictValue)> cb) {
  std::string method =
      opts.FindString("method") ? *opts.FindString("method") : "";
  if (method.empty()) {
    base::DictValue res;
    res.Set("ok", false);
    res.Set("error", "Missing MCP method");
    std::move(cb).Run(std::move(res));
    return;
  }
  base::DictValue params = opts.FindDict("params")
                               ? opts.FindDict("params")->Clone()
                               : base::DictValue();

  ResolveEndpointFromOpts(
      opts,
      base::BindOnce(
          [](base::WeakPtr<OmniGapManager> self, std::string m,
             base::DictValue p, base::OnceCallback<void(base::DictValue)> done,
             ResolvedEndpoint ep) {
            if (!self) {
              return;
            }
            if (!ep.ok) {
              base::DictValue res;
              res.Set("ok", false);
              res.Set("error", ep.error);
              std::move(done).Run(std::move(res));
              return;
            }
            self->ExecuteMcpCallWithVersion(
                std::move(ep), std::move(m), std::move(p), "2026-07-28",
                /*allow_fallback=*/true, std::move(done));
          },
          weak_factory_.GetWeakPtr(), std::move(method), std::move(params),
          std::move(cb)));
}

void OmniGapManager::ExecuteMcpCallWithVersion(
    ResolvedEndpoint ep,
    std::string method,
    base::DictValue params,
    std::string proto_version,
    bool allow_fallback,
    base::OnceCallback<void(base::DictValue)> cb) {
  if (!profile_) {
    base::DictValue res;
    res.Set("ok", false);
    res.Set("error", "Profile unavailable");
    std::move(cb).Run(std::move(res));
    return;
  }

  base::DictValue params_with_meta = params.Clone();
  if (!params_with_meta.FindDict("_meta")) {
    base::DictValue meta;
    meta.Set("io.modelcontextprotocol/protocolVersion", proto_version);
    meta.Set("io.modelcontextprotocol/clientCapabilities", base::DictValue());
    params_with_meta.Set("_meta", std::move(meta));
  }

  base::DictValue rpc_body;
  rpc_body.Set("jsonrpc", "2.0");
  rpc_body.Set("id", static_cast<int>(next_rpc_id_++));
  rpc_body.Set("method", method);
  rpc_body.Set("params", std::move(params_with_meta));

  auto req = std::make_unique<network::ResourceRequest>();
  req->url = GURL(ep.base_url + "/mcp");
  req->method = "POST";
  req->credentials_mode = network::mojom::CredentialsMode::kOmit;
  req->headers.SetHeader(net::HttpRequestHeaders::kAccept,
                         "application/json, text/event-stream");
  req->headers.SetHeader("MCP-Protocol-Version", proto_version);
  req->headers.SetHeader("Mcp-Method", method);
  if (method == "tools/call") {
    if (const std::string* tname = params.FindString("name");
        tname && !tname->empty()) {
      req->headers.SetHeader("Mcp-Name", *tname);
    }
  } else if (method == "resources/read") {
    if (const std::string* uri = params.FindString("uri");
        uri && !uri->empty()) {
      req->headers.SetHeader("Mcp-Name", *uri);
    }
  }
  ApplyAuthHeaders(req.get(), ep.auth_token, ep.auth_type);

  auto loader = network::SimpleURLLoader::Create(std::move(req),
                                                 kGapClientTrafficAnnotation);
  loader->AttachStringForUpload(JsonStringifyDict(rpc_body),
                                "application/json");
  loader->SetAllowHttpErrorResults(true);
  loader->SetTimeoutDuration(base::Seconds(12));
  auto* raw = loader.get();
  raw->DownloadToString(
      profile_->GetDefaultStoragePartition()
          ->GetURLLoaderFactoryForBrowserProcess()
          .get(),
      base::BindOnce(
          [](base::WeakPtr<OmniGapManager> self,
             std::unique_ptr<network::SimpleURLLoader> owned,
             ResolvedEndpoint endpoint, std::string m, base::DictValue p,
             std::string pv, bool can_fallback,
             base::OnceCallback<void(base::DictValue)> done,
             std::optional<std::string> body) {
            int code = 0;
            if (owned->ResponseInfo() && owned->ResponseInfo()->headers) {
              code = owned->ResponseInfo()->headers->response_code();
            }
            if (can_fallback && pv == "2026-07-28" &&
                (code == 400 || code == 406)) {
              if (self) {
                self->ExecuteMcpCallWithVersion(
                    std::move(endpoint), std::move(m), std::move(p),
                    "2025-11-25", false, std::move(done));
                return;
              }
            }
            base::DictValue res;
            res.Set("protocolVersion", pv);
            if (!body) {
              res.Set("ok", false);
              res.Set("error", "MCP network request failed");
              std::move(done).Run(std::move(res));
              return;
            }
            std::string json_str = ExtractSseJsonPayload(*body);
            std::optional<base::DictValue> env = base::JSONReader::ReadDict(
                json_str, base::JSON_PARSE_CHROMIUM_EXTENSIONS);
            if (!env) {
              res.Set("ok", false);
              res.Set("error", "Invalid MCP JSON response");
              std::move(done).Run(std::move(res));
              return;
            }
            if (const base::Value* err = env->Find("error")) {
              res.Set("ok", false);
              res.Set("error", err->Clone());
              std::move(done).Run(std::move(res));
              return;
            }
            res.Set("ok", code == 0 || (code >= 200 && code < 300));
            if (const base::Value* result = env->Find("result")) {
              res.Set("result", result->Clone());
            }
            std::move(done).Run(std::move(res));
          },
          weak_factory_.GetWeakPtr(), std::move(loader), std::move(ep),
          std::move(method), std::move(params), proto_version, allow_fallback,
          std::move(cb)),
      kMaxGapBodyBytes);
}

void OmniGapManager::SendA2aMessage(
    base::DictValue opts,
    base::OnceCallback<void(base::DictValue)> cb) {
  ResolveEndpointFromOpts(
      opts,
      base::BindOnce(
          [](base::WeakPtr<OmniGapManager> self, base::DictValue a2a_opts,
             base::OnceCallback<void(base::DictValue)> done,
             ResolvedEndpoint ep) {
            if (!self || !self->profile_) {
              return;
            }
            if (!ep.ok) {
              base::DictValue res;
              res.Set("ok", false);
              res.Set("error", ep.error);
              std::move(done).Run(std::move(res));
              return;
            }
            base::DictValue message;
            message.Set("messageId",
                        "msg_" + base::Uuid::GenerateRandomV4()
                                     .AsLowercaseString()
                                     .substr(0, 12));
            message.Set("role", "ROLE_USER");
            base::ListValue parts;
            if (const std::string* text = a2a_opts.FindString("prompt");
                text && !text->empty()) {
              base::DictValue tp;
              tp.Set("text", *text);
              parts.Append(std::move(tp));
            }
            if (const std::string* gapql = a2a_opts.FindString("gapql");
                gapql && !gapql->empty()) {
              base::DictValue dp;
              base::DictValue data_obj;
              data_obj.Set("gapql", *gapql);
              if (const base::DictValue* vars =
                      a2a_opts.FindDict("variables")) {
                data_obj.Set("variables", vars->Clone());
              }
              dp.Set("data", std::move(data_obj));
              parts.Append(std::move(dp));
            }
            message.Set("parts", std::move(parts));

            base::DictValue payload;
            payload.Set("message", std::move(message));

            auto req = std::make_unique<network::ResourceRequest>();
            req->url = GURL(ep.base_url + "/message:send");
            req->method = "POST";
            req->credentials_mode = network::mojom::CredentialsMode::kOmit;
            req->headers.SetHeader("A2A-Version", "1.0");
            req->headers.SetHeader(net::HttpRequestHeaders::kAccept,
                                   "application/a2a+json, application/json");
            ApplyAuthHeaders(req.get(), ep.auth_token, ep.auth_type);

            auto loader = network::SimpleURLLoader::Create(
                std::move(req), kGapClientTrafficAnnotation);
            loader->AttachStringForUpload(JsonStringifyDict(payload),
                                          "application/a2a+json");
            loader->SetAllowHttpErrorResults(true);
            loader->SetTimeoutDuration(base::Seconds(12));
            auto* raw = loader.get();
            raw->DownloadToString(
                self->profile_->GetDefaultStoragePartition()
                    ->GetURLLoaderFactoryForBrowserProcess()
                    .get(),
                base::BindOnce(
                    [](std::unique_ptr<network::SimpleURLLoader> owned,
                       base::OnceCallback<void(base::DictValue)> cb_a2a,
                       std::optional<std::string> body) {
                      base::DictValue out;
                      int code = 0;
                      if (owned->ResponseInfo() &&
                          owned->ResponseInfo()->headers) {
                        code = owned->ResponseInfo()->headers->response_code();
                      }
                      out.Set("httpProtocol",
                              HttpProtocolFromResponseHead(
                                  owned->ResponseInfo()));
                      if (!body) {
                        out.Set("ok", false);
                        out.Set("error", "A2A /message:send request failed");
                        std::move(cb_a2a).Run(std::move(out));
                        return;
                      }
                      if (auto doc = base::JSONReader::ReadDict(
                              *body, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
                        out.Set("ok", code == 0 || (code >= 200 && code < 300));
                        out.Set("response", std::move(*doc));
                      } else {
                        out.Set("ok", false);
                        out.Set("error", "Invalid A2A JSON response");
                      }
                      std::move(cb_a2a).Run(std::move(out));
                    },
                    std::move(loader), std::move(done)),
                kMaxGapBodyBytes);
          },
          weak_factory_.GetWeakPtr(), std::move(opts), std::move(cb)));
}

void OmniGapManager::AgUiRun(base::DictValue opts,
                             base::OnceCallback<void(base::DictValue)> cb) {
  ResolveEndpointFromOpts(
      opts,
      base::BindOnce(
          [](base::WeakPtr<OmniGapManager> self, base::DictValue ag_opts,
             base::OnceCallback<void(base::DictValue)> done,
             ResolvedEndpoint ep) {
            if (!self || !self->profile_) {
              return;
            }
            if (!ep.ok) {
              base::DictValue res;
              res.Set("ok", false);
              res.Set("error", ep.error);
              std::move(done).Run(std::move(res));
              return;
            }
            std::string thread_id =
                ag_opts.FindString("threadId") &&
                        !ag_opts.FindString("threadId")->empty()
                    ? *ag_opts.FindString("threadId")
                    : "thr_" + base::Uuid::GenerateRandomV4()
                                   .AsLowercaseString()
                                   .substr(0, 12);
            std::string run_id =
                ag_opts.FindString("runId") &&
                        !ag_opts.FindString("runId")->empty()
                    ? *ag_opts.FindString("runId")
                    : "run_" + base::Uuid::GenerateRandomV4()
                                   .AsLowercaseString()
                                   .substr(0, 12);

            base::DictValue input;
            input.Set("threadId", thread_id);
            input.Set("runId", run_id);
            input.Set("state", base::DictValue());
            base::ListValue messages;
            if (const std::string* prompt = ag_opts.FindString("prompt");
                prompt && !prompt->empty()) {
              base::DictValue msg;
              msg.Set("id", "msg_" + base::Uuid::GenerateRandomV4()
                                         .AsLowercaseString()
                                         .substr(0, 8));
              msg.Set("role", "user");
              msg.Set("content", *prompt);
              messages.Append(std::move(msg));
            }
            input.Set("messages", std::move(messages));
            input.Set("tools", base::ListValue());
            input.Set("context", base::ListValue());

            base::DictValue forwarded;
            if (const std::string* gapql = ag_opts.FindString("gapql");
                gapql && !gapql->empty()) {
              forwarded.Set("gapql", *gapql);
            }
            if (const base::DictValue* vars = ag_opts.FindDict("variables")) {
              forwarded.Set("variables", vars->Clone());
            }
            input.Set("forwardedProps", std::move(forwarded));
            if (const base::ListValue* resume = ag_opts.FindList("resume")) {
              input.Set("resume", resume->Clone());
            }

            auto req = std::make_unique<network::ResourceRequest>();
            req->url = GURL(ep.base_url + "/ag-ui");
            req->method = "POST";
            req->credentials_mode = network::mojom::CredentialsMode::kOmit;
            req->headers.SetHeader(net::HttpRequestHeaders::kAccept,
                                   "text/event-stream");
            ApplyAuthHeaders(req.get(), ep.auth_token, ep.auth_type);

            auto factory = self->profile_->GetDefaultStoragePartition()
                               ->GetURLLoaderFactoryForBrowserProcess();
            auto job = std::make_unique<GapStreamJob>(
                run_id, GapStreamJob::Mode::kAgUiSse, ep.gateway_id, thread_id,
                ep.public_key_b64, factory, self, std::move(done));
            job->Start(std::move(req), JsonStringifyDict(input));
            self->active_streams_[run_id] = std::move(job);
          },
          weak_factory_.GetWeakPtr(), std::move(opts), std::move(cb)));
}

void OmniGapManager::System1Route(
    base::DictValue opts,
    base::OnceCallback<void(base::DictValue)> cb) {
  std::string intent =
      opts.FindString("intent") ? *opts.FindString("intent") : "";
  std::vector<NormalizedCandidate> candidates =
      ExtractCandidates(opts.Find("candidates"));
  base::DictValue context = opts.FindDict("context")
                                ? opts.FindDict("context")->Clone()
                                : base::DictValue();

  OmniStateStore::GetInstance()->ResolveGapSystem1RuntimeAsync(base::BindOnce(
      [](base::WeakPtr<OmniGapManager> self, std::string user_intent,
         std::vector<NormalizedCandidate> cands, base::DictValue ctx,
         base::OnceCallback<void(base::DictValue)> done,
         OmniStateStore::GapSystem1Runtime rt) {
        const bool enabled = rt.config.FindBool("enabled").value_or(false);
        const std::string provider =
            rt.config.FindString("provider")
                ? base::ToLowerASCII(*rt.config.FindString("provider"))
                : "laya_serve";
        const std::string raw_ep =
            rt.config.FindString("endpoint") ? *rt.config.FindString("endpoint")
                                             : "";
        const std::string model =
            rt.config.FindString("model") ? *rt.config.FindString("model") : "";
        const double threshold =
            rt.config.FindDouble("confidenceThreshold").value_or(0.65);
        const int timeout_ms =
            std::clamp(rt.config.FindInt("timeoutMs").value_or(400), 100, 15000);
        const bool allow_bm25 =
            rt.config.FindBool("offlineBm25Fallback").value_or(true);
        const std::optional<double> min_conf =
            rt.config.FindDouble("minConfidence");
        const std::optional<double> max_len = rt.config.FindDouble("maxLen");

        if (!enabled || cands.empty() || !self || !self->profile_) {
          if (allow_bm25) {
            std::move(done).Run(RunDeterministicBm25Fallback(
                user_intent, cands, threshold, 1, true, "bm25-fallback"));
          } else {
            base::DictValue res;
            res.Set("ok", false);
            res.Set("outcome", "ABSTAINED");
            res.Set("chosen", "");
            res.Set("degraded", true);
            std::move(done).Run(std::move(res));
          }
          return;
        }

        auto dispatch_post = base::BindOnce(
            [](base::WeakPtr<OmniGapManager> mgr, std::string user_intent_in,
               std::vector<NormalizedCandidate> cands_in,
               base::DictValue ctx_in, std::string configured_provider,
               std::string api_key_in, double thresh_in, int timeout_in,
               bool fallback_bm25_in, std::optional<double> min_conf_in,
               std::optional<double> max_len_in,
               base::OnceCallback<void(base::DictValue)> cb_in,
               std::string eff_provider, std::string eff_endpoint,
               std::string eff_model) {
              std::string post_url =
                  ResolveSystem1PostUrl(eff_endpoint, eff_provider);
              if (post_url.empty() || !mgr || !mgr->profile_) {
                if (fallback_bm25_in) {
                  std::move(cb_in).Run(RunDeterministicBm25Fallback(
                      user_intent_in, cands_in, thresh_in, 1, true,
                      "bm25-fallback"));
                } else {
                  base::DictValue res;
                  res.Set("ok", false);
                  res.Set("outcome", "ABSTAINED");
                  res.Set("chosen", "");
                  res.Set("degraded", true);
                  std::move(cb_in).Run(std::move(res));
                }
                return;
              }

              base::DictValue criteria;
              for (const NormalizedCandidate& c : cands_in) {
                criteria.Set(c.id, c.text);
              }
              base::DictValue route_q;
              route_q.Set("type", "choice");
              route_q.Set(
                  "instructions",
                  "Select the best matching candidate for the user intent.");
              route_q.Set("criteria", std::move(criteria));
              base::DictValue questions;
              questions.Set("route", std::move(route_q));

              base::DictValue state_obj;
              state_obj.Set("intent", user_intent_in);
              state_obj.Set("context", std::move(ctx_in));
              const std::string state_json = JsonStringifyDict(state_obj);

              base::DictValue body;
              auto req = std::make_unique<network::ResourceRequest>();
              req->url = GURL(post_url);
              req->method = "POST";
              req->credentials_mode = network::mojom::CredentialsMode::kOmit;

              if (IsGeminiProvider(eff_provider)) {
                body.Set("model",
                         eff_model.empty()
                             ? DefaultModelForSystem1Provider(eff_provider)
                             : eff_model);
                body.Set("input", state_json);
                body.Set("questions", std::move(questions));
                if (!api_key_in.empty()) {
                  req->headers.SetHeader("x-goog-api-key", api_key_in);
                }
              } else {
                body.Set("model",
                         eff_model.empty()
                             ? DefaultModelForSystem1Provider(eff_provider)
                             : eff_model);
                body.Set("state", state_json);
                body.Set("questions", std::move(questions));
                if (IsLayaServeProvider(eff_provider)) {
                  if (min_conf_in.has_value() && std::isfinite(*min_conf_in) &&
                      *min_conf_in >= 0.0 && *min_conf_in <= 1.0) {
                    body.Set("min_confidence", *min_conf_in);
                  }
                  if (max_len_in.has_value() && std::isfinite(*max_len_in) &&
                      *max_len_in >= 64.0 && *max_len_in <= 131072.0) {
                    body.Set("max_len",
                             static_cast<int>(std::trunc(*max_len_in)));
                  }
                }
                if (!api_key_in.empty()) {
                  req->headers.SetHeader(net::HttpRequestHeaders::kAuthorization,
                                         "Bearer " + api_key_in);
                }
              }

              auto loader = network::SimpleURLLoader::Create(
                  std::move(req), kGapClientTrafficAnnotation);
              loader->AttachStringForUpload(JsonStringifyDict(body),
                                            "application/json");
              loader->SetAllowHttpErrorResults(true);
              const int effective_timeout_ms =
                  IsOllamaProvider(eff_provider) ? std::max(timeout_in, 5000)
                                                 : timeout_in;
              loader->SetTimeoutDuration(
                  base::Milliseconds(effective_timeout_ms));
              auto* raw = loader.get();
              base::TimeTicks started = base::TimeTicks::Now();
              raw->DownloadToString(
                  mgr->profile_->GetDefaultStoragePartition()
                      ->GetURLLoaderFactoryForBrowserProcess()
                      .get(),
                  base::BindOnce(
                      [](std::unique_ptr<network::SimpleURLLoader> owned,
                         std::string intent_copy,
                         std::vector<NormalizedCandidate> cands_copy,
                         std::string prov, std::string eff_prov, double thresh,
                         bool fallback_bm25, base::TimeTicks t0,
                         base::OnceCallback<void(base::DictValue)> cb_s1,
                         std::optional<std::string> resp_body) {
                        int64_t lat =
                            (base::TimeTicks::Now() - t0).InMilliseconds();
                        int code = 0;
                        if (owned->ResponseInfo() &&
                            owned->ResponseInfo()->headers) {
                          code = owned->ResponseInfo()->headers->response_code();
                        }
                        if (resp_body &&
                            (code == 0 || (code >= 200 && code < 300))) {
                          if (auto doc = base::JSONReader::ReadDict(
                                  *resp_body,
                                  base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
                            const base::DictValue* route_dict =
                                doc->FindDictByDottedPath("answers.route");
                            if (!route_dict) {
                              route_dict =
                                  doc->FindDictByDottedPath("decisions.route");
                            }
                            const base::DictValue* probs_dict =
                                route_dict ? route_dict->FindDict("probabilities")
                                           : nullptr;
                            if (probs_dict) {
                              std::vector<double> p_vec;
                              p_vec.reserve(cands_copy.size());
                              for (const auto& c : cands_copy) {
                                p_vec.push_back(
                                    probs_dict->FindDouble(c.id).value_or(1e-6));
                              }
                              base::DictValue cal =
                                  CalibrateSystem1Probabilities(
                                      cands_copy, p_vec, thresh, 1.0, prov, lat);
                              cal.Set("canonicalProvider",
                                      CanonicalSystem1Provider(prov));
                              cal.Set("effectiveProvider",
                                      CanonicalSystem1Provider(eff_prov));
                              if (const std::string* m_echo =
                                      doc->FindString("model")) {
                                cal.Set("model", *m_echo);
                              } else if (const std::string* m_id =
                                             doc->FindString("model_id")) {
                                cal.Set("model", *m_id);
                              }
                              if (const std::string* r_mod =
                                      doc->FindStringByDottedPath(
                                          "routing.model")) {
                                cal.Set("routingModel", *r_mod);
                              }
                              if (std::optional<double> ac =
                                      route_dict->FindDouble(
                                          "answer_confidence")) {
                                cal.Set("answerConfidence", *ac);
                              } else if (std::optional<double> c =
                                             route_dict->FindDouble(
                                                 "confidence")) {
                                cal.Set("answerConfidence", *c);
                              }
                              const bool abstain_flag =
                                  route_dict->FindBool("abstain").value_or(
                                      false);
                              if (route_dict->FindBool("abstain").has_value()) {
                                cal.Set("abstain", abstain_flag);
                              }
                              if (std::optional<bool> ub =
                                      route_dict->FindBool("unbound")) {
                                cal.Set("unbound", *ub);
                              }
                              const std::string* abstention_str =
                                  route_dict->FindString("abstention");
                              if (abstention_str) {
                                cal.Set("abstention", *abstention_str);
                              }
                              const std::string* route_reason =
                                  route_dict->FindString("route_reason");
                              if (route_reason) {
                                cal.Set("routeReason", *route_reason);
                              }
                              if (const base::ListValue* pset =
                                      route_dict->FindList("prediction_set")) {
                                cal.Set("predictionSet", pset->Clone());
                              }
                              if (std::optional<bool> trunc =
                                      doc->FindBoolByDottedPath(
                                          "usage.truncated")) {
                                cal.Set("truncated", *trunc);
                              }
                              if (std::optional<double> dropped =
                                      doc->FindDoubleByDottedPath(
                                          "usage.state_tokens_dropped")) {
                                cal.Set("stateTokensDropped", *dropped);
                              } else if (std::optional<double> dropped_camel =
                                             doc->FindDoubleByDottedPath(
                                                 "usage.stateTokensDropped")) {
                                cal.Set("stateTokensDropped", *dropped_camel);
                              }
                              if (abstain_flag ||
                                  (abstention_str &&
                                   *abstention_str == "abstained")) {
                                cal.Set("outcome", "ABSTAINED");
                                cal.Set("chosen", "");
                                cal.Set("reason", route_reason
                                                      ? *route_reason
                                                      : "PROVIDER_ABSTAINED");
                              }
                              std::move(cb_s1).Run(std::move(cal));
                              return;
                            }
                          }
                        }
                        if (fallback_bm25) {
                          std::move(cb_s1).Run(RunDeterministicBm25Fallback(
                              intent_copy, cands_copy, thresh, lat, true,
                              "bm25-fallback"));
                        } else {
                          base::DictValue fail;
                          fail.Set("ok", false);
                          fail.Set("outcome", "ABSTAINED");
                          fail.Set("chosen", "");
                          fail.Set("provider", prov);
                          fail.Set("effectiveProvider",
                                   CanonicalSystem1Provider(eff_prov));
                          fail.Set("degraded", true);
                          fail.Set("latencyMs", static_cast<double>(lat));
                          std::move(cb_s1).Run(std::move(fail));
                        }
                      },
                      std::move(loader), user_intent_in, std::move(cands_in),
                      configured_provider, eff_provider,
                      thresh_in, fallback_bm25_in, started, std::move(cb_in)),
                  kMaxGapBodyBytes);
            },
            self, user_intent, std::move(cands), std::move(ctx), provider,
            rt.api_key, threshold, timeout_ms, allow_bm25, min_conf, max_len,
            std::move(done));

        if (IsAutoSystem1Provider(provider) ||
            (IsOllamaProvider(provider) && model.empty())) {
          const std::string ollama_base =
              raw_ep.empty() ? std::string(kDefaultOllamaSystem1Url)
                             : NormalizeOllamaBaseUrl(raw_ep);
          auto tags_req = std::make_unique<network::ResourceRequest>();
          tags_req->url = GURL(ollama_base + "/api/tags");
          tags_req->method = "GET";
          tags_req->credentials_mode = network::mojom::CredentialsMode::kOmit;
          auto tags_loader = network::SimpleURLLoader::Create(
              std::move(tags_req), kGapClientTrafficAnnotation);
          tags_loader->SetAllowHttpErrorResults(true);
          tags_loader->SetTimeoutDuration(base::Milliseconds(800));
          auto* raw_tags = tags_loader.get();
          raw_tags->DownloadToString(
              self->profile_->GetDefaultStoragePartition()
                  ->GetURLLoaderFactoryForBrowserProcess()
                  .get(),
              base::BindOnce(
                  [](std::unique_ptr<network::SimpleURLLoader> owned,
                     std::string prov_in, std::string raw_ep_in,
                     std::string model_in, std::string ollama_base_in,
                     base::OnceCallback<void(std::string, std::string,
                                             std::string)> next,
                     std::optional<std::string> body) {
                    std::string first_model;
                    if (body && owned->ResponseInfo() &&
                        owned->ResponseInfo()->headers) {
                      const int code =
                          owned->ResponseInfo()->headers->response_code();
                      if (code >= 200 && code < 300) {
                        ParseOllamaTagsDecisionModels(*body, &first_model);
                      }
                    }
                    if (!first_model.empty()) {
                      std::move(next).Run(
                          "ollama", ollama_base_in,
                          model_in.empty() ? first_model : model_in);
                      return;
                    }
                    if (IsOllamaProvider(prov_in)) {
                      std::move(next).Run(
                          "ollama", ollama_base_in,
                          model_in.empty()
                              ? std::string(kDefaultOllamaSystem1Model)
                              : model_in);
                      return;
                    }
                    std::string fallback_ep =
                        (!raw_ep_in.empty() &&
                         raw_ep_in.find(":11434") == std::string::npos)
                            ? raw_ep_in
                            : "http://127.0.0.1:8787";
                    std::move(next).Run(
                        "laya_serve", fallback_ep,
                        model_in.empty() ? "convaiinnovations/laya" : model_in);
                  },
                  std::move(tags_loader), provider, raw_ep, model, ollama_base,
                  std::move(dispatch_post)),
              kMaxGapBodyBytes);
          return;
        }

        std::move(dispatch_post).Run(provider, raw_ep, model);
      },
      weak_factory_.GetWeakPtr(), std::move(intent), std::move(candidates),
      std::move(context), std::move(cb)));
}

void OmniGapManager::GetSystem1Status(
    base::DictValue opts,
    base::OnceCallback<void(base::DictValue)> cb) {
  OmniStateStore::GetInstance()->ResolveGapSystem1RuntimeAsync(base::BindOnce(
      [](base::WeakPtr<OmniGapManager> self, base::DictValue override_opts,
         base::OnceCallback<void(base::DictValue)> done,
         OmniStateStore::GapSystem1Runtime rt) {
        if (!self || !self->profile_) {
          base::DictValue err;
          err.Set("ok", false);
          err.Set("errorDetail", "profile_unavailable");
          std::move(done).Run(std::move(err));
          return;
        }
        const bool enabled = rt.config.FindBool("enabled").value_or(false);
        std::string provider =
            rt.config.FindString("provider")
                ? base::ToLowerASCII(*rt.config.FindString("provider"))
                : "laya_serve";
        if (const std::string* p_ov = override_opts.FindString("provider");
            p_ov && !p_ov->empty()) {
          provider = base::ToLowerASCII(*p_ov);
        }
        std::string raw_ep =
            rt.config.FindString("endpoint") ? *rt.config.FindString("endpoint")
                                             : "";
        if (const std::string* ep_ov = override_opts.FindString("endpoint")) {
          raw_ep = *ep_ov;
        }
        std::string model =
            rt.config.FindString("model") ? *rt.config.FindString("model") : "";
        if (const std::string* m_ov = override_opts.FindString("model")) {
          model = *m_ov;
        }
        const bool do_probe = override_opts.FindBool("probe").value_or(false);
        const int timeout_ms = std::clamp(
            override_opts.FindInt("timeoutMs")
                .value_or(rt.config.FindInt("timeoutMs").value_or(1200)),
            100, 15000);
        const bool has_api_key =
            !rt.api_key.empty() ||
            rt.config.FindBool("hasApiKey").value_or(false);
        const std::string canonical_prov = CanonicalSystem1Provider(provider);
        const std::string ollama_base =
            ((IsOllamaProvider(canonical_prov) ||
              IsAutoSystem1Provider(canonical_prov)) &&
             !raw_ep.empty())
                ? NormalizeOllamaBaseUrl(raw_ep)
                : std::string(kDefaultOllamaSystem1Url);

        auto req = std::make_unique<network::ResourceRequest>();
        req->url = GURL(ollama_base + "/api/tags");
        req->method = "GET";
        req->credentials_mode = network::mojom::CredentialsMode::kOmit;
        auto loader = network::SimpleURLLoader::Create(
            std::move(req), kGapClientTrafficAnnotation);
        loader->SetAllowHttpErrorResults(true);
        loader->SetTimeoutDuration(base::Milliseconds(1200));
        auto* raw = loader.get();
        raw->DownloadToString(
            self->profile_->GetDefaultStoragePartition()
                ->GetURLLoaderFactoryForBrowserProcess()
                .get(),
            base::BindOnce(
                [](base::WeakPtr<OmniGapManager> mgr,
                   std::unique_ptr<network::SimpleURLLoader> owned,
                   bool enabled_in, std::string canonical_in,
                   std::string raw_ep_in, std::string model_in,
                   std::string ollama_base_in, bool has_key_in,
                   std::string api_key_in, bool probe_in, int timeout_in,
                   base::OnceCallback<void(base::DictValue)> cb_out,
                   std::optional<std::string> body) {
                  bool ollama_reachable = false;
                  std::string first_model;
                  base::ListValue models_list;
                  if (body && owned->ResponseInfo() &&
                      owned->ResponseInfo()->headers) {
                    const int code =
                        owned->ResponseInfo()->headers->response_code();
                    if (code >= 200 && code < 300) {
                      ollama_reachable = true;
                      models_list =
                          ParseOllamaTagsDecisionModels(*body, &first_model);
                    }
                  }

                  std::string eff_prov = canonical_in;
                  std::string eff_ep =
                      raw_ep_in.empty() ? "http://127.0.0.1:8787" : raw_ep_in;
                  std::string eff_model =
                      model_in.empty()
                          ? DefaultModelForSystem1Provider(canonical_in)
                          : model_in;

                  if (IsOllamaProvider(canonical_in)) {
                    eff_prov = "ollama";
                    eff_ep = ollama_base_in;
                    eff_model = model_in.empty()
                                    ? (first_model.empty()
                                           ? std::string(
                                                 kDefaultOllamaSystem1Model)
                                           : first_model)
                                    : model_in;
                  } else if (IsAutoSystem1Provider(canonical_in)) {
                    if (ollama_reachable && !models_list.empty()) {
                      eff_prov = "ollama";
                      eff_ep = ollama_base_in;
                      eff_model = model_in.empty() ? first_model : model_in;
                    } else {
                      eff_prov = "laya_serve";
                      eff_ep =
                          (!raw_ep_in.empty() &&
                           raw_ep_in.find(":11434") == std::string::npos)
                              ? raw_ep_in
                              : "http://127.0.0.1:8787";
                      eff_model = model_in.empty() ? "convaiinnovations/laya"
                                                   : model_in;
                    }
                  }

                  const bool installed = IsOllamaProvider(canonical_in)
                                             ? !models_list.empty()
                                             : true;

                  base::DictValue status;
                  status.Set("ok", true);
                  status.Set("enabled", enabled_in);
                  status.Set("installed", installed);
                  status.Set("provider", canonical_in);
                  status.Set("effectiveProvider", eff_prov);
                  status.Set("endpoint", raw_ep_in);
                  status.Set("effectiveEndpoint", eff_ep);
                  status.Set("model", model_in);
                  status.Set("effectiveModel", eff_model);
                  status.Set("hasApiKey", has_key_in);
                  status.Set("ollamaReachable", ollama_reachable);
                  status.Set("ollamaBaseUrl", ollama_base_in);
                  status.Set("ollamaDecisionModels", std::move(models_list));

                  if (!probe_in) {
                    bool reachable = false;
                    std::string err_detail;
                    if (eff_prov == "ollama") {
                      if (!ollama_reachable) {
                        err_detail = "ollama_unreachable";
                      } else if (first_model.empty()) {
                        err_detail = "model_not_pulled";
                      } else {
                        reachable = true;
                        if (!model_in.empty()) {
                          bool found = false;
                          if (const base::ListValue* ml =
                                  status.FindList("ollamaDecisionModels")) {
                            for (const base::Value& v : *ml) {
                              if (const base::DictValue* d = v.GetIfDict()) {
                                if (const std::string* n =
                                        d->FindString("name");
                                    n && *n == model_in) {
                                  found = true;
                                  break;
                                }
                              }
                            }
                          }
                          if (!found) {
                            reachable = false;
                            err_detail = "model_not_pulled";
                          }
                        }
                      }
                    } else if (IsGeminiProvider(eff_prov) && !has_key_in) {
                      err_detail = "missing_api_key";
                    } else {
                      reachable = enabled_in && !eff_ep.empty();
                    }
                    status.Set("reachable", reachable);
                    status.Set("latencyMs", base::Value());
                    if (!err_detail.empty()) {
                      status.Set("errorDetail", err_detail);
                    } else {
                      status.Set("errorDetail", base::Value());
                    }
                    std::move(cb_out).Run(std::move(status));
                    return;
                  }

                  if (IsGeminiProvider(eff_prov) && api_key_in.empty()) {
                    status.Set("reachable", false);
                    status.Set("latencyMs", base::Value());
                    status.Set("errorDetail", "missing_api_key");
                    std::move(cb_out).Run(std::move(status));
                    return;
                  }
                  if (!mgr || !mgr->profile_) {
                    status.Set("reachable", false);
                    status.Set("latencyMs", base::Value());
                    status.Set("errorDetail", "profile_unavailable");
                    std::move(cb_out).Run(std::move(status));
                    return;
                  }

                  const std::string post_url =
                      ResolveSystem1PostUrl(eff_ep, eff_prov);
                  base::DictValue criteria;
                  criteria.Set("browser_listTabs", "List open tabs");
                  criteria.Set("browser_navigate", "Navigate active tab");
                  base::DictValue ping_q;
                  ping_q.Set("type", "choice");
                  ping_q.Set("instructions", "Select matching capability");
                  ping_q.Set("criteria", std::move(criteria));
                  base::DictValue questions;
                  questions.Set("route", std::move(ping_q));
                  base::DictValue state_obj;
                  state_obj.Set("intent", "list open tabs");
                  const std::string state_json = JsonStringifyDict(state_obj);
                  base::DictValue pbody;
                  auto preq = std::make_unique<network::ResourceRequest>();
                  preq->url = GURL(post_url);
                  preq->method = "POST";
                  preq->credentials_mode =
                      network::mojom::CredentialsMode::kOmit;
                  pbody.Set("model", eff_model);
                  if (IsGeminiProvider(eff_prov)) {
                    pbody.Set("input", state_json);
                    if (!api_key_in.empty()) {
                      preq->headers.SetHeader("x-goog-api-key", api_key_in);
                    }
                  } else {
                    pbody.Set("state", state_json);
                    if (!api_key_in.empty()) {
                      preq->headers.SetHeader(
                          net::HttpRequestHeaders::kAuthorization,
                          "Bearer " + api_key_in);
                    }
                  }
                  pbody.Set("questions", std::move(questions));

                  auto ploader = network::SimpleURLLoader::Create(
                      std::move(preq), kGapClientTrafficAnnotation);
                  ploader->AttachStringForUpload(JsonStringifyDict(pbody),
                                                 "application/json");
                  ploader->SetAllowHttpErrorResults(true);
                  ploader->SetTimeoutDuration(base::Milliseconds(
                      std::max(timeout_in,
                               IsOllamaProvider(eff_prov) ? 8000 : 5000)));
                  auto* praw = ploader.get();
                  base::TimeTicks t0 = base::TimeTicks::Now();
                  praw->DownloadToString(
                      mgr->profile_->GetDefaultStoragePartition()
                          ->GetURLLoaderFactoryForBrowserProcess()
                          .get(),
                      base::BindOnce(
                          [](std::unique_ptr<network::SimpleURLLoader> powned,
                             base::DictValue st, base::TimeTicks start,
                             base::OnceCallback<void(base::DictValue)> done_cb,
                             std::optional<std::string> pbody_resp) {
                            const int64_t lat =
                                (base::TimeTicks::Now() - start)
                                    .InMilliseconds();
                            int pcode = 0;
                            if (powned->ResponseInfo() &&
                                powned->ResponseInfo()->headers) {
                              pcode = powned->ResponseInfo()
                                          ->headers->response_code();
                            }
                            bool ok = false;
                            if (pbody_resp && pcode >= 200 && pcode < 300) {
                              if (auto pdoc = base::JSONReader::ReadDict(
                                      *pbody_resp,
                                      base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
                                ok = pdoc->FindDictByDottedPath(
                                         "answers.route.probabilities") !=
                                         nullptr ||
                                     pdoc->FindDictByDottedPath(
                                         "decisions.route.probabilities") !=
                                         nullptr;
                              }
                            }
                            st.Set("reachable", ok);
                            st.Set("latencyMs", static_cast<double>(lat));
                            if (ok) {
                              st.Set("errorDetail", base::Value());
                            } else {
                              st.Set("errorDetail",
                                     pcode > 0
                                         ? base::StringPrintf("HTTP %d", pcode)
                                         : "probe_failed");
                            }
                            std::move(done_cb).Run(std::move(st));
                          },
                          std::move(ploader), std::move(status), t0,
                          std::move(cb_out)),
                      kMaxGapBodyBytes);
                },
                self, std::move(loader), enabled, canonical_prov, raw_ep, model,
                ollama_base, has_api_key, rt.api_key, do_probe, timeout_ms,
                std::move(done)),
            kMaxGapBodyBytes);
      },
      weak_factory_.GetWeakPtr(), std::move(opts), std::move(cb)));
}

void OmniGapManager::ProbeOrigin(
    base::DictValue opts,
    base::OnceCallback<void(base::DictValue)> cb) {
  std::string raw_url =
      opts.FindString("url") ? *opts.FindString("url") : "";
  std::string tab_id =
      opts.FindString("tabId") ? *opts.FindString("tabId") : "";
  const bool force = opts.FindBool("force").value_or(false);

  GURL parsed(raw_url);
  std::string origin = NormalizeOriginString(parsed);
  if (origin.empty()) {
    base::DictValue res;
    res.Set("ok", false);
    res.Set("error", "Valid http(s) URL required");
    std::move(cb).Run(std::move(res));
    return;
  }

  if (IsSensitiveAuthDomainUrl(parsed)) {
    base::DictValue res;
    res.Set("ok", false);
    res.Set("origin", origin);
    res.Set("error", "Auth domains are excluded from GAP probing");
    std::move(cb).Run(std::move(res));
    return;
  }

  if (!force) {
    if (auto it = origin_probe_cache_.find(origin);
        it != origin_probe_cache_.end() &&
        (base::TimeTicks::Now() - it->second.cached_at) <
            kOriginProbeCacheTtl) {
      base::DictValue cached = it->second.discovery.Clone();
      if (!tab_id.empty()) {
        discoveries_by_tab_[tab_id] = cached.Clone();
      }
      std::move(cb).Run(std::move(cached));
      return;
    }
  }

  CheckSsrfAndExecuteProbe(parsed, tab_id, "http/1.1", false, {}, false,
                           std::move(cb));
}

void OmniGapManager::OnTabNavigationHeaders(
    const std::string& tab_id,
    const GURL& url,
    const std::string& http_protocol,
    bool alt_svc_h3,
    std::vector<std::string> link_hints) {
  if (!profile_ || profile_->IsOffTheRecord() || profile_->IsTor() ||
      !url.is_valid() || !url.SchemeIsHTTPOrHTTPS() ||
      IsSensitiveAuthDomainUrl(url)) {
    return;
  }
  const std::string origin = NormalizeOriginString(url);
  if (origin.empty()) {
    return;
  }

  base::DictValue cached_state =
      OmniStateStore::GetInstance()->GetCachedStateSnapshot();
  const base::DictValue* gap = cached_state.FindDict("gap");
  bool auto_probe = gap ? gap->FindBool("autoProbeOrigins").value_or(true)
                        : true;
  if (const base::DictValue* pols =
          gap ? gap->FindDict("originPolicies") : nullptr) {
    if (const std::string* p = pols->FindString(origin); p && *p == "block") {
      auto_probe = false;
    }
  }

  // Record immediate passive HTTP/3 Alt-Svc or Link discovery hints.
  if (!tab_id.empty() && (alt_svc_h3 || !link_hints.empty())) {
    base::DictValue disc;
    disc.Set("ok", true);
    disc.Set("origin", origin);
    disc.Set("httpProtocol", alt_svc_h3 ? "h3" : http_protocol);
    disc.Set("altSvcH3", alt_svc_h3);
    base::ListValue hints_list;
    for (const std::string& h : link_hints) {
      hints_list.Append(h);
    }
    disc.Set("linkHints", std::move(hints_list));
    disc.Set("trustTier", "T2");
    disc.Set("probedAt", FormatUtcIso8601(base::Time::Now()));
    discoveries_by_tab_[tab_id] = disc.Clone();

    EmitEvent(BuildDiscoveryEvent(tab_id, disc));
  }

  if (!auto_probe) {
    return;
  }

  if (auto it = origin_probe_cache_.find(origin);
      it != origin_probe_cache_.end() &&
      (base::TimeTicks::Now() - it->second.cached_at) < kOriginProbeCacheTtl) {
    if (!tab_id.empty()) {
      base::DictValue disc = it->second.discovery.Clone();
      if (alt_svc_h3) {
        disc.Set("altSvcH3", true);
        disc.Set("httpProtocol", "h3");
      }
      discoveries_by_tab_[tab_id] = disc.Clone();
      if (disc.FindDict("agentCard") || disc.FindDict("oauthPrm") ||
          disc.FindString("matchedGatewayId") || alt_svc_h3) {
        EmitEvent(BuildDiscoveryEvent(tab_id, disc));
      }
    }
    return;
  }

  CheckSsrfAndExecuteProbe(url, tab_id, http_protocol, alt_svc_h3,
                           std::move(link_hints), false, base::DoNothing());
}

void OmniGapManager::CheckSsrfAndExecuteProbe(
    const GURL& target_url,
    std::string tab_id,
    std::string http_protocol,
    bool alt_svc_h3,
    std::vector<std::string> link_hints,
    bool /*is_trusted_configured*/,
    base::OnceCallback<void(base::DictValue)> cb) {
  const std::string origin = NormalizeOriginString(target_url);
  if (origin.empty() || target_url.has_username() ||
      target_url.has_password()) {
    base::DictValue res;
    res.Set("ok", false);
    res.Set("error", "Unsafe URL rejected by SSRF guard");
    std::move(cb).Run(std::move(res));
    return;
  }

  // Check if origin matches local GAP server or a configured gateway.
  std::string matched_gw_id;
  if (local_server_ && local_server_->is_running()) {
    std::string local_origin =
        base::StringPrintf("http://127.0.0.1:%d", local_server_->port());
    if (origin == local_origin) {
      matched_gw_id = "local";
    }
  }
  base::DictValue snap =
      OmniStateStore::GetInstance()->GetCachedStateSnapshot();
  if (matched_gw_id.empty()) {
    if (const base::ListValue* gws = snap.FindListByDottedPath("gap.gateways")) {
      for (const base::Value& item : *gws) {
        const base::DictValue* gw = item.GetIfDict();
        if (!gw) {
          continue;
        }
        const std::string* bu = gw->FindString("baseUrl");
        if (bu && NormalizeOriginString(GURL(*bu)) == origin) {
          matched_gw_id = gw->FindString("id") ? *gw->FindString("id") : "";
          break;
        }
      }
    }
  }

  if (!matched_gw_id.empty()) {
    ExecuteOriginWellKnownProbes(origin, std::move(tab_id),
                                 std::move(http_protocol), alt_svc_h3,
                                 std::move(link_hints), matched_gw_id,
                                 std::move(cb));
    return;
  }

  // Untrusted origin: enforce strict SSRF host/IP + DNS check.
  if (IsBlockedHostLiteral(target_url.host())) {
    base::DictValue res;
    res.Set("ok", false);
    res.Set("origin", origin);
    res.Set("error", "SSRF guard blocked local/internal hostname");
    std::move(cb).Run(std::move(res));
    return;
  }
  if (target_url.HostIsIPAddress()) {
    net::IPAddress ip;
    if (!ip.AssignFromIPLiteral(target_url.HostNoBracketsPiece()) ||
        !IsPubliclyRoutableRemoteIp(ip)) {
      base::DictValue res;
      res.Set("ok", false);
      res.Set("origin", origin);
      res.Set("error", "SSRF guard blocked non-public IP literal");
      std::move(cb).Run(std::move(res));
      return;
    }
    ExecuteOriginWellKnownProbes(origin, std::move(tab_id),
                                 std::move(http_protocol), alt_svc_h3,
                                 std::move(link_hints), "", std::move(cb));
    return;
  }

  if (!host_resolver_) {
    base::DictValue res;
    res.Set("ok", false);
    res.Set("origin", origin);
    res.Set("error", "DNS resolver unavailable for SSRF check");
    std::move(cb).Run(std::move(res));
    return;
  }

  net::HostPortPair hp(target_url.host(),
                       static_cast<uint16_t>(target_url.EffectiveIntPort()));
  host_resolver_->ResolveHost(
      network::mojom::HostResolverHost::NewHostPortPair(hp),
      net::NetworkAnonymizationKey::CreateTransient(), nullptr,
      base::BindOnce(
          [](base::WeakPtr<OmniGapManager> self, std::string orig,
             std::string tid, std::string proto, bool h3,
             std::vector<std::string> hints,
             base::OnceCallback<void(base::DictValue)> done, int result,
             const net::ResolveErrorInfo&,
             const net::AddressList& resolved_addresses,
             const net::HostResolverEndpointResults&) {
            if (!self) {
              return;
            }
            if (result != net::OK || resolved_addresses.empty()) {
              base::DictValue res;
              res.Set("ok", false);
              res.Set("origin", orig);
              res.Set("error", "DNS resolution failed during SSRF check");
              std::move(done).Run(std::move(res));
              return;
            }
            for (const net::IPEndPoint& ep : resolved_addresses) {
              if (!IsPubliclyRoutableRemoteIp(ep.address())) {
                base::DictValue res;
                res.Set("ok", false);
                res.Set("origin", orig);
                res.Set("error",
                        "SSRF guard blocked private/reserved DNS target");
                std::move(done).Run(std::move(res));
                return;
              }
            }
            self->ExecuteOriginWellKnownProbes(
                orig, std::move(tid), std::move(proto), h3, std::move(hints),
                "", std::move(done));
          },
          weak_factory_.GetWeakPtr(), origin, std::move(tab_id),
          std::move(http_protocol), alt_svc_h3, std::move(link_hints),
          std::move(cb)));
}

void OmniGapManager::ExecuteOriginWellKnownProbes(
    const std::string& origin,
    std::string tab_id,
    std::string http_protocol,
    bool alt_svc_h3,
    std::vector<std::string> link_hints,
    std::string matched_gw_id,
    base::OnceCallback<void(base::DictValue)> cb) {
  if (!profile_) {
    base::DictValue res;
    res.Set("ok", false);
    std::move(cb).Run(std::move(res));
    return;
  }

  struct ProbeGather : public base::RefCounted<ProbeGather> {
    base::WeakPtr<OmniGapManager> mgr;
    std::string origin;
    std::string tab_id;
    std::string http_protocol;
    bool alt_svc_h3 = false;
    std::vector<std::string> link_hints;
    std::string matched_gw_id;
    base::OnceCallback<void(base::DictValue)> callback;
    int remaining = 2;
    base::Value agent_card;
    base::Value oauth_prm;

    void FinishOne() {
      if (--remaining > 0 || !mgr) {
        return;
      }
      base::DictValue disc;
      disc.Set("ok", true);
      disc.Set("origin", origin);
      disc.Set("httpProtocol", alt_svc_h3 ? "h3" : http_protocol);
      disc.Set("altSvcH3", alt_svc_h3);
      if (!agent_card.is_none()) {
        disc.Set("agentCard", agent_card.Clone());
      }
      if (!oauth_prm.is_none()) {
        disc.Set("oauthPrm", oauth_prm.Clone());
      }
      if (!matched_gw_id.empty()) {
        disc.Set("matchedGatewayId", matched_gw_id);
      }
      if (!link_hints.empty()) {
        base::ListValue hints;
        for (const std::string& h : link_hints) {
          hints.Append(h);
        }
        disc.Set("linkHints", std::move(hints));
      }
      std::string trust = "T2";
      if (matched_gw_id == "local") {
        trust = "T0";
      } else if (!matched_gw_id.empty()) {
        trust = "T1";
      }
      disc.Set("trustTier", trust);
      disc.Set("probedAt", FormatUtcIso8601(base::Time::Now()));

      OriginCacheEntry entry;
      entry.discovery = disc.Clone();
      entry.cached_at = base::TimeTicks::Now();
      mgr->origin_probe_cache_[origin] = std::move(entry);

      if (!tab_id.empty()) {
        mgr->discoveries_by_tab_[tab_id] = disc.Clone();
      }
      if (!agent_card.is_none() || !oauth_prm.is_none() ||
          !matched_gw_id.empty() || alt_svc_h3 || !link_hints.empty()) {
        mgr->EmitEvent(BuildDiscoveryEvent(tab_id, disc));
      }
      if (callback) {
        std::move(callback).Run(std::move(disc));
      }
    }

   private:
    friend class base::RefCounted<ProbeGather>;
    ~ProbeGather() = default;
  };

  auto g = base::MakeRefCounted<ProbeGather>();
  g->mgr = weak_factory_.GetWeakPtr();
  g->origin = origin;
  g->tab_id = std::move(tab_id);
  g->http_protocol = std::move(http_protocol);
  g->alt_svc_h3 = alt_svc_h3;
  g->link_hints = std::move(link_hints);
  g->matched_gw_id = std::move(matched_gw_id);
  g->callback = std::move(cb);

  auto factory = profile_->GetDefaultStoragePartition()
                     ->GetURLLoaderFactoryForBrowserProcess();

  auto launch_probe = [&](std::string path, bool is_agent_card) {
    auto req = std::make_unique<network::ResourceRequest>();
    req->url = GURL(origin + path);
    req->method = "GET";
    req->credentials_mode = network::mojom::CredentialsMode::kOmit;
    req->redirect_mode = network::mojom::RedirectMode::kError;
    auto loader = network::SimpleURLLoader::Create(std::move(req),
                                                   kGapClientTrafficAnnotation);
    loader->SetAllowHttpErrorResults(true);
    loader->SetTimeoutDuration(base::Seconds(3));
    auto* raw = loader.get();
    raw->DownloadToString(
        factory.get(),
        base::BindOnce(
            [](std::unique_ptr<network::SimpleURLLoader> owned,
               scoped_refptr<ProbeGather> st, bool card_probe,
               std::optional<std::string> body) {
              int code = 0;
              if (owned->ResponseInfo()) {
                std::string p =
                    HttpProtocolFromResponseHead(owned->ResponseInfo());
                if (p == "h3") {
                  st->http_protocol = "h3";
                } else if (p == "h2" && st->http_protocol != "h3") {
                  st->http_protocol = "h2";
                }
                if (owned->ResponseInfo()->headers) {
                  code = owned->ResponseInfo()->headers->response_code();
                }
              }
              if (code >= 200 && code < 300 && body) {
                if (auto doc = base::JSONReader::ReadDict(
                        *body, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
                  if (card_probe &&
                      (doc->FindString("name") || doc->FindList("skills") ||
                       doc->FindString("url"))) {
                    st->agent_card = base::Value(std::move(*doc));
                  } else if (!card_probe &&
                             (doc->FindString("resource") ||
                              doc->FindList("authorization_servers"))) {
                    st->oauth_prm = base::Value(std::move(*doc));
                  }
                }
              }
              st->FinishOne();
            },
            std::move(loader), g, is_agent_card),
        256 * 1024);
  };

  launch_probe("/.well-known/agent-card.json", true);
  launch_probe("/.well-known/oauth-protected-resource", false);
}

void OmniGapManager::DecideApproval(
    base::DictValue opts,
    base::OnceCallback<void(base::DictValue)> cb) {
  std::string aid =
      opts.FindString("approvalId") ? *opts.FindString("approvalId") : "";
  std::string dec =
      opts.FindString("decision") ? *opts.FindString("decision") : "deny";
  std::string note = opts.FindString("note") ? *opts.FindString("note") : "";
  if (local_server_ && local_server_->HasPendingApproval(aid)) {
    local_server_->DecideApproval(aid, dec, note, std::move(cb));
    return;
  }
  base::DictValue res;
  res.Set("ok", false);
  res.Set("approvalId", aid);
  res.Set("status", "not_found");
  res.Set("error", "Approval request not found or expired");
  std::move(cb).Run(std::move(res));
}

void OmniGapManager::VerifyReceipt(
    base::DictValue opts,
    base::OnceCallback<void(base::DictValue)> cb) {
  const base::Value* receipt_val = opts.Find("receipt");
  if (!receipt_val) {
    base::DictValue res;
    res.Set("ok", false);
    res.Set("valid", false);
    res.Set("reason", "Missing receipt object");
    std::move(cb).Run(std::move(res));
    return;
  }
  std::string pubkey =
      opts.FindString("publicKeyBase64") ? *opts.FindString("publicKeyBase64")
                                         : "";
  if (pubkey.empty() && local_server_) {
    pubkey = local_server_->public_key_base64();
  }
  if (rust_runtime_ && rust_runtime_->IsLoaded()) {
    base::DictValue req = opts.Clone();
    if (!pubkey.empty() && !req.FindString("publicKeyBase64") &&
        !req.FindString("edPubkeyBase64")) {
      req.Set("edPubkeyBase64", pubkey);
    }
    rust_runtime_->VerifyReceiptAsync(std::move(req), std::move(cb));
    return;
  }
  std::move(cb).Run(VerifyGapExecutionReceipt(*receipt_val, pubkey));
}

void OmniGapManager::Decide(base::DictValue opts,
                            base::OnceCallback<void(base::DictValue)> cb) {
  if (!rust_runtime_ || !rust_runtime_->IsLoaded()) {
    base::DictValue res;
    res.Set("ok", false);
    res.Set("error",
            "Rust GAP v2.2.0 runtime not loaded for Query.gap.decide");
    std::move(cb).Run(std::move(res));
    return;
  }
  rust_runtime_->DecideAsync(std::move(opts), std::move(cb));
}

void OmniGapManager::SetTransportModes(
    base::DictValue opts,
    base::OnceCallback<void(base::DictValue)> cb) {
  base::DictValue patch;
  patch.Set("transportModes", opts.Clone());
  OmniStateStore::GetInstance()->SaveGapConfigAsync(
      std::move(patch),
      base::BindOnce(
          [](base::WeakPtr<OmniGapManager> self,
             base::DictValue modes,
             base::OnceCallback<void(base::DictValue)> done,
             base::DictValue) {
            if (!self) {
              base::DictValue res;
              res.Set("ok", false);
              res.Set("error", "GAP manager destroyed");
              std::move(done).Run(std::move(res));
              return;
            }
            if (!self->rust_runtime_ || !self->rust_runtime_->IsLoaded()) {
              base::DictValue res;
              res.Set("ok", false);
              res.Set("error",
                      "Rust GAP v2.2.0 runtime not loaded for transport modes");
              std::move(done).Run(std::move(res));
              return;
            }
            self->rust_runtime_->SetTransportModesAsync(std::move(modes),
                                                        std::move(done));
          },
          weak_factory_.GetWeakPtr(), std::move(opts), std::move(cb)));
}

void OmniGapManager::LanPairing(base::DictValue opts,
                                base::OnceCallback<void(base::DictValue)> cb) {
  if (!rust_runtime_ || !rust_runtime_->IsLoaded()) {
    base::DictValue res;
    res.Set("ok", false);
    res.Set("error", "Rust GAP v2.2.0 runtime not loaded for LAN pairing");
    std::move(cb).Run(std::move(res));
    return;
  }
  rust_runtime_->LanPairingAsync(std::move(opts), std::move(cb));
}

void OmniGapManager::ValidateEndpoint(
    base::DictValue opts,
    base::OnceCallback<void(base::DictValue)> cb) {
  std::string raw = opts.FindString("uri")
                        ? *opts.FindString("uri")
                        : (opts.FindString("url") ? *opts.FindString("url")
                                                  : "");
  if (rust_runtime_ && rust_runtime_->IsLoaded()) {
    std::move(cb).Run(rust_runtime_->ValidateEndpointUri(raw));
    return;
  }
  base::DictValue res;
  res.Set("ok", true);
  res.Set("valid", GURL(raw).is_valid());
  res.Set("canonical", raw);
  std::move(cb).Run(std::move(res));
}

void OmniGapManager::CuaDoctor(
    base::DictValue opts,
    base::OnceCallback<void(base::DictValue)> cb) {
  if (rust_runtime_ && rust_runtime_->IsLoaded()) {
    rust_runtime_->CuaDoctorAsync(std::move(opts), std::move(cb));
    return;
  }
  base::DictValue res;
  res.Set("ok", false);
  res.Set("healthy", false);
  res.Set("gapVersion", "2.2.0");
  res.Set("error", "Rust GAP v2.2.0 runtime not loaded for CUA doctor");
  std::move(cb).Run(std::move(res));
}

void OmniGapManager::CancelStream(
    base::DictValue opts,
    base::OnceCallback<void(base::DictValue)> cb) {
  std::string sid =
      opts.FindString("streamId") ? *opts.FindString("streamId") : "";
  auto it = active_streams_.find(sid);
  bool found = false;
  if (it != active_streams_.end()) {
    found = true;
    it->second->MarkCanceled();
    std::string proto = it->second->http_protocol();
    active_streams_.erase(it);
    base::DictValue evt;
    evt.Set("type", "stream-done");
    evt.Set("streamId", sid);
    evt.Set("ok", false);
    evt.Set("canceled", true);
    evt.Set("httpProtocol", proto);
    EmitEvent(std::move(evt));
  }
  base::DictValue res;
  res.Set("ok", true);
  res.Set("canceled", found);
  res.Set("streamId", sid);
  std::move(cb).Run(std::move(res));
}

std::optional<base::DictValue> OmniGapManager::GetCachedDiscoveryForTabOrOrigin(
    const std::string& tab_id,
    const GURL& url) const {
  if (!tab_id.empty()) {
    if (auto it = discoveries_by_tab_.find(tab_id);
        it != discoveries_by_tab_.end()) {
      return it->second.Clone();
    }
  }
  std::string origin = NormalizeOriginString(url);
  if (!origin.empty()) {
    if (auto it = origin_probe_cache_.find(origin);
        it != origin_probe_cache_.end()) {
      return it->second.discovery.Clone();
    }
  }
  return std::nullopt;
}

void OmniGapManager::BuildMentionContext(
    const std::vector<std::string>& gap_mentions,
    const std::string& active_tab_id,
    const GURL& active_url,
    base::OnceCallback<void(base::DictValue)> cb) {
  std::string context_text;
  base::ListValue sources;

  // 1. Active tab / site A2A or GAP discovery (T2 -> spotlighted!)
  if (auto disc = GetCachedDiscoveryForTabOrOrigin(active_tab_id, active_url)) {
    std::string origin =
        disc->FindString("origin") ? *disc->FindString("origin") : "";
    std::string tier =
        disc->FindString("trustTier") ? *disc->FindString("trustTier") : "T2";
    std::string body = JsonStringifyDict(*disc);
    if (tier == "T2") {
      body = WrapGapUntrusted("site/" + origin, body);
    }
    base::StrAppend(&context_text,
                    {"<context_source type=\"gap\" origin=\"", origin,
                     "\" trustTier=\"", tier, "\">\n", body,
                     "\n</context_source>\n"});
    base::DictValue src;
    src.Set("type", "gap");
    src.Set("title", "Site GAP Discovery (" + origin + ")");
    src.Set("url", origin);
    src.Set("trustTier", tier);
    sources.Append(std::move(src));
  }

  // 2. Local Browser GAP Server MetaGraph if running
  if (local_server_ && local_server_->is_running()) {
    base::DictValue status = local_server_->GetStatusDict();
    std::string local_url =
        status.FindString("baseUrl") ? *status.FindString("baseUrl") : "";
    base::StrAppend(&context_text,
                    {"<context_source type=\"gap\" source=\"local-browser\" "
                     "trustTier=\"T0\">\n",
                     JsonStringifyDict(status), "\n</context_source>\n"});
    base::DictValue src;
    src.Set("type", "gap");
    src.Set("title", "Local Browser GAP Server");
    src.Set("url", local_url);
    src.Set("trustTier", "T0");
    sources.Append(std::move(src));
  }

  // 3. Configured gateways matching @gap, @gap:<id>, or @agent:<id>
  base::DictValue snap =
      OmniStateStore::GetInstance()->GetCachedStateSnapshot();
  std::set<std::string> requested_ids;
  bool want_all_gateways = false;
  for (const std::string& m : gap_mentions) {
    if (m == "@gap" || m == "/gap" || m == "/graph") {
      want_all_gateways = true;
    } else if (base::StartsWith(m, "@gap:")) {
      requested_ids.insert(m.substr(5));
    } else if (base::StartsWith(m, "@agent:")) {
      requested_ids.insert(m.substr(7));
    }
  }

  if (const base::ListValue* gws = snap.FindListByDottedPath("gap.gateways")) {
    for (const base::Value& item : *gws) {
      const base::DictValue* gw = item.GetIfDict();
      if (!gw || !gw->FindBool("enabled").value_or(true)) {
        continue;
      }
      const std::string* id = gw->FindString("id");
      const std::string* name = gw->FindString("name");
      const std::string* base_url = gw->FindString("baseUrl");
      bool match = want_all_gateways;
      if (!match && id && requested_ids.contains(*id)) {
        match = true;
      }
      if (!match && name && requested_ids.contains(base::ToLowerASCII(*name))) {
        match = true;
      }
      if (!match) {
        continue;
      }
      base::DictValue summary;
      summary.Set("id", id ? *id : "");
      summary.Set("name", name ? *name : "");
      summary.Set("baseUrl", base_url ? *base_url : "");
      summary.Set("httpProtocol", gw->FindString("httpProtocol")
                                      ? *gw->FindString("httpProtocol")
                                      : "auto");
      if (const base::Value* mg = gw->Find("metaGraphSummary")) {
        summary.Set("metaGraphSummary", mg->Clone());
      }
      if (const base::Value* card = gw->Find("agentCard")) {
        summary.Set("agentCard", card->Clone());
      }
      base::StrAppend(&context_text,
                      {"<context_source type=\"gap\" gatewayId=\"",
                       id ? *id : "", "\" trustTier=\"T1\">\n",
                       JsonStringifyDict(summary), "\n</context_source>\n"});
      base::DictValue src;
      src.Set("type", "gap");
      src.Set("title", name ? *name : (id ? *id : "GAP Gateway"));
      src.Set("url", base_url ? *base_url : "");
      src.Set("trustTier", "T1");
      sources.Append(std::move(src));
    }
  }

  base::DictValue out;
  out.Set("stitchedContext", std::move(context_text));
  out.Set("sources", std::move(sources));
  std::move(cb).Run(std::move(out));
}

}  // namespace omni_shell
