use crate::generated_desktop_local::LocalAdminCommand;
use crate::autostart::get_desktop_login_autostart;
use crate::config::{
    append_host_log, random_hex_token, show_error_dialog, show_fatal_startup_dialog_async,
};
use crate::host_server::{desktop_http, register_login, set_managed_login, HostSharedState};
use crate::local_node::{
    open_external_url, reconcile_webview_ui_cache, resolve_active_bundle, run_local_admin_sync,
};
use crate::notifications::{DesktopUiBridge, WindowAttentionState};
use serde_json::json;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::webview::{NewWindowResponse, WebviewBuilder};
use tauri::window::WindowBuilder;
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, PhysicalSize, WebviewUrl, Window,
    WindowEvent,
};

pub(crate) const MAIN_WINDOW_LABEL: &str = "main";
pub(crate) const MAIN_WEBVIEW_LABEL: &str = "main-ui";
const TRAY_TEMPLATE_PNG: &[u8] = include_bytes!("../icons/tray.png");
const TRAY_COLOR_PNG: &[u8] = include_bytes!("../icons/128x128.png");

const MAIN_MINIMUM: LogicalSize<f64> = LogicalSize::new(900.0, 600.0);

fn minimum_content_size(
    work_area: PhysicalSize<u32>,
    scale: f64,
    outer: PhysicalSize<u32>,
    inner: PhysicalSize<u32>,
) -> PhysicalSize<u32> {
    let preferred = MAIN_MINIMUM.to_physical::<u32>(scale);
    let frame_width = outer.width.saturating_sub(inner.width);
    let frame_height = outer.height.saturating_sub(inner.height);
    PhysicalSize::new(
        preferred.width.min(work_area.width.saturating_sub(frame_width)),
        preferred.height.min(work_area.height.saturating_sub(frame_height)),
    )
}

#[derive(Default)]
struct MainWindowMinimum {
    last_applied: Mutex<Option<PhysicalSize<u32>>>,
}

impl MainWindowMinimum {
    fn update(&self, window: &Window) -> tauri::Result<()> {
        // Tao reapplies the current window size on Windows when setting a minimum.
        // Defer across display changes until the user restores the normal window.
        if window.is_maximized()? || window.is_minimized()? || window.is_fullscreen()? {
            return Ok(());
        }
        let Some(monitor) = window.current_monitor()? else {
            return Ok(());
        };
        let minimum = minimum_content_size(
            monitor.work_area().size,
            monitor.scale_factor(),
            window.outer_size()?,
            window.inner_size()?,
        );
        let mut applied = self.last_applied.lock().unwrap();
        if *applied == Some(minimum) {
            return Ok(());
        }
        // A native resize can re-enter this handler.
        *applied = Some(minimum);
        drop(applied);
        window.set_min_size(Some(minimum))
    }
}

#[derive(Clone)]
struct TrayMenuItems {
    open_main: MenuItem<tauri::Wry>,
    open_nodes: MenuItem<tauri::Wry>,
    check_update: MenuItem<tauri::Wry>,
    auto_update: CheckMenuItem<tauri::Wry>,
    start_node: MenuItem<tauri::Wry>,
    restart_node: MenuItem<tauri::Wry>,
    stop_node: MenuItem<tauri::Wry>,
    autostart: CheckMenuItem<tauri::Wry>,
    quit: MenuItem<tauri::Wry>,
}

pub struct TauriUiCoordinator {
    app_handle: Mutex<Option<AppHandle>>,
    bootstrap_base: Mutex<Option<(u16, String)>>,
    attention: RwLock<WindowAttentionState>,
    pending_route: Mutex<Option<String>>,
    pub explicit_quit: AtomicBool,
    tray_unread: Mutex<u64>,
    locale: Mutex<String>,
    display_zoom_percent: Mutex<u16>,
    #[cfg(target_os = "macos")]
    display_zoom_menu: Mutex<Option<crate::display_zoom::DisplayZoomMenuHandles>>,
    updater_phase: Mutex<String>,
    updater_target_version: Mutex<Option<String>>,
    tray_icon: Mutex<Option<TrayIcon>>,
    status_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    autostart_item: Mutex<Option<CheckMenuItem<tauri::Wry>>>,
    menu_items: Mutex<Option<TrayMenuItems>>,
}

impl TauriUiCoordinator {
    /// Keep an active reader and its loopback host alive until accepted text writes settle.
    pub fn quit_after_history(self: &Arc<Self>, app: &AppHandle, state: Arc<HostSharedState>) {
        if self.explicit_quit.swap(true, Ordering::SeqCst) { return; }
        crate::quit::begin();
        let handle = app.clone();
        let window = handle.get_window(MAIN_WINDOW_LABEL);
        let main_webview = handle.get_webview(MAIN_WEBVIEW_LABEL);
        let handle_for_iv = handle.clone();
        let _ = handle.run_on_main_thread(move || {
            crate::image_viewer_window::close_image_viewer_window(&handle_for_iv);
        });
        if let Some(w) = window.clone() {
            let _ = handle.run_on_main_thread(move || {
                // AppKit can keep drawing the order-out animation after isVisible
                // becomes false. Skip it only for an irreversible application quit.
                #[cfg(target_os = "macos")]
                if let Ok(ptr) = w.ns_window() {
                    // SAFETY: Tauri owns this NSWindow, accessed on the main thread.
                    let native = unsafe { &*ptr.cast::<objc2_app_kit::NSWindow>() };
                    native.setAnimationBehavior(objc2_app_kit::NSWindowAnimationBehavior::None);
                }
                let _ = w.hide();
            });
        }
        tauri::async_runtime::spawn(async move {
            crate::quit::finish(&state, async {
                let Some(webview) = main_webview else { return; };
                loop {
                    let (tx, mut rx) = tokio::sync::mpsc::channel(1);
                    let sent = webview.eval_with_callback("Boolean(window.__crewdenPendingHistoryWrites)", move |result| {
                        let _ = tx.try_send(result == "true");
                    });
                    if sent.is_err() || matches!(tokio::time::timeout(std::time::Duration::from_millis(400), rx.recv()).await, Ok(Some(false))) { break; }
                    tokio::time::sleep(std::time::Duration::from_millis(40)).await;
                }
            }).await;
            handle.exit(0);
        });
    }

    pub fn with_window_visible(window_visible: bool) -> Self {
        let coord = Self::default();
        coord.attention.write().unwrap().window_visible = window_visible;
        coord
    }

    pub fn set_initial_display_preferences(&self, zoom_percent: u16, locale: Option<&str>) {
        *self.display_zoom_percent.lock().unwrap() =
            crate::display_zoom::clamp_display_zoom(zoom_percent);
        if let Some(loc) = locale.and_then(crate::display_zoom::normalize_display_locale) {
            *self.locale.lock().unwrap() = loc.to_string();
        }
    }

    #[cfg(target_os = "macos")]
    pub fn set_display_zoom_menu(&self, handles: Option<crate::display_zoom::DisplayZoomMenuHandles>) {
        *self.display_zoom_menu.lock().unwrap() = handles;
    }
}

impl Default for TauriUiCoordinator {
    fn default() -> Self {
        Self {
            app_handle: Mutex::new(None),
            bootstrap_base: Mutex::new(None),
            attention: RwLock::new(WindowAttentionState {
                window_visible: false,
                visible_and_focused: false,
                has_unsaved_form: false,
                current_route: "/chat".to_string(),
            }),
            pending_route: Mutex::new(None),
            explicit_quit: AtomicBool::new(false),
            tray_unread: Mutex::new(0),
            locale: Mutex::new("zh".to_string()),
            display_zoom_percent: Mutex::new(crate::display_zoom::DEFAULT_DISPLAY_ZOOM_PERCENT),
            #[cfg(target_os = "macos")]
            display_zoom_menu: Mutex::new(None),
            updater_phase: Mutex::new("idle".to_string()),
            updater_target_version: Mutex::new(None),
            tray_icon: Mutex::new(None),
            status_item: Mutex::new(None),
            autostart_item: Mutex::new(None),
            menu_items: Mutex::new(None),
        }
    }
}

fn format_update_menu_label(zh: bool, phase: &str, target_version: Option<&str>) -> String {
    match (phase, target_version) {
        ("ready_to_switch", Some(ver)) => {
            if zh {
                format!("换新至 v{} ✨", ver)
            } else {
                format!("Switch to v{} ✨", ver)
            }
        }
        ("manual_install", _) => if zh { "查看手动安装说明" } else { "View installation instructions" }.into(),
        ("installer_ready", Some(ver)) => {
            if zh {
                format!("立即更新并重启 (v{})", ver)
            } else {
                format!("Update & restart (v{})", ver)
            }
        }
        ("available" | "downloading_installer", Some(ver)) => {
            if zh {
                format!("升级至 v{}…", ver)
            } else {
                format!("Update to v{}…", ver)
            }
        }
        ("waiting_for_tasks", Some(ver)) => {
            if zh {
                format!("等待任务收尾后换上 v{}", ver)
            } else {
                format!("Waiting for tasks → v{}", ver)
            }
        }
        _ => {
            if zh {
                "检查更新…".to_string()
            } else {
                "Check for updates…".to_string()
            }
        }
    }
}

pub fn append_reload_cache_buster(route: &str) -> String {
    let base = if route.starts_with('/') && !route.starts_with("//") {
        route
    } else {
        "/chat"
    };
    let millis = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(1);
    let Ok(mut parsed) = url::Url::parse(&format!("http://127.0.0.1{}", base)) else {
        return base.to_string();
    };
    let existing: Vec<(String, String)> = parsed
        .query_pairs()
        .filter(|(k, _)| k != "_desktop_reload")
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    parsed.set_query(None);
    {
        let mut qp = parsed.query_pairs_mut();
        for (k, v) in existing {
            qp.append_pair(&k, &v);
        }
        qp.append_pair("_desktop_reload", &millis.to_string());
    }
    match parsed.query() {
        Some(q) if !q.is_empty() => format!("{}?{}", parsed.path(), q),
        _ => parsed.path().to_string(),
    }
}

fn format_status_label(zh: bool, total_unread: u64) -> String {
    if zh {
        if total_unread > 0 {
            format!("Crewden 常驻在线（{} 条未读）", total_unread)
        } else {
            "Crewden 常驻在线".to_string()
        }
    } else if total_unread > 0 {
        format!("Crewden Online ({} unread)", total_unread)
    } else {
        "Crewden Online".to_string()
    }
}

fn format_tray_tooltip(zh: bool, total_unread: u64) -> String {
    if total_unread == 0 {
        return "Crewden Desktop".to_string();
    }
    if zh {
        format!("Crewden Desktop（{} 条未读）", total_unread)
    } else {
        format!("Crewden Desktop ({} unread)", total_unread)
    }
}

pub(crate) fn is_loopback_host_url(url: &url::Url, expected_port: Option<u16>) -> bool {
    url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && expected_port.map(|port| url.port() == Some(port)).unwrap_or(true)
}

impl TauriUiCoordinator {
    pub fn bind_app(&self, handle: AppHandle, port: u16, boot_nonce: String) {
        *self.app_handle.lock().unwrap() = Some(handle);
        *self.bootstrap_base.lock().unwrap() = Some((port, boot_nonce));
    }

    pub fn set_window_focused(&self, visible_and_focused: bool) {
        let mut attn = self.attention.write().unwrap();
        attn.visible_and_focused = visible_and_focused;
        if visible_and_focused {
            attn.window_visible = true;
        }
    }

    pub fn set_window_hidden(&self) {
        let mut attn = self.attention.write().unwrap();
        attn.window_visible = false;
        attn.visible_and_focused = false;
    }

    pub fn set_window_shown(&self) {
        let mut attn = self.attention.write().unwrap();
        attn.window_visible = true;
        attn.visible_and_focused = true;
    }

    pub fn set_current_route(&self, route: String) {
        self.attention.write().unwrap().current_route = route;
    }

    pub(crate) fn expected_loopback_port(&self) -> Option<u16> {
        self.bootstrap_base.lock().unwrap().as_ref().map(|(p, _)| *p)
    }

    pub(crate) fn build_bootstrap_url(&self, next_route: &str) -> Option<url::Url> {
        self.build_bootstrap_url_with_cache_bust(next_route, None)
    }

    pub(crate) fn build_bootstrap_url_with_cache_bust(
        &self,
        next_route: &str,
        cache_bust: Option<&str>,
    ) -> Option<url::Url> {
        let (port, ref nonce) = (*self.bootstrap_base.lock().unwrap()).clone()?;
        let mut u = url::Url::parse(&format!("http://127.0.0.1:{}{}", port, desktop_http::BOOTSTRAP.path)).ok()?;
        desktop_http::BootstrapQuery {
            nonce: nonce.clone(),
            next: Some(if next_route.starts_with('/') { next_route } else { "/chat" }.into()),
            _cb: cache_bust.filter(|value| !value.is_empty()).map(str::to_owned),
        }.append_to(&mut u);
        Some(u)
    }

    pub fn ensure_main_window(
        &self,
        app: &AppHandle,
        target_route: Option<&str>,
    ) -> Result<Window, String> {
        if self.explicit_quit.load(Ordering::SeqCst) {
            return Err("Desktop is quitting".into());
        }
        #[cfg(target_os = "macos")]
        {
            let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
        }

        let effective_route = self
            .pending_route
            .lock()
            .unwrap()
            .clone()
            .or_else(|| target_route.map(str::to_string));

        if let Some(win) = app.get_window(MAIN_WINDOW_LABEL) {
            let _ = win.show();
            if win.is_minimized().unwrap_or(false) {
                let _ = win.unminimize();
            }
            let _ = win.set_focus();
            if let Some(ref route) = effective_route {
                self.set_current_route(route.clone());
                if let Ok(encoded) = serde_json::to_string(route) {
                    let js = format!(
                        "if (window.{ready}) {{ window.dispatchEvent(new CustomEvent('{event}', {{ detail: {0} }})); }} else if (window.location.origin.startsWith('http://127.0.0.1:')) {{ window.location.assign({0}); }}",
                        encoded, ready = desktop_http::SHELL_READY, event = desktop_http::WINDOW_NAVIGATE
                    );
                    if let Some(wv) = app.get_webview(MAIN_WEBVIEW_LABEL) {
                        let _ = wv.eval(&js);
                    }
                }
            }
            self.set_window_shown();
            return Ok(win);
        }

        if let Some(host_state) = app.try_state::<Arc<HostSharedState>>() {
            let storage_key = host_state.host_config.read().unwrap().storage_key();
            let _ = reconcile_webview_ui_cache(
                &host_state.paths,
                &storage_key,
                host_state.dev_repo_root.as_deref(),
                host_state.seed_archives_dir.as_deref(),
            );
        }

        let initial_route = effective_route.as_deref().unwrap_or("/chat");
        let url = self
            .build_bootstrap_url(initial_route)
            .ok_or_else(|| "桌面本地回环引导地址尚未初始化".to_string())?;
        self.set_current_route(initial_route.to_string());
        let expected_port = self.bootstrap_base.lock().unwrap().as_ref().map(|(p, _)| *p);
        let paths_for_nav = app.try_state::<Arc<HostSharedState>>().map(|s| s.paths.clone());
        let paths_for_log = paths_for_nav.clone();
        let paths_for_new_win = paths_for_nav.clone();
        let coord_for_new_win = app.state::<Arc<TauriUiCoordinator>>().inner().clone();

        let win_builder = WindowBuilder::new(app, MAIN_WINDOW_LABEL)
            .title("Crewden")
            .inner_size(1280.0, 840.0)
            .prevent_overflow()
            .visible(true)
            .focused(true);
        #[cfg(target_os = "windows")]
        let win_builder = win_builder.center();
        let win = win_builder.build().map_err(|e| {
            let msg = format!("无法创建主窗口（窗口初始化失败）：{}", e);
            append_host_log(paths_for_log.as_ref(), "ERROR", &msg);
            msg
        })?;

        #[cfg(target_os = "macos")]
        if let Err(e) = crate::macos_window_host::install_webview_host_content_view(&win) {
            let _ = win.close();
            let msg = format!("无法初始化 macOS 主窗口视图容器：{}", e);
            append_host_log(paths_for_log.as_ref(), "ERROR", &msg);
            return Err(msg);
        }

        let main_wv_builder = WebviewBuilder::new(MAIN_WEBVIEW_LABEL, WebviewUrl::External(url))
            // Let the chat and thread drop zones receive DOM File events on both desktop platforms,
            // and disable WebView2 built-in zoom hotkeys so all zoom goes through host state.
            .disable_drag_drop_handler()
            .zoom_hotkeys_enabled(false)
            .auto_resize();
        #[cfg(target_os = "windows")]
        let main_wv_builder = main_wv_builder.data_directory(
            app.state::<Arc<HostSharedState>>().paths.webview_data_dir.clone(),
        );
        let main_wv_builder = main_wv_builder
            .on_navigation(move |nav_url| {
                if matches!(nav_url.scheme(), "about" | "blob")
                    || is_loopback_host_url(nav_url, expected_port)
                {
                    return true;
                }
                if matches!(nav_url.scheme(), "http" | "https") {
                    if let Some(ref paths) = paths_for_nav {
                        let _ = open_external_url(paths, nav_url.as_str());
                    }
                }
                false
            })
            .on_new_window(move |win_url, _features| {
                if is_loopback_host_url(&win_url, expected_port) {
                    let route = match win_url.query() {
                        Some(q) if !q.is_empty() => format!("{}?{}", win_url.path(), q),
                        _ => win_url.path().to_string(),
                    };
                    if route.starts_with('/') {
                        coord_for_new_win.activate_route(&route);
                    }
                    return NewWindowResponse::Deny;
                }
                if matches!(win_url.scheme(), "http" | "https") {
                    if let Some(ref paths) = paths_for_new_win {
                        let _ = open_external_url(paths, win_url.as_str());
                    }
                }
                NewWindowResponse::Deny
            });

        let initial_size = win
            .inner_size()
            .ok()
            .map(|phys| {
                let scale = win.scale_factor().unwrap_or(1.0);
                LogicalSize::new(
                    (phys.width as f64 / scale).max(1.0),
                    (phys.height as f64 / scale).max(1.0),
                )
            })
            .unwrap_or_else(|| LogicalSize::new(1280.0, 840.0));
        win.add_child(main_wv_builder, LogicalPosition::new(0.0, 0.0), initial_size)
            .map_err(|e| {
                let msg = format!("无法创建主界面视图（WebView 初始化失败）：{}", e);
                append_host_log(paths_for_log.as_ref(), "ERROR", &msg);
                msg
            })?;

        let initial_zoom = *self.display_zoom_percent.lock().unwrap();
        if let Some(wv) = app.get_webview(MAIN_WEBVIEW_LABEL) {
            crate::display_zoom::apply_zoom_to_webview(&wv, initial_zoom);
        }

        let minimum = MainWindowMinimum::default();
        let _ = minimum.update(&win);

        // Apply any unread count accumulated while running silently in `--background` mode.
        let current_unread = *self.tray_unread.lock().unwrap();
        let _ = win.set_badge_count(if current_unread > 0 {
            Some(current_unread as i64)
        } else {
            None
        });

        let state_for_hide = app.try_state::<Arc<HostSharedState>>().map(|s| s.inner().clone());
        let coord_clone = app.state::<Arc<TauriUiCoordinator>>().inner().clone();
        let app_for_window = app.clone();
        win.on_window_event(move |event| match event {
            WindowEvent::Moved(_) | WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
                if let Some(window) = app_for_window.get_window(MAIN_WINDOW_LABEL) {
                    let _ = minimum.update(&window);
                }
            }
            WindowEvent::CloseRequested { api, .. } => {
                if !coord_clone.explicit_quit.load(Ordering::SeqCst) {
                    api.prevent_close();
                    if let Some(ref handle) = *coord_clone.app_handle.lock().unwrap() {
                        if let Some(w) = handle.get_window(MAIN_WINDOW_LABEL) {
                            let _ = w.hide();
                        }
                    }
                    coord_clone.set_window_hidden();
                    if let Some(ref st) = state_for_hide {
                        crate::updater::maybe_auto_apply_when_hidden(st);
                    }
                }
            }
            WindowEvent::Focused(focused) => {
                coord_clone.set_window_focused(*focused);
            }
            _ => {}
        });

        self.set_window_shown();
        Ok(win)
    }

    pub fn ensure_main_window_or_report(&self, app: &AppHandle, target_route: Option<&str>) {
        if self.explicit_quit.load(Ordering::SeqCst) { return; }
        if let Err(err) = self.ensure_main_window(app, target_route) {
            let paths = app
                .try_state::<Arc<HostSharedState>>()
                .map(|s| s.paths.clone());
            let log_path = append_host_log(paths.as_ref(), "ERROR", &err);
            show_fatal_startup_dialog_async(err, log_path);
        }
    }
}

impl DesktopUiBridge for TauriUiCoordinator {
    fn window_attention(&self) -> WindowAttentionState {
        let mut attention = self.attention.read().unwrap().clone();
        let app = self.app_handle.lock().unwrap().clone();
        if let Some(window) = app.and_then(|app| app.get_window(MAIN_WINDOW_LABEL)) {
            // Focus events alone can leave a stale "focused" snapshot after an OS app switch
            // or minimization. Notification decisions must use the actual native window.
            if let (Ok(visible), Ok(minimized), Ok(focused)) =
                (window.is_visible(), window.is_minimized(), window.is_focused())
            {
                attention.window_visible = visible && !minimized;
                attention.visible_and_focused = attention.window_visible && focused;
            }
        }
        attention
    }

    fn set_unsaved_form(&self, dirty: bool) {
        self.attention.write().unwrap().has_unsaved_form = dirty;
    }

    fn set_window_visibility(&self, visible: bool) {
        if visible {
            self.set_window_shown();
        } else {
            self.set_window_hidden();
        }
    }

    fn updater_state_changed(&self, phase: &str, target_version: Option<&str>, auto_update: bool) {
        *self.updater_phase.lock().unwrap() = phase.to_string();
        *self.updater_target_version.lock().unwrap() = target_version.map(str::to_string);
        let zh = self.locale.lock().unwrap().starts_with("zh");
        let label = format_update_menu_label(zh, phase, target_version);
        let items = self.menu_items.lock().unwrap().clone();
        let Some(app) = self.app_handle.lock().unwrap().clone() else {
            return;
        };
        let app_clone = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(m) = items {
                let _ = m.check_update.set_text(&label);
                let _ = m.auto_update.set_checked(auto_update);
            }
            if let Some(wv) = app_clone.get_webview(MAIN_WEBVIEW_LABEL) {
                let _ = wv.eval(&format!("window.dispatchEvent(new CustomEvent('{}'));", desktop_http::WINDOW_UPDATER));
            }
        });
    }

    fn update_current_route(&self, route: &str) -> Option<String> {
        if !route.starts_with('/') {
            return None;
        }
        if let Some(target) = self.pending_route.lock().unwrap().take() {
            if target != route {
                self.set_current_route(target.clone());
                return Some(target);
            }
        }
        self.set_current_route(route.to_string());
        None
    }

    fn update_unread_badge(&self, total_unread: u64) {
        *self.tray_unread.lock().unwrap() = total_unread;
        let zh = self.locale.lock().unwrap().starts_with("zh");
        let Some(app) = self.app_handle.lock().unwrap().clone() else {
            return;
        };
        let app_clone = app.clone();
        let status_item = self.status_item.lock().unwrap().clone();
        let tray_icon = self.tray_icon.lock().unwrap().clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(win) = app_clone.get_window(MAIN_WINDOW_LABEL) {
                let badge = if total_unread > 0 {
                    Some(total_unread as i64)
                } else {
                    None
                };
                let _ = win.set_badge_count(badge);
            }
            if let Some(item) = status_item {
                let _ = item.set_text(format_status_label(zh, total_unread));
            }
            if let Some(tray) = tray_icon {
                let _ = tray.set_tooltip(Some(format_tray_tooltip(zh, total_unread)));
            }
        });
    }

    fn login_autostart_changed(&self, enabled: bool) {
        let item = self.autostart_item.lock().unwrap().clone();
        let Some(app) = self.app_handle.lock().unwrap().clone() else {
            if let Some(item) = item {
                let _ = item.set_checked(enabled);
            }
            return;
        };
        let app_clone = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(item) = item {
                let _ = item.set_checked(enabled);
            }
            if let Some(wv) = app_clone.get_webview(MAIN_WEBVIEW_LABEL) {
                let _ = wv.eval(&format!(
                    "window.dispatchEvent(new Event('{}'))",
                    desktop_http::WINDOW_AUTOSTART
                ));
            }
        });
    }

    fn set_locale(&self, locale: &str) {
        let normalized = if locale.trim().to_ascii_lowercase().starts_with("en") {
            "en".to_string()
        } else {
            "zh".to_string()
        };
        *self.locale.lock().unwrap() = normalized.clone();
        let zh = normalized == "zh";
        let total_unread = *self.tray_unread.lock().unwrap();
        let Some(app) = self.app_handle.lock().unwrap().clone() else {
            return;
        };
        let status_item = self.status_item.lock().unwrap().clone();
        let tray_icon = self.tray_icon.lock().unwrap().clone();
        let items = self.menu_items.lock().unwrap().clone();
        #[cfg(target_os = "macos")]
        let zoom_menu = self.display_zoom_menu.lock().unwrap().clone();
        let upd_phase = self.updater_phase.lock().unwrap().clone();
        let upd_target = self.updater_target_version.lock().unwrap().clone();
        let _ = app.run_on_main_thread(move || {
            #[cfg(target_os = "macos")]
            if let Some(handles) = zoom_menu {
                crate::display_zoom::update_menu_locale(&handles, zh);
            }
            if let Some(status) = status_item {
                let _ = status.set_text(format_status_label(zh, total_unread));
            }
            if let Some(tray) = tray_icon {
                let _ = tray.set_tooltip(Some(format_tray_tooltip(zh, total_unread)));
            }
            if let Some(m) = items {
                let _ = m.open_main.set_text(if zh { "打开主窗口" } else { "Open Crewden" });
                let _ = m.open_nodes.set_text(if zh { "节点与运行设置…" } else { "Nodes & local settings…" });
                let _ = m.check_update.set_text(format_update_menu_label(zh, &upd_phase, upd_target.as_deref()));
                let _ = m.auto_update.set_text(if zh { "自动保持最新" } else { "Keep Crewden up to date" });
                let _ = m.start_node.set_text(if zh { "启动本机后台节点" } else { "Start local node" });
                let _ = m.restart_node.set_text(if zh { "重启本机后台节点" } else { "Restart local node" });
                let _ = m.stop_node.set_text(if zh { "停止本机后台节点" } else { "Stop local node" });
                let _ = m.autostart.set_text(if zh { "开机登录自启" } else { "Start at login" });
                let _ = m.quit.set_text(if zh { "退出 Crewden" } else { "Quit Crewden" });
            }
        });
    }

    fn activate_route(&self, target_route: &str) {
        if target_route.starts_with('/') {
            *self.pending_route.lock().unwrap() = Some(target_route.to_string());
            self.set_current_route(target_route.to_string());
        }
        let Some(app) = self.app_handle.lock().unwrap().clone() else {
            return;
        };

        let coord = app.state::<Arc<TauriUiCoordinator>>().inner().clone();
        let app_clone = app.clone();
        let _ = app.run_on_main_thread(move || {
            coord.ensure_main_window_or_report(&app_clone, None);
        });
    }

    fn clear_session_navigation(&self) {
        self.pending_route.lock().unwrap().take();
        self.attention.write().unwrap().current_route.clear();
    }

    fn focus_window(&self) {
        let Some(app) = self.app_handle.lock().unwrap().clone() else {
            return;
        };
        let coord = app.state::<Arc<TauriUiCoordinator>>().inner().clone();
        let app_clone = app.clone();
        let _ = app.run_on_main_thread(move || {
            coord.ensure_main_window_or_report(&app_clone, None);
        });
    }

    fn notify_host_context_updated(&self) {
        let Some(app) = self.app_handle.lock().unwrap().clone() else {
            return;
        };
        let app_clone = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(wv) = app_clone.get_webview(MAIN_WEBVIEW_LABEL) {
                let _ = wv.eval(&format!("window.dispatchEvent(new CustomEvent('{}'));", desktop_http::WINDOW_CONTEXT));
            }
        });
    }

    fn apply_display_zoom(&self, zoom_percent: u16) {
        let clamped = crate::display_zoom::clamp_display_zoom(zoom_percent);
        *self.display_zoom_percent.lock().unwrap() = clamped;
        let Some(app) = self.app_handle.lock().unwrap().clone() else {
            return;
        };
        #[cfg(target_os = "macos")]
        let zoom_menu = self.display_zoom_menu.lock().unwrap().clone();
        let app_clone = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(wv) = app_clone.get_webview(MAIN_WEBVIEW_LABEL) {
                let applied = crate::display_zoom::apply_zoom_to_webview(&wv, clamped);
                let _ = wv.eval(&format!(
                    "window.{}={};window.dispatchEvent(new CustomEvent('{}',{{detail:{{zoom_percent:{}}}}}));",
                    crate::display_zoom::DISPLAY_ZOOM_GLOBAL,
                    applied,
                    desktop_http::WINDOW_ZOOM,
                    applied,
                ));
            }
            #[cfg(target_os = "macos")]
            if let Some(handles) = zoom_menu {
                crate::display_zoom::update_menu_enabled(&handles, clamped);
            }
        });
    }

    fn reload_webview(&self, target_route: Option<&str>) {
        let Some(app) = self.app_handle.lock().unwrap().clone() else {
            return;
        };
        let preserved = match target_route {
            Some(explicit) if explicit.starts_with('/') => explicit.to_string(),
            _ => {
                let current = self.attention.read().unwrap().current_route.clone();
                if current.starts_with('/') {
                    current
                } else {
                    "/chat".to_string()
                }
            }
        };
        let busted_route = append_reload_cache_buster(&preserved);
        let bust = random_hex_token(8);
        let boot_url = self.build_bootstrap_url_with_cache_bust(&busted_route, Some(&bust));
        let zoom = *self.display_zoom_percent.lock().unwrap();
        let app_clone = app.clone();
        let _ = app.run_on_main_thread(move || {
            crate::image_viewer_window::close_image_viewer_window(&app_clone);
            if let Some(wv) = app_clone.get_webview(MAIN_WEBVIEW_LABEL) {
                crate::display_zoom::apply_zoom_to_webview(&wv, zoom);
                if let Some(url) = boot_url {
                    let navigated_via_js = serde_json::to_string(url.as_str())
                        .ok()
                        .map(|encoded| {
                            wv.eval(&format!(
                                "window.dispatchEvent(new Event('{}')); window.location.replace({});",
                                desktop_http::WINDOW_RELOAD, encoded
                            ))
                            .is_ok()
                        })
                        .unwrap_or(false);
                    if !navigated_via_js {
                        let _ = wv.navigate(url);
                    }
                } else {
                    let _ = wv.eval(&format!("window.dispatchEvent(new Event('{}')); window.location.reload();", desktop_http::WINDOW_RELOAD));
                }
            }
        });
    }

    fn open_image_viewer_window(&self, viewer_id: &str, title: &str) {
        let Some(app) = self.app_handle.lock().unwrap().clone() else {
            return;
        };
        let coord = app.state::<Arc<TauriUiCoordinator>>().inner().clone();
        let app_clone = app.clone();
        let vid = viewer_id.to_string();
        let title_owned = title.to_string();
        // Run off the main thread: Tauri's `WebviewWindowBuilder::build()` dispatches
        // `Message::CreateWindow` to the main event loop and synchronously awaits completion,
        // so invoking it inside `run_on_main_thread` would deadlock the event loop.
        tauri::async_runtime::spawn_blocking(move || {
            if let Err(err) = crate::image_viewer_window::ensure_image_viewer_window(
                &coord,
                &app_clone,
                &vid,
                &title_owned,
            ) {
                let paths = app_clone
                    .try_state::<Arc<HostSharedState>>()
                    .map(|s| s.paths.clone());
                append_host_log(paths.as_ref(), "ERROR", &format!("open_image_viewer_window failed: {}", err));
            }
        });
    }

    fn close_image_viewer_window(&self) {
        let Some(app) = self.app_handle.lock().unwrap().clone() else {
            return;
        };
        let app_clone = app.clone();
        let _ = app.run_on_main_thread(move || {
            crate::image_viewer_window::close_image_viewer_window(&app_clone);
        });
    }
}

pub fn install_system_tray(
    app: &AppHandle,
    coord: Arc<TauriUiCoordinator>,
    host_state: Arc<HostSharedState>,
) -> Result<(), String> {
    let status = MenuItem::with_id(app, "status", "Crewden 常驻在线", false, None::<&str>)
        .map_err(|e| e.to_string())?;
    let open_main = MenuItem::with_id(app, "open_main", "打开主窗口", true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let open_nodes = MenuItem::with_id(app, "open_nodes", "节点与运行设置…", true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let sep_upd = PredefinedMenuItem::separator(app).map_err(|e| e.to_string())?;
    let check_update = MenuItem::with_id(app, "check_update", "检查更新…", true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let initial_auto_update = crate::updater::read_updater_prefs(&host_state.paths).auto_update;
    let auto_update = CheckMenuItem::with_id(
        app,
        "toggle_auto_update",
        "自动保持最新",
        true,
        initial_auto_update,
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    let sep1 = PredefinedMenuItem::separator(app).map_err(|e| e.to_string())?;
    let start_node = MenuItem::with_id(app, "node_start", "启动本机后台节点", true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let restart_node = MenuItem::with_id(app, "node_restart", "重启本机后台节点", true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let stop_node = MenuItem::with_id(app, "node_stop", "停止本机后台节点", true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let initial_auto = get_desktop_login_autostart(&host_state.paths);
    let autostart = CheckMenuItem::with_id(
        app,
        "toggle_autostart",
        "开机登录自启",
        true,
        initial_auto,
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    let sep2 = PredefinedMenuItem::separator(app).map_err(|e| e.to_string())?;
    let quit = MenuItem::with_id(app, "quit", "退出 Crewden", true, None::<&str>)
        .map_err(|e| e.to_string())?;

    *coord.status_item.lock().unwrap() = Some(status.clone());
    *coord.autostart_item.lock().unwrap() = Some(autostart.clone());
    *coord.menu_items.lock().unwrap() = Some(TrayMenuItems {
        open_main: open_main.clone(),
        open_nodes: open_nodes.clone(),
        check_update: check_update.clone(),
        auto_update: auto_update.clone(),
        start_node: start_node.clone(),
        restart_node: restart_node.clone(),
        stop_node: stop_node.clone(),
        autostart: autostart.clone(),
        quit: quit.clone(),
    });

    let menu = Menu::with_items(
        app,
        &[
            &status,
            &open_main,
            &open_nodes,
            &sep_upd,
            &check_update,
            &auto_update,
            &sep1,
            &start_node,
            &restart_node,
            &stop_node,
            &autostart,
            &sep2,
            &quit,
        ],
    )
    .map_err(|e| e.to_string())?;

    let (icon_bytes, use_template) = tray_icon_bytes_and_template(std::env::consts::OS);
    let icon = Image::from_bytes(icon_bytes).map_err(|e| e.to_string())?;
    let coord_for_menu = coord.clone();
    let coord_for_click = coord.clone();
    let state_for_menu = host_state.clone();

    let built_tray = TrayIconBuilder::with_id("crewden-tray")
        .icon(icon)
        .icon_as_template(use_template)
        .tooltip("Crewden Desktop")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(move |tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                coord_for_click.ensure_main_window_or_report(tray.app_handle(), None);
            }
        })
        .on_menu_event(move |app_handle, event| {
            match event.id().as_ref() {
                "open_main" => {
                    coord_for_menu.ensure_main_window_or_report(app_handle, None);
                }
                "open_nodes" => {
                    coord_for_menu.ensure_main_window_or_report(app_handle, Some("/settings/nodes"));
                }
                "check_update" => {
                    let st = state_for_menu.clone();
                    let coord_u = coord_for_menu.clone();
                    let app_u = app_handle.clone();
                    let phase = coord_for_menu.updater_phase.lock().unwrap().clone();
                    tauri::async_runtime::spawn(async move {
                        match phase.as_str() {
                            "ready_to_switch" => {
                                let _ = crate::updater::apply_desktop_update(st, None).await;
                            }
                            "manual_install" => {
                                let _ = coord_u.ensure_main_window(&app_u, Some("/settings/general"));
                            }
                            "installer_ready" => {
                                let result = crate::updater::open_downloaded_installer(st).await;
                                if result.is_err() || result.is_ok_and(|s| s.error_code.is_some()) {
                                    let _ = coord_u.ensure_main_window(&app_u, Some("/settings/general"));
                                }
                            }
                            "available" => {
                                let _ = coord_u.ensure_main_window(&app_u, Some("/settings/general"));
                                let _ = crate::updater::apply_desktop_update(st, None).await;
                            }
                            _ => {
                                let _ = coord_u.ensure_main_window(&app_u, Some("/settings/general"));
                                let _ = crate::updater::check_for_updates(st, true).await;
                            }
                        }
                    });
                }
                "toggle_auto_update" => {
                    let st = state_for_menu.clone();
                    let next = !crate::updater::read_updater_prefs(&st.paths).auto_update;
                    tauri::async_runtime::spawn(async move {
                        let _ = crate::updater::set_auto_update_preference(st, next).await;
                    });
                }
                "node_start" | "node_restart" | "node_stop" => {
                    let action = match event.id().as_ref() {
                        "node_start" => "start",
                        "node_restart" => "restart",
                        _ => "stop",
                    };
                    spawn_tray_lifecycle_action(state_for_menu.clone(), action);
                }
                "toggle_autostart" => {
                    spawn_tray_login_toggle(state_for_menu.clone());
                }
                "quit" => {
                    coord_for_menu.quit_after_history(app_handle,state_for_menu.clone());
                }
                _ => {}
            }
        })
        .build(app)
        .map_err(|e| e.to_string())?;

    *coord.tray_icon.lock().unwrap() = Some(built_tray);
    Ok(())
}

fn execute_tray_lifecycle_action(state: &HostSharedState, action: &str) -> Result<(), String> {
    let (storage_key, runtime_origin, owner) = {
        let config = state.host_config.read().unwrap();
        let key = config.storage_key();
        let sessions = state.sessions.read().unwrap();
        let owner = sessions
            .by_origin
            .get(&key)
            .map(|s| s.owner_id.clone())
            .filter(|id| !id.trim().is_empty());
        (key, config.runtime_im_origin(), owner)
    };
    let Some(owner) = owner else {
        return Err("请先登录本机节点所属账号".into());
    };
    let lock = state.node_lifecycle_lock(&storage_key);
    let _guard = lock.lock().unwrap();
    let bundle = resolve_active_bundle(
        &state.paths,
        &storage_key,
        state.dev_repo_root.as_deref(),
    )?;
    let out = run_local_admin_sync(
        &state.paths,
        &bundle,
        &runtime_origin,
        LocalAdminCommand::Lifecycle,
        Some(&owner),
        None,
        Some(&json!({ "action": action })),
        Some(&storage_key),
    );
    state.ui_bridge.notify_host_context_updated();
    match out {
        Ok(res) if res.ok => Ok(()),
        Ok(res) => Err(res.body["detail"]
            .as_str()
            .unwrap_or("本机后台节点操作失败")
            .to_owned()),
        Err(err) => Err(err),
    }
}

fn spawn_tray_lifecycle_action(state: Arc<HostSharedState>, action: &'static str) {
    std::thread::spawn(move || {
        if let Err(error) = execute_tray_lifecycle_action(&state, action) {
            append_host_log(
                Some(&state.paths),
                "WARN",
                &format!("Tray node {action} failed: {error}"),
            );
            show_error_dialog(&error);
        }
    });
}

fn execute_tray_login_toggle(state: &HostSharedState) -> Result<(), String> {
    let (storage_key, runtime_origin) = {
        let cfg = state.host_config.read().unwrap();
        (cfg.storage_key(), cfg.runtime_im_origin())
    };
    let owner = state
        .sessions
        .read()
        .unwrap()
        .by_origin
        .get(&storage_key)
        .map(|s| s.owner_id.clone())
        .filter(|id| !id.trim().is_empty());
    let lock = state.node_lifecycle_lock(&storage_key);
    let _guard = lock.lock().unwrap();
    let enabled = !get_desktop_login_autostart(&state.paths);
    let result = (|| -> Result<(), String> {
        if !state.paths.desktop_active_path(&storage_key)?.is_file() {
            let result = register_login(state, enabled);
            state
                .ui_bridge
                .login_autostart_changed(get_desktop_login_autostart(&state.paths));
            return result;
        }
        let Some(owner) = owner.as_deref() else {
            return Err("请先登录本机节点所属账号".into());
        };
        let bundle = resolve_active_bundle(
            &state.paths,
            &storage_key,
            state.dev_repo_root.as_deref(),
        )?;
        let out = set_managed_login(
            state,
            &bundle,
            &storage_key,
            &runtime_origin,
            owner,
            None,
        )?;
        if out.ok {
            Ok(())
        } else {
            Err(out.body["detail"]
                .as_str()
                .unwrap_or("本机设置失败")
                .to_owned())
        }
    })();
    if result.is_err() {
        state
            .ui_bridge
            .login_autostart_changed(get_desktop_login_autostart(&state.paths));
    }
    result
}

fn spawn_tray_login_toggle(state: Arc<HostSharedState>) {
    std::thread::spawn(move || {
        if let Err(error) = execute_tray_login_toggle(&state) {
            append_host_log(
                Some(&state.paths),
                "WARN",
                &format!("Tray autostart toggle failed: {error}"),
            );
            show_error_dialog(&error);
        }
    });
}

pub(crate) fn tray_icon_bytes_and_template(target_os: &str) -> (&'static [u8], bool) {
    if target_os == "macos" {
        (TRAY_TEMPLATE_PNG, true)
    } else {
        (TRAY_COLOR_PNG, false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn main_window_minimum_fits_the_usable_display_at_its_scale() {
        let inner = PhysicalSize::new(1200, 800);
        let outer = PhysicalSize::new(1216, 839);
        assert_eq!(
            minimum_content_size(PhysicalSize::new(1920, 1040), 1.0, outer, inner),
            PhysicalSize::new(900, 600)
        );
        assert_eq!(
            minimum_content_size(PhysicalSize::new(1920, 1040), 1.5, outer, inner),
            PhysicalSize::new(1350, 900)
        );
        assert_eq!(
            minimum_content_size(PhysicalSize::new(1280, 720), 1.5, outer, inner),
            PhysicalSize::new(1264, 681)
        );
    }

    #[test]
    fn windows_tray_icon_uses_colorful_brand_rgba_while_macos_keeps_template() {
        let (mac_bytes, mac_template) = tray_icon_bytes_and_template("macos");
        assert!(mac_template);
        let mac_img = Image::from_bytes(mac_bytes).unwrap();
        assert!(mac_img.width() > 0 && mac_img.height() > 0);

        let (win_bytes, win_template) = tray_icon_bytes_and_template("windows");
        assert!(!win_template);
        let win_img = Image::from_bytes(win_bytes).unwrap();
        let colorful_pixels = win_img
            .rgba()
            .chunks_exact(4)
            .filter(|px| px[3] > 32 && (px[0] != px[1] || px[1] != px[2]))
            .count();
        assert!(
            colorful_pixels > 100,
            "Windows tray icon must use colorful brand RGBA pixels instead of pure black monochrome silhouette, got {colorful_pixels} colorful pixels"
        );
    }

    #[test]
    fn bootstrap_url_supports_cache_bust_nonce_while_preserving_target_route() {
        let coord = TauriUiCoordinator::default();
        *coord.bootstrap_base.lock().unwrap() = Some((19876, "boot-nonce-1".to_string()));
        let normal = coord.build_bootstrap_url("/settings/nodes").unwrap();
        assert_eq!(
            normal.as_str(),
            "http://127.0.0.1:19876/desktop/bootstrap?nonce=boot-nonce-1&next=%2Fsettings%2Fnodes"
        );
        let busted = coord
            .build_bootstrap_url_with_cache_bust("/settings/nodes", Some("reload123"))
            .unwrap();
        assert!(busted.as_str().contains("_cb=reload123"), "{busted}");
        assert!(busted.as_str().contains("next=%2Fsettings%2Fnodes"), "{busted}");
    }

    #[derive(Default)]
    struct RecordingTrayBridge {
        autostart_updates: Mutex<Vec<bool>>,
        context_updates: Mutex<u64>,
    }

    impl DesktopUiBridge for RecordingTrayBridge {
        fn login_autostart_changed(&self, enabled: bool) {
            self.autostart_updates.lock().unwrap().push(enabled);
        }

        fn notify_host_context_updated(&self) {
            *self.context_updates.lock().unwrap() += 1;
        }

        fn window_attention(&self) -> WindowAttentionState {
            WindowAttentionState::default()
        }

        fn update_current_route(&self, _route: &str) -> Option<String> {
            None
        }

        fn update_unread_badge(&self, _total_unread: u64) {}

        fn activate_route(&self, _target_route: &str) {}

        fn reload_webview(&self, _target_route: Option<&str>) {}
    }

    #[tokio::test]
    async fn tray_lifecycle_and_login_toggle_surface_errors_revert_checkmark_and_notify_context() {
        use crate::config::{
            write_private_json, DesktopCliOptions, DesktopPaths, StoredSessionEntry,
        };
        use crate::host_server::start_host_server_full;

        let tmp = tempfile::tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(tmp.path().join("iso")),
            ..Default::default()
        })
        .unwrap();
        let fake_repo = tmp.path().join("fake-repo");
        std::fs::create_dir_all(fake_repo.join("apps/node/lib")).unwrap();
        let mode_file = tmp.path().join("cli-mode.txt");
        let cli_script = format!(
            r#"const fs = require('node:fs');
const mode = fs.existsSync({mode:?}) ? fs.readFileSync({mode:?}, 'utf8').trim() : 'ok';
const sub = process.argv[3];
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', c => raw += c);
process.stdin.on('end', () => {{
  if (mode === 'supervise_fail' && sub === 'inspect') {{
    process.stdout.write(JSON.stringify({{ ok: false, status: 409, error_code: 'node_locked', message: '本机节点正在切换中' }}) + '\n');
    process.exit(2);
  }}
  if (mode === 'lifecycle_fail' && sub === 'lifecycle') {{
    process.stdout.write(JSON.stringify({{ ok: false, status: 409, error_code: 'not_managed', message: '请先连接本机节点' }}) + '\n');
    process.exit(2);
  }}
  if (sub === 'lifecycle') {{
    process.stdout.write(JSON.stringify({{ ok: true, status: 200, data: {{ ok: true, autostart: true, running: true, active_tasks: 0 }} }}) + '\n');
    return;
  }}
  process.stdout.write(JSON.stringify({{ ok: true, status: 200, data: {{ ownership: 'managed_online', node_id: 'n1', autostart: false, running: true, active_tasks: 0 }} }}) + '\n');
}});
"#,
            mode = mode_file.to_string_lossy()
        );
        std::fs::write(fake_repo.join("apps/node/lib/cli.js"), cli_script).unwrap();

        let origin = "https://team.example.com";
        let bridge = Arc::new(RecordingTrayBridge::default());
        let host = start_host_server_full(
            paths.clone(),
            Some(origin),
            None,
            Some(fake_repo),
            None,
            bridge.clone(),
        )
        .await
        .unwrap();

        // 1. Signed-out tray lifecycle returns explicit prompt instead of silent no-op.
        let signed_out_err = execute_tray_lifecycle_action(&host.state, "start").unwrap_err();
        assert_eq!(signed_out_err, "请先登录本机节点所属账号");

        // 2. Managed active pointer exists while signed out -> login toggle reverts CheckMenuItem checkmark.
        let active_path = paths.desktop_active_path(origin).unwrap();
        std::fs::create_dir_all(active_path.parent().unwrap()).unwrap();
        write_private_json(&active_path, &json!({ "managed_by": "crewden-desktop" })).unwrap();
        let toggle_signed_out = execute_tray_login_toggle(&host.state).unwrap_err();
        assert_eq!(toggle_signed_out, "请先登录本机节点所属账号");
        assert_eq!(*bridge.autostart_updates.lock().unwrap(), vec![false]);

        // 3. Sign in owner: failed Supervise precheck reverts CheckMenuItem checkmark and surfaces message.
        host.state.sessions.write().unwrap().by_origin.insert(
            origin.to_string(),
            StoredSessionEntry {
                user_id: "u-owner".to_string(),
                owner_id: "u-owner".to_string(),
                username: "owner".to_string(),
                refresh_token: "rt".to_string(),
                cached_user: None,
                updated_at: 1,
            },
        );
        bridge.autostart_updates.lock().unwrap().clear();
        std::fs::write(&mode_file, "supervise_fail").unwrap();
        let supervise_err = execute_tray_login_toggle(&host.state).unwrap_err();
        assert_eq!(supervise_err, "本机节点正在切换中");
        assert!(
            bridge
                .autostart_updates
                .lock()
                .unwrap()
                .iter()
                .all(|&v| !v)
                && !bridge.autostart_updates.lock().unwrap().is_empty(),
            "failed Supervise precheck must revert tray CheckMenuItem to actual autostart state"
        );

        // 4. Lifecycle failure surfaces detail & notifies context; success notifies context.
        std::fs::write(&mode_file, "lifecycle_fail").unwrap();
        let life_err = execute_tray_lifecycle_action(&host.state, "restart").unwrap_err();
        assert_eq!(life_err, "请先连接本机节点");
        assert_eq!(*bridge.context_updates.lock().unwrap(), 1);

        std::fs::write(&mode_file, "ok").unwrap();
        execute_tray_lifecycle_action(&host.state, "start").unwrap();
        assert_eq!(*bridge.context_updates.lock().unwrap(), 2);
    }
}
