// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

#[cfg(feature = "napi-addon")]
extern crate napi_build;

fn main() {
    #[cfg(feature = "napi-addon")]
    {
        napi_build::setup();
        #[cfg(target_os = "macos")]
        {
            println!("cargo:rustc-link-arg=-undefined");
            println!("cargo:rustc-link-arg=dynamic_lookup");
        }
    }
}
