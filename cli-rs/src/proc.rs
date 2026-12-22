use std::time::{Duration, Instant};

#[cfg(windows)]
mod imp {
    use super::*;
    use std::collections::{HashMap, VecDeque};
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_ACCESS_DENIED, INVALID_HANDLE_VALUE, STILL_ACTIVE,
        WAIT_OBJECT_0,
    };
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, TerminateProcess, WaitForSingleObject,
        PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
    };

    pub fn is_pid_running(pid: u32) -> bool {
        if pid == 0 {
            return false;
        }
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                if GetLastError() == ERROR_ACCESS_DENIED {
                    return pid_in_snapshot(pid);
                }
                return false;
            }
            let mut code: u32 = 0;
            let ok = GetExitCodeProcess(handle, &mut code);
            CloseHandle(handle);
            ok != 0 && code == STILL_ACTIVE as u32
        }
    }

    fn snapshot_processes() -> Vec<(u32, u32)> {
        let mut out = Vec::new();
        unsafe {
            let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snap == INVALID_HANDLE_VALUE || snap.is_null() {
                return out;
            }
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            if Process32FirstW(snap, &mut entry) != 0 {
                loop {
                    out.push((entry.th32ProcessID, entry.th32ParentProcessID));
                    if Process32NextW(snap, &mut entry) == 0 {
                        break;
                    }
                }
            }
            CloseHandle(snap);
        }
        out
    }

    fn pid_in_snapshot(pid: u32) -> bool {
        snapshot_processes().into_iter().any(|(p, _)| p == pid)
    }

    fn collect_descendants(root: u32) -> Vec<u32> {
        let procs = snapshot_processes();
        let mut children_map: HashMap<u32, Vec<u32>> = HashMap::new();
        for (pid, ppid) in procs {
            if pid != ppid {
                children_map.entry(ppid).or_default().push(pid);
            }
        }
        let mut order = Vec::new();
        let mut queue = VecDeque::new();
        queue.push_back(root);
        while let Some(curr) = queue.pop_front() {
            order.push(curr);
            if let Some(kids) = children_map.get(&curr) {
                for &k in kids {
                    if !order.contains(&k) {
                        queue.push_back(k);
                    }
                }
            }
        }
        // Terminate children bottom-up before root
        order.reverse();
        order
    }

    fn terminate_single(pid: u32, wait_ms: u32) -> Result<(), String> {
        unsafe {
            let handle = OpenProcess(PROCESS_TERMINATE | PROCESS_SYNCHRONIZE, 0, pid);
            if handle.is_null() {
                if !is_pid_running(pid) {
                    return Ok(());
                }
                let err = GetLastError();
                if err == ERROR_ACCESS_DENIED {
                    return Err(format!(
                        "OpenProcess({pid}) failed: access denied (win32 error {err}) — the process is \
running elevated or protected; stop it from an elevated terminal, or verify the pid is gone before cleanup"
                    ));
                }
                return Err(format!("OpenProcess({pid}) failed (win32 error {err})"));
            }
            let term_ok = TerminateProcess(handle, 1);
            if term_ok == 0 && is_pid_running(pid) {
                let err = GetLastError();
                CloseHandle(handle);
                return Err(format!("TerminateProcess({pid}) failed (win32 error {err})"));
            }
            let w = WaitForSingleObject(handle, wait_ms);
            CloseHandle(handle);
            if w != WAIT_OBJECT_0 && is_pid_running(pid) {
                return Err(format!("process {pid} did not exit within {wait_ms}ms"));
            }
            Ok(())
        }
    }

    pub fn stop_pid(pid: u32, tree: bool, timeout: Duration) -> Result<(), String> {
        let wait_ms = timeout.as_millis().min(u32::MAX as u128) as u32;
        let targets = if tree {
            collect_descendants(pid)
        } else {
            vec![pid]
        };
        let mut last_err = None;
        for target in targets {
            if is_pid_running(target) {
                if let Err(e) = terminate_single(target, wait_ms) {
                    last_err = Some(e);
                }
            }
        }
        if is_pid_running(pid) {
            return Err(last_err.unwrap_or_else(|| format!("process {pid} is still running")));
        }
        Ok(())
    }
}

#[cfg(unix)]
mod imp {
    use super::*;

    pub fn is_pid_running(pid: u32) -> bool {
        if pid == 0 {
            return false;
        }
        let rc = unsafe { libc::kill(pid as libc::pid_t, 0) };
        if rc == 0 {
            return true;
        }
        let err = std::io::Error::last_os_error().raw_os_error();
        err == Some(libc::EPERM)
    }

    pub fn stop_pid(pid: u32, _tree: bool, timeout: Duration) -> Result<(), String> {
        if !is_pid_running(pid) {
            return Ok(());
        }
        let rc = unsafe { libc::kill(pid as libc::pid_t, libc::SIGTERM) };
        if rc != 0 && is_pid_running(pid) {
            return Err(format!(
                "SIGTERM failed for pid {pid}: {}",
                std::io::Error::last_os_error()
            ));
        }

        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            if !is_pid_running(pid) {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(20));
        }

        unsafe {
            libc::kill(pid as libc::pid_t, libc::SIGKILL);
        }
        let kill_deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < kill_deadline {
            if !is_pid_running(pid) {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        if is_pid_running(pid) {
            Err(format!("process {pid} survived SIGKILL"))
        } else {
            Ok(())
        }
    }
}

pub fn is_pid_running(pid: u32) -> bool {
    imp::is_pid_running(pid)
}

pub fn stop_pid(pid: u32, tree: bool, timeout: Duration) -> Result<(), String> {
    imp::stop_pid(pid, tree, timeout)
}

#[allow(dead_code)]
pub fn wait_until_exited(pid: u32, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if !is_pid_running(pid) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    !is_pid_running(pid)
}

/// Console black-frame legibility (#5796 startup batch): pin the attached
/// console to UTF-8 before any engine-facing output. Both launchers run the
/// JVM with `-Dstdout.encoding=UTF-8`, so the console banner/log lines are
/// UTF-8 bytes; a zh-CN default console (CP 936, confirmed ACP=936 on this
/// machine) renders them as mojibake. Best-effort: with no console attached
/// (pipes / DETACHED spawn / mintty) the calls fail and are ignored; no
/// restore by default — residency rule, parity with `stand.cmd`'s
/// `chcp 65001` (the interactive console mode benefits from it persisting).
#[cfg(windows)]
pub fn ensure_console_utf8() {
    unsafe {
        let _ = windows_sys::Win32::System::Console::SetConsoleOutputCP(65001);
        let _ = windows_sys::Win32::System::Console::SetConsoleCP(65001);
    }
}

#[cfg(not(windows))]
pub fn ensure_console_utf8() {}
