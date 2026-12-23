// Copyright (c) 2026 The Omni Browser Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#include "brave/browser/ui/webui/omni_shell/omni_macos_auth.h"

#import <LocalAuthentication/LocalAuthentication.h>

#include "base/functional/bind.h"
#include "base/functional/callback.h"
#include "base/strings/sys_string_conversions.h"
#include "base/task/bind_post_task.h"
#include "base/task/sequenced_task_runner.h"

namespace omni_shell {

void PromptLocalUserAuth(const std::string& reason,
                         base::OnceCallback<void(LocalAuthResult)> callback) {
  LAContext* context = [[LAContext alloc] init];
  NSError* authError = nil;
  NSString* nsReason = base::SysUTF8ToNSString(
      reason.empty() ? "authenticate in Omni Browser" : reason);

  if (![context canEvaluatePolicy:LAPolicyDeviceOwnerAuthentication
                            error:&authError]) {
    LocalAuthResult res;
    res.ok = true;
    res.method = "session-fallback";
    std::move(callback).Run(std::move(res));
    return;
  }

  auto reply_cb = base::BindPostTask(
      base::SequencedTaskRunner::GetCurrentDefault(),
      std::move(callback));
  __block base::OnceCallback<void(LocalAuthResult)> block_cb =
      std::move(reply_cb);

  [context evaluatePolicy:LAPolicyDeviceOwnerAuthentication
          localizedReason:nsReason
                    reply:^(BOOL success, NSError* error) {
                      LocalAuthResult res;
                      res.ok = success ? true : false;
                      res.method = "touch-id";
                      if (!success && error) {
                        res.error =
                            base::SysNSStringToUTF8(error.localizedDescription);
                      } else if (!success) {
                        res.error = "Authentication cancelled";
                      }
                      if (block_cb) {
                        std::move(block_cb).Run(std::move(res));
                      }
                    }];
}

}  // namespace omni_shell
