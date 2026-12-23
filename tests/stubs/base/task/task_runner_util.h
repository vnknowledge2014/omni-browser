// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_BASE_TASK_TASK_RUNNER_UTIL_H_
#define TESTS_STUBS_BASE_TASK_TASK_RUNNER_UTIL_H_

#include <memory>
#include <utility>

#include "base/functional/callback.h"
#include "base/location.h"
#include "base/task/sequenced_task_runner.h"

namespace base {

template <typename TaskReturnType, typename ReplyArgType>
bool PostTaskAndReplyWithResult(SequencedTaskRunner* task_runner,
                                Location from_here,
                                OnceCallback<TaskReturnType()> task,
                                OnceCallback<void(ReplyArgType)> reply) {
  auto result = std::make_shared<TaskReturnType>();
  return task_runner->PostTaskAndReply(
      from_here,
      OnceClosure([task = std::move(task), result]() mutable {
        *result = std::move(task).Run();
      }),
      OnceClosure([reply = std::move(reply), result]() mutable {
        if (reply) {
          std::move(reply).Run(std::move(*result));
        }
      }));
}

}  // namespace base

#endif  // TESTS_STUBS_BASE_TASK_TASK_RUNNER_UTIL_H_
