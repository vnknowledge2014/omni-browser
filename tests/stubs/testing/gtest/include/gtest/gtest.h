// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_TESTING_GTEST_INCLUDE_GTEST_GTEST_H_
#define TESTS_STUBS_TESTING_GTEST_INCLUDE_GTEST_GTEST_H_

#include <cmath>
#include <functional>
#include <iostream>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

namespace testing {

struct FatalAssertionFailure : public std::exception {
  const char* what() const noexcept override {
    return "Fatal assertion failure";
  }
};

class Test {
 public:
  virtual ~Test() = default;
  virtual void SetUp() {}
  virtual void TearDown() {}
};

struct TestCaseEntry {
  std::string suite_name;
  std::string test_name;
  std::function<void()> run_fn;
};

class UnitTestRegistry {
 public:
  static UnitTestRegistry& Instance() {
    static UnitTestRegistry registry;
    return registry;
  }

  int Register(std::string suite,
               std::string name,
               std::function<void()> fn) {
    tests_.push_back(
        TestCaseEntry{std::move(suite), std::move(name), std::move(fn)});
    return static_cast<int>(tests_.size());
  }

  void RecordNonFatalFailure(const char* file,
                             int line,
                             const std::string& msg) {
    current_test_failed_ = true;
    std::cerr << file << ":" << line << ": Failure\n  " << msg << "\n";
  }

  [[noreturn]] void RecordFatalFailure(const char* file,
                                       int line,
                                       const std::string& msg) {
    current_test_failed_ = true;
    std::cerr << file << ":" << line << ": Fatal Failure\n  " << msg << "\n";
    throw FatalAssertionFailure();
  }

  int RunAll() {
    int passed = 0;
    int failed = 0;
    std::cout << "[==========] Running " << tests_.size() << " tests.\n";
    for (const auto& t : tests_) {
      current_test_failed_ = false;
      const std::string full_name = t.suite_name + "." + t.test_name;
      std::cout << "[ RUN      ] " << full_name << "\n";
      try {
        t.run_fn();
      } catch (const FatalAssertionFailure&) {
        // Already recorded
      } catch (const std::exception& ex) {
        current_test_failed_ = true;
        std::cerr << "Unhandled exception in " << full_name << ": " << ex.what()
                  << "\n";
      }
      if (current_test_failed_) {
        ++failed;
        std::cout << "[  FAILED  ] " << full_name << "\n";
      } else {
        ++passed;
        std::cout << "[       OK ] " << full_name << "\n";
      }
    }
    std::cout << "[==========] " << tests_.size()
              << " tests ran. Passed: " << passed << ", Failed: " << failed
              << "\n";
    return failed == 0 ? 0 : 1;
  }

 private:
  std::vector<TestCaseEntry> tests_;
  bool current_test_failed_ = false;
};

inline void InitGoogleTest(int* /*argc*/, char** /*argv*/) {}

}  // namespace testing

inline int RUN_ALL_TESTS() {
  return ::testing::UnitTestRegistry::Instance().RunAll();
}

#define GTEST_CONCAT_INNER_(a, b) a##b
#define GTEST_CONCAT_(a, b) GTEST_CONCAT_INNER_(a, b)

#define TEST(suite_name, test_name)                                         \
  class GTEST_CONCAT_(suite_name, _##test_name##_Test)                      \
      : public ::testing::Test {                                            \
   public:                                                                  \
    void TestBody();                                                        \
  };                                                                        \
  static int GTEST_CONCAT_(suite_name, _##test_name##_reg) =                \
      ::testing::UnitTestRegistry::Instance().Register(                     \
          #suite_name, #test_name, []() {                                   \
            GTEST_CONCAT_(suite_name, _##test_name##_Test) instance;        \
            instance.SetUp();                                               \
            try {                                                           \
              instance.TestBody();                                          \
            } catch (...) {                                                 \
              instance.TearDown();                                          \
              throw;                                                        \
            }                                                               \
            instance.TearDown();                                            \
          });                                                               \
  void GTEST_CONCAT_(suite_name, _##test_name##_Test)::TestBody()

#define TEST_F(fixture_class, test_name)                                    \
  class GTEST_CONCAT_(fixture_class, _##test_name##_Test)                   \
      : public fixture_class {                                              \
   public:                                                                  \
    void TestBody();                                                        \
  };                                                                        \
  static int GTEST_CONCAT_(fixture_class, _##test_name##_reg) =             \
      ::testing::UnitTestRegistry::Instance().Register(                     \
          #fixture_class, #test_name, []() {                                \
            GTEST_CONCAT_(fixture_class, _##test_name##_Test) instance;     \
            instance.SetUp();                                               \
            try {                                                           \
              instance.TestBody();                                          \
            } catch (...) {                                                 \
              instance.TearDown();                                          \
              throw;                                                        \
            }                                                               \
            instance.TearDown();                                            \
          });                                                               \
  void GTEST_CONCAT_(fixture_class, _##test_name##_Test)::TestBody()

#define EXPECT_TRUE(cond)                                                    \
  do {                                                                       \
    if (!(cond)) {                                                           \
      ::testing::UnitTestRegistry::Instance().RecordNonFatalFailure(         \
          __FILE__, __LINE__, std::string("Expected true: ") + #cond);       \
    }                                                                        \
  } while (0)

#define EXPECT_FALSE(cond)                                                   \
  do {                                                                       \
    if (cond) {                                                              \
      ::testing::UnitTestRegistry::Instance().RecordNonFatalFailure(         \
          __FILE__, __LINE__, std::string("Expected false: ") + #cond);      \
    }                                                                        \
  } while (0)

#define ASSERT_TRUE(cond)                                                    \
  do {                                                                       \
    if (!(cond)) {                                                           \
      ::testing::UnitTestRegistry::Instance().RecordFatalFailure(            \
          __FILE__, __LINE__, std::string("Expected true: ") + #cond);       \
    }                                                                        \
  } while (0)

#define ASSERT_FALSE(cond)                                                   \
  do {                                                                       \
    if (cond) {                                                              \
      ::testing::UnitTestRegistry::Instance().RecordFatalFailure(            \
          __FILE__, __LINE__, std::string("Expected false: ") + #cond);      \
    }                                                                        \
  } while (0)

#define GTEST_COMPARE_HELPER_(val1, val2, op, op_str, fatal)                 \
  do {                                                                       \
    const auto& _v1 = (val1);                                                \
    const auto& _v2 = (val2);                                                \
    if (!(_v1 op _v2)) {                                                     \
      std::ostringstream _ss;                                                \
      _ss << "Expected (" << #val1 << ") " << op_str << " (" << #val2 << ")";\
      if (fatal) {                                                           \
        ::testing::UnitTestRegistry::Instance().RecordFatalFailure(          \
            __FILE__, __LINE__, _ss.str());                                  \
      } else {                                                               \
        ::testing::UnitTestRegistry::Instance().RecordNonFatalFailure(       \
            __FILE__, __LINE__, _ss.str());                                  \
      }                                                                      \
    }                                                                        \
  } while (0)

#define EXPECT_EQ(val1, val2) GTEST_COMPARE_HELPER_(val1, val2, ==, "==", false)
#define EXPECT_NE(val1, val2) GTEST_COMPARE_HELPER_(val1, val2, !=, "!=", false)
#define EXPECT_LT(val1, val2) GTEST_COMPARE_HELPER_(val1, val2, <, "<", false)
#define EXPECT_LE(val1, val2) GTEST_COMPARE_HELPER_(val1, val2, <=, "<=", false)
#define EXPECT_GT(val1, val2) GTEST_COMPARE_HELPER_(val1, val2, >, ">", false)
#define EXPECT_GE(val1, val2) GTEST_COMPARE_HELPER_(val1, val2, >=, ">=", false)

#define ASSERT_EQ(val1, val2) GTEST_COMPARE_HELPER_(val1, val2, ==, "==", true)
#define ASSERT_NE(val1, val2) GTEST_COMPARE_HELPER_(val1, val2, !=, "!=", true)
#define ASSERT_LT(val1, val2) GTEST_COMPARE_HELPER_(val1, val2, <, "<", true)
#define ASSERT_LE(val1, val2) GTEST_COMPARE_HELPER_(val1, val2, <=, "<=", true)
#define ASSERT_GT(val1, val2) GTEST_COMPARE_HELPER_(val1, val2, >, ">", true)
#define ASSERT_GE(val1, val2) GTEST_COMPARE_HELPER_(val1, val2, >=, ">=", true)

#define EXPECT_NEAR(val1, val2, abs_error)                                   \
  do {                                                                       \
    const double _d = std::fabs(static_cast<double>(val1) -                  \
                                static_cast<double>(val2));                  \
    if (_d > static_cast<double>(abs_error)) {                               \
      std::ostringstream _ss;                                                \
      _ss << "Difference between " << #val1 << " (" << (val1) << ") and "    \
          << #val2 << " (" << (val2) << ") is " << _d << ", exceeding "      \
          << (abs_error);                                                    \
      ::testing::UnitTestRegistry::Instance().RecordNonFatalFailure(         \
          __FILE__, __LINE__, _ss.str());                                    \
    }                                                                        \
  } while (0)

#define EXPECT_FLOAT_EQ(val1, val2) EXPECT_NEAR(val1, val2, 1e-5f)

#endif  // TESTS_STUBS_TESTING_GTEST_INCLUDE_GTEST_GTEST_H_
