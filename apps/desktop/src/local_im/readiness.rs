use super::SoloStartFailure;
use super::{is_cancelled, ManagedSoloImProcess};
use crate::host_server::{desktop_http, HostSharedState};
use serde_json::Value;
use std::time::Duration;
use std::{fs, path::Path, process::Child, time::Instant};
use tokio::sync::watch;

pub(super) const DEFAULT_SOLO_IM_HEALTH_TIMEOUT_SECS: u64 = 180;
pub(super) const DEFAULT_SOLO_NODE_READY_TIMEOUT_SECS: u64 = 60;
pub(super) const MIN_SOLO_STARTUP_TIMEOUT_SECS: u64 = 1;
pub(super) const MAX_SOLO_STARTUP_TIMEOUT_SECS: u64 = 600;

pub(super) fn parse_solo_startup_timeout(raw: Option<&str>, default_secs: u64) -> Duration {
    let secs = raw
        .and_then(|value| value.trim().parse::<u64>().ok())
        .map(|value| value.clamp(MIN_SOLO_STARTUP_TIMEOUT_SECS, MAX_SOLO_STARTUP_TIMEOUT_SECS))
        .unwrap_or(default_secs);
    Duration::from_secs(secs)
}

/// Resolve the Solo IM startup readiness hard cap (default 180s, overridable via `CREWDEN_SOLO_IM_HEALTH_TIMEOUT_SECS`).
pub fn solo_im_health_timeout() -> Duration {
    let raw = std::env::var("CREWDEN_SOLO_IM_HEALTH_TIMEOUT_SECS").ok();
    parse_solo_startup_timeout(raw.as_deref(), DEFAULT_SOLO_IM_HEALTH_TIMEOUT_SECS)
}

pub(super) fn solo_node_ready_timeout() -> Duration {
    let raw = std::env::var("CREWDEN_SOLO_NODE_READY_TIMEOUT_SECS").ok();
    parse_solo_startup_timeout(raw.as_deref(), DEFAULT_SOLO_NODE_READY_TIMEOUT_SECS)
}

/// Keep fast-machine health checks snappy while avoiding socket/CPU thrash during slow cold boots.
pub(super) fn solo_health_poll_interval(elapsed: Duration) -> Duration {
    if elapsed < Duration::from_secs(2) {
        Duration::from_millis(80)
    } else {
        Duration::from_millis(250)
    }
}

pub(super) fn solo_node_ready_poll_interval(elapsed: Duration) -> Duration {
    if elapsed < Duration::from_secs(2) {
        Duration::from_millis(150)
    } else {
        Duration::from_millis(300)
    }
}

fn attempt_output(path: &Path, start: u64) -> Option<String> {
    // The file is shared across launches. Old readiness and EADDRINUSE messages
    // must not influence a new attempt, even if the selected port is the same.
    let appended = fs::metadata(path).ok()?.len().saturating_sub(start);
    crate::config::read_file_tail_utf8(path, appended.min(4096) as usize)
}

pub(super) fn read_log_tail(path: &Path, start: u64, max_lines: usize) -> String {
    let Some(raw) = attempt_output(path, start) else {
        return String::new();
    };
    let lines: Vec<&str> = raw.lines().filter(|l| !l.trim().is_empty()).collect();
    let start = lines.len().saturating_sub(max_lines);
    lines[start..].join(" | ")
}

pub(super) enum HealthOutcome {
    Ready,
    #[cfg(any(target_os = "macos", windows))]
    LoopbackConflict,
    Cancelled,
    Exited { addr_in_use: bool, error: String },
    TimedOut,
}

// macOS and Windows allow a wildcard and a specific listener to coexist.
// Bind without listening to distinguish our wildcard alone from a second
// listener that would receive the loopback bootstrap.
#[cfg(any(target_os = "macos", windows))]
fn loopback_available_over_wildcard(port: u16) -> std::io::Result<()> {
    let probe = tokio::net::TcpSocket::new_v4()?;
    // Only macOS requires reuse here. On Windows it can steal an active port.
    #[cfg(target_os = "macos")]
    probe.set_reuseaddr(true)?;
    probe.bind((std::net::Ipv4Addr::LOCALHOST, port).into())
}

pub(super) async fn wait_for_health(
    state: &HostSharedState,
    proc: &mut ManagedSoloImProcess,
    log_path: &Path,
    log_start: u64,
    cancel_rx: &mut Option<watch::Receiver<bool>>,
    health_timeout: Duration,
) -> HealthOutcome {
    let health_started = Instant::now();
    let health_deadline = health_started + health_timeout;
    let check_early_exit = |child: &mut Child, log_path: &Path| -> Option<(bool, String)> {
        let exit_status = child.try_wait().ok().flatten()?;
        let tail = read_log_tail(log_path, log_start, 24);
        let in_use = tail.contains("EADDRINUSE")
            || tail.contains("address already in use")
            || (tail.contains("syscall: 'listen'") && tail.contains("errno:"));
        let err = if tail.is_empty() {
            format!("本机工作区服务进程提前退出（状态码 {}）。", exit_status)
        } else {
            format!("本机工作区服务启动失败：{}", tail)
        };
        Some((in_use, err))
    };
    // The bundled IM CLI (including earlier bundles) announces its bound port
    // after app.listen resolves. Before that point a 2xx can belong to a peer.
    let listening = format!("IM listening on {}", proc.port);
    let mut announced = false;
    while let Some(remaining) = health_deadline.checked_duration_since(Instant::now()) {
        if remaining.is_zero() {
            break;
        }
        if is_cancelled(cancel_rx.as_ref()) {
            return HealthOutcome::Cancelled;
        }
        if let Some((in_use, err)) = check_early_exit(&mut proc.child, log_path) {
            let _ = fs::remove_file(state.paths.solo_im_pid_path());
            return HealthOutcome::Exited {
                addr_in_use: in_use,
                error: err,
            };
        }
        if !announced {
            announced = attempt_output(log_path, log_start)
                .is_some_and(|output| output.lines().any(|line| line == listening));
        }
        if announced {
            #[cfg(any(target_os = "macos", windows))]
            if proc.lan_enabled && loopback_available_over_wildcard(proc.port).is_err() {
                return HealthOutcome::LoopbackConflict;
            }
            let probe_timeout = remaining.min(Duration::from_millis(1200));
            let health_fut = desktop_http::HEALTH
                .request(&state.http_client(), &proc.runtime_origin)
                .timeout(probe_timeout)
                .send();
            let health_res = if let Some(rx) = cancel_rx.as_mut() {
                tokio::select! {
                    _ = rx.changed() => {
                        if *rx.borrow() {
                            return HealthOutcome::Cancelled;
                        }
                        None
                    }
                    r = health_fut => Some(r),
                }
            } else {
                Some(health_fut.await)
            };
            if let Some(Ok(resp)) = health_res {
                if resp.status().is_success() && matches!(proc.child.try_wait(), Ok(None)) {
                    // A more specific listener may have appeared during the HTTP round trip.
                    #[cfg(any(target_os = "macos", windows))]
                    if proc.lan_enabled && loopback_available_over_wildcard(proc.port).is_err() {
                        return HealthOutcome::LoopbackConflict;
                    }
                    return HealthOutcome::Ready;
                }
            }
        }
        if let Some((in_use, err)) = check_early_exit(&mut proc.child, log_path) {
            let _ = fs::remove_file(state.paths.solo_im_pid_path());
            return HealthOutcome::Exited {
                addr_in_use: in_use,
                error: err,
            };
        }
        let Some(sleep_remaining) = health_deadline.checked_duration_since(Instant::now()) else {
            break;
        };
        if sleep_remaining.is_zero() {
            break;
        }
        let poll_delay = solo_health_poll_interval(health_started.elapsed()).min(sleep_remaining);
        if let Some(rx) = cancel_rx.as_mut() {
            tokio::select! {
                _ = rx.changed() => {
                    if *rx.borrow() {
                        return HealthOutcome::Cancelled;
                    }
                }
                _ = tokio::time::sleep(poll_delay) => {}
            }
        } else {
            tokio::time::sleep(poll_delay).await;
        }
    }

    HealthOutcome::TimedOut
}

pub(super) async fn wait_for_node(
    gw_state_path: &Path,
    already_ready: bool,
    cancel_rx: &mut Option<watch::Receiver<bool>>,
) -> Result<(), SoloStartFailure> {
    // `manageGateway(..., 'ensure-started')` acknowledges process spawn immediately while DSH
    // boots and completes its WebSocket `node.register` handshake with Solo IM (~1-3s, longer on slow disks/AV).
    if !(already_ready && !gw_state_path.exists()) {
        let node_ready_timeout = solo_node_ready_timeout();
        let node_ready_started = std::time::Instant::now();
        let deadline = node_ready_started + node_ready_timeout;
        let mut node_online = false;
        while let Some(remaining) = deadline.checked_duration_since(std::time::Instant::now()) {
            if remaining.is_zero() {
                break;
            }
            if is_cancelled(cancel_rx.as_ref()) {
                return Err(SoloStartFailure::Cancelled);
            }
            if let Ok(raw) = fs::read_to_string(gw_state_path) {
                if let Ok(gw) = serde_json::from_str::<Value>(&raw) {
                    if gw["ready"].as_bool() == Some(true)
                        && gw["connected"].as_bool() == Some(true)
                    {
                        node_online = true;
                        break;
                    }
                }
            }
            let poll_delay =
                solo_node_ready_poll_interval(node_ready_started.elapsed()).min(remaining);
            if let Some(rx) = cancel_rx.as_mut() {
                tokio::select! {
                    _ = rx.changed() => {
                        if *rx.borrow() {
                            return Err(SoloStartFailure::Cancelled);
                        }
                    }
                    _ = tokio::time::sleep(poll_delay) => {}
                }
            } else {
                tokio::time::sleep(poll_delay).await;
            }
        }
        if !node_online {
            return Err(SoloStartFailure::Error(format!(
                "本机节点未能在预期时间内就绪（{} 秒）。",
                node_ready_timeout.as_secs()
            )));
        }
    }
    Ok(())
}
