//! Engine jar swap — the local-jar leg of the in-app update entry
//! (design note 2026-12-19 §五「应用内更新（换包）」, local-package source).
//!
//! Rules (all enforced here, unit-tested below):
//!   * verify — computed sha256 must match the sidecar `<jar>.sha256` when one
//!     exists, and must match the expected digest when the caller passes one;
//!     any mismatch rejects the swap before the engine is disturbed.
//!   * install — copy the selected jar into `engine/` under a
//!     `stand-assembly-*.jar` name, verify the staged copy, back up the active
//!     jar to `engine/backup/<name>.prev-<label>` (with its own `.sha256`),
//!     then remove the old jar and rename the staged copy in. The active jar is
//!     only removed after the staged copy verifies; removal retries absorb the
//!     JVM releasing its jar lock after a graceful stop.
//!   * rollback — `restore_latest_backup` puts the newest backup (sidecar
//!     verified) back into `engine/`; backups beyond the newest 3 are pruned.
//!   * the data root is never touched — swap only writes under the install
//!     dir (`engine/`, `engine/backup/`).

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::engine;

const JAR_PREFIX: &str = "stand-assembly-";
const BACKUP_KEEP: usize = 3;
const LOCK_RELEASE_TRIES: usize = 20;
const LOCK_RELEASE_SLEEP: Duration = Duration::from_millis(500);

pub fn engine_dir(exe_dir: &Path) -> PathBuf {
    exe_dir.join("engine")
}

pub fn backup_dir(engine_dir: &Path) -> PathBuf {
    engine_dir.join("backup")
}

/// True when the exe sits in the installed layout: `engine/stand-assembly-*.jar`
/// next to it and no dev jar override (`STAND_DESKTOP_JAR`) in the environment.
pub fn installed_layout(exe_dir: &Path, dev_override: bool) -> bool {
    if dev_override {
        return false;
    }
    engine::pick_newest_jar(&engine_dir(exe_dir)).is_some()
}

pub fn sha256_hex(path: &Path) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let mut f = std::fs::File::open(path)
        .map_err(|e| format!("cannot open {}: {e}", path.display()))?;
    let mut h = Sha256::new();
    // 1 MiB on the stack overflows the default 1 MiB main-thread stack on
    // Windows — keep the streaming buffer on the heap.
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = f
            .read(&mut buf)
            .map_err(|e| format!("read {} failed: {e}", path.display()))?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(format!("{:x}", h.finalize()))
}

/// Parse a sha256 digest: accepts a bare hex string or a `sha256sum` line
/// (`<hex>  <name>`); returns lowercase hex, or None when unusable.
pub fn parse_digest(raw: &str) -> Option<String> {
    let token = raw.split_whitespace().next()?.trim().to_ascii_lowercase();
    if token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit()) {
        Some(token)
    } else {
        None
    }
}

pub fn sidecar_path(jar: &Path) -> PathBuf {
    let mut s = jar.as_os_str().to_os_string();
    s.push(".sha256");
    PathBuf::from(s)
}

/// Digest expected for `jar`: the sidecar `<jar>.sha256` when present.
/// `Ok(None)` = no sidecar (the caller decides policy), `Err` = unreadable or
/// not a sha256 line.
pub fn read_sidecar_digest(jar: &Path) -> Result<Option<String>, String> {
    let sidecar = sidecar_path(jar);
    let raw = match std::fs::read_to_string(&sidecar) {
        Ok(r) => r,
        Err(_) => return Ok(None),
    };
    match parse_digest(&raw) {
        Some(d) => Ok(Some(d)),
        None => Err(format!(
            "sidecar {} is not a sha256 line",
            sidecar.display()
        )),
    }
}

pub fn write_sidecar(jar: &Path, digest: &str) -> Result<(), String> {
    let name = jar
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    std::fs::write(sidecar_path(jar), format!("{digest}  {name}\n"))
        .map_err(|e| format!("write sidecar: {e}"))
}

/// Verify `path` against the caller-provided digest (when given) and the
/// sidecar (when present). Returns the computed digest.
pub fn verify_digest(path: &Path, expect: Option<&str>) -> Result<String, String> {
    let digest = sha256_hex(path)?;
    if let Some(exp) = expect {
        let exp = parse_digest(exp)
            .ok_or_else(|| "expected digest is not a sha256 hex string".to_string())?;
        if exp != digest {
            return Err(format!("sha256 mismatch: expected {exp}, file is {digest}"));
        }
    }
    if let Some(exp) = read_sidecar_digest(path)? {
        if exp != digest {
            return Err(format!(
                "sha256 mismatch: {} says {exp}, file is {digest}",
                sidecar_path(path).display()
            ));
        }
    }
    Ok(digest)
}

/// Install name for a selected jar: keep `stand-assembly-*.jar` names, wrap
/// everything else into the `stand-assembly-<stem>.jar` shape so
/// `pick_newest_jar` can find it.
pub fn installed_name_for(selected: &Path) -> String {
    let raw = selected
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let raw = raw.trim();
    if raw.starts_with(JAR_PREFIX) {
        // Backup names look like `<original>.prev-<label>` where original
        // already starts with the jar prefix and ends with `.jar` — recover
        // that original name so a restored backup lands under its real name.
        if let Some(end) = raw.find(".jar") {
            return raw[..end + 4].to_string();
        }
    }
    let stem = raw.strip_suffix(".jar").unwrap_or(raw);
    let clean: String = stem
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '-'
            }
        })
        .collect();
    let clean = clean.trim_matches('-').trim().to_string();
    if clean.is_empty() {
        format!("{JAR_PREFIX}swap.jar")
    } else {
        format!("{JAR_PREFIX}{clean}.jar")
    }
}

fn same_file(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(x), Ok(y)) => x == y,
        _ => a.file_name() == b.file_name(),
    }
}

#[derive(Debug, Clone)]
pub struct InstallOutcome {
    pub installed: PathBuf,
    pub backup: Option<PathBuf>,
    pub previous: Option<PathBuf>,
    pub digest: String,
}

fn remove_locked(path: &Path) -> bool {
    for _ in 0..LOCK_RELEASE_TRIES {
        if std::fs::remove_file(path).is_ok() {
            return true;
        }
        std::thread::sleep(LOCK_RELEASE_SLEEP);
    }
    std::fs::remove_file(path).is_ok()
}

/// Remove the active jar together with its `.sha256` sidecar so the engine
/// dir never keeps a stale sidecar for a jar that was swapped away.
fn remove_active_with_sidecar(active: &Path) -> bool {
    if let Some(name) = active.file_name().and_then(|n| n.to_str()) {
        let sidecar = active.with_file_name(format!("{name}.sha256"));
        let _ = std::fs::remove_file(&sidecar);
    }
    remove_locked(active)
}

fn is_backup(p: &Path) -> bool {
    p.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.starts_with("prev-"))
        .unwrap_or(false)
}

fn prune_backups(bdir: &Path) {
    let mut jars: Vec<PathBuf> = std::fs::read_dir(bdir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file() && is_backup(p))
        .collect();
    jars.sort_by_key(|p| {
        p.file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default()
    });
    while jars.len() > BACKUP_KEEP {
        let oldest = jars.remove(0);
        let _ = std::fs::remove_file(&oldest);
        let _ = std::fs::remove_file(sidecar_path(&oldest));
    }
}

pub fn latest_backup(engine_dir: &Path) -> Option<PathBuf> {
    let mut jars: Vec<PathBuf> = std::fs::read_dir(backup_dir(engine_dir))
        .ok()?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file() && is_backup(p))
        .collect();
    jars.sort_by_key(|p| {
        p.file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default()
    });
    jars.pop()
}

/// Verify + stage + back up + atomically switch the jar in `engine/`.
/// The engine must be stopped (its JVM locks the active jar on Windows).
pub fn install_jar(
    engine_dir: &Path,
    selected: &Path,
    expect: Option<&str>,
    label: &str,
) -> Result<InstallOutcome, String> {
    if !engine_dir.is_dir() {
        return Err(format!("engine dir {} does not exist", engine_dir.display()));
    }
    let digest = verify_digest(selected, expect)?;
    let active = engine::pick_newest_jar(engine_dir);
    if let Some(a) = &active {
        if same_file(a, selected) {
            return Err("selected jar is already the active engine jar".to_string());
        }
    }
    let name = installed_name_for(selected);
    let staged = engine_dir.join(format!("{name}.tmp-{label}"));
    let _ = std::fs::remove_file(&staged);
    std::fs::copy(selected, &staged).map_err(|e| format!("stage copy failed: {e}"))?;
    let staged_digest = sha256_hex(&staged)?;
    if staged_digest != digest {
        let _ = std::fs::remove_file(&staged);
        return Err("staged copy does not match the selected jar (sha256)".to_string());
    }

    let mut backup = None;
    if let Some(a) = &active {
        let bdir = backup_dir(engine_dir);
        std::fs::create_dir_all(&bdir).map_err(|e| format!("backup dir: {e}"))?;
        let aname = a
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "jar".to_string());
        let bpath = bdir.join(format!("{aname}.prev-{label}"));
        std::fs::copy(a, &bpath).map_err(|e| format!("backup copy failed: {e}"))?;
        let adigest = sha256_hex(a)?;
        write_sidecar(&bpath, &adigest)?;
        prune_backups(&bdir);
        backup = Some(bpath);
    }

    if let Some(a) = &active {
        if !remove_active_with_sidecar(a) {
            let _ = std::fs::remove_file(&staged);
            return Err(format!(
                "active jar {} is locked (engine still running?)",
                a.display()
            ));
        }
    }
    let installed = engine_dir.join(&name);
    if let Err(e) = std::fs::rename(&staged, &installed) {
        if let (Some(b), Some(a)) = (&backup, &active) {
            let _ = std::fs::copy(b, a);
        }
        let _ = std::fs::remove_file(&staged);
        return Err(format!("rename staged jar into place failed: {e}"));
    }
    let _ = write_sidecar(&installed, &digest);
    Ok(InstallOutcome {
        installed,
        backup,
        previous: active,
        digest,
    })
}

/// Put the newest backup (sidecar-verified) back into `engine/`.
pub fn restore_latest_backup(engine_dir: &Path) -> Result<PathBuf, String> {
    let b = latest_backup(engine_dir)
        .ok_or_else(|| "no backup jar found to roll back to".to_string())?;
    let expected = read_sidecar_digest(&b)?
        .ok_or_else(|| format!("backup {} has no .sha256 sidecar", b.display()))?;
    let digest = sha256_hex(&b)?;
    if digest != expected {
        return Err(format!("backup {} failed sha256 verification", b.display()));
    }
    let bname = b
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .ok_or_else(|| "backup has no file name".to_string())?;
    let name = bname
        .split(".prev-")
        .next()
        .unwrap_or(&bname)
        .to_string();
    let target = engine_dir.join(&name);
    if let Some(a) = engine::pick_newest_jar(engine_dir) {
        if !remove_active_with_sidecar(&a) {
            return Err(format!(
                "active jar {} is locked; cannot roll back",
                a.display()
            ));
        }
    }
    std::fs::copy(&b, &target).map_err(|e| format!("rollback copy failed: {e}"))?;
    let copied = sha256_hex(&target)?;
    if copied != digest {
        return Err("rollback copy failed sha256 verification".to_string());
    }
    let _ = write_sidecar(&target, &digest);
    Ok(target)
}

/// Wait until nothing answers `/api/health` on `port` (engine fully down).
pub fn wait_engine_down(port: u16, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        if engine::probe_health(port).is_none() {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(Duration::from_millis(400));
    }
}

/// UTC timestamp label `yyyymmdd-hhmmss` for backup/staging suffixes.
pub fn now_label() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let (y, m, d) = civil_from_days((secs / 86400) as i64);
    let rem = secs % 86400;
    format!(
        "{y:04}{m:02}{d:02}-{:02}{:02}{:02}",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
}

fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("stand-desktop-swap-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn write(path: &Path, content: &[u8]) {
        std::fs::write(path, content).unwrap();
    }

    #[test]
    fn parse_digest_accepts_bare_and_sha256sum_lines() {
        let h = "a".repeat(64);
        assert_eq!(parse_digest(&h).as_deref(), Some(h.as_str()));
        assert_eq!(parse_digest(&format!("{h}  file.jar")).as_deref(), Some(h.as_str()));
        assert_eq!(parse_digest(&h.to_ascii_uppercase()).as_deref(), Some(h.as_str()));
        assert_eq!(parse_digest("nothex"), None);
        assert_eq!(parse_digest(""), None);
        assert_eq!(parse_digest(&"g".repeat(64)), None);
    }

    #[test]
    fn verify_digest_rejects_mismatch_but_accepts_match() {
        let dir = tmp("verify");
        let jar = dir.join("stand-assembly-t.jar");
        write(&jar, b"payload");
        let d = sha256_hex(&jar).unwrap();
        assert_eq!(verify_digest(&jar, Some(&d)).unwrap(), d);
        assert!(verify_digest(&jar, Some(&"b".repeat(64))).is_err());
        write(&sidecar_path(&jar), format!("{d}  x.jar\n").as_bytes());
        assert_eq!(verify_digest(&jar, None).unwrap(), d);
        // sidecar wins: a mismatched expected arg is caught, and a wrong sidecar rejects
        assert!(verify_digest(&jar, Some(&"c".repeat(64))).is_err());
        write(&sidecar_path(&jar), format!("{}  x.jar\n", "d".repeat(64)).as_bytes());
        assert!(verify_digest(&jar, None).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sidecar_missing_is_none_and_unparseable_is_error() {
        let dir = tmp("sidecar");
        let jar = dir.join("stand-assembly-t.jar");
        write(&jar, b"x");
        assert_eq!(read_sidecar_digest(&jar).unwrap(), None);
        write(&sidecar_path(&jar), b"garbage");
        assert!(read_sidecar_digest(&jar).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn installed_name_keeps_pattern_and_wraps_others() {
        assert_eq!(
            installed_name_for(Path::new("C:/x/stand-assembly-2026.12.21-beta.2.jar")),
            "stand-assembly-2026.12.21-beta.2.jar"
        );
        assert_eq!(
            installed_name_for(Path::new("C:/x/engine.jar")),
            "stand-assembly-engine.jar"
        );
        assert_eq!(
            installed_name_for(Path::new("my engine (1).jar")),
            "stand-assembly-my-engine--1.jar"
        );
        assert_eq!(
            installed_name_for(Path::new(
                "stand-assembly-2026.12.18-beta.4.jar.prev-20261221-153316"
            )),
            "stand-assembly-2026.12.18-beta.4.jar"
        );
    }

    #[test]
    fn install_replaces_active_and_backs_it_up() {
        let dir = tmp("install");
        let ed = dir.join("engine");
        std::fs::create_dir_all(&ed).unwrap();
        let active = ed.join("stand-assembly-a.jar");
        let selected = dir.join("stand-assembly-b.jar");
        write(&active, b"old-engine-bytes");
        write(&selected, b"new-engine-bytes");
        write(&ed.join("stand-assembly-a.jar.sha256"), b"deadbeef\n");
        let sel_digest = sha256_hex(&selected).unwrap();
        let active_digest = sha256_hex(&active).unwrap();

        let out = install_jar(&ed, &selected, None, "T0").unwrap();
        assert_eq!(out.installed, ed.join("stand-assembly-b.jar"));
        assert_eq!(sha256_hex(&out.installed).unwrap(), sel_digest);
        assert_eq!(engine::pick_newest_jar(&ed).unwrap(), out.installed);
        assert!(!active.exists());
        assert!(!ed.join("stand-assembly-a.jar.sha256").exists());
        let backup = out.backup.unwrap();
        assert!(backup.file_name().unwrap().to_string_lossy().ends_with(".prev-T0"));
        assert_eq!(sha256_hex(&backup).unwrap(), active_digest);
        assert_eq!(read_sidecar_digest(&backup).unwrap().unwrap(), active_digest);
        assert_eq!(read_sidecar_digest(&out.installed).unwrap().unwrap(), sel_digest);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn install_rejects_digest_mismatch_and_same_jar_without_touching_active() {
        let dir = tmp("reject");
        let ed = dir.join("engine");
        std::fs::create_dir_all(&ed).unwrap();
        let active = ed.join("stand-assembly-a.jar");
        let selected = dir.join("stand-assembly-b.jar");
        write(&active, b"old");
        write(&selected, b"new");
        assert!(install_jar(&ed, &selected, Some(&"e".repeat(64)), "T").is_err());
        assert!(active.exists());
        assert!(!ed.join("stand-assembly-b.jar").exists());
        assert!(install_jar(&ed, &active, None, "T").is_err());
        assert!(active.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn restore_rolls_back_to_verified_backup() {
        let dir = tmp("restore");
        let ed = dir.join("engine");
        std::fs::create_dir_all(&ed).unwrap();
        let active = ed.join("stand-assembly-a.jar");
        let selected = dir.join("stand-assembly-b.jar");
        write(&active, b"old-engine-bytes");
        write(&selected, b"new-engine-bytes");
        install_jar(&ed, &selected, None, "T1").unwrap();
        let restored = restore_latest_backup(&ed).unwrap();
        assert_eq!(restored, active);
        assert_eq!(std::fs::read(&restored).unwrap(), b"old-engine-bytes");
        assert_eq!(engine::pick_newest_jar(&ed).unwrap(), restored);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn backups_are_pruned_to_three() {
        let dir = tmp("prune");
        let ed = dir.join("engine");
        std::fs::create_dir_all(&ed).unwrap();
        let active = ed.join("stand-assembly-a.jar");
        write(&active, b"v0");
        for i in 0..4 {
            let sel = dir.join(format!("stand-assembly-v{i}.jar"));
            write(&sel, format!("content-{i}").as_bytes());
            install_jar(&ed, &sel, None, &format!("T{i}")).unwrap();
        }
        let bdir = backup_dir(&ed);
        let count = std::fs::read_dir(&bdir).unwrap().flatten().count();
        assert!(count <= BACKUP_KEEP * 2, "backup dir grew unbounded: {count}");
        assert!(latest_backup(&ed).is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn now_label_shape() {
        let l = now_label();
        assert_eq!(l.len(), 15);
        assert_eq!(l.as_bytes()[8], b'-');
        assert!(l.bytes().all(|b| b.is_ascii_digit() || b == b'-'));
    }
}
