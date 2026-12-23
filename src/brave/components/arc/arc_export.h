// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#ifndef BRAVE_COMPONENTS_ARC_ARC_EXPORT_H_
#define BRAVE_COMPONENTS_ARC_ARC_EXPORT_H_

#if defined(COMPONENT_BUILD)
#if defined(WIN32)

#if defined(IS_ARC_IMPL)
#define ARC_EXPORT __declspec(dllexport)
#else
#define ARC_EXPORT __declspec(dllimport)
#endif  // defined(IS_ARC_IMPL)

#else  // defined(WIN32)
#if defined(IS_ARC_IMPL)
#define ARC_EXPORT __attribute__((visibility("default")))
#else
#define ARC_EXPORT
#endif  // defined(IS_ARC_IMPL)
#endif

#else  // defined(COMPONENT_BUILD)
#define ARC_EXPORT
#endif

#endif  // BRAVE_COMPONENTS_ARC_ARC_EXPORT_H_
