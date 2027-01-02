pub mod generated_desktop_local;
pub mod autostart;
pub mod config;
pub mod directory_picker;
pub mod display_zoom;
mod file_io;
mod image_viewer_window;
pub mod generated_contracts;
pub mod host_server;
pub mod local_im;
pub mod local_node;
#[cfg(target_os = "macos")]
mod mac_update;
#[cfg(target_os = "macos")]
pub(crate) mod macos_window_host;
pub mod network_proxy;
pub mod node_supervisor;
pub mod notifications;
mod read_history;
mod quit;
pub mod sidebar_browser;
pub mod sidebar_state;
pub mod sidebar_terminal;
pub mod taskbar_badge;
pub mod tray;
pub mod updater;
pub mod win_job;

use crate::config::{
    append_host_log, DesktopCliOptions, DesktopPaths, HostRuntimeStateFile, InstanceLock,
};
#[cfg(any(target_os = "macos", target_os = "ios"))]
use crate::host_server::handle_deep_link_url;
use crate::host_server::start_host_server_full;
use crate::local_node::stop_all_managed_local_nodes;
use crate::node_supervisor::spawn_managed_node_supervisor;
use crate::notifications::NoopUiBridge;
use crate::tray::{install_system_tray, TauriUiCoordinator};
use serde_json::json;
use std::fs;
use std::path::Path;
#[cfg(target_os = "macos")]
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

const DESKTOP_QUIT_GRACE: Duration = Duration::from_secs(10);
#[cfg(target_os = "macos")]
use tauri::Manager;
use tauri::RunEvent;

#[cfg(target_os = "windows")]
fn allow_foreground_activation(pid: u32) {
    #[link(name = "user32")]
    extern "system" {
        fn AllowSetForegroundWindow(dw_process_id: u32) -> i32;
    }
    if pid > 0 {
        unsafe {
            let _ = AllowSetForegroundWindow(pid);
        }
    }
}

pub(crate) fn is_os_pid_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    #[cfg(unix)]
    {
        extern "C" {
            fn kill(pid: std::os::raw::c_int, sig: std::os::raw::c_int) -> std::os::raw::c_int;
        }
        let Ok(c_pid) = std::os::raw::c_int::try_from(pid) else {
            return false;
        };
        let rc = unsafe { kill(c_pid, 0) };
        if rc == 0 {
            return true;
        }
        std::io::Error::last_os_error().raw_os_error() == Some(1)
    }
    #[cfg(windows)]
    {
        #[link(name = "kernel32")]
        extern "system" {
            fn OpenProcess(
                dw_desired_access: u32,
                b_inherit_handle: i32,
                dw_process_id: u32,
            ) -> *mut std::ffi::c_void;
            fn WaitForSingleObject(h_handle: *mut std::ffi::c_void, dw_milliseconds: u32) -> u32;
            fn CloseHandle(h_object: *mut std::ffi::c_void) -> i32;
        }
        const SYNCHRONIZE_AND_QUERY_LIMITED: u32 = 0x0010_1000;
        const WAIT_TIMEOUT: u32 = 258;
        unsafe {
            let handle = OpenProcess(SYNCHRONIZE_AND_QUERY_LIMITED, 0, pid);
            if handle.is_null() {
                return false;
            }
            let wait_rc = WaitForSingleObject(handle, 0);
            let _ = CloseHandle(handle);
            wait_rc == WAIT_TIMEOUT
        }
    }
}

fn lock_owner_metadata_dir(lock_dir: &Path) -> std::path::PathBuf {
    lock_dir
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join(".gateway-owner")
}

fn lock_owner_sidecar_path(lock_dir: &Path) -> std::path::PathBuf {
    let base = lock_dir
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(".gateway-lifecycle.lock");
    lock_owner_metadata_dir(lock_dir).join(format!("{base}.json"))
}

fn lock_transition_guard_path(lock_dir: &Path) -> std::path::PathBuf {
    let base = lock_dir
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(".gateway-lifecycle.lock");
    lock_owner_metadata_dir(lock_dir).join(format!("{base}.guard"))
}

/// Read-only check returning true only when `.gateway-lifecycle.lock` is actively transitioning
/// or held by a live process with a fresh heartbeat. Never mutates lock directories from Rust;
/// `apps/node` reaps dead locks atomically under `.gateway-owner/<lock>.guard`.
pub(crate) fn is_active_gateway_lifecycle_lock(lock_dir: &Path) -> bool {
    let guard_dir = lock_transition_guard_path(lock_dir);
    if let Ok(g_meta) = fs::metadata(&guard_dir) {
        let g_age = g_meta
            .modified()
            .ok()
            .and_then(|t| t.elapsed().ok())
            .unwrap_or(Duration::ZERO);
        if g_age <= Duration::from_secs(5) {
            return true;
        }
    }
    let Ok(meta) = fs::metadata(lock_dir) else {
        return false;
    };
    let age = meta
        .modified()
        .ok()
        .and_then(|t| t.elapsed().ok())
        .unwrap_or(Duration::ZERO);
    let owner_path = lock_owner_sidecar_path(lock_dir);
    if let Ok(raw) = fs::read_to_string(&owner_path) {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
            if let Some(pid) = val["pid"]
                .as_u64()
                .and_then(|p| u32::try_from(p).ok())
                .filter(|p| *p > 0)
            {
                if !is_os_pid_alive(pid) {
                    return false;
                }
                // `proper-lockfile` refreshes directory mtime every 1s; if mtime stalled for >15s
                // (e.g. zombie or reassigned PID), let `manageGateway` verify `process_start` and reap.
                return age <= Duration::from_secs(15);
            }
        }
        return age <= Duration::from_secs(5);
    }
    age <= Duration::from_secs(5)
}

fn ensure_foreground_startup_window<T>(
    start_in_background: bool,
    host_state_path: &Path,
    open_window: impl FnOnce() -> Result<T, String>,
) -> Result<(), String> {
    if start_in_background {
        return Ok(());
    }
    if let Err(err) = open_window() {
        let _ = fs::remove_file(host_state_path);
        return Err(err);
    }
    Ok(())
}

fn try_read_live_host_state(paths: &DesktopPaths) -> Option<HostRuntimeStateFile> {
    let raw = fs::read_to_string(paths.host_state_path()).ok()?;
    serde_json::from_str::<HostRuntimeStateFile>(&raw).ok()
}

fn forward_to_running_instance(
    paths: &DesktopPaths,
    cli: &DesktopCliOptions,
    stop_deadline: Option<std::time::Instant>,
) -> Result<bool, String> {
    let Some(existing) = try_read_live_host_state(paths) else {
        return Ok(false);
    };
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| e.to_string())?;

    rt.block_on(async move {
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(10))
            .build()
            .map_err(|e| e.to_string())?;

        let origin = format!("http://127.0.0.1:{}", existing.port);
        if let Some(deadline) = stop_deadline {
            return Ok(host_server::desktop_http::INTERNAL_SHUTDOWN.request(&client, &origin)
                .header("x-crewden-reload-token", &existing.reload_token)
                .timeout(deadline.saturating_duration_since(std::time::Instant::now()).min(Duration::from_secs(1)))
                .send()
                .await
                .is_ok_and(|response| response.status().is_success()));
        }

        let Ok(status_res) = host_server::desktop_http::INTERNAL_STATUS.request(&client, &origin)
            .header("x-crewden-reload-token", &existing.reload_token)
            .send()
            .await
        else {
            return Ok(false);
        };
        if !status_res.status().is_success() {
            return Ok(false);
        }
        let status_json = status_res.json::<serde_json::Value>().await.ok();
        let _live_pid = status_json
            .as_ref()
            .and_then(|v| v["pid"].as_u64())
            .and_then(|p| u32::try_from(p).ok())
            .unwrap_or(existing.pid);
        #[cfg(target_os = "windows")]
        allow_foreground_activation(_live_pid);

        let _ = host_server::desktop_http::INTERNAL_DEEP_LINK.request(&client, &origin, &json!({
                "url": cli.deep_link_url,
            }))
            .header("x-crewden-reload-token", &existing.reload_token)
            .send()
            .await;
        Ok(true)
    })
}

/// Acquire single-instance OS lock or forward wakeup to a concurrently starting instance.
fn acquire_instance_or_forward(
    paths: &DesktopPaths,
    cli: &DesktopCliOptions,
) -> Result<Option<InstanceLock>, String> {
    if cli.stop {
        let mut accepted = false;
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        while std::time::Instant::now() < deadline {
            if let Ok(Some(lock)) = InstanceLock::try_acquire(&paths.instance_lock_path()) {
                stop_all_managed_local_nodes(paths, cli.dev_repo_root.as_deref());
                crate::local_im::reap_persisted_solo_im(paths);
                drop(lock);
                return Ok(None);
            }
            // The lock can precede both host-state publication and HTTP readiness.
            if !accepted {
                accepted = forward_to_running_instance(paths, cli, Some(deadline)).unwrap_or(false);
            }
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            std::thread::sleep(remaining.min(Duration::from_millis(100)));
        }
        return Err("Desktop did not finish stopping before the deadline".into());
    }
    if forward_to_running_instance(paths, cli, None)? {
        return Ok(None);
    }
    if let Some(lock) = InstanceLock::try_acquire(&paths.instance_lock_path())? {
        return Ok(Some(lock));
    }
    // Another instance holds `instance.lock` (e.g. launched milliseconds ago before writing host-state.json).
    for _ in 0..50 {
        std::thread::sleep(Duration::from_millis(100));
        if forward_to_running_instance(paths, cli, None)? {
            return Ok(None);
        }
        if let Some(lock) = InstanceLock::try_acquire(&paths.instance_lock_path())? {
            return Ok(Some(lock));
        }
    }
    Err("另一个 Crewden 实例正在启动中，请稍候片刻重试。".to_string())
}

/// Entrypoint for Crewden Desktop (`crewden-desktop`).
pub fn run_from_env() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    if mac_update::finish_if_requested().map_err(|e| e.to_string())? {
        return Ok(());
    }
    let cli = DesktopCliOptions::parse_from(std::env::args())?;
    let paths = DesktopPaths::resolve(&cli)?;

    if cli.prepare_seed {
        return local_node::prepare_installer_seed(&paths, cli.seed_archives_dir.as_deref());
    }
    let Some(_instance_lock) = acquire_instance_or_forward(&paths, &cli)? else {
        return Ok(());
    };
    quit::cleanup_stale_exit_markers(&paths);
    config::cleanup_stale_temp_files(&paths);
    append_host_log(Some(&paths), "INFO", "Starting Crewden Desktop host");

    if cli.headless_host {
        let rt = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .map_err(|e| e.to_string())?;
        return rt.block_on(async move {
            let ui = Arc::new(NoopUiBridge::with_window_visible(!cli.background));
            let mut running = start_host_server_full(
                paths.clone(),
                cli.im_origin.as_deref(),
                cli.seed_archives_dir.clone(),
                cli.dev_repo_root.clone(),
                cli.deep_link_url.as_deref(),
                ui,
            )
            .await?;
            if running.state.is_seed_ready() {
                updater::spawn_startup_artifact_gc(running.state.clone());
            }
            spawn_managed_node_supervisor(running.state.clone(), cli.background);
            if let Some(rx) = running.take_shutdown_receiver() {
                let _ = rx.await;
            }
            quit::finish(&running.state, async {}).await;
            Ok(())
        });
    }

    let coord = Arc::new(TauriUiCoordinator::with_window_visible(!cli.background));
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .map_err(|e| e.to_string())?;
    let _guard = rt.enter();

    let mut running = rt.block_on(start_host_server_full(
        paths.clone(),
        cli.im_origin.as_deref(),
        cli.seed_archives_dir.clone(),
        cli.dev_repo_root.clone(),
        cli.deep_link_url.as_deref(),
        coord.clone(),
    ))?;
    if running.state.is_seed_ready() {
        updater::spawn_startup_artifact_gc(running.state.clone());
    }

    let host_state = running.state.clone();
    let port = running.port;
    let boot_nonce = host_state.boot_nonce.clone();
    let shutdown_rx = running.take_shutdown_receiver();

    let start_in_background = cli.background;
    let coord_setup = coord.clone();
    let state_setup = host_state.clone();

    let app = tauri::Builder::default()
        .manage(coord.clone())
        .manage(host_state.clone())
        .setup(move |app| {
            let handle = app.handle().clone();
            let (initial_zoom, initial_locale) = {
                let cfg = state_setup.host_config.read().unwrap();
                (
                    crate::display_zoom::clamp_display_zoom(cfg.display_zoom_percent),
                    cfg.display_locale.clone(),
                )
            };
            coord_setup.set_initial_display_preferences(initial_zoom, initial_locale.as_deref());
            #[cfg(target_os = "macos")]
            {
                let initial_zh = initial_locale.as_deref() != Some("en");
                // The default AppKit Quit item calls terminate: directly, bypassing our drain,
                // and default Cmd+W closes the window instead of closing a focused sidebar tab.
                let menu = tauri::menu::Menu::default(&handle)?;
                if let Some(tauri::menu::MenuItemKind::Submenu(application)) = menu.items()?.first() {
                    application.remove_at(application.items()?.len() - 1)?;
                    application.append(&tauri::menu::MenuItem::with_id(
                        &handle, "application-quit", "退出 Crewden", true, Some("Cmd+Q")
                    )?)?;
                }
                for top_item in menu.items()? {
                    if let tauri::menu::MenuItemKind::Submenu(sub) = top_item {
                        let sub_items = sub.items()?;
                        for (idx, item) in sub_items.iter().enumerate() {
                            if let tauri::menu::MenuItemKind::Predefined(pre) = item {
                                let text = pre.text().unwrap_or_default();
                                if text == "Close Window" || text == "关闭窗口" {
                                    let _ = sub.remove_at(idx);
                                    let custom_close = tauri::menu::MenuItem::with_id(
                                        &handle,
                                        "window-close",
                                        "关闭",
                                        true,
                                        Some("Cmd+W"),
                                    )?;
                                    let _ = sub.insert(&custom_close, idx);
                                    break;
                                }
                            }
                        }
                    }
                }
                let zoom_handles = crate::display_zoom::install_view_zoom_menu(
                    &handle,
                    &menu,
                    initial_zh,
                    initial_zoom,
                )?;
                coord_setup.set_display_zoom_menu(zoom_handles);
                handle.set_menu(menu)?;
                let coord = coord_setup.clone();
                let state = state_setup.clone();
                handle.on_menu_event(move |app, event| {
                    match event.id().as_ref() {
                        "application-quit" => {
                            coord.quit_after_history(app, state.clone());
                        }
                        "window-close" => {
                            if crate::image_viewer_window::is_image_viewer_key_window() {
                                if let Some(iv_win) = app.get_webview_window(crate::image_viewer_window::IMAGE_VIEWER_WINDOW_LABEL) {
                                    let _ = iv_win.close();
                                    return;
                                }
                            }
                            match crate::sidebar_browser::macos::resolve_cmd_w_action(app, &state.sidebar_browser) {
                                crate::sidebar_browser::macos::MacosCmdWAction::ClosedPopup => {}
                                crate::sidebar_browser::macos::MacosCmdWAction::CloseSidebarTab => {
                                    state.sidebar_browser.emit_event(json!({
                                        "type": "shortcut",
                                        "action": "close_tab",
                                    }));
                                }
                                crate::sidebar_browser::macos::MacosCmdWAction::HideMainWindow => {
                                    if let Some(win) = app.get_window(crate::tray::MAIN_WINDOW_LABEL) {
                                        let _ = win.hide();
                                    }
                                    coord.set_window_hidden();
                                    crate::updater::maybe_auto_apply_when_hidden(&state);
                                }
                            }
                        }
                        crate::display_zoom::MENU_ID_ZOOM_IN => {
                            let _ = crate::display_zoom::update_display_preferences(
                                &state,
                                None,
                                Some("zoom_in"),
                                None,
                            );
                        }
                        crate::display_zoom::MENU_ID_ZOOM_OUT => {
                            let _ = crate::display_zoom::update_display_preferences(
                                &state,
                                None,
                                Some("zoom_out"),
                                None,
                            );
                        }
                        crate::display_zoom::MENU_ID_ZOOM_RESET => {
                            let _ = crate::display_zoom::update_display_preferences(
                                &state,
                                None,
                                Some("zoom_reset"),
                                None,
                            );
                        }
                        _ => {}
                    }
                });
            }
            coord_setup.bind_app(handle.clone(), port, boot_nonce);
            state_setup.sidebar_browser.bind_app(
                handle.clone(),
                port,
                crate::host_server::sidebar_blocked_solo_ports(&state_setup),
            );
            if let Err(err) =
                install_system_tray(&handle, coord_setup.clone(), state_setup.clone())
            {
                let _ = fs::remove_file(state_setup.paths.host_state_path());
                return Err(std::io::Error::other(err).into());
            }

            #[cfg(target_os = "macos")]
            if start_in_background {
                let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            }

            ensure_foreground_startup_window(
                start_in_background,
                &state_setup.paths.host_state_path(),
                || coord_setup.ensure_main_window(&handle, Some("/chat")),
            )
            .map_err(std::io::Error::other)?;

            spawn_managed_node_supervisor(state_setup.clone(), start_in_background);

            if let Some(rx) = shutdown_rx {
                let exit_handle = handle.clone();
                let exit_coord = coord_setup.clone();
                let exit_state = state_setup.clone();
                tokio::spawn(async move {
                    if rx.await.is_ok() {
                        exit_coord.quit_after_history(&exit_handle,exit_state);
                    }
                });
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .map_err(|e| format!("Failed to build Tauri application: {}", e))?;

    let coord_run = coord.clone();
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    let state_run = host_state.clone();
    app.run(move |_app_handle, event| match event {
        RunEvent::Exit if quit::started().is_none() => quit::system_exit(host_state.clone()),
        RunEvent::ExitRequested { api, code, .. } => {
            if code.is_none() {
                api.prevent_exit();
                coord_run.quit_after_history(_app_handle, host_state.clone());
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen {
            has_visible_windows,
            ..
        } => {
            if !has_visible_windows && !coord_run.explicit_quit.load(Ordering::SeqCst) {
                coord_run.ensure_main_window_or_report(_app_handle, None);
            }
        }
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        RunEvent::Opened { urls } => {
            for url in urls {
                handle_deep_link_url(&state_run, url.as_str());
            }
        }
        _ => {}
    });

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::write_private_json;

    #[tokio::test]
    async fn stop_retries_delayed_host_until_accepted_then_waits_for_lock() {
        use axum::{http::{HeaderMap, StatusCode}, routing::post, Router};

        let tmp = tempfile::tempdir().unwrap();
        let cli = DesktopCliOptions {
            isolated_root: Some(tmp.path().to_owned()),
            stop: true,
            ..Default::default()
        };
        let paths = DesktopPaths::resolve(&cli).unwrap();
        let lock = InstanceLock::try_acquire(&paths.instance_lock_path()).unwrap().unwrap();
        let state_path = paths.host_state_path();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (tx, mut calls) = tokio::sync::mpsc::unbounded_channel();
        let (published, live) = tokio::sync::watch::channel(false);
        let app = Router::new().route("/desktop/internal/shutdown", post(move |headers: HeaderMap| {
            let token = headers["x-crewden-reload-token"].clone();
            tx.send(token.clone()).unwrap();
            let mut live = live.clone();
            async move {
                if token == "live" {
                    return StatusCode::OK;
                }
                // A retry can read the state as soon as the rejection reaches the client.
                tokio::time::timeout(Duration::from_secs(1), live.wait_for(|ready| *ready))
                    .await.expect("live state publication timed out").unwrap();
                StatusCode::FORBIDDEN
            }
        }));
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let stop = tokio::task::spawn_blocking(move || acquire_instance_or_forward(&paths, &cli));
        tokio::time::sleep(Duration::from_millis(350)).await;
        for token in ["stale", "live"] {
            write_private_json(&state_path, &json!({
                "pid": std::process::id(), "port": port, "ready": true,
                "im_origin": "", "reload_token": token, "boot_nonce": "test"
            })).unwrap();
            if token == "live" {
                published.send(true).unwrap();
            }
            let received = tokio::time::timeout(Duration::from_secs(5), calls.recv()).await.unwrap();
            assert_eq!(received.unwrap(), token);
        }
        tokio::time::sleep(Duration::from_millis(350)).await;
        assert!(!stop.is_finished());
        assert!(calls.is_empty());
        drop(lock);
        assert!(stop.await.unwrap().unwrap().is_none());
        server.abort();
    }

    #[test]
    fn reaps_dead_gateway_lifecycle_lock_while_respecting_live_owner() {
        let tmp = tempfile::tempdir().unwrap();
        let lock_dir = tmp.path().join(".gateway-lifecycle.lock");
        let owner_dir = tmp.path().join(".gateway-owner");
        let owner_sidecar = owner_dir.join(".gateway-lifecycle.lock.json");
        fs::create_dir_all(&lock_dir).unwrap();
        fs::create_dir_all(&owner_dir).unwrap();
        fs::write(
            &owner_sidecar,
            serde_json::to_vec(&json!({
                "pid": std::process::id(),
                "process_start": "current",
                "acquired_at": 1,
            }))
            .unwrap(),
        )
        .unwrap();
        assert!(
            is_active_gateway_lifecycle_lock(&lock_dir),
            "Live current process holding fresh lifecycle lock must be respected"
        );

        // Dead owner PID is immediately recognized as inactive without mutating files from Rust.
        fs::write(
            &owner_sidecar,
            serde_json::to_vec(&json!({
                "pid": 999_999_991u32,
                "process_start": "dead",
                "acquired_at": 1,
            }))
            .unwrap(),
        )
        .unwrap();
        assert!(!is_active_gateway_lifecycle_lock(&lock_dir));
        assert!(
            lock_dir.exists() && owner_sidecar.exists(),
            "Rust check must remain read-only so Node reaps atomically under its transition guard"
        );
    }

    #[test]
    fn foreground_window_creation_failure_aborts_startup_and_cleans_host_state() {
        let tmp = tempfile::tempdir().unwrap();
        let host_state = tmp.path().join("host-state.json");
        fs::write(&host_state, b"{\"ready\":true}").unwrap();

        // `--background` skips opening main window and keeps host-state.json intact.
        ensure_foreground_startup_window::<()>(true, &host_state, || {
            panic!("background mode must not open main window on cold start")
        })
        .unwrap();
        assert!(host_state.is_file());

        // Foreground startup MUST propagate window creation errors and clean up host-state.json.
        let err = ensure_foreground_startup_window::<()>(false, &host_state, || {
            Err("无法创建主窗口（WebView 初始化失败）：WebView2 runtime error".to_string())
        })
        .unwrap_err();
        assert!(err.contains("无法创建主窗口"));
        assert!(!host_state.exists());
    }
}
