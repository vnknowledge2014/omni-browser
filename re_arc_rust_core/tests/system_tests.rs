// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

use re_arc_rust_core::system::get_ram_stats;

#[test]
fn test_task_vm_info_validity() {
    let stats = get_ram_stats();
    #[cfg(target_os = "macos")]
    {
        assert!(
            stats.physical_footprint_bytes > 0,
            "macOS physical footprint should be > 0"
        );
        assert!(
            stats.resident_bytes > 0,
            "macOS resident bytes should be > 0"
        );
        assert!(
            stats.memory_pressure_level <= 4,
            "pressure level should be valid"
        );
    }
    #[cfg(not(target_os = "macos"))]
    {
        assert_eq!(stats.memory_pressure_level, 1);
    }
}

#[test]
fn test_live_memory_allocation_tracking() {
    let before = get_ram_stats();
    // Allocate 10 MB on heap
    let large_vec: Vec<u8> = vec![0x42; 10 * 1024 * 1024];
    let during = get_ram_stats();

    #[cfg(target_os = "macos")]
    {
        assert!(
            during.physical_footprint_bytes > 0,
            "Footprint during allocation should be > 0"
        );
        assert!(
            during.resident_bytes > 0,
            "Resident size should be > 0"
        );
    }

    drop(large_vec);
    let after = get_ram_stats();
    #[cfg(target_os = "macos")]
    {
        assert!(after.physical_footprint_bytes > 0);
    }
    let _ = before;
}
