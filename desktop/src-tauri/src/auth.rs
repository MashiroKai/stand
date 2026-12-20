//! Local console session bootstrap.
//!
//! The engine serves its UI on the loopback origin and gates `/api/*` behind a
//! local credential. With `--no-browser` the engine does not open a browser and
//! does not auto-mint an authenticated door URL (`Main.scala:432` only affects
//! the printed/focus URL, see `PortalUrl.scala:77-157`). The shell therefore
//! mints the same ticket the CLI door uses (`LocalConsoleUrl.issue`):
//!
//!   1. read the local owner token from `<dataRoot>/auth.json` (JSON string);
//!   2. `POST /api/auth/console-ticket` with `Authorization: Bearer <token>`;
//!   3. open `http://127.0.0.1:<port>/?ticket=<ticket>` — the engine answers
//!      303 and sets the `stand_session` cookie (30 days), after which the
//!      page's API calls are authorized.

use std::path::Path;
use std::time::Duration;

use crate::http;

pub const TICKET_PATH: &str = "/api/auth/console-ticket";

/// Read the local owner token (`auth.json` holds a bare JSON string).
pub fn read_token(home: &Path) -> Option<String> {
    let raw = std::fs::read_to_string(home.join("auth.json")).ok()?;
    let token: String = serde_json::from_str(raw.trim()).ok()?;
    let token = token.trim().to_string();
    if token.is_empty() {
        None
    } else {
        Some(token)
    }
}

fn pct_encode(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for b in raw.bytes() {
        let ok = b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~');
        if ok {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

/// `base` is `http://127.0.0.1:<port>/`; the ticket lands on the query string.
pub fn ticket_url(base: &str, ticket: &str) -> String {
    format!("{}?ticket={}", base.trim_end_matches('/'), pct_encode(ticket))
}

/// URL safe to write into a log: never leaks the one-shot ticket.
pub fn redact_url(url: &str) -> String {
    match url.split_once('?') {
        Some((base, _)) => format!("{base}?<redacted>"),
        None => url.to_string(),
    }
}

/// Ask the engine for a one-time console ticket with the local owner token.
/// Returns `(ticket, None)` on success or `(None, Some(reason))` on failure.
pub fn request_console_ticket(
    port: u16,
    token: &str,
    timeout_ms: u64,
) -> (Option<String>, Option<String>) {
    match http::post_raw(port, TICKET_PATH, Some(token), "{}", timeout_ms) {
        Ok((status, body)) if (200..300).contains(&status) => match serde_json::from_str::<serde_json::Value>(&body) {
            Ok(v) => {
                let ticket = v
                    .get("ticket")
                    .and_then(|t| t.as_str())
                    .map(|s| s.to_string())
                    .filter(|s| !s.is_empty());
                if ticket.is_some() {
                    (ticket, None)
                } else {
                    (None, Some(format!("ticket missing in response (status={status})")))
                }
            }
            Err(e) => (None, Some(format!("ticket response is not JSON: {e}"))),
        },
        Ok((status, body)) => {
            let snippet: String = body.chars().take(160).collect();
            (None, Some(format!("console-ticket HTTP {status}: {snippet}")))
        }
        Err(e) => (None, Some(e)),
    }
}

/// URL to load in the main window plus the reason when it stayed unauthenticated.
/// Retries the ticket mint: `/api/health` reports ready well before the gateway
/// finishes warmup (observed ~13s in beta.4), and until then
/// `/api/auth/console-ticket` answers 503 `{"error":"gateway warming up",
/// "retryAfterSec":1}`. One attempt per second, up to `attempts` seconds.
pub fn open_url_detailed(port: u16, home: &Path, timeout_ms: u64, attempts: u32) -> (String, Option<String>) {
    let base = format!("http://127.0.0.1:{port}/");
    let Some(token) = read_token(home) else {
        return (base, Some(format!("no local token readable at {}", home.join("auth.json").display())));
    };
    let mut last_reason = None;
    for i in 0..attempts.max(1) {
        let (ticket, reason) = request_console_ticket(port, &token, timeout_ms);
        if let Some(t) = ticket {
            return (ticket_url(&base, &t), None);
        }
        last_reason = reason;
        if i + 1 < attempts.max(1) {
            std::thread::sleep(Duration::from_millis(1000));
        }
    }
    (base, last_reason.or_else(|| Some("console ticket mint failed".to_string())))
}

/// URL to load in the main window: authenticated when a token is available,
/// plain loopback origin otherwise (the window then shows the engine's own
/// sign-in surface — or the warming-up error if the gateway never warmed).
pub fn open_url(port: u16, home: &Path, timeout_ms: u64) -> String {
    open_url_detailed(port, home, timeout_ms, 30).0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ticket_url_appends_query_and_encodes() {
        assert_eq!(
            ticket_url("http://127.0.0.1:6138/", "abc-123_XYZ"),
            "http://127.0.0.1:6138?ticket=abc-123_XYZ"
        );
        assert!(ticket_url("http://127.0.0.1:6138", "a b+c").ends_with("?ticket=a%20b%2Bc"));
    }

    #[test]
    fn redact_strips_the_ticket() {
        assert_eq!(
            redact_url("http://127.0.0.1:6181/?ticket=secret"),
            "http://127.0.0.1:6181/?<redacted>"
        );
        assert_eq!(redact_url("http://127.0.0.1:6181/"), "http://127.0.0.1:6181/");
    }

    #[test]
    fn token_read_requires_json_string() {
        let dir = std::env::temp_dir().join(format!("stand-desktop-auth-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("auth.json"), "\"tok-123\"").unwrap();
        assert_eq!(read_token(&dir).as_deref(), Some("tok-123"));
        std::fs::write(dir.join("auth.json"), "{\"token\":\"x\"}").unwrap();
        assert_eq!(read_token(&dir), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
