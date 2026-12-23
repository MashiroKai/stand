#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod auth;
mod config;
mod engine;
mod http;
mod single_instance;
mod swap;
mod update;

use std::fs::OpenOptions;
use std::io::Write;
use std::path::Path;
use std::process::Child;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

use config::ShellConfig;
use engine::{Decision, EngineBinary};

fn log_line(home: &Path, msg: &str) {
    let line = format!(
        "[{}] {}\n",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0),
        msg
    );
    eprint!("{line}");
    let path = home.join("logs").join("desktop-shell.log");
    if let Some(p) = path.parent() {
        let _ = std::fs::create_dir_all(p);
    }
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&path) {
        let _ = f.write_all(line.as_bytes());
    }
}

pub struct ShellState {
    pub cfg: ShellConfig,
    pub bin: Mutex<Option<EngineBinary>>,
    pub child: Mutex<Option<Child>>,
    pub quitting: AtomicBool,
    pub attached: AtomicBool,
    pub watch: AtomicBool,
    pub restarts: AtomicUsize,
    pub swapping: AtomicBool,
    pub open_url: Mutex<String>,
    pub startup_error: Mutex<Option<String>>,
    /// Secondary console windows opened from the tray (multi-open 批
    /// 2026-12-23): monotonically increasing counter for unique window labels.
    pub windows: AtomicUsize,
}

fn open_path(path: &Path) {
    let p = path.to_string_lossy().to_string();
    #[cfg(target_os = "windows")]
    let _ = std::process::Command::new("explorer").arg(&p).spawn();
    #[cfg(target_os = "macos")]
    let _ = std::process::Command::new("open").arg(&p).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let _ = std::process::Command::new("xdg-open").arg(&p).spawn();
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn do_quit(app: &AppHandle, st: &Arc<ShellState>) {
    st.quitting.store(true, Ordering::SeqCst);
    log_line(&st.cfg.home, "quit: stopping");
    if !st.attached.load(Ordering::SeqCst) {
        let mut guard = st.child.lock().unwrap();
        if let Some(child) = guard.as_mut() {
            let started = std::time::Instant::now();
            let graceful = engine::stop_child(child, st.cfg.port, &st.cfg.home);
            log_line(
                &st.cfg.home,
                &format!(
                    "quit: engine child stopped ({}, {}ms; grace={}s)",
                    if graceful { "graceful exit" } else { "killed after grace timeout" },
                    started.elapsed().as_millis(),
                    engine::STOP_GRACE.as_secs()
                ),
            );
        }
        *guard = None;
    } else {
        log_line(&st.cfg.home, "quit: attached engine left running");
    }
    app.exit(0);
}

fn reload_window(app: &AppHandle, url: &str) {
    if let Some(w) = app.get_webview_window("main") {
        let js = format!(
            "window.location.replace({})",
            serde_json::to_string(url).unwrap_or_else(|_| "\"/\"".into())
        );
        let _ = w.eval(&js);
    }
}

/// 桌面多开（2026-12-23 作者需求「桌面端要能够支持多开…同时控制不同设备」）：
/// 托盘「新建控制台窗口」开一个**副控制台窗口**——同引擎附着（Attach 语义，
/// 引擎零增量），窗口加载一张全新的一次性 ticket URL（票据一次性，主窗口那张
/// 已被消费，副窗口必须重铸）。副窗口内的跨设备切换走控制台自身的门户交接
/// （deviceSwitch.js 本地直连源对端切换 ⇒ `<portalUrl>?device=<id>`），于是
/// 「主窗口 = 本机控制台 + 副窗口 = 对端控制台」即可同时控制不同设备。
///
/// 边界（多开方案取舍，详见 desktop/README.md）：多**窗口**（同壳同引擎）胜过
/// 多**实例**（两份壳 + 两份引擎 —— 数据根/端口各自隔离、内存双倍、托盘双份、
/// 引擎侧单例文件锁会互相拒绝）；副窗口不挂 watcher（引擎死活由主窗口 watcher
/// 管），关闭即销毁、托盘不增项。附着的引擎归本数据根所有（Refuse 判定不受影响）。
fn open_console_window(app: &AppHandle, st: &Arc<ShellState>) {
    let n = st.windows.fetch_add(1, Ordering::SeqCst) + 1;
    let url = auth::open_url(st.cfg.port, &st.cfg.home, 5000);
    if url.is_empty() {
        log_line(&st.cfg.home, "new-window: no console url (engine unreachable?)");
        return;
    }
    let parsed = url
        .parse::<tauri::Url>()
        .unwrap_or_else(|_| "http://127.0.0.1:9/".parse().unwrap());
    let label = format!("console-{n}");
    let result = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(parsed))
        .title(format!("Stand · Console {n}"))
        .inner_size(1280.0, 820.0)
        .min_inner_size(900.0, 600.0)
        .build();
    match result {
        Ok(_) => log_line(
            &st.cfg.home,
            &format!("new-window: opened {label} ({})", auth::redact_url(&url)),
        ),
        Err(e) => log_line(&st.cfg.home, &format!("new-window: failed ({e})")),
    }
}

fn set_tray_tooltip(app: &AppHandle, engine_version: Option<&str>) {
    let shell_v = app.package_info().version.to_string();
    let text = match engine_version {
        Some(v) => format!("Stand Desktop v{shell_v} · engine {v}"),
        None => format!("Stand Desktop v{shell_v}"),
    };
    if let Some(tray) = app.tray_by_id("main-tray") {
        let _ = tray.set_tooltip(Some(text));
    }
}

fn short_digest(d: &str) -> String {
    if d.len() > 32 {
        format!("{}…{}", &d[..16], &d[d.len() - 16..])
    } else {
        d.to_string()
    }
}

/// Scripted swap at startup (`--swap-jar`): verify the selected jar first (a
/// rejected jar never disturbs a running engine), stop our own engine
/// gracefully if it is running, then install (backup kept) so the normal
/// launch below boots the new jar.
fn startup_swap(
    cfg: &ShellConfig,
    exe_dir: &Path,
    dev_override: bool,
    selected: &Path,
    expect: Option<&str>,
) -> Result<swap::InstallOutcome, String> {
    if dev_override {
        return Err(
            "STAND_DESKTOP_JAR dev override is active; swapping only applies to the installed engine/ layout"
                .to_string(),
        );
    }
    let ed = swap::engine_dir(exe_dir);
    if !swap::installed_layout(exe_dir, dev_override) {
        return Err(format!("no installed engine/ layout at {}", ed.display()));
    }
    let digest = swap::verify_digest(selected, expect)?;
    log_line(&cfg.home, &format!("swap: verified {} sha256={digest}", selected.display()));
    if let Some(h) = engine::probe_health(cfg.port) {
        let own_pid = engine::read_pid_file(&cfg.home);
        let occupant_pid = engine::probe_shutdown_pid(cfg.port);
        match engine::decide(Some(&h), occupant_pid, own_pid, config::BRAND_PRODUCT) {
            Decision::Attach { .. } => {
                log_line(&cfg.home, "swap: stopping our engine for the swap (graceful)");
                let _ = engine::request_shutdown(cfg.port, &cfg.home, 2500);
                if !swap::wait_engine_down(cfg.port, engine::STOP_GRACE) {
                    return Err("engine did not stop within grace; swap aborted".to_string());
                }
            }
            Decision::Refuse(r) => {
                return Err(format!("port occupant is not our engine: {r}"));
            }
            Decision::Launch => {}
        }
    }
    let label = swap::now_label();
    let out = swap::install_jar(&ed, selected, Some(&digest), &label)?;
    log_line(
        &cfg.home,
        &format!(
            "swap: installed {} sha256={} (previous backed up to {})",
            out.installed.display(),
            out.digest,
            out.backup
                .as_ref()
                .map(|b| b.display().to_string())
                .unwrap_or_else(|| "<none>".to_string())
        ),
    );
    Ok(out)
}

/// Tray「更换引擎包（本地 jar）…」: pick a jar, verify its digest (sidecar when
/// present, explicit confirm otherwise), then swap in a worker thread so the
/// tray stays responsive. Refused in attach mode — the engine belongs to
/// another shell instance there.
fn run_swap_menu(app: &AppHandle, st: &Arc<ShellState>, exe_dir: &Path) {
    let home = st.cfg.home.clone();
    if st.attached.load(Ordering::SeqCst) {
        log_line(&home, "swap: unavailable in attach mode (engine owned by another shell instance)");
        return;
    }
    if st
        .swapping
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        log_line(&home, "swap: already in progress");
        return;
    }
    let Some(selected) = rfd::FileDialog::new()
        .set_title("选择新的引擎包 stand-assembly-*.jar")
        .add_filter("stand-assembly jar", &["jar"])
        .pick_file()
    else {
        st.swapping.store(false, Ordering::SeqCst);
        return;
    };
    let digest = match confirm_swap_digest(&selected) {
        Ok(d) => d,
        Err(e) => {
            st.swapping.store(false, Ordering::SeqCst);
            log_line(&home, &format!("swap: rejected: {e}"));
            if !e.contains("cancelled") {
                rfd::MessageDialog::new()
                    .set_title("更换引擎包")
                    .set_level(rfd::MessageLevel::Error)
                    .set_description(format!("拒绝安装：{e}\n\n当前引擎未受影响。"))
                    .show();
            }
            return;
        }
    };
    log_line(&home, &format!("swap: begin selected={} sha256={digest}", selected.display()));
    let app = app.clone();
    let st = st.clone();
    let exe_dir = exe_dir.to_path_buf();
    std::thread::spawn(move || {
        let result = run_swap_in_shell(&app, &st, &exe_dir, &selected, &digest);
        st.swapping.store(false, Ordering::SeqCst);
        match result {
            Ok(v) => log_line(&st.cfg.home, &format!("swap: ok, engine now {v}")),
            Err(e) => {
                log_line(&st.cfg.home, &format!("swap: FAILED: {e}"));
                rfd::MessageDialog::new()
                    .set_title("更换引擎包")
                    .set_level(rfd::MessageLevel::Warning)
                    .set_description(format!(
                        "换包未完成：{e}\n\n有备份时已自动回滚到上一版，详见 logs/desktop-shell.log。"
                    ))
                    .show();
            }
        }
    });
}

/// Digest policy for the interactive path: a sidecar `<jar>.sha256` must match
/// when present; without one, show the computed hash and require explicit
/// consent (设计 §五：没给摘要时不假装校验过).
fn confirm_swap_digest(selected: &Path) -> Result<String, String> {
    match swap::read_sidecar_digest(selected) {
        Ok(Some(expected)) => {
            let d = swap::sha256_hex(selected)?;
            if d == expected {
                Ok(d)
            } else {
                Err(format!(
                    "sha256 mismatch: {} says {expected}, file is {d}",
                    swap::sidecar_path(selected).display()
                ))
            }
        }
        Ok(None) => {
            let d = swap::sha256_hex(selected)?;
            let name = selected
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default();
            let ok = matches!(
                rfd::MessageDialog::new()
                    .set_title("更换引擎包")
                    .set_level(rfd::MessageLevel::Info)
                    .set_buttons(rfd::MessageButtons::YesNo)
                    .set_description(format!(
                        "未找到摘要文件 {name}.sha256，本次按你确认的哈希安装（未做自动校验）。\n\n文件：{name}\nsha256：{}\n\n确认更换并重启引擎？",
                        short_digest(&d)
                    ))
                    .show(),
                rfd::MessageDialogResult::Yes | rfd::MessageDialogResult::Ok
            );
            if ok {
                Ok(d)
            } else {
                Err("cancelled by user".to_string())
            }
        }
        Err(e) => Err(e),
    }
}

/// The in-shell swap: stop own engine child → install jar → restart → health
/// check; on failed readiness roll back to the newest backup automatically.
fn run_swap_in_shell(
    app: &AppHandle,
    st: &Arc<ShellState>,
    exe_dir: &Path,
    selected: &Path,
    digest: &str,
) -> Result<String, String> {
    let ed = swap::engine_dir(exe_dir);
    let stopped = {
        let mut g = st.child.lock().unwrap();
        match g.as_mut() {
            Some(ch) => engine::stop_child(ch, st.cfg.port, &st.cfg.home),
            None => true,
        }
    };
    log_line(
        &st.cfg.home,
        &format!(
            "swap: engine child stopped ({})",
            if stopped { "graceful" } else { "killed after grace timeout" }
        ),
    );
    let label = swap::now_label();
    let out = swap::install_jar(&ed, selected, Some(digest), &label)?;
    log_line(
        &st.cfg.home,
        &format!(
            "swap: installed {} sha256={} (previous backed up to {})",
            out.installed.display(),
            out.digest,
            out.backup
                .as_ref()
                .map(|b| b.display().to_string())
                .unwrap_or_else(|| "<none>".to_string())
        ),
    );
    match spawn_ready(st, &out.installed) {
        Ok((ch, h)) => {
            *st.child.lock().unwrap() = Some(ch);
            st.watch.store(true, Ordering::SeqCst);
            st.restarts.store(0, Ordering::SeqCst);
            let (url, why) = auth::open_url_detailed(st.cfg.port, &st.cfg.home, 5000, 30);
            reload_window(app, &url);
            set_tray_tooltip(app, h.version.as_deref());
            log_line(
                &st.cfg.home,
                &format!(
                    "swap: engine ready version={:?} auth={}",
                    h.version,
                    if why.is_none() { "ticket".to_string() } else { format!("unauthenticated ({})", why.unwrap()) }
                ),
            );
            Ok(h.version.unwrap_or_else(|| "unknown".to_string()))
        }
        Err(e) => {
            log_line(&st.cfg.home, &format!("swap: new jar not ready ({e}); rolling back"));
            match swap::restore_latest_backup(&ed) {
                Ok(p) => {
                    log_line(&st.cfg.home, &format!("swap: restored previous jar {}", p.display()));
                    match spawn_ready(st, &p) {
                        Ok((ch, h)) => {
                            *st.child.lock().unwrap() = Some(ch);
                            st.watch.store(true, Ordering::SeqCst);
                            let (url, _) = auth::open_url_detailed(st.cfg.port, &st.cfg.home, 5000, 30);
                            reload_window(app, &url);
                            set_tray_tooltip(app, h.version.as_deref());
                            Err(format!(
                                "new jar failed readiness ({e}); previous version {} is serving again",
                                h.version.unwrap_or_default()
                            ))
                        }
                        Err(e2) => Err(format!(
                            "new jar failed readiness ({e}); rollback restart also failed ({e2})"
                        )),
                    }
                }
                Err(e2) => Err(format!("new jar failed readiness ({e}); rollback failed ({e2})")),
            }
        }
    }
}

/// Tray「检查更新（官网清单）…」(B3-① manifest-source leg): fetch the unified
/// release manifest, compare with the running engine version; on a newer
/// manifest version offer download + swap — reusing the local-jar swap path,
/// so backup / atomic switch / health-check rollback all apply. Read-only
/// until the user confirms. Swap-leg refusals mirror the local-jar entry:
/// attach mode (engine owned by another shell instance) and the
/// STAND_DESKTOP_JAR dev override never swap.
fn run_check_update_menu(app: &AppHandle, st: &Arc<ShellState>, exe_dir: &Path) {
    let home = st.cfg.home.clone();
    if st
        .swapping
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        log_line(&home, "update-check: a swap/update is already in progress");
        return;
    }
    let app = app.clone();
    let st = st.clone();
    let exe_dir = exe_dir.to_path_buf();
    std::thread::spawn(move || {
        let result = run_manifest_update_in_shell(&app, &st, &exe_dir);
        st.swapping.store(false, Ordering::SeqCst);
        if let Err(e) = result {
            if !e.contains("cancelled") {
                rfd::MessageDialog::new()
                    .set_title("检查更新")
                    .set_level(rfd::MessageLevel::Warning)
                    .set_description(format!(
                        "{e}\n\n当前引擎未受影响，详见 logs/desktop-shell.log。"
                    ))
                    .show();
            }
        }
    });
}

/// Yes/No confirm dialog; true only on explicit consent.
fn update_confirm(title: &str, desc: String) -> bool {
    matches!(
        rfd::MessageDialog::new()
            .set_title(title)
            .set_level(rfd::MessageLevel::Info)
            .set_buttons(rfd::MessageButtons::YesNo)
            .set_description(desc)
            .show(),
        rfd::MessageDialogResult::Yes | rfd::MessageDialogResult::Ok
    )
}

/// One-button informational dialog.
fn update_note(title: &str, desc: String) {
    rfd::MessageDialog::new()
        .set_title(title)
        .set_level(rfd::MessageLevel::Info)
        .set_description(desc)
        .show();
}

/// Worker: check → confirm → download → verify → swap. `Ok(())` on any
/// handled outcome; `Err` surfaces a warning dialog to the user.
fn run_manifest_update_in_shell(
    app: &AppHandle,
    st: &Arc<ShellState>,
    exe_dir: &Path,
) -> Result<(), String> {
    let env = |k: &str| std::env::var(k).ok();
    let current = engine::probe_health(st.cfg.port).and_then(|h| h.version);
    log_line(
        &st.cfg.home,
        &format!("update-check: current engine version={current:?}"),
    );
    let outcome = update::check(current.as_deref(), &env);
    log_line(
        &st.cfg.home,
        &format!(
            "update-check: channel={} url={} manifest_version={:?} verdict={}",
            outcome.channel,
            outcome.manifest_url,
            outcome.manifest_version,
            outcome.verdict.name()
        ),
    );
    match outcome.verdict {
        update::CheckVerdict::ManifestUnavailable(e) => {
            update_note(
                "检查更新",
                format!("清单暂不可达：{e}\n\n当前引擎 {} 不受影响。", current.as_deref().unwrap_or("?")),
            );
            Ok(())
        }
        update::CheckVerdict::ManifestIncomplete(e) => {
            update_note("检查更新", format!("清单不完整：{e}\n\n当前引擎不受影响。"));
            Ok(())
        }
        update::CheckVerdict::UnknownCurrent => {
            update_note(
                "检查更新",
                "引擎版本未知（/api/health 无版本号），无法判定是否需要更新；不猜。".to_string(),
            );
            Ok(())
        }
        update::CheckVerdict::UpToDate => {
            update_note(
                "检查更新",
                format!(
                    "已是最新：引擎 {}，官网清单 {}（{} 通道）。",
                    current.as_deref().unwrap_or("?"),
                    outcome.manifest_version.as_deref().unwrap_or("?"),
                    outcome.channel
                ),
            );
            Ok(())
        }
        update::CheckVerdict::NoDowngrade { manifest_version } => {
            update_note(
                "检查更新",
                format!(
                    "官网清单版本 {manifest_version} 低于当前引擎 {}，不降级。",
                    current.as_deref().unwrap_or("?")
                ),
            );
            Ok(())
        }
        update::CheckVerdict::UpdateAvailable { version, jar } => {
            let dev_override = std::env::var("STAND_DESKTOP_JAR")
                .map(|v| !v.trim().is_empty())
                .unwrap_or(false);
            if st.attached.load(Ordering::SeqCst) {
                update_note(
                    "检查更新",
                    format!(
                        "发现新版本 {version}（当前 {}），但引擎归另一壳实例（附着模式），不能在这里更换。",
                        current.as_deref().unwrap_or("?")
                    ),
                );
                return Ok(());
            }
            if dev_override {
                update_note(
                    "检查更新",
                    "STAND_DESKTOP_JAR 开发覆盖生效，不在开发目录换包。".to_string(),
                );
                return Ok(());
            }
            let size_line = jar
                .size_bytes
                .map(|b| format!("约 {} MB，", b / (1024 * 1024)))
                .unwrap_or_default();
            let confirmed = update_confirm(
                "检查更新",
                format!(
                    "发现新版本 {version}（当前 {}）。\n\n{size_line}下载后按清单 sha256 校验，校验不过或新包起不来都会自动回滚到当前版本。\n\n现在下载并更换引擎包？",
                    current.as_deref().unwrap_or("?")
                ),
            );
            if !confirmed {
                log_line(&st.cfg.home, "update-check: user declined the update");
                return Err("cancelled by user".to_string());
            }
            let name = update::jar_name_for(&jar.url, &version);
            let tmp_dir = std::env::temp_dir()
                .join(format!("stand-desktop-update-{}", swap::now_label()));
            log_line(
                &st.cfg.home,
                &format!("update-check: downloading {name} from {}", jar.url),
            );
            let (path, digest) = update::download_jar(&jar.url, jar.size_bytes, &tmp_dir, &name)?;
            let expected = jar.sha256.clone().unwrap_or_default();
            if digest != expected {
                let _ = std::fs::remove_dir_all(&tmp_dir);
                log_line(
                    &st.cfg.home,
                    &format!("update-check: sha256 mismatch (manifest {expected}, file {digest})"),
                );
                return Err(format!(
                    "sha256 与清单不符（清单 {expected}，下载件 {digest}）——已拒装"
                ));
            }
            log_line(
                &st.cfg.home,
                &format!(
                    "update-check: downloaded and verified {} sha256={digest}",
                    path.display()
                ),
            );
            let swap_result = run_swap_in_shell(app, st, exe_dir, &path, &digest);
            let _ = std::fs::remove_dir_all(&tmp_dir);
            match swap_result {
                Ok(v) => {
                    update_note("检查更新", format!("已更换引擎包并重启：当前版本 {v}。"));
                    Ok(())
                }
                Err(e) => Err(format!("换包未完成：{e}\n\n有备份时已自动回滚到上一版")),
            }
        }
    }
}

/// Update the shell's engine jar and spawn + wait for readiness.
fn spawn_ready(st: &Arc<ShellState>, jar: &Path) -> Result<(Child, engine::Health), String> {
    {
        let mut g = st.bin.lock().unwrap();
        match g.as_mut() {
            Some(b) => b.jar = jar.to_path_buf(),
            None => return Err("no engine binary resolved".to_string()),
        }
    }
    let bin = st.bin.lock().unwrap().clone().ok_or("no engine binary")?;
    let mut ch = engine::spawn_engine(&bin, &st.cfg)?;
    let pid = ch.id();
    match engine::wait_ready(st.cfg.port, &mut ch, Duration::from_secs(120)) {
        Ok(h) => {
            log_line(&st.cfg.home, &format!("swap: engine spawned pid={pid}"));
            Ok((ch, h))
        }
        Err(e) => {
            let _ = ch.kill();
            Err(e)
        }
    }
}

fn spawn_watcher(app: AppHandle, st: Arc<ShellState>) {
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(Duration::from_millis(500));
            if st.quitting.load(Ordering::SeqCst) {
                return;
            }
            if !st.watch.load(Ordering::SeqCst) {
                continue;
            }
            let dead = {
                let mut g = st.child.lock().unwrap();
                match g.as_mut() {
                    Some(ch) => match ch.try_wait() {
                        Ok(Some(status)) => {
                            log_line(
                                &st.cfg.home,
                                &format!("watcher: engine child exited unexpectedly ({status})"),
                            );
                            *g = None;
                            true
                        }
                        _ => false,
                    },
                    None => true,
                }
            };
            if !dead {
                continue;
            }
            let n = st.restarts.fetch_add(1, Ordering::SeqCst) + 1;
            let delay_ms = if n <= 3 { 1000 } else { 30000 };
            log_line(
                &st.cfg.home,
                &format!("watcher: restart #{n} in {delay_ms}ms"),
            );
            std::thread::sleep(Duration::from_millis(delay_ms));
            if st.quitting.load(Ordering::SeqCst) {
                return;
            }
            let Some(bin) = st.bin.lock().unwrap().clone() else {
                log_line(&st.cfg.home, "watcher: no engine binary resolved; cannot restart");
                continue;
            };
            match engine::spawn_engine(&bin, &st.cfg) {
                Ok(mut ch) => {
                    let pid = ch.id();
                    match engine::wait_ready(st.cfg.port, &mut ch, Duration::from_secs(60)) {
                        Ok(h) => {
                            log_line(
                                &st.cfg.home,
                                &format!(
                                    "watcher: engine restarted pid={pid} version={:?} phase={:?}",
                                    h.version, h.phase
                                ),
                            );
                            *st.child.lock().unwrap() = Some(ch);
                            let url = auth::open_url(st.cfg.port, &st.cfg.home, 5000);
                            log_line(&st.cfg.home, "watcher: reloading window with fresh ticket URL");
                            reload_window(&app, &url);
                            st.restarts.store(0, Ordering::SeqCst);
                        }
                        Err(e) => {
                            log_line(&st.cfg.home, &format!("watcher: restart failed: {e}"));
                            let _ = ch.kill();
                        }
                    }
                }
                Err(e) => log_line(&st.cfg.home, &format!("watcher: spawn failed: {e}")),
            }
        }
    });
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let cfg = ShellConfig::resolve(&args, |k| std::env::var(k).ok());
    let swap_args = config::resolve_swap_args(&args);
    let _ = std::fs::create_dir_all(&cfg.home);
    let _ = std::fs::create_dir_all(cfg.home.join("logs"));
    log_line(
        &cfg.home,
        &format!("shell starting: home={} port={}", cfg.home.display(), cfg.port),
    );

    // ── 同设备单实例（#6021，作者 2026-12-23 22:08 裁定）────────────────────
    // 判键 = 数据根（设备身份落在数据根下 ⇒ 同根 = 同设备）。第二壳进程不得
    // 并排成第二窗：触发接管——通知既有实例激活其窗口（可见反馈），本进程在
    // 任何引擎附着/拉起、任何窗口/托盘建立之前退出。跨设备不受影响：不同
    // --home（多租户分槽）各持各的锁；托盘「新建控制台窗口（多开）」是同进程
    // 多窗，零交集。
    let _shell_lock: Option<single_instance::ShellLock> = match single_instance::try_acquire(&cfg.home) {
        Ok(lock) => {
            log_line(&cfg.home, "single-instance: primary for this data root");
            Some(lock)
        }
        Err(()) => {
            if swap_args.jar.is_some() {
                log_line(
                    &cfg.home,
                    "single-instance: another shell instance owns this data root; --swap-jar refused \
                     (stop the shell first — packaging/swap-engine-jar.ps1 does this automatically)",
                );
            }
            log_line(
                &cfg.home,
                "single-instance: takeover — another shell instance already owns this data root; \
                 focusing its window and exiting",
            );
            match single_instance::signal_focus(&cfg.home, 10) {
                Ok(()) => log_line(&cfg.home, "single-instance: existing instance activated (show sent)"),
                Err(e) => log_line(
                    &cfg.home,
                    &format!("single-instance: existing instance not reachable for focus ({e})"),
                ),
            }
            std::process::exit(0);
        }
    };

    // Focus channel（接管面）：锁一拿到就绑定回环监听并发布端口文件，让被拒的
    // 第二实例永远能找到活着的属主；accept 线程在拿到 Tauri 句柄后才真正激活
    // 窗口（setup 之前的信号记入 pending，setup 建窗后补激活）。
    let handle_slot: Arc<Mutex<Option<AppHandle>>> = Arc::new(Mutex::new(None));
    let pending_show = Arc::new(AtomicBool::new(false));
    match single_instance::bind_focus_listener(&cfg.home) {
        Ok((listener, focus_port)) => {
            let slot = handle_slot.clone();
            let pending = pending_show.clone();
            let home_for_log = cfg.home.clone();
            single_instance::spawn_focus_thread(listener, move || {
                let activated = slot
                    .lock()
                    .unwrap()
                    .as_ref()
                    .map(|h| {
                        show_main(h);
                        true
                    })
                    .unwrap_or(false);
                if activated {
                    log_line(
                        &home_for_log,
                        "single-instance: takeover signal served — existing window activated",
                    );
                } else {
                    pending.store(true, Ordering::SeqCst);
                    log_line(
                        &home_for_log,
                        "single-instance: takeover signal before window setup — focus deferred to setup",
                    );
                }
            });
            log_line(
                &cfg.home,
                &format!("single-instance: focus listener ready on 127.0.0.1:{focus_port}"),
            );
        }
        Err(e) => log_line(
            &cfg.home,
            &format!(
                "single-instance: focus listener unavailable ({e}) — takeover signals will log but not focus"
            ),
        ),
    }


    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|x| x.to_path_buf()))
        .unwrap_or_else(|| Path::new(".").to_path_buf());
    let dev_override = std::env::var("STAND_DESKTOP_JAR")
        .map(|v| !v.trim().is_empty())
        .unwrap_or(false);

    // Scripted swap (`--swap-jar`): verify first — a rejected jar must never
    // disturb a running engine. On success the engine binary below resolves to
    // the freshly installed jar; on rejection we continue with the old one.
    let mut swapped: Option<swap::InstallOutcome> = None;
    if let Some(selected) = &swap_args.jar {
        match startup_swap(&cfg, &exe_dir, dev_override, selected, swap_args.expect_sha256.as_deref()) {
            Ok(out) => swapped = Some(out),
            Err(e) => log_line(&cfg.home, &format!("swap: rejected: {e}")),
        }
    }

    let mut bin = engine::resolve_engine_binary(&exe_dir, &|k| std::env::var(k).ok());
    match &bin {
        Ok(b) => log_line(
            &cfg.home,
            &format!("engine binary: java={} jar={}", b.java.display(), b.jar.display()),
        ),
        Err(e) => log_line(&cfg.home, &format!("engine binary unresolved: {e}")),
    }

    let health = engine::probe_health(cfg.port);
    let own_pid = engine::read_pid_file(&cfg.home);
    let occupant_pid = match &health {
        Some(_) => engine::probe_shutdown_pid(cfg.port),
        None => None,
    };
    let dec = engine::decide(health.as_ref(), occupant_pid, own_pid, config::BRAND_PRODUCT);
    let mut open_url = String::new();
    let mut startup_error: Option<String> = None;
    let mut attached = false;
    let mut watch = false;
    let mut child: Option<Child> = None;

    match dec {
        Decision::Refuse(reason) => {
            log_line(&cfg.home, &format!("decision=Refuse: {reason}"));
            startup_error = Some(reason);
        }
        Decision::Attach { pid } => {
            log_line(
                &cfg.home,
                &format!("decision=Attach: existing engine pid={pid:?} on port {}", cfg.port),
            );
            attached = true;
            let (u, why) = auth::open_url_detailed(cfg.port, &cfg.home, 3000, 15);
            log_line(
                &cfg.home,
                &format!(
                    "console url (attach): {} auth={}",
                    auth::redact_url(&u),
                    match &why {
                        None => "ticket".to_string(),
                        Some(r) => format!("unauthenticated ({r})"),
                    }
                ),
            );
            open_url = u;
        }
        Decision::Launch => {
            log_line(&cfg.home, &format!("decision=Launch on port {}", cfg.port));
            match &bin {
                Err(e) => {
                    startup_error = Some(e.clone());
                }
                Ok(b) => match engine::spawn_engine(b, &cfg) {
                    Err(e) => {
                        startup_error = Some(e);
                    }
                    Ok(mut ch) => {
                        let pid = ch.id();
                        log_line(&cfg.home, &format!("engine spawned pid={pid}; waiting for ready"));
                        match engine::wait_ready(cfg.port, &mut ch, Duration::from_secs(120)) {
                            Ok(h) => {
                                log_line(
                                    &cfg.home,
                                    &format!(
                                        "engine ready pid={pid} version={:?} device={:?}",
                                        h.version, h.device_name
                                    ),
                                );
                                child = Some(ch);
                                watch = true;
                                // AppCDS（#5796 启动批）：就绪后无有效归档 ⇒ 触发一次
                                // --warmup-cds 生成（脱窗后台；下次启动生效；meta 失配
                                // 自动判废，STAND_APPCDS=0 关闭）。
                                if let Some(engine_dir) = b.jar.parent().map(|p| p.to_path_buf()) {
                                    let has_valid = engine::version_from_jar_name(&b.jar)
                                        .is_some_and(|v| {
                                            engine::find_valid_appcds_archive(
                                                &engine_dir, &v, &b.jar, &b.java,
                                            )
                                            .is_some()
                                        });
                                    if !has_valid {
                                        engine::spawn_cds_warmup(b);
                                    }
                                }
                                let (u, why) = auth::open_url_detailed(cfg.port, &cfg.home, 5000, 30);
                                log_line(
                                    &cfg.home,
                                    &format!(
                                        "console url: {} auth={}",
                                        auth::redact_url(&u),
                                        match &why {
                                            None => "ticket".to_string(),
                                            Some(r) => format!("unauthenticated ({r})"),
                                        }
                                    ),
                                );
                                open_url = u;
                            }
                            Err(e) => {
                                log_line(&cfg.home, &format!("engine did not become ready: {e}"));
                                let _ = ch.kill();
                                if swapped.is_some() {
                                    // Auto-rollback: the freshly swapped jar never
                                    // came up, put the previous one back and retry.
                                    match swap::restore_latest_backup(&swap::engine_dir(&exe_dir)) {
                                        Ok(p) => {
                                            log_line(&cfg.home, &format!("swap: rolled back to {}", p.display()));
                                            if let Ok(b) = bin.as_mut() {
                                                b.jar = p;
                                            }
                                            let spawn_res = match bin.as_ref() {
                                                Ok(b) => engine::spawn_engine(b, &cfg),
                                                Err(e) => Err(format!("no engine binary: {e}")),
                                            };
                                            match spawn_res {
                                                Ok(mut ch2) => {
                                                    match engine::wait_ready(cfg.port, &mut ch2, Duration::from_secs(120)) {
                                                        Ok(h) => {
                                                            log_line(&cfg.home, &format!("engine ready (rolled back) pid={} version={:?}", ch2.id(), h.version));
                                                            child = Some(ch2);
                                                            watch = true;
                                                            let (u, why) = auth::open_url_detailed(cfg.port, &cfg.home, 5000, 30);
                                                            log_line(&cfg.home, &format!("console url: {} auth={}", auth::redact_url(&u), if why.is_none() { "ticket".to_string() } else { format!("unauthenticated ({})", why.unwrap()) }));
                                                            open_url = u;
                                                        }
                                                        Err(e2) => {
                                                            let _ = ch2.kill();
                                                            startup_error = Some(format!("rollback engine not ready: {e2}"));
                                                        }
                                                    }
                                                }
                                                Err(e2) => startup_error = Some(format!("rollback spawn failed: {e2}")),
                                            }
                                        }
                                        Err(e2) => startup_error = Some(format!("rollback failed: {e2} (engine error: {e})")),
                                    }
                                } else {
                                    startup_error = Some(e);
                                }
                            }
                        }
                    }
                },
            }
        }
    }

    if startup_error.is_none() {
        log_line(
            &cfg.home,
            &format!("open url prepared: {}", auth::redact_url(&open_url)),
        );
    }

    let state = Arc::new(ShellState {
        cfg: cfg.clone(),
        bin: Mutex::new(bin.ok()),
        child: Mutex::new(child),
        quitting: AtomicBool::new(false),
        attached: AtomicBool::new(attached),
        watch: AtomicBool::new(watch),
        restarts: AtomicUsize::new(0),
        swapping: AtomicBool::new(false),
        open_url: Mutex::new(open_url.clone()),
        startup_error: Mutex::new(startup_error.clone()),
        windows: AtomicUsize::new(0),
    });

    let st_setup = state.clone();
    let exe_dir_setup = exe_dir.clone();
    let handle_slot_setup = handle_slot.clone();
    let pending_show_setup = pending_show.clone();

    tauri::Builder::default()
        .manage(state.clone())
        .setup(move |app| {
            let st = st_setup.clone();
            let handle = app.handle().clone();

            let (win, title) = if let Some(err) = st.startup_error.lock().unwrap().clone() {
                let short: String = err.chars().take(110).collect();
                (
                    WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                        .title(format!("Stand Desktop — {short}"))
                        .inner_size(1280.0, 820.0)
                        .min_inner_size(900.0, 600.0)
                        .build()?,
                    format!("Stand Desktop — {short}"),
                )
            } else {
                let u = st.open_url.lock().unwrap().clone();
                let parsed = u
                    .parse::<tauri::Url>()
                    .unwrap_or_else(|_| "http://127.0.0.1:9/".parse().unwrap());
                (
                    WebviewWindowBuilder::new(app, "main", WebviewUrl::External(parsed))
                        .title("Stand Desktop")
                        .inner_size(1280.0, 820.0)
                        .min_inner_size(900.0, 600.0)
                        .build()?,
                    "Stand Desktop".to_string(),
                )
            };
            log_line(&st.cfg.home, &format!("window built: {title}"));

            // 单实例接管面（#6021）：发布 AppHandle 给 focus 线程；setup 之前
            // 到达的接管信号在此补激活（窗口建好即可见）。
            *handle_slot_setup.lock().unwrap() = Some(handle.clone());
            if pending_show_setup.load(Ordering::SeqCst) {
                pending_show_setup.store(false, Ordering::SeqCst);
                show_main(&handle);
                log_line(&st.cfg.home, "single-instance: deferred takeover focus applied");
            }

            let w_close = win.clone();
            let st_close = st.clone();
            win.on_window_event(move |event| {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = w_close.hide();
                    log_line(&st_close.cfg.home, "window close requested -> hidden (tray resident)");
                }
            });
            let _ = handle;

            let show_item = MenuItem::with_id(app, "show", "Show Stand", true, None::<&str>)?;
            let hide_item = MenuItem::with_id(app, "hide", "Hide window", true, None::<&str>)?;
            let data_item = MenuItem::with_id(app, "open-data", "Open data folder", true, None::<&str>)?;
            let logs_item = MenuItem::with_id(app, "open-logs", "Open logs folder", true, None::<&str>)?;
            // 更换引擎包（本地 jar）: only when the shell owns the engine in the
            // installed layout (attach mode and dev jar override disable it).
            let swap_ok = !st.attached.load(Ordering::SeqCst)
                && st.bin.lock().unwrap().is_some()
                && swap::installed_layout(&exe_dir_setup, dev_override);
            // 检查更新（官网清单）: read-only check is always available; the
            // swap leg inside re-checks attach/dev-override before touching
            // anything.
            let check_update_item =
                MenuItem::with_id(app, "check-update", "检查更新（官网清单）…", true, None::<&str>)?;
            let swap_item = MenuItem::with_id(
                app,
                "swap-jar",
                "更换引擎包（本地 jar）…",
                swap_ok,
                None::<&str>,
            )?;
            // 多开（2026-12-23）：副控制台窗口（同引擎附着 + 全新一次性 ticket）。
            let new_window_item =
                MenuItem::with_id(app, "new-window", "新建控制台窗口（多开）", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit Stand", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[&show_item, &hide_item, &data_item, &logs_item, &check_update_item, &swap_item, &new_window_item, &sep, &quit_item],
            )?;

            let mut tray = TrayIconBuilder::with_id("main-tray")
                .menu(&menu)
                .tooltip("Stand Desktop")
                .on_menu_event(move |app, event| {
                    let st = app.state::<Arc<ShellState>>().inner().clone();
                    match event.id().as_ref() {
                        "show" => show_main(app),
                        "hide" => {
                            if let Some(w) = app.get_webview_window("main") {
                                let _ = w.hide();
                            }
                        }
                        "open-data" => open_path(&st.cfg.home),
                        "open-logs" => open_path(&st.cfg.home.join("logs")),
                        "check-update" => run_check_update_menu(app, &st, &exe_dir_setup),
                        "swap-jar" => run_swap_menu(app, &st, &exe_dir_setup),
                        "new-window" => open_console_window(app, &st),
                        "quit" => do_quit(app, &st),
                        _ => {}
                    }
                })
                .on_tray_icon_event(move |tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon().cloned() {
                tray = tray.icon(icon);
            }
            let _tray = tray.build(app)?;
            log_line(&st.cfg.home, "tray icon built");

            // 版本一处显示：壳版本 + 引擎版本（托盘 tooltip）。
            let v = engine::probe_health(st.cfg.port).and_then(|h| h.version);
            set_tray_tooltip(&handle, v.as_deref());

            spawn_watcher(app.handle().clone(), st);
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Stand Desktop");
}
