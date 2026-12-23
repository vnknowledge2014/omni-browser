// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/components/arc/boosts/arc_boost_service.h"

#include <algorithm>
#include <utility>

#include "base/functional/bind.h"
#include "brave/components/arc/storage/arc_database.h"
#include "brave/components/arc/storage/arc_storage_service.h"

namespace brave {

namespace {

std::string SanitizeCommentLabel(const std::string& raw) {
  std::string out;
  out.reserve(raw.size());
  for (char c : raw) {
    if (c == '\r' || c == '\n') {
      continue;
    }
    if (c == '/' && !out.empty() && out.back() == '*') {
      out += ' ';
    }
    out += c;
  }
  return out;
}

}  // namespace

ArcBoostService::ArcBoostService(ArcDatabase* database)
    : database_(database) {}

ArcBoostService::~ArcBoostService() = default;

bool ArcBoostService::InitFromDatabase() {
  if (!database_) {
    return false;
  }
  ++hydration_generation_;
  hydration_in_flight_ = false;
  pending_hydration_upserts_.clear();
  pending_hydration_deletes_.clear();
  boosts_.clear();
  std::vector<BoostRecord> records = database_->GetAllBoosts();
  for (const auto& rec : records) {
    boosts_[rec.id] = std::make_unique<ArcBoostItem>(rec);
  }
  return true;
}

void ArcBoostService::SetStorageService(ArcStorageService* storage_service) {
  storage_service_ = storage_service;
}

void ArcBoostService::InitFromStorageService(
    ArcStorageService* storage_service,
    base::OnceCallback<void(bool)> callback) {
  storage_service_ = storage_service;
  const uint64_t gen = ++hydration_generation_;
  pending_hydration_upserts_.clear();
  pending_hydration_deletes_.clear();

  if (!storage_service_) {
    hydration_in_flight_ = false;
    if (callback) {
      std::move(callback).Run(false);
    }
    return;
  }

  hydration_in_flight_ = true;
  storage_service_->GetAllBoosts(base::BindOnce(
      [](base::WeakPtr<ArcBoostService> self, uint64_t expected_gen,
         base::OnceCallback<void(bool)> cb,
         std::vector<BoostRecord> records) {
        if (!self || self->hydration_generation_ != expected_gen) {
          if (cb) {
            std::move(cb).Run(false);
          }
          return;
        }
        std::unordered_map<std::string, std::unique_ptr<ArcBoostItem>> merged;
        for (const auto& rec : records) {
          if (self->pending_hydration_deletes_.count(rec.id) > 0) {
            continue;
          }
          merged[rec.id] = std::make_unique<ArcBoostItem>(rec);
        }
        for (const auto& pair : self->pending_hydration_upserts_) {
          auto existing_it = self->boosts_.find(pair.first);
          if (existing_it != self->boosts_.end() && existing_it->second) {
            merged[pair.first] = std::move(existing_it->second);
          } else {
            merged[pair.first] = std::make_unique<ArcBoostItem>(pair.second);
          }
        }
        self->boosts_ = std::move(merged);
        self->hydration_in_flight_ = false;
        self->pending_hydration_upserts_.clear();
        self->pending_hydration_deletes_.clear();
        if (cb) {
          std::move(cb).Run(true);
        }
      },
      weak_ptr_factory_.GetWeakPtr(), gen, std::move(callback)));
}

bool ArcBoostService::CreateBoost(const BoostRecord& record) {
  if (record.id.empty()) {
    return false;
  }
  if (database_) {
    if (!database_->InsertBoost(record)) {
      return false;
    }
  } else if (storage_service_) {
    if (boosts_.find(record.id) != boosts_.end()) {
      return false;
    }
    if (hydration_in_flight_) {
      pending_hydration_deletes_.erase(record.id);
      pending_hydration_upserts_[record.id] = record;
    }
    storage_service_->InsertBoost(record, base::BindOnce([](bool) {}));
  } else {
    if (boosts_.find(record.id) != boosts_.end()) {
      return false;
    }
  }

  auto item = std::make_unique<ArcBoostItem>(record);
  ArcBoostItem* ptr = item.get();
  boosts_[record.id] = std::move(item);

  for (auto& observer : observers_) {
    observer.OnBoostCreated(ptr);
  }
  return true;
}

bool ArcBoostService::UpdateBoost(const BoostRecord& record) {
  if (record.id.empty()) {
    return false;
  }
  if (database_) {
    if (!database_->UpdateBoost(record)) {
      return false;
    }
  } else if (storage_service_) {
    if (hydration_in_flight_) {
      pending_hydration_deletes_.erase(record.id);
      pending_hydration_upserts_[record.id] = record;
    }
    storage_service_->UpdateBoost(record, base::BindOnce([](bool) {}));
  }

  auto it = boosts_.find(record.id);
  if (it == boosts_.end()) {
    auto item = std::make_unique<ArcBoostItem>(record);
    ArcBoostItem* ptr = item.get();
    boosts_[record.id] = std::move(item);
    for (auto& observer : observers_) {
      observer.OnBoostUpdated(ptr);
    }
    return true;
  }

  it->second = std::make_unique<ArcBoostItem>(record);
  for (auto& observer : observers_) {
    observer.OnBoostUpdated(it->second.get());
  }
  return true;
}

bool ArcBoostService::DeleteBoost(const std::string& boost_id) {
  if (boost_id.empty()) {
    return false;
  }
  if (database_) {
    if (!database_->DeleteBoost(boost_id)) {
      return false;
    }
  }
  auto it = boosts_.find(boost_id);
  if (it == boosts_.end()) {
    if (!database_ && storage_service_ && hydration_in_flight_) {
      pending_hydration_upserts_.erase(boost_id);
      pending_hydration_deletes_.insert(boost_id);
      storage_service_->DeleteBoost(boost_id, base::BindOnce([](bool) {}));
      for (auto& observer : observers_) {
        observer.OnBoostDeleted(boost_id);
      }
      return true;
    }
    return false;
  }
  if (!database_ && storage_service_) {
    if (hydration_in_flight_) {
      pending_hydration_upserts_.erase(boost_id);
      pending_hydration_deletes_.insert(boost_id);
    }
    storage_service_->DeleteBoost(boost_id, base::BindOnce([](bool) {}));
  }
  boosts_.erase(it);

  for (auto& observer : observers_) {
    observer.OnBoostDeleted(boost_id);
  }
  return true;
}

bool ArcBoostService::ToggleBoost(const std::string& boost_id, bool is_active) {
  auto it = boosts_.find(boost_id);
  if (it == boosts_.end()) {
    return false;
  }

  const base::Time now = base::Time::Now();
  BoostRecord updated_record = it->second->ToRecord();
  updated_record.is_active = is_active;
  updated_record.updated_at = now;

  if (database_) {
    if (!database_->UpdateBoost(updated_record)) {
      return false;
    }
  } else if (storage_service_) {
    if (hydration_in_flight_) {
      pending_hydration_deletes_.erase(boost_id);
      pending_hydration_upserts_[boost_id] = updated_record;
    }
    storage_service_->UpdateBoost(updated_record, base::BindOnce([](bool) {}));
  }

  it->second->set_active(is_active);
  it->second->set_updated_at(now);

  for (auto& observer : observers_) {
    observer.OnBoostToggled(it->second.get(), is_active);
    observer.OnBoostUpdated(it->second.get());
  }
  return true;
}

const ArcBoostItem* ArcBoostService::GetBoost(
    const std::string& boost_id) const {
  auto it = boosts_.find(boost_id);
  if (it != boosts_.end()) {
    return it->second.get();
  }
  return nullptr;
}

std::vector<const ArcBoostItem*> ArcBoostService::GetAllBoosts() const {
  std::vector<const ArcBoostItem*> result;
  result.reserve(boosts_.size());
  for (const auto& pair : boosts_) {
    result.push_back(pair.second.get());
  }
  std::sort(result.begin(), result.end(),
            [](const ArcBoostItem* a, const ArcBoostItem* b) {
              return a->id() < b->id();
            });
  return result;
}

std::vector<const ArcBoostItem*>
ArcBoostService::GetActiveBoostsForHostAndSpace(
    const std::string& host,
    const std::optional<std::string>& space_id) const {
  std::vector<const ArcBoostItem*> result;
  for (const auto& pair : boosts_) {
    if (pair.second->AppliesTo(host, space_id)) {
      result.push_back(pair.second.get());
    }
  }
  std::sort(result.begin(), result.end(),
            [](const ArcBoostItem* a, const ArcBoostItem* b) {
              return a->id() < b->id();
            });
  return result;
}

std::string ArcBoostService::GenerateCombinedCssForHostAndSpace(
    const std::string& host,
    const std::optional<std::string>& space_id) const {
  std::string combined;
  for (const auto* item : GetActiveBoostsForHostAndSpace(host, space_id)) {
    if (item->css_content().find_first_not_of(" \t\r\n") != std::string::npos) {
      combined += "/* Arc Boost: " + SanitizeCommentLabel(item->id()) + " */\n";
      combined += item->css_content();
      combined += "\n";
    }
  }
  return combined;
}

std::string ArcBoostService::GenerateCombinedJsForHostAndSpace(
    const std::string& host,
    const std::optional<std::string>& space_id) const {
  std::string combined;
  for (const auto* item : GetActiveBoostsForHostAndSpace(host, space_id)) {
    std::string script = item->BuildIsolatedUserScript();
    if (!script.empty()) {
      combined += script;
    }
  }
  return combined;
}

ArcBoostInjectionBundle ArcBoostService::BuildInjectionBundleForHostAndSpace(
    const std::string& host,
    const std::optional<std::string>& space_id) const {
  ArcBoostInjectionBundle bundle;
  bundle.isolated_world_id = kArcBoostIsolatedWorldId;
  for (const auto* item : GetActiveBoostsForHostAndSpace(host, space_id)) {
    if (item->css_content().find_first_not_of(" \t\r\n") != std::string::npos) {
      bundle.combined_css +=
          "/* Arc Boost: " + SanitizeCommentLabel(item->id()) + " */\n";
      bundle.combined_css += item->css_content();
      bundle.combined_css += "\n";
    }
    std::string script = item->BuildIsolatedUserScript();
    if (!script.empty()) {
      bundle.combined_js += script;
      bundle.isolated_scripts.push_back(std::move(script));
    }
  }
  return bundle;
}

void ArcBoostService::AddObserver(ArcBoostServiceObserver* observer) {
  observers_.AddObserver(observer);
}

void ArcBoostService::RemoveObserver(ArcBoostServiceObserver* observer) {
  observers_.RemoveObserver(observer);
}

}  // namespace brave
