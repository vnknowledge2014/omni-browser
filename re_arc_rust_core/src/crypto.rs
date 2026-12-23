// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

use zeroize::{Zeroize, ZeroizeOnDrop};

/// Zeroizes a mutable byte slice in-place with compiler dead-store elimination protection.
pub fn zeroize_buffer(buf: &mut [u8]) {
    buf.zeroize();
}

/// Zeroizes a raw memory buffer given pointer and length.
/// Safe no-op if pointer is null or length is 0.
pub unsafe fn zeroize_raw(ptr: *mut u8, len: usize) {
    if !ptr.is_null() && len > 0 {
        let slice = std::slice::from_raw_parts_mut(ptr, len);
        slice.zeroize();
    }
}

/// A heap-allocated byte buffer that automatically zeroizes its memory upon drop.
#[derive(Debug, Zeroize, ZeroizeOnDrop)]
pub struct SecureBuffer {
    data: Vec<u8>,
}

impl SecureBuffer {
    pub fn new(data: Vec<u8>) -> Self {
        Self { data }
    }

    pub fn from_slice(slice: &[u8]) -> Self {
        Self {
            data: slice.to_vec(),
        }
    }

    pub fn as_slice(&self) -> &[u8] {
        &self.data
    }

    pub fn as_mut_slice(&mut self) -> &mut [u8] {
        &mut self.data
    }

    pub fn len(&self) -> usize {
        self.data.len()
    }

    pub fn is_empty(&self) -> bool {
        self.data.is_empty()
    }
}
