// Copyright (c) 2026 The Brave Authors. All rights reserved.
// Licensed under the Apache License, Version 2.0 (the "License"); see LICENSE.

use serde::{Deserialize, Serialize};

#[repr(C)]
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct RamStats {
    pub physical_footprint_bytes: u64,
    pub resident_bytes: u64,
    pub compressed_bytes: u64,
    pub virtual_size_bytes: u64,
    pub memory_pressure_level: u32, // 1 = Normal, 2 = Warning, 4 = Critical
    pub reserved_padding: u32,
}

#[cfg(target_os = "macos")]
fn query_macos_pressure_level() -> u32 {
    let mut level: i32 = 0;
    let mut size = std::mem::size_of::<i32>();
    let name = b"kern.memorystatus_vm_pressure_level\0";
    let res = unsafe {
        libc::sysctlbyname(
            name.as_ptr() as *const libc::c_char,
            &mut level as *mut _ as *mut libc::c_void,
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    if res == 0 && level > 0 {
        level as u32
    } else {
        1 // Default: Normal (1=Normal, 2=Warning, 4=Critical)
    }
}

/// Retrieves real-time process memory footprint and macOS system memory pressure.
pub fn get_ram_stats() -> RamStats {
    #[cfg(target_os = "macos")]
    {
        use mach2::traps::mach_task_self;
        use mach2::message::mach_msg_type_number_t;
        use mach2::task::task_info;
        use mach2::task_info::{task_vm_info, TASK_VM_INFO};
        use mach2::vm_types::natural_t;
        use std::mem::{size_of, MaybeUninit};

        let mut vm_info = MaybeUninit::<task_vm_info>::zeroed();
        let mut count = (size_of::<task_vm_info>() / size_of::<natural_t>()) as mach_msg_type_number_t;

        let kr = unsafe {
            task_info(
                mach_task_self(),
                TASK_VM_INFO,
                vm_info.as_mut_ptr() as *mut i32,
                &mut count,
            )
        };

        let (phys_footprint, resident, compressed, virtual_size) = if kr == 0 {
            let info = unsafe { vm_info.assume_init() };
            (
                info.phys_footprint as u64,
                info.resident_size as u64,
                info.compressed as u64,
                info.virtual_size as u64,
            )
        } else {
            (0, 0, 0, 0)
        };

        let pressure = query_macos_pressure_level();

        RamStats {
            physical_footprint_bytes: phys_footprint,
            resident_bytes: resident,
            compressed_bytes: compressed,
            virtual_size_bytes: virtual_size,
            memory_pressure_level: pressure,
            reserved_padding: 0,
        }
    }

    #[cfg(target_os = "linux")]
    {
        let page_size = unsafe { libc::sysconf(libc::_SC_PAGESIZE) };
        let page_bytes = if page_size > 0 { page_size as u64 } else { 4096 };
        let (virtual_size, resident) = std::fs::read_to_string("/proc/self/statm")
            .ok()
            .and_then(|raw| {
                let mut parts = raw.split_whitespace();
                let vsize_pages = parts.next()?.parse::<u64>().ok()?;
                let rss_pages = parts.next()?.parse::<u64>().ok()?;
                Some((
                    vsize_pages.saturating_mul(page_bytes),
                    rss_pages.saturating_mul(page_bytes),
                ))
            })
            .unwrap_or((0, 0));

        let mut mem_total_kb: u64 = 0;
        let mut mem_avail_kb: u64 = 0;
        if let Ok(meminfo) = std::fs::read_to_string("/proc/meminfo") {
            for line in meminfo.lines() {
                if let Some(rest) = line.strip_prefix("MemTotal:") {
                    mem_total_kb = rest
                        .split_whitespace()
                        .next()
                        .and_then(|v| v.parse::<u64>().ok())
                        .unwrap_or(0);
                } else if let Some(rest) = line.strip_prefix("MemAvailable:") {
                    mem_avail_kb = rest
                        .split_whitespace()
                        .next()
                        .and_then(|v| v.parse::<u64>().ok())
                        .unwrap_or(0);
                }
            }
        }

        let pressure = if mem_total_kb > 0 && mem_avail_kb > 0 {
            if mem_avail_kb.saturating_mul(10) < mem_total_kb {
                4 // Critical (<10% available)
            } else if mem_avail_kb.saturating_mul(5) < mem_total_kb {
                2 // Warning (<20% available)
            } else {
                1 // Normal
            }
        } else {
            1
        };

        RamStats {
            physical_footprint_bytes: resident,
            resident_bytes: resident,
            compressed_bytes: 0,
            virtual_size_bytes: virtual_size,
            memory_pressure_level: pressure,
            reserved_padding: 0,
        }
    }

    #[cfg(target_os = "windows")]
    {
        #[repr(C)]
        struct MemoryStatusEx {
            dw_length: u32,
            dw_memory_load: u32,
            ull_total_phys: u64,
            ull_avail_phys: u64,
            ull_total_page_file: u64,
            ull_avail_page_file: u64,
            ull_total_virtual: u64,
            ull_avail_virtual: u64,
            ull_avail_extended_virtual: u64,
        }
        #[repr(C)]
        struct ProcessMemoryCounters {
            cb: u32,
            page_fault_count: u32,
            peak_working_set_size: usize,
            working_set_size: usize,
            quota_peak_paged_pool_usage: usize,
            quota_paged_pool_usage: usize,
            quota_peak_non_paged_pool_usage: usize,
            quota_non_paged_pool_usage: usize,
            pagefile_usage: usize,
            peak_pagefile_usage: usize,
        }
        #[link(name = "kernel32")]
        extern "system" {
            fn GlobalMemoryStatusEx(lp_buffer: *mut MemoryStatusEx) -> i32;
            fn GetCurrentProcess() -> *mut std::ffi::c_void;
            fn K32GetProcessMemoryInfo(
                process: *mut std::ffi::c_void,
                ppsmem_counters: *mut ProcessMemoryCounters,
                cb: u32,
            ) -> i32;
        }

        let mut mem_status = MemoryStatusEx {
            dw_length: std::mem::size_of::<MemoryStatusEx>() as u32,
            dw_memory_load: 0,
            ull_total_phys: 0,
            ull_avail_phys: 0,
            ull_total_page_file: 0,
            ull_avail_page_file: 0,
            ull_total_virtual: 0,
            ull_avail_virtual: 0,
            ull_avail_extended_virtual: 0,
        };
        let pressure = if unsafe { GlobalMemoryStatusEx(&mut mem_status) } != 0 {
            if mem_status.dw_memory_load >= 90 {
                4
            } else if mem_status.dw_memory_load >= 80 {
                2
            } else {
                1
            }
        } else {
            1
        };

        let mut pmc = ProcessMemoryCounters {
            cb: std::mem::size_of::<ProcessMemoryCounters>() as u32,
            page_fault_count: 0,
            peak_working_set_size: 0,
            working_set_size: 0,
            quota_peak_paged_pool_usage: 0,
            quota_paged_pool_usage: 0,
            quota_peak_non_paged_pool_usage: 0,
            quota_non_paged_pool_usage: 0,
            pagefile_usage: 0,
            peak_pagefile_usage: 0,
        };
        let (resident, virtual_size) = if unsafe {
            K32GetProcessMemoryInfo(GetCurrentProcess(), &mut pmc, pmc.cb)
        } != 0
        {
            (pmc.working_set_size as u64, pmc.pagefile_usage as u64)
        } else {
            (0, 0)
        };

        RamStats {
            physical_footprint_bytes: resident,
            resident_bytes: resident,
            compressed_bytes: 0,
            virtual_size_bytes: virtual_size,
            memory_pressure_level: pressure,
            reserved_padding: 0,
        }
    }

    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        RamStats {
            physical_footprint_bytes: 0,
            resident_bytes: 0,
            compressed_bytes: 0,
            virtual_size_bytes: 0,
            memory_pressure_level: 1,
            reserved_padding: 0,
        }
    }
}
