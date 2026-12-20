//! Minimal loopback HTTP helpers (plain http only, no TLS — the shell only
//! talks to its own engine on 127.0.0.1).

use std::time::Duration;

fn agent(timeout_ms: u64) -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_millis(timeout_ms))
        .timeout_read(Duration::from_millis(timeout_ms))
        .timeout_write(Duration::from_millis(timeout_ms))
        .build()
}

pub fn get_json(port: u16, path: &str, timeout_ms: u64) -> Option<serde_json::Value> {
    let url = format!("http://127.0.0.1:{port}{path}");
    let resp = agent(timeout_ms).get(&url).call().ok()?;
    resp.into_string().ok().and_then(|s| serde_json::from_str(&s).ok())
}

/// POST a JSON body; `Ok((status, body))` even for non-2xx (so callers can
/// report why), `Err` only on transport failure.
pub fn post_raw(
    port: u16,
    path: &str,
    bearer: Option<&str>,
    body: &str,
    timeout_ms: u64,
) -> Result<(u16, String), String> {
    let url = format!("http://127.0.0.1:{port}{path}");
    let mut req = agent(timeout_ms)
        .post(&url)
        .set("Content-Type", "application/json");
    if let Some(token) = bearer {
        req = req.set("Authorization", &format!("Bearer {token}"));
    }
    match req.send_string(body) {
        Ok(resp) => {
            let status = resp.status();
            let text = resp.into_string().map_err(|e| format!("read body: {e}"))?;
            Ok((status, text))
        }
        Err(ureq::Error::Status(code, resp)) => {
            let text = resp.into_string().unwrap_or_default();
            Ok((code, text))
        }
        Err(e) => Err(format!("request failed: {e}")),
    }
}

pub fn post_json(
    port: u16,
    path: &str,
    bearer: Option<&str>,
    body: &str,
    timeout_ms: u64,
) -> Option<serde_json::Value> {
    let (status, text) = post_raw(port, path, bearer, body, timeout_ms).ok()?;
    if !(200..300).contains(&status) {
        return None;
    }
    serde_json::from_str(&text).ok()
}
