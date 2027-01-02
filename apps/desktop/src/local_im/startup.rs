use super::bootstrap::rebootstrap_active_solo_session;
use super::configuration::sync_solo_connection_config_origin;
#[cfg(windows)]
use super::process::query_windows_process_identity;
use super::process::stop_managed_solo_im_blocking;
use super::readiness::{wait_for_health, HealthOutcome, read_log_tail};
use super::readiness::solo_im_health_timeout;
use super::{is_cancelled, now_secs};
use super::{
    stop_active_solo_im, ManagedSoloImProcess, PersistedSoloImPid, SoloStartFailure,
    SoloStartupPhase,
};
use crate::config::{random_hex_token, write_private_json, DEFAULT_SOLO_IM_PORT};
use crate::host_server::HostSharedState;
use std::net::Ipv4Addr;
use crate::local_node::{
    classify_seed_error, configure_hidden_command, ActiveBundlePaths, SeedErrorKind,
};
#[cfg(windows)]
use crate::win_job::attach_kill_on_close_job;
use serde_json::Value;
use std::fs;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::watch;

fn pick_solo_im_port(
    preferred: u16,
    skip_ports: &[u16],
    bind_all_interfaces: bool,
) -> Result<u16, String> {
    let bind_host = if bind_all_interfaces {
        Ipv4Addr::UNSPECIFIED
    } else {
        Ipv4Addr::LOCALHOST
    };
    let first = if preferred >= 1024 {
        preferred
    } else {
        DEFAULT_SOLO_IM_PORT
    };
    let mut candidates = vec![first];
    for p in 18011..=18099 {
        if p != first {
            candidates.push(p);
        }
    }
    candidates.push(0);

    for candidate in candidates {
        if candidate != 0 && skip_ports.contains(&candidate) {
            continue;
        }
        // TcpListener enables SO_REUSEADDR on Unix. On macOS that can admit a
        // loopback bind over an existing wildcard listener (and vice versa).
        let socket = tokio::net::TcpSocket::new_v4().map_err(|e| e.to_string())?;
        if socket.bind((bind_host, candidate).into()).is_ok() {
            let port = socket.local_addr().map_err(|e| e.to_string())?.port();
            if skip_ports.contains(&port) {
                continue;
            }
            // Winsock permits same-user wildcard and specific binds on the
            // same port even without SO_REUSEADDR. Check each address directly.
            #[cfg(windows)]
            {
                drop(socket);
                let other = if bind_all_interfaces { Ipv4Addr::LOCALHOST } else { Ipv4Addr::UNSPECIFIED };
                let probe = tokio::net::TcpSocket::new_v4().map_err(|e| e.to_string())?;
                if probe.bind((other, port).into()).is_err() {
                    continue;
                }
            }
            return Ok(port);
        }
    }
    Err(format!(
        "无法在本机地址 {} 分配可用端口，请检查系统防火墙或本地端口限制。",
        bind_host
    ))
}

fn format_solo_fs_error(action: &str, path: &Path, err: &std::io::Error) -> String {
    let raw = format!("{action} ({}): {err}", path.display());
    match classify_seed_error(&raw) {
        SeedErrorKind::PermissionOrLocked => format!(
            "无法写入本机工作区数据目录（{}）：权限不足或目录只读（{}）。",
            path.display(),
            err
        ),
        SeedErrorKind::DiskFull => format!(
            "无法写入本机工作区数据目录（{}）：磁盘可用空间不足（{}）。",
            path.display(),
            err
        ),
        _ => format!("无法初始化本机工作区目录（{}）：{}", path.display(), err),
    }
}

/// Spawn (or gracefully restart) the managed `apps/im-server` Solo IM child process with the
/// configured `--host` (`127.0.0.1` vs `0.0.0.0` + `IM_SOLO_ALLOW_LAN=1`), wait for `/health`,
/// sync `connections/solo-local/config.yaml`, and re-bootstrap the `"solo://local"` session.
pub async fn start_and_rebootstrap_solo_im_process(
    state: &Arc<HostSharedState>,
    bundle: &ActiveBundlePaths,
    cancel_rx: Option<watch::Receiver<bool>>,
) -> Result<(Value, u16), SoloStartFailure> {
    start_and_rebootstrap_solo_im_process_with_timeout(
        state,
        bundle,
        cancel_rx,
        solo_im_health_timeout(),
    )
    .await
}

pub(super) async fn start_and_rebootstrap_solo_im_process_with_timeout(
    state: &Arc<HostSharedState>,
    bundle: &ActiveBundlePaths,
    mut cancel_rx: Option<watch::Receiver<bool>>,
    health_timeout: Duration,
) -> Result<(Value, u16), SoloStartFailure> {
    if is_cancelled(cancel_rx.as_ref()) {
        return Err(SoloStartFailure::Cancelled);
    }
    let im_entry = bundle.version_root.join("apps/im-server/lib/main.js");
    if !im_entry.is_file() {
        return Err(SoloStartFailure::Error(format!(
            "当前运行包缺少本机工作区服务组件（{}），请重新安装官方完整安装包或连接团队服务器。",
            im_entry.display()
        )));
    }

    // Ensure Solo IM data directories and log file are writable before spawning child process.
    if !is_cancelled(cancel_rx.as_ref()) {
        state.set_solo_startup_phase(SoloStartupPhase::PreparingRuntime);
    }
    let solo_dir = state.paths.solo_im_data_dir();
    let uploads_dir = state.paths.solo_im_uploads_dir();
    fs::create_dir_all(&solo_dir)
        .map_err(|e| SoloStartFailure::Error(format_solo_fs_error("创建目录", &solo_dir, &e)))?;
    fs::create_dir_all(&uploads_dir)
        .map_err(|e| SoloStartFailure::Error(format_solo_fs_error("创建上传目录", &uploads_dir, &e)))?;
    let log_path = state.paths.solo_im_log_path();
    let probe_file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .map_err(|e| SoloStartFailure::Error(format_solo_fs_error("打开日志文件", &log_path, &e)))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&log_path, fs::Permissions::from_mode(0o600));
    }
    drop(probe_file);

    // Stop any previous active Solo IM or stale `.solo-im.pid` before probing ports.
    stop_active_solo_im(state).await;
    crate::config::rotate_log_if_needed(&log_path, crate::config::MAX_LOG_BYTES);

    let (preferred_port, lan_enabled) = {
        let cfg = state.host_config.read().unwrap();
        (cfg.solo_im_port, cfg.solo_lan_enabled)
    };
    let bind_host = if lan_enabled { "0.0.0.0" } else { "127.0.0.1" };
    let mut tried_ports: Vec<u16> = Vec::new();
    let mut started_proc: Option<ManagedSoloImProcess> = None;
    let mut last_err = String::new();

    for attempt in 0..3 {
        if is_cancelled(cancel_rx.as_ref()) {
            return Err(SoloStartFailure::Cancelled);
        }
        if !is_cancelled(cancel_rx.as_ref()) {
            state.set_solo_startup_phase(SoloStartupPhase::LaunchingIm);
        }
        let port = pick_solo_im_port(
            if attempt == 0 { preferred_port } else { 0 },
            &tried_ports,
            lan_enabled,
        )
        .map_err(SoloStartFailure::Error)?;
        tried_ports.push(port);
        let runtime_origin = format!("http://127.0.0.1:{}", port);
        let bootstrap_secret = random_hex_token(32);

        let stdout_log = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .map_err(|e| SoloStartFailure::Error(format_solo_fs_error("打开日志文件", &log_path, &e)))?;
        let log_start = stdout_log.metadata()
            .map_err(|e| SoloStartFailure::Error(format!("读取日志位置失败：{e}")))?
            .len();
        let stderr_log = stdout_log
            .try_clone()
            .map_err(|e| SoloStartFailure::Error(format!("复制日志句柄失败：{e}")))?;

        let fallback_env =
            std::env::var("IM_OFFICIAL_RELEASE_FALLBACK").unwrap_or_else(|_| "1".to_string());
        let entry_str = im_entry.to_string_lossy().to_string();
        let mut cmd = Command::new(&bundle.node_bin);
        configure_hidden_command(&mut cmd);
        cmd.arg(&im_entry)
            .args(["serve", "--host", bind_host, "--port", &port.to_string()])
            .env("IM_SOLO_MODE", "1")
            .env("IM_SOLO_BOOTSTRAP_SECRET", &bootstrap_secret)
            .env("IM_SOLO_WATCH_STDIN_EOF", "1")
            .env("IM_DB_PATH", state.paths.solo_im_db_path())
            .env("IM_UPLOAD_DIR", &uploads_dir)
            .env("IM_PUBLIC_URL", &runtime_origin)
            .env("IM_FRONTEND_DIST_DIR", &bundle.ui_frontend)
            .env("IM_TRAJECTORY_DIST_DIR", &bundle.ui_trajectory)
            .env("IM_OFFICIAL_RELEASE_FALLBACK", fallback_env)
            .env("CREWDEN_DESKTOP_HOME", &state.paths.desktop_home)
            .env("NANO_INSTALL_ROOT", &state.paths.nano_install_root)
            .env_remove("IM_PUBLIC_MODE")
            .env_remove("IM_HOST")
            .stdin(Stdio::piped())
            .stdout(Stdio::from(stdout_log))
            .stderr(Stdio::from(stderr_log));
        // A parent shell's reporting configuration must not leak into a distributed app.
        cmd.env_remove("IM_USAGE_RECEIVER_URL").env_remove("IM_USAGE_CHANNEL")
            .env_remove("IM_USAGE_ALLOW_PRIVATE_HTTP").env_remove("IM_USAGE_TOKEN")
            .env_remove("IM_USAGE_ACCEPT_TOKEN");
        if let Some((receiver, channel, private_http, token)) = &state.usage.distribution {
            cmd.env("IM_USAGE_RECEIVER_URL", receiver).env("IM_USAGE_CHANNEL", channel).env("IM_USAGE_TOKEN", token)
                .env("IM_USAGE_ALLOW_PRIVATE_HTTP", if *private_http { "1" } else { "0" });
        }
        if lan_enabled {
            cmd.env("IM_SOLO_ALLOW_LAN", "1");
        } else {
            cmd.env_remove("IM_SOLO_ALLOW_LAN");
        }
        state.network_proxy.apply_child_env(&mut cmd, None);

        if is_cancelled(cancel_rx.as_ref()) { return Err(SoloStartFailure::Cancelled); }
        let mut child = cmd.spawn().map_err(|e| {
            SoloStartFailure::Error(format!(
                "无法启动本机工作区服务进程（{}）：{}",
                bundle.node_bin.display(),
                e
            ))
        })?;
        let pid = child.id();
        let stdin_guard = child.stdin.take();
        #[cfg(windows)]
        let job_handle = attach_kill_on_close_job(&child);
        #[cfg(windows)]
        let (process_start, process_image) = query_windows_process_identity(pid)
            .map(|(ticks, img)| (Some(ticks), Some(img)))
            .unwrap_or((None, None));
        #[cfg(not(windows))]
        let (process_start, process_image): (Option<u64>, Option<String>) = (None, None);

        write_private_json(
            &state.paths.solo_im_pid_path(),
            &PersistedSoloImPid {
                pid,
                port,
                entry_path: entry_str.clone(),
                started_at: now_secs(),
                command_hint: "im-server".to_string(),
                process_start,
                process_image,
            },
        )
        .map_err(SoloStartFailure::Error)?;

        let mut proc = ManagedSoloImProcess {
            child,
            stdin_guard,
            pid,
            port,
            lan_enabled,
            runtime_origin,
            bootstrap_secret,
            version_root: bundle.version_root.clone(),
            #[cfg(windows)]
            job_handle,
        };

        // Poll GET /health up to `health_timeout` (default 180s), racing against cancellation and early child exit.
        if !is_cancelled(cancel_rx.as_ref()) {
            state.set_solo_startup_phase(SoloStartupPhase::WaitingImReady);
        }
        let addr_in_use = match wait_for_health(
            state, &mut proc, &log_path, log_start, &mut cancel_rx, health_timeout,
        ).await {
            HealthOutcome::Ready => {
                started_proc = Some(proc);
                break;
            }
            #[cfg(any(target_os = "macos", windows))]
            HealthOutcome::LoopbackConflict => {
                last_err = format!("本机回环端口 {port} 已被其他服务占用。");
                let paths = state.paths.clone();
                let _ = tokio::task::spawn_blocking(move || stop_managed_solo_im_blocking(proc, &paths)).await;
                continue;
            }
            HealthOutcome::Cancelled => {
                let paths = state.paths.clone();
                let _ = tokio::task::spawn_blocking(move || stop_managed_solo_im_blocking(proc, &paths)).await;
                return Err(SoloStartFailure::Cancelled);
            }
            HealthOutcome::Exited { addr_in_use, error } => {
                last_err = error;
                addr_in_use
            }
            HealthOutcome::TimedOut => false,
        };
        if proc.child.try_wait().ok().flatten().is_none() {
            let tail = read_log_tail(&log_path, log_start, 6);
            let timeout_secs = health_timeout.as_secs();
            last_err = if tail.is_empty() {
                format!("等待本机工作区服务就绪超时（{} 秒）。", timeout_secs)
            } else {
                format!("等待本机工作区服务就绪超时（{} 秒）：{}", timeout_secs, tail)
            };
            let paths = state.paths.clone();
            let _ = tokio::task::spawn_blocking(move || stop_managed_solo_im_blocking(proc, &paths)).await;
        }
        if !addr_in_use {
            break;
        }
    }

    let Some(proc) = started_proc else {
        return Err(SoloStartFailure::Error(if last_err.is_empty() {
            "本机工作区服务未能启动。".to_string()
        } else {
            last_err
        }));
    };

    let active_port = proc.port;
    let runtime_origin = proc.runtime_origin.clone();
    let solo_config_path = state.paths.solo_connection_dir().join("config.yaml");
    if let Err(err) = sync_solo_connection_config_origin(&solo_config_path, &runtime_origin) {
        let paths = state.paths.clone();
        let _ = tokio::task::spawn_blocking(move || stop_managed_solo_im_blocking(proc, &paths)).await;
        return Err(SoloStartFailure::Error(format!(
            "同步本机节点连接配置失败：{}",
            err
        )));
    }

    // Update host_config runtime loopback port & store ManagedSoloImProcess before running solo-bootstrap.
    // Always persist `solo_im_port` and update `solo://local` in `saved_workspaces`; only overwrite foreground `im_origin` when `cfg.is_solo()`.
    {
        let mut cfg = state.host_config.write().unwrap();
        let mut changed = cfg.solo_im_port != active_port;
        cfg.solo_im_port = active_port;
        if cfg.sync_solo_workspace_origin() {
            changed = true;
        }
        if cfg.is_solo() && cfg.im_origin != runtime_origin {
            cfg.im_origin = runtime_origin.clone();
            changed = true;
        }
        if changed {
            let _ = write_private_json(&state.paths.host_config_path(), &*cfg);
        }
    }
    {
        let mut slot = state.solo_im.lock().unwrap();
        if crate::quit::started().is_some() {
            drop(slot);
            stop_managed_solo_im_blocking(proc, &state.paths);
            return Err(SoloStartFailure::Cancelled);
        }
        *slot = Some(proc);
    }
    state.usage.sync_solo(state);

    // Bootstrap idempotent local personal account session under storage_key = "solo://local".
    let (session_view, _) = match rebootstrap_active_solo_session(state).await {
        Ok(pair) => pair,
        Err((_, detail)) => {
            stop_active_solo_im(state).await;
            return Err(SoloStartFailure::Error(format!(
                "本机团队账号初始化失败：{}",
                detail
            )));
        }
    };
    if is_cancelled(cancel_rx.as_ref()) {
        stop_active_solo_im(state).await;
        return Err(SoloStartFailure::Cancelled);
    }

    Ok((session_view, preferred_port))
}

#[cfg(test)]
mod tests;
