//! JVM heap/OOM argument plan for the native (`stand.exe start`) daemon spawn.
//!
//! Parity source of truth: `nebflow.cli.JvmHeapPlan` (Scala). The launcher face
//! (`stand.cmd` → jar CLI `stand start`) already passes the plan produced by
//! `JvmHeapPlan.spawnArgs`. The native Rust CLI spawns `java` directly, so
//! before this module it passed **no** heap/OOM flags at all — the incident of
//! 2026-12-16: the `stand.cmd` path got `-Xmx4096m -XX:+ExitOnOutOfMemoryError
//! -XX:+HeapDumpOnOutOfMemoryError ...` while `stand.exe start` (pid 10596)
//! ran with an unbounded heap and no OOM options.
//!
//! Resolution chain (identical to JvmHeapPlan): env `STAND_HEAP_MB` /
//! `NEBFLOW_HEAP_MB`, then config `jvm.heapMb`, then config
//! `jvm.heapPercent` (physical memory percent, not clamped), then auto
//! `clamp(ceilGiB(physical * 12.5%), 1 GiB, 8 GiB)` (2 GiB fallback when
//! physical memory is unreadable). Author ruling 2026-12-16 15:37 raised the
//! auto ceiling from 4 GiB to 8 GiB; `-Xms` equals `-Xmx` on bounded tiers
//! (auto/fallback/env/config.heapMb) and is omitted on the percent tier.
//! `-XX:+ExitOnOutOfMemoryError` defaults on (`jvm.exitOnOom`, missing = true).
//! `-XX:+HeapDumpOnOutOfMemoryError` defaults on (`jvm.heapDumpOnOom`, missing =
//! true) and is gated by the dump disk watermark (free space > 2× heap;
//! probe failure fails open). Dump/crash dir = `<home>/logs/jvm`.

use std::path::Path;

use serde_json::Value;

pub const AUTO_PERCENT: f64 = 12.5;
pub const AUTO_FLOOR_MB: u64 = 1024;
pub const AUTO_CEIL_MB: u64 = 8192;
pub const FALLBACK_HEAP_MB: u64 = 2048;
pub const HEAP_DUMP_FREE_SPACE_FACTOR: u64 = 2;
pub const MIN_HEAP_MB: u64 = 256;
pub const MAX_HEAP_MB: u64 = 131072;
pub const MIN_HEAP_PERCENT: f64 = 1.0;
pub const MAX_HEAP_PERCENT: f64 = 100.0;

pub const CONFIG_SECTION: &str = "jvm";
pub const KEY_HEAP_MB: &str = "heapMb";
pub const KEY_HEAP_PERCENT: &str = "heapPercent";
pub const KEY_EXIT_ON_OOM: &str = "exitOnOom";
pub const KEY_HEAP_DUMP_ON_OOM: &str = "heapDumpOnOom";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HeapPlan {
    pub heap_mb: u64,
    pub source: String,
    pub exit_on_oom: bool,
    pub heap_dump_on_oom: bool,
    pub args: Vec<String>,
}

/// Auto tier: `clamp(ceilGiB(physical × 12.5%), 1, 8) GiB`; unknown physical memory → 2 GiB.
pub fn auto_heap_mb(physical_mb: Option<u64>) -> u64 {
    match physical_mb {
        None => FALLBACK_HEAP_MB,
        Some(mb) => {
            let gib = (mb as f64 * AUTO_PERCENT / 100.0 / 1024.0).ceil() * 1024.0;
            let raw = gib.round() as u64;
            raw.clamp(AUTO_FLOOR_MB, AUTO_CEIL_MB)
        }
    }
}

/// Percent tier: physical × p/100, NOT clamped (author ruling: max usage).
pub fn percent_heap_mb(physical_mb: Option<u64>, percent: f64) -> Option<u64> {
    physical_mb.map(|mb| ((mb as f64 * percent / 100.0).round() as u64).max(1))
}

pub fn valid_percent(p: f64) -> bool {
    (MIN_HEAP_PERCENT..=MAX_HEAP_PERCENT).contains(&p)
}

pub fn heap_dump_allowed(free_bytes: Option<u64>, heap_mb: u64) -> bool {
    match free_bytes {
        None => true,
        Some(free) => free > heap_mb * 1024 * 1024 * HEAP_DUMP_FREE_SPACE_FACTOR,
    }
}

fn config_jvm(config: Option<&Value>) -> Option<&Value> {
    config?.get(CONFIG_SECTION)
}

pub fn heap_mb_from_config(config: Option<&Value>) -> Option<u64> {
    let v = config_jvm(config)?.get(KEY_HEAP_MB)?.as_u64()?;
    if (MIN_HEAP_MB..=MAX_HEAP_MB).contains(&v) {
        Some(v)
    } else {
        None
    }
}

pub fn heap_percent_from_config(config: Option<&Value>) -> Option<f64> {
    let v = config_jvm(config)?.get(KEY_HEAP_PERCENT)?.as_f64()?;
    if valid_percent(v) {
        Some(v)
    } else {
        None
    }
}

pub fn exit_on_oom_from_config(config: Option<&Value>) -> bool {
    config_jvm(config)
        .and_then(|j| j.get(KEY_EXIT_ON_OOM))
        .and_then(|v| v.as_bool())
        .unwrap_or(true)
}

pub fn heap_dump_on_oom_from_config(config: Option<&Value>) -> bool {
    config_jvm(config)
        .and_then(|j| j.get(KEY_HEAP_DUMP_ON_OOM))
        .and_then(|v| v.as_bool())
        .unwrap_or(true)
}

/// env `STAND_HEAP_MB` > `NEBFLOW_HEAP_MB` (dual-prefix rule as `Branding.env`).
pub fn heap_mb_from_env<F: Fn(&str) -> Option<String>>(get_env: F) -> Option<u64> {
    for key in ["STAND_HEAP_MB", "NEBFLOW_HEAP_MB"] {
        if let Some(raw) = get_env(key) {
            if let Ok(mb) = raw.trim().parse::<u64>() {
                if (MIN_HEAP_MB..=MAX_HEAP_MB).contains(&mb) {
                    return Some(mb);
                }
            }
        }
    }
    None
}

/// Main resolution entry (pure; every input injected).
pub fn resolve_plan<F: Fn(&str) -> Option<String>>(
    get_env: F,
    config: Option<&Value>,
    physical_mb: Option<u64>,
    free_bytes: Option<u64>,
) -> HeapPlan {
    let (heap_mb, source, percent_tier) = if let Some(mb) = heap_mb_from_env(get_env) {
        (mb, "env".to_string(), false)
    } else if let Some(mb) = heap_mb_from_config(config) {
        (mb, format!("config:{KEY_HEAP_MB}"), false)
    } else if let Some(p) = heap_percent_from_config(config) {
        match percent_heap_mb(physical_mb, p) {
            Some(mb) => (mb, format!("config:{KEY_HEAP_PERCENT}({p}%)"), true),
            None => (FALLBACK_HEAP_MB, "fallback".to_string(), false),
        }
    } else if physical_mb.is_some() {
        (auto_heap_mb(physical_mb), "auto".to_string(), false)
    } else {
        (FALLBACK_HEAP_MB, "fallback".to_string(), false)
    };
    let exit_on_oom = exit_on_oom_from_config(config);
    let dump_enabled = heap_dump_on_oom_from_config(config);
    let dump_allowed = heap_dump_allowed(free_bytes, heap_mb);
    let mut args = Vec::new();
    args.push(format!("-Xmx{heap_mb}m"));
    if !percent_tier {
        args.push(format!("-Xms{heap_mb}m"));
    }
    if exit_on_oom {
        args.push("-XX:+ExitOnOutOfMemoryError".to_string());
    }
    if dump_enabled && dump_allowed {
        args.push("-XX:+HeapDumpOnOutOfMemoryError".to_string());
    }
    HeapPlan {
        heap_mb,
        source,
        exit_on_oom,
        heap_dump_on_oom: dump_enabled && dump_allowed,
        args,
    }
}

pub fn dump_args(dump_dir: &str) -> Vec<String> {
    vec![format!("-XX:HeapDumpPath={dump_dir}")]
}

pub fn error_file_args(dump_dir: &str) -> Vec<String> {
    let sep = if dump_dir.ends_with('/') || dump_dir.ends_with('\\') {
        ""
    } else {
        std::path::MAIN_SEPARATOR_STR
    };
    vec![format!("-XX:ErrorFile={dump_dir}{sep}hs_err_pid%p.log")]
}

pub fn dir_with_sep(dir: &Path) -> String {
    let s = dir.to_string_lossy().to_string();
    if s.ends_with('/') || s.ends_with('\\') {
        s
    } else {
        format!("{s}{}", std::path::MAIN_SEPARATOR)
    }
}

fn read_config_json(data_root: &Path) -> Option<Value> {
    for name in ["stand.json", "nebflow.json"] {
        let path = data_root.join(name);
        if !path.is_file() {
            continue;
        }
        let raw = std::fs::read_to_string(&path).ok()?;
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed == "{}" {
            return None;
        }
        return serde_json::from_str(trimmed).ok();
    }
    None
}

/// Production assembly face (consumed by `daemon::spawn_and_wait_daemon`):
/// create `<home>/logs/jvm`, resolve the plan, append dump/crash path args.
pub fn spawn_args(data_root: &Path) -> Vec<String> {
    let dump_dir = data_root.join("logs").join("jvm");
    let _ = std::fs::create_dir_all(&dump_dir);
    let dump_dir_with_sep = dir_with_sep(&dump_dir);
    let config = read_config_json(data_root);
    let free = free_disk_bytes(&dump_dir);
    let plan = resolve_plan(
        |k| std::env::var(k).ok(),
        config.as_ref(),
        physical_memory_mb(),
        free,
    );
    let mut args = plan.args;
    if plan.heap_dump_on_oom {
        args.extend(dump_args(&dump_dir_with_sep));
    }
    args.extend(error_file_args(&dump_dir_with_sep));
    args
}

#[cfg(windows)]
pub fn physical_memory_mb() -> Option<u64> {
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    unsafe {
        let mut status: MEMORYSTATUSEX = std::mem::zeroed();
        status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
        if GlobalMemoryStatusEx(&mut status) != 0 && status.ullTotalPhys > 0 {
            Some(status.ullTotalPhys / (1024 * 1024))
        } else {
            None
        }
    }
}

#[cfg(not(windows))]
pub fn physical_memory_mb() -> Option<u64> {
    let raw = std::fs::read_to_string("/proc/meminfo").ok()?;
    for line in raw.lines() {
        if let Some(rest) = line.strip_prefix("MemTotal:") {
            let kb: u64 = rest.split_whitespace().next()?.parse().ok()?;
            if kb > 0 {
                return Some(kb / 1024);
            }
        }
    }
    None
}

#[cfg(windows)]
pub fn free_disk_bytes(dir: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let wide: Vec<u16> = dir
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut available: u64 = 0;
    let ok = unsafe {
        GetDiskFreeSpaceExW(wide.as_ptr(), &mut available, std::ptr::null_mut(), std::ptr::null_mut())
    };
    if ok != 0 && available > 0 {
        Some(available)
    } else {
        None
    }
}

#[cfg(not(windows))]
pub fn free_disk_bytes(dir: &Path) -> Option<u64> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let c = CString::new(dir.as_os_str().as_bytes()).ok()?;
    unsafe {
        let mut st: libc::statvfs = std::mem::zeroed();
        if libc::statvfs(c.as_ptr(), &mut st) == 0 && st.f_bavail > 0 && st.f_frsize > 0 {
            Some(st.f_bavail as u64 * st.f_frsize as u64)
        } else {
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::collections::BTreeMap;

    fn env_of(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let map: BTreeMap<String, String> = pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        move |k: &str| map.get(k).cloned()
    }

    #[test]
    fn auto_tier_clamps_between_1_and_8_gib() {
        assert_eq!(auto_heap_mb(None), 2048);
        assert_eq!(auto_heap_mb(Some(4096)), 1024); // 512 -> floor 1024
        assert_eq!(auto_heap_mb(Some(32768)), 4096); // 12.5% = 4096
        assert_eq!(auto_heap_mb(Some(64891)), 8192); // 8111 -> ceilGiB 8192 (8 GiB ruling)
        assert_eq!(auto_heap_mb(Some(65536)), 8192); // 8192 exact
        assert_eq!(auto_heap_mb(Some(102400)), 8192); // ceil 8 GiB
    }

    #[test]
    fn percent_tier_is_not_clamped() {
        assert_eq!(percent_heap_mb(Some(65536), 90.0), Some(58982));
        assert_eq!(percent_heap_mb(None, 90.0), None);
    }

    #[test]
    fn resolution_chain_priority_and_sources() {
        let cfg = json!({"jvm": {"heapMb": 3000, "heapPercent": 50}});
        let p = resolve_plan(env_of(&[("STAND_HEAP_MB", "1500")]), Some(&cfg), Some(65536), None);
        assert_eq!(p.heap_mb, 1500);
        assert_eq!(p.source, "env");

        let p = resolve_plan(env_of(&[]), Some(&cfg), Some(65536), None);
        assert_eq!(p.heap_mb, 3000);
        assert_eq!(p.source, "config:heapMb");

        let cfg = json!({"jvm": {"heapPercent": 50}});
        let p = resolve_plan(env_of(&[]), Some(&cfg), Some(65536), None);
        assert_eq!(p.heap_mb, 32768);
        assert_eq!(p.source, "config:heapPercent(50%)");

        let p = resolve_plan(env_of(&[]), Some(&json!({})), Some(64891), None);
        assert_eq!(p.heap_mb, 8192);
        assert_eq!(p.source, "auto");

        let p = resolve_plan(env_of(&[]), None, None, None);
        assert_eq!(p.heap_mb, 2048);
        assert_eq!(p.source, "fallback");
    }

    #[test]
    fn oom_flags_default_on_and_respect_disk_watermark_and_config() {
        let p = resolve_plan(env_of(&[]), None, Some(64891), Some(100 * 1024 * 1024 * 1024));
        assert!(p.exit_on_oom);
        assert!(p.heap_dump_on_oom);
        assert_eq!(
            p.args,
            vec![
                "-Xmx8192m".to_string(),
                "-Xms8192m".to_string(),
                "-XX:+ExitOnOutOfMemoryError".to_string(),
                "-XX:+HeapDumpOnOutOfMemoryError".to_string()
            ]
        );

        // free 4 GiB <= 2 x 8 GiB heap -> dump blocked (probe failure fails open)
        let p = resolve_plan(env_of(&[]), None, Some(64891), Some(4 * 1024 * 1024 * 1024));
        assert!(!p.heap_dump_on_oom);
        assert!(p.exit_on_oom);
        assert_eq!(p.args.len(), 3);

        let off = json!({"jvm": {"exitOnOom": false, "heapDumpOnOom": false}});
        let p = resolve_plan(env_of(&[]), Some(&off), Some(64891), None);
        assert_eq!(p.args, vec!["-Xmx8192m".to_string(), "-Xms8192m".to_string()]);

        // percent tier: no -Xms (committing near-full physical memory up front can fail boot)
        let pct = json!({"jvm": {"heapPercent": 90}});
        let p = resolve_plan(env_of(&[]), Some(&pct), Some(65536), None);
        assert_eq!(p.heap_mb, 58982);
        assert_eq!(
            p.args,
            vec![
                "-Xmx58982m".to_string(),
                "-XX:+ExitOnOutOfMemoryError".to_string(),
                "-XX:+HeapDumpOnOutOfMemoryError".to_string()
            ]
        );
    }

    #[test]
    fn env_out_of_range_is_ignored_and_dual_prefix_works() {
        assert_eq!(heap_mb_from_env(env_of(&[("STAND_HEAP_MB", "10")])), None);
        assert_eq!(heap_mb_from_env(env_of(&[("STAND_HEAP_MB", "999999")])), None);
        assert_eq!(
            heap_mb_from_env(env_of(&[("NEBFLOW_HEAP_MB", "1500")])),
            Some(1500)
        );
    }

    #[test]
    fn dump_and_error_file_paths_land_under_home_logs_jvm() {
        let args = dump_args("C:\\home\\logs\\jvm\\");
        assert_eq!(args, vec!["-XX:HeapDumpPath=C:\\home\\logs\\jvm\\"]);
        let err = error_file_args("C:\\home\\logs\\jvm\\");
        assert_eq!(err, vec!["-XX:ErrorFile=C:\\home\\logs\\jvm\\hs_err_pid%p.log"]);
        let err = error_file_args("C:\\home\\logs\\jvm");
        assert_eq!(
            err,
            vec![format!(
                "-XX:ErrorFile=C:\\home\\logs\\jvm{}hs_err_pid%p.log",
                std::path::MAIN_SEPARATOR
            )]
        );
    }
}
