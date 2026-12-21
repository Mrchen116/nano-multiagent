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

// Retain the OS handle, never a PID from a previous observation. Drain both pipes
// concurrently without holding the child lock so a wedged CLI can still be killed.
pub fn run(
    cmd: &mut std::process::Command,
    input: &serde_json::Value,
    stopping: bool,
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
    let errors = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        stderr.read_to_end(&mut bytes).map(|_| bytes)
    });
    let mut bytes = Vec::new();
    stdout.read_to_end(&mut bytes)?;
    let stderr = errors.join().unwrap()?;
    loop {
        if let Some(status) = child.lock().unwrap().try_wait()? {
            return Ok(Output {
                status,
                stdout: bytes,
                stderr,
            });
        }
        std::thread::sleep(Duration::from_millis(10));
    }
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
        if network.is_ok() {
            "tailscale"
        } else {
            "tailscale timeout"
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
