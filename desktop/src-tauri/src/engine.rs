//! Engine probe / classification / spawn / stop.
//!
//! Single-engine rule (design note 2026-12-19 §四, SingleInstanceGuard parity):
//!   * own data root already serving on the port  -> Attach (do not start a second engine)
//!   * another root / another product / unprovable -> Refuse (never kill, never focus another home)
//!   * nothing healthy on the port                 -> Launch our own engine child
//!
//! Ownership is proven without process APIs: the loopback-only
//! `GET /api/shutdown` returns `{product, pid}` (no credential needed on the
//! loopback leg); if that pid equals `<dataRoot>/.pid`, the occupant is ours.

use std::fs::OpenOptions;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use crate::config::ShellConfig;
use crate::http;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Health {
    pub status: Option<String>,
    pub phase: Option<String>,
    pub product: Option<String>,
    pub version: Option<String>,
    pub device_id: Option<String>,
    pub device_name: Option<String>,
}

pub fn parse_health(v: &serde_json::Value) -> Health {
    fn s(v: &serde_json::Value, k: &str) -> Option<String> {
        v.get(k).and_then(|x| x.as_str()).map(|x| x.to_string())
    }
    Health {
        status: s(v, "status"),
        phase: s(v, "phase"),
        product: s(v, "product"),
        version: s(v, "version"),
        device_id: s(v, "deviceId"),
        device_name: s(v, "deviceName"),
    }
}

pub fn is_ready(h: &Health) -> bool {
    h.status.as_deref() == Some("ok") || h.phase.as_deref() == Some("ready")
}

pub fn probe_health(port: u16) -> Option<Health> {
    http::get_json(port, "/api/health", 1200).map(|v| parse_health(&v))
}

pub fn probe_shutdown_pid(port: u16) -> Option<u32> {
    let v = http::get_json(port, "/api/shutdown", 1200)?;
    v.get("pid").and_then(|p| p.as_u64()).map(|p| p as u32)
}

pub fn read_pid_file(home: &Path) -> Option<u32> {
    let raw = std::fs::read_to_string(home.join(".pid")).ok()?;
    raw.trim().parse::<u32>().ok()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    Attach { pid: Option<u32> },
    Launch,
    Refuse(String),
}

/// Pure classification of the port state (unit-tested).
pub fn decide(
    health: Option<&Health>,
    occupant_pid: Option<u32>,
    own_pid: Option<u32>,
    expected_product: &str,
) -> Decision {
    let Some(h) = health else {
        return Decision::Launch;
    };
    let product = h.product.as_deref().unwrap_or("");
    if !product.is_empty() && product != expected_product {
        return Decision::Refuse(format!(
            "port is serving another product ({product}), not {expected_product}"
        ));
    }
    if !is_ready(h) {
        return Decision::Refuse(format!(
            "port is serving a {expected_product} engine that is not ready (status={:?}, phase={:?})",
            h.status, h.phase
        ));
    }
    match (own_pid, occupant_pid) {
        (Some(mine), Some(theirs)) if mine == theirs => Decision::Attach { pid: Some(theirs) },
        (Some(mine), Some(theirs)) => Decision::Refuse(format!(
            "port is serving a different data root's engine (pid {theirs}, this root's pid {mine}); \
             refusing to start a second engine — pass --port to use another port"
        )),
        (Some(_), None) => Decision::Refuse(
            "port is serving a stand engine but its pid could not be proven (/api/shutdown); \
             refusing to start a second engine".to_string(),
        ),
        (None, _) => Decision::Refuse(
            "port is serving a stand engine that does not belong to this data root (no .pid here); \
             refusing to start a second engine — pass --port to use another port".to_string(),
        ),
    }
}

#[derive(Debug, Clone)]
pub struct EngineBinary {
    pub java: PathBuf,
    pub jar: PathBuf,
}

pub fn pick_newest_jar(dir: &Path) -> Option<PathBuf> {
    let entries = std::fs::read_dir(dir).ok()?;
    let mut best: Option<PathBuf> = None;
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if name.starts_with("stand-assembly-") && name.ends_with(".jar") {
            if best.as_ref().map(|b| name > b.file_name().unwrap().to_string_lossy().to_string()).unwrap_or(true) {
                best = Some(e.path());
            }
        }
    }
    best
}

/// Installed layout: `<exe dir>/runtime/bin/java(.exe)` + `<exe dir>/engine/stand-assembly-*.jar`.
/// Dev overrides: `STAND_DESKTOP_JAVA`, `STAND_DESKTOP_JAR` (see README), then `java` on PATH.
pub fn resolve_engine_binary(
    exe_dir: &Path,
    env: &impl Fn(&str) -> Option<String>,
) -> Result<EngineBinary, String> {
    let jar = env("STAND_DESKTOP_JAR")
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .or_else(|| pick_newest_jar(&exe_dir.join("engine")))
        .ok_or_else(|| {
            format!(
                "no engine jar found (set STAND_DESKTOP_JAR for dev, or ship engine/stand-assembly-*.jar)"
            )
        })?;
    if !jar.is_file() {
        return Err(format!("engine jar not found: {}", jar.display()));
    }
    let bundled = {
        let exe = if cfg!(windows) { "java.exe" } else { "java" };
        exe_dir.join("runtime").join("bin").join(exe)
    };
    let java = env("STAND_DESKTOP_JAVA")
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .or_else(|| if bundled.is_file() { Some(bundled) } else { None })
        .unwrap_or_else(|| PathBuf::from("java"));
    Ok(EngineBinary { java, jar })
}

pub fn engine_log_path(home: &Path) -> PathBuf {
    home.join("logs").join("desktop-engine.log")
}

/// AppCDS archive + sidecar meta live beside the engine jar (desktop layout:
/// `<exe dir>/engine/stand-assembly-<v>.jar` ⇒ `engine/stand.jsa[.meta]`).
pub fn appcds_meta_path(jsa_path: &Path) -> PathBuf {
    let mut os = jsa_path.as_os_str().to_os_string();
    os.push(".meta");
    PathBuf::from(os)
}

/// Jar version from the installed naming convention (`stand-assembly-<v>.jar`).
pub fn version_from_jar_name(jar: &Path) -> Option<String> {
    let name = jar.file_name()?.to_string_lossy();
    let ver = name.strip_prefix("stand-assembly-")?.strip_suffix(".jar")?;
    if ver.is_empty() {
        None
    } else {
        Some(ver.to_string())
    }
}

fn appcds_disabled() -> bool {
    std::env::var("STAND_APPCDS")
        .ok()
        .map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "0" | "false" | "off" | "no"))
        .unwrap_or(false)
}

pub fn write_appcds_meta(
    jsa_path: &Path,
    version: &str,
    jar_path: &Path,
    java_path: &Path,
) -> std::io::Result<()> {
    let jar_size = std::fs::metadata(jar_path).map(|m| m.len()).unwrap_or(0);
    let meta = serde_json::json!({
        "version": version,
        "jarSize": jar_size,
        "java": java_path.to_string_lossy(),
    });
    std::fs::write(appcds_meta_path(jsa_path), meta.to_string())
}

pub fn invalidate_appcds_archive(jsa_path: &Path) {
    let _ = std::fs::remove_file(jsa_path);
    let _ = std::fs::remove_file(appcds_meta_path(jsa_path));
}

/// Validity gate for `engine/stand.jsa` (parity with cli-rs paths.rs
/// `find_valid_appcds_archive`, single-candidate desktop layout): the sidecar
/// meta must match version + jar size + java path. A jar swapped underneath
/// (swap.rs) changes the size ⇒ invalid ⇒ plain `-jar` boot, and the
/// post-ready warmup regenerates the archive. `STAND_APPCDS=0` opts out.
pub fn find_valid_appcds_archive(
    engine_dir: &Path,
    version: &str,
    jar_path: &Path,
    java_path: &Path,
) -> Option<PathBuf> {
    if appcds_disabled() {
        return None;
    }
    let jsa = engine_dir.join("stand.jsa");
    let meta_file = std::fs::metadata(&jsa).ok()?;
    if !meta_file.is_file() || meta_file.len() == 0 {
        return None;
    }
    let raw = std::fs::read_to_string(appcds_meta_path(&jsa)).ok()?;
    let val: serde_json::Value = serde_json::from_str(&raw).ok()?;
    let jar_size = std::fs::metadata(jar_path).ok()?.len();
    let ver_ok = val.get("version").and_then(|v| v.as_str()) == Some(version);
    let size_ok = val.get("jarSize").and_then(|v| v.as_u64()) == Some(jar_size);
    let java_ok = val
        .get("java")
        .and_then(|v| v.as_str())
        .map(|j| j == java_path.to_string_lossy().as_ref())
        .unwrap_or(true);
    if ver_ok && size_ok && java_ok {
        Some(jsa)
    } else {
        None
    }
}

/// JVM + entrypoint arguments for the engine child. A valid AppCDS archive
/// replaces `-jar` with the classpath form so the JVM maps the archive
/// (parity with the native CLI passthrough, cli-rs commands.rs cmd_passthrough).
pub fn engine_jvm_args(jar: &Path, appcds: Option<&Path>) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "-Dstdout.encoding=UTF-8".to_string(),
        "-Dstderr.encoding=UTF-8".to_string(),
        "--add-opens".to_string(),
        "java.base/java.lang=ALL-UNNAMED".to_string(),
    ];
    match appcds {
        Some(jsa) => {
            args.push(format!("-XX:SharedArchiveFile={}", jsa.display()));
            args.push("-cp".to_string());
            args.push(jar.to_string_lossy().to_string());
            args.push("nebflow.Main".to_string());
        }
        None => {
            args.push("-jar".to_string());
            args.push(jar.to_string_lossy().to_string());
        }
    }
    args
}

pub fn spawn_engine(bin: &EngineBinary, cfg: &ShellConfig) -> Result<Child, String> {
    let log = engine_log_path(&cfg.home);
    if let Some(parent) = log.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let out = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log)
        .map_err(|e| format!("cannot open engine log {}: {e}", log.display()))?;
    let err = out.try_clone().map_err(|e| format!("cannot clone log handle: {e}"))?;

    let appcds = bin.jar.parent().map(PathBuf::from).and_then(|dir| {
        version_from_jar_name(&bin.jar)
            .and_then(|v| find_valid_appcds_archive(&dir, &v, &bin.jar, &bin.java))
    });
    let mut cmd = Command::new(&bin.java);
    for arg in engine_jvm_args(&bin.jar, appcds.as_deref()) {
        cmd.arg(arg);
    }
    cmd.arg("start")
        .arg("--home")
        .arg(&cfg.home)
        .arg("--port")
        .arg(cfg.port.to_string())
        .arg("--no-browser")
        .arg("--foreground")
        .env("STAND_HOME", &cfg.home)
        .stdin(std::process::Stdio::null())
        .stdout(Stdio::from(out))
        .stderr(Stdio::from(err));

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let child = cmd
        .spawn()
        .map_err(|e| format!("failed to spawn {} -jar {}: {e}", bin.java.display(), bin.jar.display()))?;

    // Keep the child on a Windows job-less path; we own it by handle.
    let _ = child.id();
    Ok(child)
}

/// Fire the AppCDS archive generation (background thread, windowless JVMs).
/// The shipped desktop runtime is jlink-trimmed and carries NO CDS base
/// archive, so `-XX:ArchiveClassesAtExit` (dynamic archive) is unsupported
/// there (measured 2026-12-22: `[warning][cds] unsupported when base CDS
/// archive is not loaded`, no output file). Use the two-step static dump
/// instead: ① the engine's `--warmup-cds` mode (nebflow Main.scala) preloads
/// Zone A core classes while `-XX:DumpLoadedClassList` records them;
/// ② `-Xshare:dump` turns the class list into `engine/stand.jsa`. Meta is
/// written only after ② succeeds, so `find_valid_appcds_archive` accepts a
/// fully-written archive. Fired once per boot after the engine is ready when
/// no valid archive exists; the next boot picks it up.
pub fn spawn_cds_warmup(bin: &EngineBinary) {
    let Some(version) = version_from_jar_name(&bin.jar) else {
        return;
    };
    let Some(engine_dir) = bin.jar.parent().map(|p| p.to_path_buf()) else {
        return;
    };
    let jsa = engine_dir.join("stand.jsa");
    let classlist = engine_dir.join("stand.classlist");
    if let Some(parent) = jsa.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    invalidate_appcds_archive(&jsa);
    let _ = std::fs::remove_file(&classlist);
    let java = bin.java.clone();
    let jar = bin.jar.clone();
    std::thread::spawn(move || {
        let _ = std::fs::remove_file(&jsa);
        let mut step1 = Command::new(&java);
        let mut step2 = Command::new(&java);
        step1.arg("-XX:TieredStopAtLevel=1")
            .arg(format!("-XX:DumpLoadedClassList={}", classlist.display()))
            .arg("-cp")
            .arg(&jar)
            .arg("nebflow.Main")
            .arg("--warmup-cds")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        step2.arg("-Xshare:dump")
            .arg(format!("-XX:SharedClassListFile={}", classlist.display()))
            .arg("-cp")
            .arg(&jar)
            .arg(format!("-XX:SharedArchiveFile={}", jsa.display()))
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            step1.creation_flags(CREATE_NO_WINDOW);
            step2.creation_flags(CREATE_NO_WINDOW);
        }
        let ok = step1
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
            && step2
                .status()
                .map(|s| s.success())
                .unwrap_or(false);
        if ok {
            let _ = write_appcds_meta(&jsa, &version, &jar, &java);
        }
    });
}

pub fn wait_ready(port: u16, child: &mut Child, timeout: Duration) -> Result<Health, String> {
    let deadline = Instant::now() + timeout;
    loop {
        if let Some(h) = probe_health(port) {
            if is_ready(&h) {
                return Ok(h);
            }
        }
        if let Ok(Some(status)) = child.try_wait() {
            return Err(format!("engine exited before becoming ready: {status}"));
        }
        if Instant::now() >= deadline {
            return Err(format!("engine did not become ready within {}s", timeout.as_secs()));
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

/// Ask the engine to drain-exit via the loopback bearer-gated door. Only valid
/// when the engine is our own data root's (the shell never calls this for a
/// port it does not own).
pub fn request_shutdown(port: u16, home: &Path, timeout_ms: u64) -> bool {
    let Some(token) = crate::auth::read_token(home) else {
        return false;
    };
    http::post_json(port, "/api/shutdown", Some(&token), "{}", timeout_ms).is_some()
}

/// How long Quit waits for the engine to finish its drain before killing it.
/// Measured on 2026-12-20 (B2): a JVM drain takes well over the old 15s window
/// (CoordinatedShutdown + sidecar supervision teardown), so the old value
/// truncated graceful exits and left `.pid` behind.
pub const STOP_GRACE: Duration = Duration::from_secs(60);

/// Remove `<home>/.pid` (and its `.pid.meta`) only when it still names the child
/// we just reaped — a foreign engine's pid file is never touched.
pub fn clear_stale_pid(home: &Path, pid: u32) -> bool {
    let mut removed = false;
    if read_pid_file(home) == Some(pid) && std::fs::remove_file(home.join(".pid")).is_ok() {
        removed = true;
        let meta = home.join(".pid.meta");
        let meta_matches = std::fs::read_to_string(&meta)
            .ok()
            .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
            .and_then(|v| v.get("pid").and_then(|p| p.as_u64()))
            .map(|p| p as u32)
            == Some(pid);
        if meta_matches {
            let _ = std::fs::remove_file(&meta);
        }
    }
    removed
}

/// Ask the engine to drain-exit, then wait up to `STOP_GRACE`; returns `true`
/// when the child exited on its own, `false` when it had to be killed.
pub fn stop_child(child: &mut Child, port: u16, home: &Path) -> bool {
    let pid = child.id();
    let _ = request_shutdown(port, home, 2500);
    let deadline = Instant::now() + STOP_GRACE;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => {
                clear_stale_pid(home, pid);
                return true;
            }
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(200)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                clear_stale_pid(home, pid);
                return false;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::BRAND_PRODUCT;

    fn h(product: &str, status: &str, phase: &str) -> Health {
        Health {
            status: Some(status.to_string()),
            phase: Some(phase.to_string()),
            product: Some(product.to_string()),
            version: Some("2026.12.15-beta.1".to_string()),
            device_id: None,
            device_name: None,
        }
    }

    #[test]
    fn free_port_launches() {
        assert_eq!(decide(None, None, None, BRAND_PRODUCT), Decision::Launch);
    }

    #[test]
    fn same_home_attaches() {
        let health = h("stand", "ok", "ready");
        assert_eq!(
            decide(Some(&health), Some(55924), Some(55924), BRAND_PRODUCT),
            Decision::Attach { pid: Some(55924) }
        );
    }

    #[test]
    fn other_home_refuses_and_never_kills() {
        let health = h("stand", "ok", "ready");
        assert!(matches!(
            decide(Some(&health), Some(111), Some(222), BRAND_PRODUCT),
            Decision::Refuse(_)
        ));
        assert!(matches!(
            decide(Some(&health), Some(111), None, BRAND_PRODUCT),
            Decision::Refuse(_)
        ));
        // unprovable pid (loopback probe failed) is fail-closed
        assert!(matches!(
            decide(Some(&health), None, Some(222), BRAND_PRODUCT),
            Decision::Refuse(_)
        ));
    }

    #[test]
    fn other_product_refuses_and_warming_refuses() {
        let other = h("nebflow", "ok", "ready");
        assert!(matches!(
            decide(Some(&other), None, None, BRAND_PRODUCT),
            Decision::Refuse(_)
        ));
        let warming = h("stand", "starting", "warming");
        assert!(matches!(
            decide(Some(&warming), Some(1), Some(1), BRAND_PRODUCT),
            Decision::Refuse(_)
        ));
    }

    #[test]
    fn clear_stale_pid_only_removes_own_pid() {
        let dir = std::env::temp_dir().join(format!("stand-desktop-pid-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(".pid"), "4242\n").unwrap();
        std::fs::write(dir.join(".pid.meta"), r#"{"pid":4242}"#).unwrap();
        // A different pid must leave the files untouched.
        assert!(!clear_stale_pid(&dir, 1111));
        assert!(dir.join(".pid").exists() && dir.join(".pid.meta").exists());
        // Our own pid is cleared (both the pid file and its metadata).
        assert!(clear_stale_pid(&dir, 4242));
        assert!(!dir.join(".pid").exists());
        assert!(!dir.join(".pid.meta").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn health_parse_reads_expected_keys() {
        let v: serde_json::Value = serde_json::from_str(
            r#"{"deviceName":"d","deviceId":"id","phase":"ready","product":"stand","status":"ok","version":"2026.12.15-beta.1"}"#,
        )
        .unwrap();
        let p = parse_health(&v);
        assert_eq!(p.product.as_deref(), Some("stand"));
        assert_eq!(p.version.as_deref(), Some("2026.12.15-beta.1"));
        assert!(is_ready(&p));
    }

    #[test]
    fn version_from_jar_name_parses_installed_names() {
        assert_eq!(
            version_from_jar_name(Path::new("engine/stand-assembly-2026.12.22-beta.1.jar")),
            Some("2026.12.22-beta.1".to_string())
        );
        assert_eq!(version_from_jar_name(Path::new("engine/other.jar")), None);
        assert_eq!(
            version_from_jar_name(Path::new("engine/stand-assembly-.jar")),
            None
        );
    }

    #[test]
    fn engine_jvm_args_compose_classpath_form_with_archive() {
        let jar = Path::new("engine/stand-assembly-2026.12.22-beta.1.jar");
        let plain = engine_jvm_args(jar, None);
        assert!(plain
            .windows(2)
            .any(|w| w[0] == "-jar" && w[1] == jar.to_string_lossy()));
        let with_cds = engine_jvm_args(jar, Some(Path::new("engine/stand.jsa")));
        let joined = with_cds.join(" ");
        assert!(joined.contains("-XX:SharedArchiveFile=engine/stand.jsa"));
        assert!(joined.contains("-cp engine/stand-assembly-2026.12.22-beta.1.jar nebflow.Main"));
        assert!(!joined.contains(" -jar"));
    }

    #[test]
    fn appcds_archive_gate_respects_meta_sidecar() {
        let dir = std::env::temp_dir().join(format!("stand-desktop-cds-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let jar = dir.join("stand-assembly-2026.12.22-beta.1.jar");
        let java = dir.join("java.exe");
        std::fs::write(&jar, b"JARBYTES").unwrap();
        let jsa = dir.join("stand.jsa");
        // No archive at all ⇒ None.
        assert_eq!(find_valid_appcds_archive(&dir, "2026.12.22-beta.1", &jar, &java), None);
        // Archive without meta ⇒ None (desktop layout demands the sidecar).
        std::fs::write(&jsa, b"CDSDATA").unwrap();
        assert_eq!(find_valid_appcds_archive(&dir, "2026.12.22-beta.1", &jar, &java), None);
        // Matching meta ⇒ Some.
        write_appcds_meta(&jsa, "2026.12.22-beta.1", &jar, &java).unwrap();
        assert_eq!(
            find_valid_appcds_archive(&dir, "2026.12.22-beta.1", &jar, &java),
            Some(jsa.clone())
        );
        // Swapped jar (size changed) ⇒ stale ⇒ None.
        std::fs::write(&jar, b"JARBYTES-LONGER").unwrap();
        assert_eq!(find_valid_appcds_archive(&dir, "2026.12.22-beta.1", &jar, &java), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
