//! Shell configuration: data root and port.
//!
//! Data root precedence mirrors the engine's single resolution point
//! (`Main.scala:191` / `cli-rs/src/paths.rs:36-60`):
//!   CLI `--home` > `STAND_HOME` > `NEBFLOW_HOME` > `%USERPROFILE%\.stand`
//! Port precedence: CLI `--port` > `NEBFLOW_GATEWAY_PORT` > default 6138.

use std::path::{Path, PathBuf};

pub const BRAND_PRODUCT: &str = "stand";
pub const DEFAULT_PORT: u16 = 6138;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShellConfig {
    pub home: PathBuf,
    pub home_overridden: bool,
    pub port: u16,
    pub port_overridden: bool,
}

pub fn user_home(env: &impl Fn(&str) -> Option<String>) -> Option<PathBuf> {
    env("USERPROFILE")
        .filter(|s| !s.trim().is_empty())
        .or_else(|| env("HOME").filter(|s| !s.trim().is_empty()))
        .map(PathBuf::from)
}

fn expand_tilde(raw: &str, home: &Path) -> PathBuf {
    let trimmed = raw.trim();
    if trimmed == "~" {
        return home.to_path_buf();
    }
    if let Some(rest) = trimmed.strip_prefix("~/").or_else(|| trimmed.strip_prefix("~\\")) {
        return home.join(rest);
    }
    PathBuf::from(trimmed)
}

impl ShellConfig {
    /// Resolve from CLI args + environment. Unknown args are ignored (the
    /// webview runtime may append its own).
    pub fn resolve(args: &[String], env: impl Fn(&str) -> Option<String>) -> Self {
        let home_dir = user_home(&env).unwrap_or_else(|| PathBuf::from("."));
        let mut cli_home: Option<String> = None;
        let mut cli_port: Option<u16> = None;
        let mut i = 0;
        while i < args.len() {
            let a = &args[i];
            if a == "--home" && i + 1 < args.len() {
                cli_home = Some(args[i + 1].clone());
                i += 2;
                continue;
            }
            if let Some(v) = a.strip_prefix("--home=") {
                cli_home = Some(v.to_string());
                i += 1;
                continue;
            }
            if a == "--port" && i + 1 < args.len() {
                cli_port = args[i + 1].parse::<u16>().ok();
                i += 2;
                continue;
            }
            if let Some(v) = a.strip_prefix("--port=") {
                cli_port = v.parse::<u16>().ok();
                i += 1;
                continue;
            }
            i += 1;
        }

        let (home, home_overridden) = if let Some(h) = cli_home.filter(|s| !s.trim().is_empty()) {
            (expand_tilde(&h, &home_dir), true)
        } else if let Some(h) = env("STAND_HOME").filter(|s| !s.trim().is_empty()) {
            (expand_tilde(&h, &home_dir), true)
        } else if let Some(h) = env("NEBFLOW_HOME").filter(|s| !s.trim().is_empty()) {
            (expand_tilde(&h, &home_dir), true)
        } else {
            (home_dir.join(".stand"), false)
        };

        let env_port = env("NEBFLOW_GATEWAY_PORT").and_then(|p| p.trim().parse::<u16>().ok());
        let (port, port_overridden) = match (cli_port, env_port) {
            (Some(p), _) => (p, true),
            (None, Some(p)) => (p, true),
            (None, None) => (DEFAULT_PORT, false),
        };

        ShellConfig {
            home,
            home_overridden,
            port,
            port_overridden,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn env_of(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let map: HashMap<String, String> = pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        move |k: &str| map.get(k).cloned()
    }

    fn args(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn default_root_is_user_home_dot_stand() {
        let cfg = ShellConfig::resolve(&args(&[]), env_of(&[("USERPROFILE", "C:/Users/x")]));
        assert_eq!(cfg.home, PathBuf::from("C:/Users/x").join(".stand"));
        assert!(!cfg.home_overridden);
        assert_eq!(cfg.port, DEFAULT_PORT);
        assert!(!cfg.port_overridden);
    }

    #[test]
    fn precedence_cli_over_env_over_default() {
        let e = env_of(&[
            ("USERPROFILE", "C:/Users/x"),
            ("STAND_HOME", "D:/stand-home"),
            ("NEBFLOW_HOME", "D:/neblow-home"),
            ("NEBFLOW_GATEWAY_PORT", "6190"),
        ]);
        let cfg = ShellConfig::resolve(&args(&[]), &e);
        assert_eq!(cfg.home, PathBuf::from("D:/stand-home"));
        assert_eq!(cfg.port, 6190);
        assert!(cfg.home_overridden && cfg.port_overridden);

        let cfg2 = ShellConfig::resolve(
            &args(&["--home", "E:/iso", "--port", "6181", "--extra"]),
            &e,
        );
        assert_eq!(cfg2.home, PathBuf::from("E:/iso"));
        assert_eq!(cfg2.port, 6181);
    }

    #[test]
    fn legacy_nebflow_home_is_fallback_and_tilde_expands() {
        let e = env_of(&[("USERPROFILE", "C:/Users/x"), ("NEBFLOW_HOME", "~/legacy")]);
        let cfg = ShellConfig::resolve(&args(&[]), &e);
        assert_eq!(cfg.home, PathBuf::from("C:/Users/x").join("legacy"));
        assert!(cfg.home_overridden);

        // STAND_HOME wins over NEBFLOW_HOME.
        let e2 = env_of(&[
            ("USERPROFILE", "C:/Users/x"),
            ("STAND_HOME", "D:/stand-home"),
            ("NEBFLOW_HOME", "D:/neblow-home"),
        ]);
        let c2 = ShellConfig::resolve(&args(&[]), &e2);
        assert_eq!(c2.home, PathBuf::from("D:/stand-home"));
    }

    #[test]
    fn equals_form_args_are_accepted() {
        let e = env_of(&[("USERPROFILE", "C:/Users/x")]);
        let cfg = ShellConfig::resolve(&args(&["--home=F:/h", "--port=6199"]), &e);
        assert_eq!(cfg.home, PathBuf::from("F:/h"));
        assert_eq!(cfg.port, 6199);
    }
}
