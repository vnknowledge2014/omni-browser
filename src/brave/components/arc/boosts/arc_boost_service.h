// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_BOOSTS_ARC_BOOST_SERVICE_H_
#define BRAVE_COMPONENTS_ARC_BOOSTS_ARC_BOOST_SERVICE_H_

#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include "base/functional/callback.h"
#include "base/memory/weak_ptr.h"
#include "base/observer_list.h"
#include "base/observer_list_types.h"
#include "brave/components/arc/arc_export.h"
#include "brave/components/arc/boosts/arc_boost_item.h"
#include "components/keyed_service/core/keyed_service.h"

namespace brave {

class ArcDatabase;
class ArcStorageService;

inline constexpr int32_t kArcBoostIsolatedWorldId = 1;

struct ARC_EXPORT ArcBoostInjectionBundle {
  int32_t isolated_world_id = kArcBoostIsolatedWorldId;
  std::string combined_css;
  std::string combined_js;
  std::vector<std::string> isolated_scripts;
};

class ARC_EXPORT ArcBoostServiceObserver : public base::CheckedObserver {
 public:
  virtual void OnBoostCreated(const ArcBoostItem* boost) { (void)boost; }
  virtual void OnBoostUpdated(const ArcBoostItem* boost) { (void)boost; }
  virtual void OnBoostDeleted(const std::string& boost_id) { (void)boost_id; }
  virtual void OnBoostToggled(const ArcBoostItem* boost, bool is_active) {
    (void)boost;
    (void)is_active;
  }
};

class ARC_EXPORT ArcBoostService : public KeyedService {
 public:
  explicit ArcBoostService(ArcDatabase* database = nullptr);
  ~ArcBoostService() override;

  ArcBoostService(const ArcBoostService&) = delete;
  ArcBoostService& operator=(const ArcBoostService&) = delete;

  // Initialization & Hydration (synchronous DB or UI-thread async StorageService)
  bool InitFromDatabase();
  void SetStorageService(ArcStorageService* storage_service);
  void InitFromStorageService(ArcStorageService* storage_service,
                              base::OnceCallback<void(bool)> callback);

  // CRUD Operations
  bool CreateBoost(const BoostRecord& record);
  bool UpdateBoost(const BoostRecord& record);
  bool DeleteBoost(const std::string& boost_id);
  bool ToggleBoost(const std::string& boost_id, bool is_active);

  // Queries
  const ArcBoostItem* GetBoost(const std::string& boost_id) const;
  std::vector<const ArcBoostItem*> GetAllBoosts() const;
  std::vector<const ArcBoostItem*> GetActiveBoostsForHostAndSpace(
      const std::string& host,
      const std::optional<std::string>& space_id) const;

  // Safe UserScript CSS & Isolated-World JS Bundle Builders
  std::string GenerateCombinedCssForHostAndSpace(
      const std::string& host,
      const std::optional<std::string>& space_id) const;

  std::string GenerateCombinedJsForHostAndSpace(
      const std::string& host,
      const std::optional<std::string>& space_id) const;

  ArcBoostInjectionBundle BuildInjectionBundleForHostAndSpace(
      const std::string& host,
      const std::optional<std::string>& space_id) const;

  void AddObserver(ArcBoostServiceObserver* observer);
  void RemoveObserver(ArcBoostServiceObserver* observer);

 private:
  ArcDatabase* database_ = nullptr;                // Not owned (sync mode)
  ArcStorageService* storage_service_ = nullptr;   // Not owned (async UI mode)
  uint64_t hydration_generation_ = 0;
  bool hydration_in_flight_ = false;
  std::unordered_map<std::string, BoostRecord> pending_hydration_upserts_;
  std::unordered_set<std::string> pending_hydration_deletes_;
  std::unordered_map<std::string, std::unique_ptr<ArcBoostItem>> boosts_;
  base::ObserverList<ArcBoostServiceObserver> observers_;
  base::WeakPtrFactory<ArcBoostService> weak_ptr_factory_{this};
};

}  // namespace brave

#endif  // BRAVE_COMPONENTS_ARC_BOOSTS_ARC_BOOST_SERVICE_H_
