//! Same-device single-instance guard for the desktop shell (台账 #6021,
//! author 2026-12-23 22:08 ruling: 同一设备只允许一个控制台窗口；第二个壳
//! 进程不得并排成第二个窗，必须「接管」——激活既有实例的窗口后自己退出。
//!
//! Key = the resolved data root (`--home`/`STAND_HOME`/… ): the NebLink
//! device identity (deviceId + credentials) lives under the data root
//! (`<dataRoot>/neblink/device.json`), so same home == same device, different
//! home == different device. That matches the engine-side 单机单引擎 rule
//! (design `桌面应用自带引擎_模型修订与段2重估` §四) and #5401: one shell per
//! data root ⇒ one engine ⇒ no shared device identity. Multi-open for
//! DIFFERENT devices stays untouched: the tray「新建控制台窗口（多开）」windows
//! are same-process, and multi-tenant slots (own `--home`) take their own
//! lock file — nothing here blocks them.
//!
//! Mechanics (std-only, no new crates):
//!   * lock — an OS advisory file lock on `<home>/desktop-shell.lock` held
//!     for the whole process lifetime. Process death releases it (crash-safe:
//!     no stale-lock cleanup ever needed, the file is intentionally never
//!     deleted).
//!   * takeover focus — the lock owner binds a loopback TCP listener on an
//!     ephemeral port and publishes the port in `<home>/desktop-shell.focus`.
//!     A refused second instance sends `show` there; the owner shows +
//!     unminimizes + focuses its main window (the user-visible takeover
//!     feedback) while the second instance logs and exits before any window,
//!     tray or engine work.

use std::fs::{File, OpenOptions};
use std::io::Read as _;
use std::io::Write;
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Advisory lock file (never deleted — the OS lock dies with the process).
pub const LOCK_FILE: &str = "desktop-shell.lock";
/// Published loopback port of the owner's focus listener (one line, `<port>`).
pub const FOCUS_FILE: &str = "desktop-shell.focus";
/// Protocol word the refused instance sends; extra bytes are ignored.
pub const FOCUS_CMD: &str = "show";

/// Canonical lock/focus path base. Canonicalization defeats same-root
/// spellings (`D:\x` vs `D:/x` vs `~`-expansion) racing to two lock files;
/// falls back to the given path when the dir cannot be canonicalized (it is
/// created before this runs, so this is belt-and-braces).
fn instance_dir(home: &Path) -> PathBuf {
    std::fs::canonicalize(home).unwrap_or_else(|_| home.to_path_buf())
}

pub fn lock_path(home: &Path) -> PathBuf {
    instance_dir(home).join(LOCK_FILE)
}

pub fn focus_port_path(home: &Path) -> PathBuf {
    instance_dir(home).join(FOCUS_FILE)
}

/// Held for the whole process lifetime; dropping it releases the lock (used
/// by tests to model the owner exiting).
pub struct ShellLock {
    _file: File,
}

/// Become the single shell instance for `home`, or fail when another shell
/// instance already owns this data root (caller then takes over: focus the
/// existing window and exit — before any window, tray or engine work).
pub fn try_acquire(home: &Path) -> Result<ShellLock, ()> {
    let file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(false)
        .open(lock_path(home))
        .map_err(|_| ())?;
    // NB: try_lock on a second handle fails even within the same process
    // (POSIX flock is per open file description; Windows LockFileEx is on the
    // file), which is exactly the double-launch shape we must refuse.
    match file.try_lock() {
        Ok(()) => Ok(ShellLock { _file: file }),
        Err(_) => Err(()),
    }
}

/// Owner side: bind the loopback focus listener on an ephemeral port and
/// publish it. Called immediately after the lock is taken so a refused
/// second instance always finds a fresh port file (the write lands within
/// microseconds of the lock).
pub fn bind_focus_listener(home: &Path) -> std::io::Result<(TcpListener, u16)> {
    let listener = TcpListener::bind(("127.0.0.1", 0))?;
    let port = listener.local_addr()?.port();
    std::fs::write(focus_port_path(home), format!("{port}\n"))?;
    Ok((listener, port))
}

pub fn read_focus_port(home: &Path) -> Option<u16> {
    let raw = std::fs::read_to_string(focus_port_path(home)).ok()?;
    raw.trim().parse::<u16>().ok()
}

/// Refused-instance side: signal the owner to focus its window. Retries
/// briefly — the port file may still name a just-exited previous owner (its
/// connect then refuses) while the fresh owner rewrites it.
pub fn signal_focus(home: &Path, attempts: u32) -> Result<(), String> {
    let attempts = attempts.max(1);
    for i in 0..attempts {
        if let Some(port) = read_focus_port(home) {
            match TcpStream::connect(("127.0.0.1", port)) {
                Ok(mut s) => {
                    if s.write_all(FOCUS_CMD.as_bytes()).is_ok() && s.flush().is_ok() {
                        return Ok(());
                    }
                }
                Err(_) => { /* stale port file — retry below */ }
            }
        }
        if i + 1 < attempts {
            std::thread::sleep(Duration::from_millis(300));
        }
    }
    Err("focus listener unreachable (no live owner answered)".to_string())
}

/// Owner side serve loop: one thread for the process lifetime; every `show`
/// line invokes `on_show` (activates the existing window). Signals that land
/// before the Tauri window exists are handled by the caller's pending flag.
pub fn spawn_focus_thread(listener: TcpListener, on_show: impl Fn() + Send + 'static) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let mut s = stream;
            let mut buf = [0u8; 32];
            // Single short read: the refused instance writes one word and
            // closes; a partial read still starts with the command word.
            match s.read(&mut buf) {
                Ok(n) if n > 0 => {
                    let cmd = String::from_utf8_lossy(&buf[..n]);
                    if cmd.trim_start().starts_with(FOCUS_CMD) {
                        on_show();
                    }
                }
                _ => {}
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_home(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("stand-desktop-si-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn lock_is_exclusive_and_released_on_drop() {
        let home = tmp_home("lock");
        let first = try_acquire(&home);
        assert!(first.is_ok(), "first acquire must win");
        // A second instance (same process, second handle) must be refused.
        assert!(try_acquire(&home).is_err(), "second acquire must fail while owned");
        // Owner exits ⇒ lock released ⇒ a fresh instance can win.
        drop(first);
        let again = try_acquire(&home);
        assert!(again.is_ok(), "acquire after owner drop must win");
        drop(again);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn same_root_different_spellings_share_one_lock() {
        let home = tmp_home("spell");
        let _owner = try_acquire(&home).unwrap();
        // A trailing-dot / redundant-separator spelling of the same dir must
        // canonicalize onto the same lock file and be refused.
        let alt = home.join(".").join(".");
        assert!(try_acquire(&alt).is_err(), "same root under another spelling must be refused");
        drop(_owner);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn focus_port_round_trip_and_garbage_tolerance() {
        let home = tmp_home("focus");
        assert_eq!(read_focus_port(&home), None, "no file yet ⇒ no port");
        let (listener, port) = bind_focus_listener(&home).unwrap();
        assert_eq!(read_focus_port(&home), Some(port), "published port must read back");
        std::fs::write(focus_port_path(&home), "not-a-port\n").unwrap();
        assert_eq!(read_focus_port(&home), None, "garbage file must be ignored");
        drop(listener);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn signal_focus_activates_owner_once() {
        let home = tmp_home("signal");
        let (listener, _port) = bind_focus_listener(&home).unwrap();
        let hits = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let hits_thread = hits.clone();
        let handle = spawn_focus_thread(listener, move || {
            hits_thread.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        });
        signal_focus(&home, 1).expect("first signal must reach the owner");
        signal_focus(&home, 1).expect("second signal must reach the owner");
        // The serve loop is async — wait briefly for both hits.
        for _ in 0..50 {
            if hits.load(std::sync::atomic::Ordering::SeqCst) >= 2 {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(hits.load(std::sync::atomic::Ordering::SeqCst), 2);
        // No listener anywhere (port file removed) ⇒ clean failure.
        let _ = std::fs::remove_file(focus_port_path(&home));
        assert!(signal_focus(&home, 1).is_err());
        // The serve loop is a process-lifetime daemon (in main it never
        // stops) — detach instead of joining, which would block forever.
        drop(handle);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn stale_port_file_is_retried_until_fresh_owner_appears() {
        let home = tmp_home("stale");
        // Handover window shape: the owner's listener is LIVE, but the
        // published file still names the dead previous owner's port; the
        // owner republishes its own port shortly after. signal_focus must
        // ride the stale window out and land on the live port.
        let (listener, port) = bind_focus_listener(&home).unwrap();
        std::fs::write(focus_port_path(&home), "1\n").unwrap();
        let home_thread = home.clone();
        let republish = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(500));
            std::fs::write(focus_port_path(&home_thread), format!("{port}\n")).unwrap();
        });
        let hit = signal_focus(&home, 20);
        assert!(hit.is_ok(), "retry must ride out the stale-file window: {hit:?}");
        let _ = republish.join();
        drop(listener);
        let _ = std::fs::remove_dir_all(&home);
    }
}
