// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

use re_arc_rust_core::crypto::{zeroize_buffer, zeroize_raw, SecureBuffer};

#[test]
fn test_slice_zeroize_in_place() {
    let mut key = [0x5Au8; 32];
    assert_ne!(key, [0u8; 32]);
    zeroize_buffer(&mut key);
    assert_eq!(key, [0u8; 32]);
}

#[test]
fn test_vec_buffer_zeroize() {
    let mut buf = vec![0xEFu8; 128];
    assert_ne!(buf[0], 0);
    zeroize_buffer(&mut buf);
    assert!(buf.iter().all(|&b| b == 0));
}

#[test]
fn test_secure_buffer_drop() {
    let mut secret = SecureBuffer::new(vec![0xAA; 64]);
    assert_eq!(secret.len(), 64);
    assert_eq!(secret.as_slice()[0], 0xAA);
    secret.as_mut_slice()[0] = 0xBB;
    assert_eq!(secret.as_slice()[0], 0xBB);
    // Upon drop, ZeroizeOnDrop clears memory
    drop(secret);
}

#[test]
fn test_c_abi_zeroize_raw_pointer() {
    let mut memory = vec![0x33u8; 256];
    unsafe {
        zeroize_raw(memory.as_mut_ptr(), memory.len());
    }
    assert!(memory.iter().all(|&b| b == 0));

    // Null pointer safe no-op
    unsafe {
        zeroize_raw(std::ptr::null_mut(), 100);
    }
}
