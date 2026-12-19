#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod auth;
mod config;
mod engine;
mod http;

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
    pub bin: Option<EngineBinary>,
    pub child: Mutex<Option<Child>>,
    pub quitting: AtomicBool,
    pub attached: AtomicBool,
    pub watch: AtomicBool,
    pub restarts: AtomicUsize,
    pub open_url: Mutex<String>,
    pub startup_error: Mutex<Option<String>>,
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
            let Some(bin) = st.bin.clone() else {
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
    let _ = std::fs::create_dir_all(&cfg.home);
    let _ = std::fs::create_dir_all(cfg.home.join("logs"));
    log_line(
        &cfg.home,
        &format!("shell starting: home={} port={}", cfg.home.display(), cfg.port),
    );

    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|x| x.to_path_buf()))
        .unwrap_or_else(|| Path::new(".").to_path_buf());
    let bin = engine::resolve_engine_binary(&exe_dir, &|k| std::env::var(k).ok());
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
                                startup_error = Some(e);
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
        bin: bin.ok(),
        child: Mutex::new(child),
        quitting: AtomicBool::new(false),
        attached: AtomicBool::new(attached),
        watch: AtomicBool::new(watch),
        restarts: AtomicUsize::new(0),
        open_url: Mutex::new(open_url.clone()),
        startup_error: Mutex::new(startup_error.clone()),
    });

    let st_setup = state.clone();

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
            let sep = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit Stand", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[&show_item, &hide_item, &data_item, &logs_item, &sep, &quit_item],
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

            spawn_watcher(app.handle().clone(), st);
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Stand Desktop");
}
