// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_COMPONENTS_KEYED_SERVICE_CORE_KEYED_SERVICE_H_
#define TESTS_STUBS_COMPONENTS_KEYED_SERVICE_CORE_KEYED_SERVICE_H_

class KeyedService {
 public:
  KeyedService() = default;
  virtual ~KeyedService() = default;
  virtual void Shutdown() {}
};

#endif  // TESTS_STUBS_COMPONENTS_KEYED_SERVICE_CORE_KEYED_SERVICE_H_
