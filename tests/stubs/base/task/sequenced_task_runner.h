// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef TESTS_STUBS_BASE_TASK_SEQUENCED_TASK_RUNNER_H_
#define TESTS_STUBS_BASE_TASK_SEQUENCED_TASK_RUNNER_H_

#include <atomic>
#include <condition_variable>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <thread>
#include <utility>

#include "base/functional/callback.h"
#include "base/location.h"
#include "base/memory/scoped_refptr.h"

namespace base {

class ThreadReplyQueue {
 public:
  void Enqueue(OnceClosure reply) {
    {
      std::lock_guard<std::mutex> lock(mu_);
      queue_.push_back(std::move(reply));
    }
    cv_.notify_all();
  }

  void DrainAll() {
    while (true) {
      OnceClosure next;
      {
        std::lock_guard<std::mutex> lock(mu_);
        if (queue_.empty()) {
          return;
        }
        next = std::move(queue_.front());
        queue_.pop_front();
      }
      if (next) {
        std::move(next).Run();
      }
    }
  }

  void WaitAndDrainUntil(const std::function<bool()>& predicate) {
    while (!predicate()) {
      OnceClosure next;
      {
        std::unique_lock<std::mutex> lock(mu_);
        cv_.wait(lock, [&]() { return !queue_.empty() || predicate(); });
        if (!queue_.empty()) {
          next = std::move(queue_.front());
          queue_.pop_front();
        }
      }
      if (next) {
        std::move(next).Run();
      }
    }
    DrainAll();
  }

  void Notify() { cv_.notify_all(); }

 private:
  std::mutex mu_;
  std::condition_variable cv_;
  std::deque<OnceClosure> queue_;
};

inline std::shared_ptr<ThreadReplyQueue> GetCurrentThreadReplyQueue() {
  thread_local std::shared_ptr<ThreadReplyQueue> queue =
      std::make_shared<ThreadReplyQueue>();
  return queue;
}

class RunLoop {
 public:
  RunLoop() : quit_flag_(std::make_shared<std::atomic<bool>>(false)) {}

  OnceClosure QuitClosure() {
    auto flag = quit_flag_;
    auto queue = GetCurrentThreadReplyQueue();
    return OnceClosure([flag, queue]() {
      flag->store(true);
      queue->Notify();
    });
  }

  void Run() {
    GetCurrentThreadReplyQueue()->WaitAndDrainUntil(
        [this]() { return quit_flag_->load(); });
  }

  static void RunUntilIdle() { GetCurrentThreadReplyQueue()->DrainAll(); }

 private:
  std::shared_ptr<std::atomic<bool>> quit_flag_;
};

class SequencedTaskRunner {
 public:
  virtual ~SequencedTaskRunner() = default;

  virtual bool PostTask(Location from_here, OnceClosure task) = 0;

  bool PostTaskAndReply(Location from_here,
                        OnceClosure task,
                        OnceClosure reply) {
    auto origin_queue = GetCurrentThreadReplyQueue();
    return PostTask(
        from_here,
        OnceClosure([task = std::move(task), reply = std::move(reply),
                     origin_queue]() mutable {
          if (task) {
            std::move(task).Run();
          }
          if (reply) {
            origin_queue->Enqueue(std::move(reply));
          }
        }));
  }

  template <typename T>
  bool DeleteSoon(Location from_here, std::unique_ptr<T> object) {
    if (!object) {
      return true;
    }
    return PostTask(from_here,
                    OnceClosure([obj = std::move(object)]() mutable {
                      obj.reset();
                    }));
  }
};

// Dedicated background worker thread implementing FIFO SequencedTaskRunner.
// Ensures ArcDatabase runs on a genuine non-UI sequence while replies run on
// the originating UI thread via RunLoop.
class WorkerSequencedTaskRunner final : public SequencedTaskRunner {
 public:
  WorkerSequencedTaskRunner() {
    worker_ = std::thread([this]() { WorkerLoop(); });
  }

  ~WorkerSequencedTaskRunner() override { Shutdown(); }

  bool PostTask(Location /*from_here*/, OnceClosure task) override {
    {
      std::lock_guard<std::mutex> lock(mu_);
      if (stopping_) {
        return false;
      }
      tasks_.push_back(std::move(task));
    }
    cv_.notify_one();
    return true;
  }

  void Shutdown() {
    {
      std::lock_guard<std::mutex> lock(mu_);
      if (stopping_) {
        return;
      }
      stopping_ = true;
    }
    cv_.notify_all();
    if (worker_.joinable()) {
      worker_.join();
    }
  }

  std::thread::id worker_thread_id() const { return worker_.get_id(); }

 private:
  void WorkerLoop() {
    while (true) {
      OnceClosure next;
      {
        std::unique_lock<std::mutex> lock(mu_);
        cv_.wait(lock, [this]() { return stopping_ || !tasks_.empty(); });
        if (tasks_.empty() && stopping_) {
          return;
        }
        next = std::move(tasks_.front());
        tasks_.pop_front();
      }
      if (next) {
        std::move(next).Run();
      }
    }
  }

  std::mutex mu_;
  std::condition_variable cv_;
  std::deque<OnceClosure> tasks_;
  bool stopping_ = false;
  std::thread worker_;
};

inline scoped_refptr<WorkerSequencedTaskRunner>
CreateBackgroundSequencedTaskRunner() {
  return MakeRefCounted<WorkerSequencedTaskRunner>();
}

}  // namespace base

#endif  // TESTS_STUBS_BASE_TASK_SEQUENCED_TASK_RUNNER_H_
