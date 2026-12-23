// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_BASE_LOCATION_H_
#define TESTS_STUBS_BASE_LOCATION_H_

namespace base {

struct Location {
  const char* function_name = nullptr;
  const char* file_name = nullptr;
  int line_number = 0;
};

}  // namespace base

#ifndef FROM_HERE
#define FROM_HERE ::base::Location{__func__, __FILE__, __LINE__}
#endif

#ifndef SQL_FROM_HERE
#define SQL_FROM_HERE ::base::Location{__func__, __FILE__, __LINE__}
#endif

#endif  // TESTS_STUBS_BASE_LOCATION_H_
