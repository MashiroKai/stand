//! Manifest-sourced engine update check — the「检查更新（官网清单）」leg of the
//! in-app update entry (design note 2026-12-19 §五「应用内更新（换包）」,
//! release-manifest source; the local-package source already lives in swap.rs).
//!
//! Rules (all mirrored from the engine's frozen semantics and unit-tested here):
//!   * manifest URL — `VersionCheck.manifestUrl(beta)` transposed to env vars:
//!     `STAND_DESKTOP_MANIFEST_BETA_URL` (beta-specific) >
//!     `STAND_DESKTOP_MANIFEST_URL` (specific) >
//!     `STAND_DESKTOP_MANIFEST_BASE_URL` (base + `/manifest[-beta].json`) >
//!     default `https://mystand.space/updates/manifest[-beta].json`
//!     (brand.conf `domain` is the single source of that host).
//!   * version ordering — same semantics as `VersionCheck.compareVersions`
//!     (core dotted-numeric, missing segment = 0, mixed segment falls back to
//!     per-segment lexicographic; pre-release sorts before the bare release).
//!     String comparison would flip `2026.10` vs `2026.9` — forbidden.
//!   * verdicts — unreachable / unparsable manifest never crashes the shell
//!     (「清单暂不可达」line only, engine untouched); a manifest version
//!     OLDER than the running engine is refused (no downgrade through the
//!     manifest channel); equality = up to date; a newer manifest version
//!     offers download + swap.
//!   * the manifest's `artifacts.jar.sha256` is mandatory for the swap leg
//!     (release-manifest atomicity rule: published artifacts carry non-null
//!     digests) — missing or malformed → manifest-incomplete, nothing
//!     downloads. `sizeBytes` is enforced when present.
//!   * channel — `STAND_DESKTOP_CHANNEL` (stable|beta) overrides; otherwise
//!     beta when the running engine version carries a `-beta` suffix, else
//!     stable (deterministic, documented in README).

use std::cmp::Ordering;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::swap;

pub type EnvLookup<'a> = &'a dyn Fn(&str) -> Option<String>;

pub const DEFAULT_MANIFEST_HOST: &str = "mystand.space";

/// Calendar version ordering — 1:1 mirror of `VersionCheck.compareVersions`
/// (`src/main/scala/nebflow/core/hotupdate/VersionCheck.scala`), itself frozen
/// to be isomorphic with link-server's `cmp_versions`. No second ordering.
pub fn compare_versions(a: &str, b: &str) -> Ordering {
    fn split_release(tag: &str) -> (&str, Option<&str>) {
        match tag.split_once('-') {
            Some((core, pre)) => (core, Some(pre)),
            None => (tag, None),
        }
    }
    fn cmp_segment(x: &str, y: &str) -> Ordering {
        match (x.parse::<i64>(), y.parse::<i64>()) {
            (Ok(nx), Ok(ny)) => nx.cmp(&ny),
            _ => x.cmp(y),
        }
    }
    let (a_core, a_pre) = split_release(a);
    let (b_core, b_pre) = split_release(b);
    let a_parts: Vec<&str> = a_core.split('.').collect();
    let b_parts: Vec<&str> = b_core.split('.').collect();
    let len = a_parts.len().max(b_parts.len());
    for i in 0..len {
        let pa = a_parts.get(i).copied().unwrap_or("0");
        let pb = b_parts.get(i).copied().unwrap_or("0");
        let ord = cmp_segment(pa, pb);
        if ord != Ordering::Equal {
            return ord;
        }
    }
    match (a_pre, b_pre) {
        (None, None) => Ordering::Equal,
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (Some(x), Some(y)) => x.cmp(y),
    }
}

/// Manifest URL for the channel (precedence mirrors `VersionCheck.manifestUrl`).
pub fn manifest_url(beta: bool, env: EnvLookup) -> String {
    let specific = |key: &str| -> Option<String> {
        env(key)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    };
    if beta {
        if let Some(u) = specific("STAND_DESKTOP_MANIFEST_BETA_URL") {
            return u;
        }
    }
    if let Some(u) = specific("STAND_DESKTOP_MANIFEST_URL") {
        return u;
    }
    if let Some(base) = specific("STAND_DESKTOP_MANIFEST_BASE_URL") {
        let base = base.trim_end_matches('/');
        return if beta {
            format!("{base}/manifest-beta.json")
        } else {
            format!("{base}/manifest.json")
        };
    }
    if beta {
        format!("https://{DEFAULT_MANIFEST_HOST}/updates/manifest-beta.json")
    } else {
        format!("https://{DEFAULT_MANIFEST_HOST}/updates/manifest.json")
    }
}

/// Channel for the update check: explicit env override, else beta when the
/// running engine version carries a `-beta` suffix, else stable.
pub fn channel_for(current: Option<&str>, env: EnvLookup) -> &'static str {
    if let Some(c) = env("STAND_DESKTOP_CHANNEL")
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
    {
        if c == "beta" {
            return "beta";
        }
        if c == "stable" {
            return "stable";
        }
    }
    match current {
        Some(v) if v.contains("-beta") => "beta",
        _ => "stable",
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct JarArtifact {
    pub url: String,
    pub sha256: Option<String>,
    pub size_bytes: Option<u64>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ReleaseManifest {
    pub version: Option<String>,
    pub channel: Option<String>,
    pub build: Option<String>,
    pub jar: Option<JarArtifact>,
}

/// Tolerant manifest read: unknown fields ignored, missing fields None
/// (旧端忽略新字段、缺字段不崩 — schema 1 additive-extension posture).
pub fn parse_manifest(v: &serde_json::Value) -> ReleaseManifest {
    fn trim_str(v: &serde_json::Value, key: &str) -> Option<String> {
        v.get(key)
            .and_then(|x| x.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    }
    let mut m = ReleaseManifest {
        version: trim_str(v, "version"),
        channel: trim_str(v, "channel"),
        build: trim_str(v, "build"),
        jar: None,
    };
    if let Some(jar) = v.get("artifacts").and_then(|a| a.get("jar")) {
        if let Some(url) = trim_str(jar, "url") {
            m.jar = Some(JarArtifact {
                url,
                sha256: jar
                    .get("sha256")
                    .and_then(|x| x.as_str())
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty()),
                size_bytes: jar.get("sizeBytes").and_then(|x| x.as_u64()),
            });
        }
    }
    m
}

/// Validate the manifest for the swap leg: version + artifacts.jar.url +
/// a well-formed sha256 are all required (sha256 is mandatory — no pretend
/// verification through the manifest channel); url must be http(s).
pub fn validate_for_swap(m: &ReleaseManifest) -> Result<JarArtifact, String> {
    if m.version.as_deref().unwrap_or("").trim().is_empty() {
        return Err("manifest has no version".to_string());
    }
    let jar = m
        .jar
        .clone()
        .ok_or_else(|| "manifest has no artifacts.jar entry".to_string())?;
    if !jar.url.starts_with("http://") && !jar.url.starts_with("https://") {
        return Err(format!("artifacts.jar.url is not http(s): {}", jar.url));
    }
    let digest = swap::parse_digest(jar.sha256.as_deref().unwrap_or(""))
        .ok_or_else(|| "artifacts.jar.sha256 missing or not a sha256 hex digest".to_string())?;
    Ok(JarArtifact {
        sha256: Some(digest),
        ..jar
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CheckVerdict {
    /// Manifest version == running engine version.
    UpToDate,
    /// Manifest version > running engine version; jar ready for download+swap.
    UpdateAvailable { version: String, jar: JarArtifact },
    /// Manifest version < running engine version — no downgrade.
    NoDowngrade { manifest_version: String },
    /// Running engine version unknown (health gave none) — refusing to guess.
    UnknownCurrent,
    /// Manifest unreachable / not JSON (network, schema) — engine untouched.
    ManifestUnavailable(String),
    /// Manifest readable but missing swap-leg fields.
    ManifestIncomplete(String),
}

impl CheckVerdict {
    pub fn name(&self) -> &'static str {
        match self {
            CheckVerdict::UpToDate => "up-to-date",
            CheckVerdict::UpdateAvailable { .. } => "update-available",
            CheckVerdict::NoDowngrade { .. } => "no-downgrade",
            CheckVerdict::UnknownCurrent => "unknown-current",
            CheckVerdict::ManifestUnavailable(_) => "manifest-unavailable",
            CheckVerdict::ManifestIncomplete(_) => "manifest-incomplete",
        }
    }
}

#[derive(Debug, Clone)]
pub struct CheckOutcome {
    pub channel: &'static str,
    pub manifest_url: String,
    pub current_version: Option<String>,
    pub manifest_version: Option<String>,
    pub verdict: CheckVerdict,
}

fn manifest_agent() -> ureq::Agent {
    // Network semantics mirror VersionCheck.fetchRaw: 5s connect, 5s read.
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(5))
        .timeout_read(Duration::from_secs(5))
        .timeout_write(Duration::from_secs(5))
        .build()
}

fn fetch_text(url: &str) -> Result<String, String> {
    let resp = manifest_agent()
        .get(url)
        .call()
        .map_err(|e| format!("{e}"))?;
    let status = resp.status();
    if !(200..300).contains(&status) {
        return Err(format!("HTTP {status}"));
    }
    // Manifests are small; cap the read far above any real size.
    let mut buf = Vec::new();
    resp.into_reader()
        .take(4 * 1024 * 1024)
        .read_to_end(&mut buf)
        .map_err(|e| format!("read body: {e}"))?;
    String::from_utf8(buf).map_err(|e| format!("body is not utf-8: {e}"))
}

/// Fetch + parse + compare. Never panics; every failure lands in a verdict.
pub fn check(current: Option<&str>, env: EnvLookup) -> CheckOutcome {
    let channel = channel_for(current, env);
    let url = manifest_url(channel == "beta", env);
    let mut out = CheckOutcome {
        channel,
        manifest_url: url.clone(),
        current_version: current.map(|s| s.to_string()),
        manifest_version: None,
        verdict: CheckVerdict::ManifestUnavailable(String::new()),
    };
    let body = match fetch_text(&url) {
        Ok(b) => b,
        Err(e) => {
            out.verdict = CheckVerdict::ManifestUnavailable(e);
            return out;
        }
    };
    let json: serde_json::Value = match serde_json::from_str(&body) {
        Ok(j) => j,
        Err(e) => {
            out.verdict = CheckVerdict::ManifestUnavailable(format!("manifest is not valid JSON: {e}"));
            return out;
        }
    };
    let m = parse_manifest(&json);
    out.manifest_version = m.version.clone();
    let jar = match validate_for_swap(&m) {
        Ok(j) => j,
        Err(e) => {
            out.verdict = CheckVerdict::ManifestIncomplete(e);
            return out;
        }
    };
    let mv = m.version.clone().unwrap_or_default();
    let Some(cur) = current else {
        out.verdict = CheckVerdict::UnknownCurrent;
        return out;
    };
    out.verdict = match compare_versions(&mv, cur) {
        Ordering::Equal => CheckVerdict::UpToDate,
        Ordering::Greater => CheckVerdict::UpdateAvailable { version: mv, jar },
        Ordering::Less => CheckVerdict::NoDowngrade {
            manifest_version: mv,
        },
    };
    out
}

fn download_agent() -> ureq::Agent {
    // Long-lived body stream: short connect, generous per-read timeout.
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(5))
        .timeout_read(Duration::from_secs(30))
        .timeout_write(Duration::from_secs(5))
        .build()
}

/// File name for the downloaded jar: the manifest URL's last path segment
/// when it looks like a stand-assembly jar, else derived from the version.
pub fn jar_name_for(url: &str, version: &str) -> String {
    let last = url
        .trim_end_matches('/')
        .rsplit('/')
        .next()
        .unwrap_or("")
        .split('?')
        .next()
        .unwrap_or("");
    if last.starts_with("stand-assembly-") && last.ends_with(".jar") {
        return last.to_string();
    }
    let clean: String = version
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '-'
            }
        })
        .collect();
    format!("stand-assembly-{clean}.jar")
}

/// Stream the jar to `dest_dir`, enforce the manifest `sizeBytes` when
/// present, return (path, sha256). The caller compares the digest against the
/// manifest and only then hands the file to the swap path. Partial files are
/// removed on any failure — a half-downloaded jar never survives.
pub fn download_jar(
    url: &str,
    size_bytes: Option<u64>,
    dest_dir: &Path,
    name: &str,
) -> Result<(PathBuf, String), String> {
    std::fs::create_dir_all(dest_dir).map_err(|e| format!("create temp dir: {e}"))?;
    let dest = dest_dir.join(name);
    let resp = download_agent()
        .get(url)
        .call()
        .map_err(|e| format!("download-failed: {e}"))?;
    let status = resp.status();
    if !(200..300).contains(&status) {
        return Err(format!("download-failed: HTTP {status}"));
    }
    let mut reader = resp.into_reader();
    let mut f = match std::fs::File::create(&dest) {
        Ok(f) => f,
        Err(e) => return Err(format!("create file {}: {e}", dest.display())),
    };
    // 1 MiB on the stack overflows the default 1 MiB main-thread stack on
    // Windows — keep the streaming buffer on the heap (swap.rs lesson #1).
    let mut buf = vec![0u8; 1 << 20];
    let mut written: u64 = 0;
    loop {
        match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                if let Err(e) = std::io::Write::write_all(&mut f, &buf[..n]) {
                    let _ = std::fs::remove_file(&dest);
                    return Err(format!("write failed: {e}"));
                }
                written += n as u64;
            }
            Err(e) => {
                let _ = std::fs::remove_file(&dest);
                return Err(format!("download-failed: {e}"));
            }
        }
    }
    if let Some(exp) = size_bytes {
        if written != exp {
            let _ = std::fs::remove_file(&dest);
            return Err(format!(
                "size-mismatch: manifest says {exp} bytes, downloaded {written}"
            ));
        }
    }
    if written == 0 {
        let _ = std::fs::remove_file(&dest);
        return Err("download-failed: empty body".to_string());
    }
    let digest = swap::sha256_hex(&dest)?;
    Ok((dest, digest))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write as _;
    use std::net::TcpListener;

    fn no_env(_: &str) -> Option<String> {
        None
    }

    // ---- version ordering (mirror table for VersionCheck.compareVersions) ----

    #[test]
    fn compare_versions_matches_engine_semantics() {
        use Ordering::*;
        // dotted-numeric, not string order (the 2026.10 vs 2026.9 trap)
        assert_eq!(compare_versions("2026.10", "2026.9"), Greater);
        assert_eq!(compare_versions("2026.9", "2026.10"), Less);
        // date+beta composition
        assert_eq!(compare_versions("2026.12.20-beta.1", "2026.12.18"), Greater);
        assert_eq!(compare_versions("2026.12.15-beta.1", "2026.12.15-beta.2"), Less);
        // two pre-strings compare lexicographically (frozen engine semantic:
        // Scala `x.compare(y)`) — same-day beta.N ≥ 10 ranks OLDER than
        // beta.9; known quirk, mirrored 1:1, not "fixed" shell-side
        // (禁第二套排序). The date segment resolves it next day.
        assert_eq!(compare_versions("2026.12.15-beta.10", "2026.12.15-beta.9"), Less);
        // pre-release sorts before the bare release at equal core
        assert_eq!(compare_versions("2026.12.15-beta.1", "2026.12.15"), Less);
        assert_eq!(compare_versions("2026.12.15", "2026.12.15-beta.1"), Greater);
        // equality and missing-segment = 0
        assert_eq!(compare_versions("2026.12.15", "2026.12.15"), Equal);
        assert_eq!(compare_versions("1.0", "1.0.0"), Equal);
        // mixed numeric/non-numeric segment falls back to lexicographic
        assert_eq!(compare_versions("1.0.x", "1.0.2"), Greater);
        assert_eq!(compare_versions("1.0.2", "1.0.x"), Less);
    }

    // ---- manifest URL resolution ----

    #[test]
    fn manifest_url_resolution_mirrors_engine_precedence() {
        let env = |k: &str| -> Option<String> {
            match k {
                "STAND_DESKTOP_MANIFEST_BETA_URL" => Some(" http://b/specific-beta.json ".into()),
                "STAND_DESKTOP_MANIFEST_URL" => Some("http://s/specific.json".into()),
                "STAND_DESKTOP_MANIFEST_BASE_URL" => Some("http://base/updates/".into()),
                _ => None,
            }
        };
        // beta: beta-specific > specific > base > default
        assert_eq!(manifest_url(true, &env), "http://b/specific-beta.json");
        let env_no_beta = |k: &str| -> Option<String> {
            if k == "STAND_DESKTOP_MANIFEST_BETA_URL" {
                None
            } else {
                env(k)
            }
        };
        assert_eq!(manifest_url(true, &env_no_beta), "http://s/specific.json");
        let env_base_only = |k: &str| -> Option<String> {
            match k {
                "STAND_DESKTOP_MANIFEST_BETA_URL" | "STAND_DESKTOP_MANIFEST_URL" => None,
                "STAND_DESKTOP_MANIFEST_BASE_URL" => Some("http://base/updates".into()),
                _ => None,
            }
        };
        assert_eq!(manifest_url(true, &env_base_only), "http://base/updates/manifest-beta.json");
        assert_eq!(manifest_url(false, &env_base_only), "http://base/updates/manifest.json");
        // defaults carry the brand domain single source
        assert_eq!(manifest_url(false, &no_env), "https://mystand.space/updates/manifest.json");
        assert_eq!(manifest_url(true, &no_env), "https://mystand.space/updates/manifest-beta.json");
    }

    #[test]
    fn channel_follows_env_then_version_suffix() {
        let env_beta = |k: &str| -> Option<String> {
            if k == "STAND_DESKTOP_CHANNEL" {
                Some("beta".into())
            } else {
                None
            }
        };
        let env_stable = |k: &str| -> Option<String> {
            if k == "STAND_DESKTOP_CHANNEL" {
                Some(" Stable ".into())
            } else {
                None
            }
        };
        let env_junk = |k: &str| -> Option<String> {
            if k == "STAND_DESKTOP_CHANNEL" {
                Some("edge".into())
            } else {
                None
            }
        };
        assert_eq!(channel_for(Some("2026.9.19"), &env_beta), "beta");
        assert_eq!(channel_for(Some("2026.12.18-beta.4"), &env_stable), "stable");
        assert_eq!(channel_for(Some("2026.12.18-beta.4"), &env_junk), "beta");
        assert_eq!(channel_for(Some("2026.12.18-beta.4"), &no_env), "beta");
        assert_eq!(channel_for(Some("2026.9.19"), &no_env), "stable");
        assert_eq!(channel_for(None, &no_env), "stable");
    }

    // ---- manifest parsing / swap-leg validation ----

    #[test]
    fn parse_manifest_tolerates_missing_fields() {
        let full: serde_json::Value = serde_json::from_str(
            r#"{
              "schema": 1, "channel": "stable", "version": "2026.12.18",
              "build": "a14dff6f", "protocolVersion": 1,
              "ui": {"webFingerprint": "x"},
              "artifacts": {
                "jar": {"url": "https://mystand.space/f/stand-assembly-2026.12.18.jar",
                        "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                        "sizeBytes": 64456812},
                "installSh": {"url": "https://mystand.space/install.sh", "sha256": null}
              },
              "someFutureField": {"nested": true}
            }"#,
        )
        .unwrap();
        let m = parse_manifest(&full);
        assert_eq!(m.version.as_deref(), Some("2026.12.18"));
        assert_eq!(m.channel.as_deref(), Some("stable"));
        let jar = m.jar.as_ref().unwrap();
        assert_eq!(jar.size_bytes, Some(64456812));
        assert_eq!(jar.sha256.as_deref(), Some("a".repeat(64).as_str()));
        // unknown top-level fields are ignored, not errors
        assert!(validate_for_swap(&m).is_ok());

        let empty = parse_manifest(&serde_json::json!({}));
        assert_eq!(empty, ReleaseManifest::default());
        assert!(validate_for_swap(&empty).is_err());
    }

    #[test]
    fn validate_for_swap_requires_well_formed_sha256() {
        let mk = |sha: serde_json::Value| -> ReleaseManifest {
            parse_manifest(&serde_json::json!({
                "version": "2026.12.20",
                "artifacts": {"jar": {"url": "http://127.0.0.1/j.jar", "sha256": sha}}
            }))
        };
        assert!(validate_for_swap(&mk(serde_json::json!("bbbb"))).is_err());
        assert!(validate_for_swap(&mk(serde_json::json!(null))).is_err());
        let ok = mk(serde_json::json!("cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"));
        let jar = validate_for_swap(&ok).unwrap();
        assert_eq!(jar.sha256.as_deref(), Some("c".repeat(64).as_str()));
        // non-http(s) url refused
        let bad = parse_manifest(&serde_json::json!({
            "version": "2026.12.20",
            "artifacts": {"jar": {"url": "ftp://host/j.jar",
                                  "sha256": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"}}
        }));
        assert!(validate_for_swap(&bad).is_err());
    }

    // ---- mock HTTP server for fetch/download legs (plain http loopback) ----

    struct MockServer {
        url: String,
        handle: Option<std::thread::JoinHandle<()>>,
    }

    impl MockServer {
        /// Serve up to `n` requests; each gets `status` + `body`. Exits early
        /// after ~6s without a new connection so a stray count can never hang
        /// the test on `join`.
        fn start(n: usize, status: u16, content_type: &'static str, body: Vec<u8>) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = listener.local_addr().unwrap();
            let handle = std::thread::spawn(move || {
                let _ = listener.set_nonblocking(true);
                let mut served = 0usize;
                let mut idle_ticks = 0u32;
                loop {
                    if served >= n {
                        break;
                    }
                    match listener.accept() {
                        Ok((mut stream, _)) => {
                            served += 1;
                            idle_ticks = 0;
                            let mut req = [0u8; 4096];
                            let _ = stream.read(&mut req);
                            let head = format!(
                                "HTTP/1.1 {status} T\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                                body.len()
                            );
                            let _ = stream.write_all(head.as_bytes());
                            let _ = stream.write_all(&body);
                            let _ = stream.flush();
                        }
                        Err(_) => {
                            idle_ticks += 1;
                            if idle_ticks > 20 {
                                break;
                            }
                            std::thread::sleep(Duration::from_millis(300));
                        }
                    }
                }
            });
            MockServer { url: format!("http://{addr}"), handle: Some(handle) }
        }
    }

    impl Drop for MockServer {
        fn drop(&mut self) {
            if let Some(h) = self.handle.take() {
                let _ = h.join();
            }
        }
    }

    fn manifest_json(version: &str, jar_url: &str, sha: &str, size: u64) -> String {
        serde_json::json!({
            "schema": 1, "channel": "stable", "version": version,
            "artifacts": {"jar": {"url": jar_url, "sha256": sha, "sizeBytes": size}}
        })
        .to_string()
    }

    fn env_for(base: String) -> impl Fn(&str) -> Option<String> {
        move |k: &str| -> Option<String> {
            if k == "STAND_DESKTOP_MANIFEST_URL" {
                Some(base.clone())
            } else {
                None
            }
        }
    }

    // ---- check() verdicts over a live mock server ----

    #[test]
    fn check_reports_update_available_when_manifest_newer() {
        let jar_body = b"jar-bytes".to_vec();
        let jar_server = MockServer::start(1, 200, "application/java-archive", jar_body.clone());
        let jar_url = format!("{}/stand-assembly-2026.12.20.jar", jar_server.url);
        let digest = {
            let tmp = std::env::temp_dir().join(format!("udl-{}-1", std::process::id()));
            let _ = std::fs::remove_dir_all(&tmp);
            let (p, d) = download_jar(&jar_url, Some(jar_body.len() as u64), &tmp, "j.jar").unwrap();
            let d2 = swap::sha256_hex(&p).unwrap();
            let _ = std::fs::remove_dir_all(&tmp);
            assert_eq!(d, d2);
            d
        };
        let server = MockServer::start(
            1,
            200,
            "application/json",
            manifest_json("2026.12.20", &jar_url, &digest, jar_body.len() as u64).into_bytes(),
        );
        let env = env_for(format!("{}/manifest.json", server.url));
        let out = check(Some("2026.12.18-beta.4"), &env);
        // running a -beta engine derives channel=beta; the specific manifest
        // URL override still wins over the channel base (engine precedence)
        assert_eq!(out.channel, "beta");
        assert_eq!(out.manifest_url, format!("{}/manifest.json", server.url));
        assert_eq!(out.verdict.name(), "update-available");
        match out.verdict {
            CheckVerdict::UpdateAvailable { version, jar } => {
                assert_eq!(version, "2026.12.20");
                assert_eq!(jar.url, jar_url);
                assert_eq!(jar.sha256.as_deref(), Some(digest.as_str()));
            }
            other => panic!("unexpected verdict: {other:?}"),
        }
    }

    #[test]
    fn check_reports_up_to_date_no_downgrade_and_unreachable() {
        // three manifest fetches: equal → up-to-date, older → no-downgrade,
        // unknown current (still fetches first) → unknown-current.
        let server = MockServer::start(
            3,
            200,
            "application/json",
            manifest_json(
                "2026.12.15",
                "http://127.0.0.1:1/j.jar",
                &"a".repeat(64),
                10,
            )
            .into_bytes(),
        );
        let env = env_for(format!("{}/manifest.json", server.url));
        // equal version → up to date
        let out = check(Some("2026.12.15"), &env);
        assert_eq!(out.verdict.name(), "up-to-date");
        // older manifest → no downgrade
        let out = check(Some("2026.12.18-beta.4"), &env);
        assert_eq!(out.verdict.name(), "no-downgrade");
        // unreachable port → manifest-unavailable, engine untouched
        let env_dead = env_for("http://127.0.0.1:9/manifest.json".into());
        let out = check(Some("2026.12.15"), &env_dead);
        assert_eq!(out.verdict.name(), "manifest-unavailable");
        // unknown current version → refuse to guess
        let out = check(None, &env);
        assert_eq!(out.verdict.name(), "unknown-current");
    }

    #[test]
    fn check_flags_incomplete_manifest_and_non_json() {
        // missing artifacts.jar entirely
        let server = MockServer::start(
            1,
            200,
            "application/json",
            br#"{"schema": 1, "version": "2026.12.20"}"#.to_vec(),
        );
        let env = env_for(format!("{}/manifest.json", server.url));
        let out = check(Some("2026.12.15"), &env);
        assert_eq!(out.verdict.name(), "manifest-incomplete");

        // HTML error page is not JSON
        let server2 = MockServer::start(1, 200, "text/html", b"<html>502</html>".to_vec());
        let env2 = env_for(format!("{}/manifest.json", server2.url));
        let out = check(Some("2026.12.15"), &env2);
        assert_eq!(out.verdict.name(), "manifest-unavailable");
    }

    // ---- download leg ----

    #[test]
    fn download_jar_enforces_size_and_cleans_up_partials() {
        let body = vec![7u8; 2048];
        let server = MockServer::start(3, 200, "application/java-archive", body.clone());
        let url = format!("{}/stand-assembly-2026.12.20.jar", server.url);
        let tmp = std::env::temp_dir().join(format!("udl-{}-2", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);

        // ok: bytes land, digest returns, name kept from url
        let (p, _) = download_jar(&url, Some(2048), &tmp, "keep-name.jar").unwrap();
        assert!(p.ends_with("keep-name.jar"));
        assert_eq!(std::fs::read(&p).unwrap(), body);

        // size mismatch → error + partial removed
        let err = download_jar(&url, Some(999_999), &tmp, "mismatch.jar").unwrap_err();
        assert!(err.contains("size-mismatch"), "got: {err}");
        assert!(!tmp.join("mismatch.jar").exists());

        // 0 bytes served → empty-body error
        let empty = MockServer::start(1, 200, "application/java-archive", Vec::new());
        let err = download_jar(&empty.url, None, &tmp, "empty.jar").unwrap_err();
        assert!(err.contains("empty"), "got: {err}");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn jar_name_falls_back_to_version_derived() {
        assert_eq!(
            jar_name_for("https://mystand.space/files/stand-assembly-2026.12.20.jar", "2026.12.20"),
            "stand-assembly-2026.12.20.jar"
        );
        assert_eq!(
            jar_name_for("https://mystand.space/files/download?id=9", "2026.12.20-beta.1"),
            "stand-assembly-2026.12.20-beta.1.jar"
        );
    }
}
