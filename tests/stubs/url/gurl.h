// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_URL_GURL_H_
#define TESTS_STUBS_URL_GURL_H_

#include <ostream>
#include <string>
#include <utility>

class GURL {
 public:
  GURL() = default;
  explicit GURL(std::string spec) : spec_(std::move(spec)) {}
  explicit GURL(const char* spec) : spec_(spec ? spec : "") {}

  const std::string& spec() const { return spec_; }
  bool is_empty() const { return spec_.empty(); }
  bool is_valid() const {
    return !spec_.empty() && spec_.find("://") != std::string::npos;
  }

  std::string scheme() const {
    const auto pos = spec_.find("://");
    return pos == std::string::npos ? std::string() : spec_.substr(0, pos);
  }

  std::string host() const {
    const auto scheme_pos = spec_.find("://");
    if (scheme_pos == std::string::npos) {
      return std::string();
    }
    const size_t start = scheme_pos + 3;
    const size_t end = spec_.find_first_of(":/?#", start);
    return end == std::string::npos ? spec_.substr(start)
                                    : spec_.substr(start, end - start);
  }

  bool operator==(const GURL& o) const { return spec_ == o.spec_; }
  bool operator!=(const GURL& o) const { return spec_ != o.spec_; }
  bool operator<(const GURL& o) const { return spec_ < o.spec_; }

 private:
  std::string spec_;
};

inline std::ostream& operator<<(std::ostream& os, const GURL& url) {
  return os << url.spec();
}

#endif  // TESTS_STUBS_URL_GURL_H_
