//! A single budget for the lifetime of this Desktop process, including blocked CLI calls.
use crate::{
    config::{append_host_log, DesktopPaths},
    host_server::HostSharedState,
};
use std::{
    io::{self, Read},
    process::{Child, Output},
    sync::{Arc, Mutex, OnceLock, Weak},
    time::{Duration, Instant},
};

static START: OnceLock<Instant> = OnceLock::new();
static CHILDREN: Mutex<Vec<Weak<Mutex<Child>>>> = Mutex::new(Vec::new());

pub fn started() -> Option<Instant> {
    START.get().copied()
}

pub fn marker(paths: &DesktopPaths) -> std::path::PathBuf {
    static NAME: OnceLock<String> = OnceLock::new();
    paths
        .desktop_home
        .join(NAME.get_or_init(|| format!(".exit-{}", uuid::Uuid::new_v4())))
}

/// Remove stale `.exit-*` markers left behind in `<desktop_home>` by prior Desktop processes.
pub fn cleanup_stale_exit_markers(paths: &DesktopPaths) {
    let current = marker(paths);
    let own_name = current.file_name().and_then(|n| n.to_str());
    let Ok(entries) = std::fs::read_dir(&paths.desktop_home) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name.starts_with(".exit-") && Some(name) != own_name {
            let _ = crate::file_io::remove_file_with_retry(&path);
        }
    }
}

pub fn begin() -> Instant {
    *START.get_or_init(|| {
        let start = Instant::now();
        // Independent of both the UI run loop and blocking tasks in Tokio's pool.
        std::thread::spawn(move || {
            std::thread::sleep(crate::DESKTOP_QUIT_GRACE.saturating_sub(start.elapsed()));
            std::process::exit(1);
        });
        start
    })
}

const LOCAL_ADMIN_STOP_TIMEOUT: Duration = Duration::from_secs(8);
const PIPE_DRAIN_AFTER_EXIT: Duration = Duration::from_secs(2);

// Retain the OS handle, never a PID from a previous observation. Drain both pipes
// concurrently without holding the child lock so a wedged CLI can still be killed.
pub fn run(
    cmd: &mut std::process::Command,
    input: &serde_json::Value,
    stopping: bool,
    runtime_timeout: Duration,
) -> io::Result<Output> {
    let timeout = if stopping {
        started()
            .map(|start| crate::DESKTOP_QUIT_GRACE.saturating_sub(start.elapsed()).max(Duration::from_secs(1)))
            .unwrap_or(LOCAL_ADMIN_STOP_TIMEOUT)
            .min(LOCAL_ADMIN_STOP_TIMEOUT)
    } else {
        runtime_timeout
    };
    run_with_timeout(cmd, input, stopping, timeout)
}

pub(crate) fn run_with_timeout(
    cmd: &mut std::process::Command,
    input: &serde_json::Value,
    stopping: bool,
    timeout: Duration,
) -> io::Result<Output> {
    let mut live = CHILDREN.lock().unwrap();
    if started().is_some() && !stopping {
        return Err(io::Error::new(
            io::ErrorKind::Interrupted,
            "Desktop is quitting",
        ));
    }
    let mut child = cmd.spawn()?;
    let stdin = child.stdin.take().unwrap();
    let mut stdout = child.stdout.take().unwrap();
    let mut stderr = child.stderr.take().unwrap();
    let child = Arc::new(Mutex::new(child));
    live.retain(|item| item.strong_count() != 0);
    live.push(Arc::downgrade(&child));
    drop(live);
    if let Err(error) = serde_json::to_writer(stdin, input) {
        let mut handle = child.lock().unwrap();
        let _ = handle.kill();
        let _ = handle.wait();
        return Err(error.into());
    }
    let (stdout_tx, stdout_rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = stdout_tx.send(stdout.read_to_end(&mut bytes).map(|_| bytes));
    });
    let (stderr_tx, stderr_rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = stderr_tx.send(stderr.read_to_end(&mut bytes).map(|_| bytes));
    });
    let deadline = Instant::now() + timeout;
    let status = loop {
        if let Some(status) = child.lock().unwrap().try_wait()? {
            break status;
        }
        if Instant::now() >= deadline {
            let mut handle = child.lock().unwrap();
            let _ = handle.kill();
            let _ = handle.wait();
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                format!("Subprocess timed out after {}ms", timeout.as_millis()),
            ));
        }
        std::thread::sleep(Duration::from_millis(10));
    };
    let stdout = match stdout_rx.recv_timeout(PIPE_DRAIN_AFTER_EXIT) {
        Ok(res) => res?,
        Err(_) => Vec::new(),
    };
    let stderr = match stderr_rx.recv_timeout(PIPE_DRAIN_AFTER_EXIT) {
        Ok(res) => res?,
        Err(_) => Vec::new(),
    };
    Ok(Output {
        status,
        stdout,
        stderr,
    })
}

fn stage(paths: &DesktopPaths, name: &str, start: Instant) {
    append_host_log(
        Some(paths),
        "INFO",
        &format!("quit {name} elapsed_ms={}", start.elapsed().as_millis()),
    );
}

// AppKit termination and WM_ENDSESSION can skip ExitRequested. Let the
// already dispatched stop commands continue without holding the OS shutdown.
pub fn system_exit(state: Arc<HostSharedState>) {
    begin();
    let (tx, rx) = std::sync::mpsc::channel();
    tauri::async_runtime::spawn(async move {
        finish(&state, async {}).await;
        let _ = tx.send(());
    });
    let _ = rx.recv_timeout(Duration::from_millis(250));
}

pub async fn finish(state: &HostSharedState, history: impl std::future::Future<Output = ()>) {
    let start = begin();
    let paths = &state.paths;
    let _ = state.shutdown_tx.lock().unwrap().take();
    if std::fs::write(marker(paths), []).is_err() {
        append_host_log(
            Some(paths),
            "ERROR",
            "quit could not signal local-admin cancellation",
        );
    }
    state.set_notification_session(None);
    state.close_and_clear_image_viewer();
    state.sidebar_browser.teardown_live_all();
    if let Some(tx) = state.solo_start_cancel.lock().unwrap().as_ref() {
        let _ = tx.send(true);
    }
    stage(paths, "requested", start);
    let stop = {
        let paths = paths.clone();
        let dev = state.dev_repo_root.clone();
        let terminals = state.sidebar_terminal.clone();
        tokio::task::spawn_blocking(move || {
            terminals.teardown_all_sync();
            crate::local_node::stop_all_managed_local_nodes(&paths, dev.as_deref());
        })
    };
    let remaining = || Duration::from_secs(7).saturating_sub(start.elapsed());
    tokio::join!(
        async {
            let result = tokio::time::timeout(remaining(), history).await;
            stage(
                paths,
                if result.is_ok() {
                    "history"
                } else {
                    "history timeout"
                },
                start,
            );
        },
        async {
            // An accepted refresh can spend eight seconds in the IM request.
            let auth_budget = Duration::from_millis(8750).saturating_sub(start.elapsed());
            let ok = state.finish_auth_for_exit(auth_budget).await;
            stage(paths, if ok { "auth" } else { "auth timeout" }, start);
        },
        async {
            if !matches!(tokio::time::timeout(remaining(), stop).await, Ok(Ok(()))) {
                stage(paths, "node stop incomplete", start);
            }
            loop {
                let force = start.elapsed() >= Duration::from_secs(8);
                {
                    let mut live = CHILDREN.lock().unwrap();
                    live.retain(|item| item.strong_count() != 0);
                    if live.is_empty() {
                        break;
                    }
                    if force {
                        for child in live.iter().filter_map(Weak::upgrade) {
                            let _ = child.lock().unwrap().kill();
                        }
                        stage(paths, "forced local-admin", start);
                        break;
                    }
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            stage(paths, "nodes", start);
        }
    );
    crate::local_im::stop_active_solo_im(state).await;
    stage(paths, "solo", start);
    let network = tokio::time::timeout(
        Duration::from_millis(9600).saturating_sub(start.elapsed()),
        crate::local_im::disable_tailscale_serve_for_solo(state),
    )
    .await;
    stage(
        paths,
        match network {
            Ok(Ok(())) => "tailscale",
            Ok(Err(ref err)) => {
                append_host_log(
                    Some(paths),
                    "WARN",
                    &format!("quit disable_tailscale_serve_for_solo failed: {err}"),
                );
                "tailscale error"
            }
            Err(_) => "tailscale timeout",
        },
        start,
    );
    let _ = std::fs::remove_file(paths.host_state_path());
    state.network_proxy.shutdown_and_cleanup();
    if CHILDREN
        .lock()
        .unwrap()
        .iter()
        .all(|item| item.strong_count() == 0)
    {
        let _ = std::fs::remove_file(marker(paths));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::DesktopCliOptions;
    use std::process::{Command, Stdio};

    #[test]
    fn run_with_timeout_kills_hung_subprocess_and_returns_timed_out() {
        let mut cmd = if cfg!(windows) {
            let mut c = Command::new("cmd");
            c.args(["/C", "ping -n 6 127.0.0.1 >nul"]);
            c
        } else {
            let mut c = Command::new("/bin/sleep");
            c.arg("5");
            c
        };
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let started = Instant::now();
        let err = run_with_timeout(&mut cmd, &serde_json::json!({}), true, Duration::from_millis(150))
            .expect_err("hung child must time out");
        assert_eq!(err.kind(), io::ErrorKind::TimedOut);
        assert!(started.elapsed() < Duration::from_secs(3));
    }

    #[test]
    fn run_with_timeout_captures_fast_subprocess_stdout() {
        let mut cmd = if cfg!(windows) {
            let mut c = Command::new("cmd");
            c.args(["/C", "echo ok-from-child"]);
            c
        } else {
            let mut c = Command::new("/bin/echo");
            c.arg("ok-from-child");
            c
        };
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let out = run_with_timeout(&mut cmd, &serde_json::json!({}), true, Duration::from_secs(5))
            .expect("fast child should succeed");
        assert!(out.status.success());
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "ok-from-child");
    }

    #[test]
    fn cleanup_stale_exit_markers_deletes_old_markers_only() {
        let dir = tempfile::tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(dir.path().to_path_buf()),
            ..Default::default()
        })
        .unwrap();
        std::fs::create_dir_all(&paths.desktop_home).unwrap();
        let stale_a = paths.desktop_home.join(".exit-00000000-0000-0000-0000-000000000001");
        let stale_b = paths.desktop_home.join(".exit-old");
        let own = marker(&paths);
        let regular = paths.desktop_home.join("host-config.json");
        for p in [&stale_a, &stale_b, &own, &regular] {
            std::fs::write(p, b"").unwrap();
        }
        cleanup_stale_exit_markers(&paths);
        assert!(!stale_a.exists());
        assert!(!stale_b.exists());
        assert!(own.is_file());
        assert!(regular.is_file());
    }
}
