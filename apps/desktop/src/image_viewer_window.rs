//! Independent native Tauri window lifecycle for Crewden Desktop chat image viewer.

use crate::config::append_host_log;
use crate::host_server::HostSharedState;
use crate::tray::{is_loopback_host_url, TauriUiCoordinator};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

pub(crate) const IMAGE_VIEWER_WINDOW_LABEL: &str = "image-viewer";

static IMAGE_VIEWER_WINDOW_LOCK: Mutex<()> = Mutex::new(());
static ACTIVE_WINDOW_GEN: AtomicU64 = AtomicU64::new(0);

const DEFAULT_VIEWER_WIDTH: f64 = 840.0;
const DEFAULT_VIEWER_HEIGHT: f64 = 580.0;
const MIN_VIEWER_WIDTH: f64 = 480.0;
const MIN_VIEWER_HEIGHT: f64 = 360.0;
#[cfg(target_os = "macos")]
const MACOS_TITLEBAR_HEIGHT_PT: f64 = 38.0;
#[cfg(target_os = "macos")]
const MACOS_TRAFFIC_LIGHTS_RESERVE_PT: f64 = 76.0;

#[cfg(target_os = "macos")]
mod macos_drag {
    use super::{MACOS_TITLEBAR_HEIGHT_PT, MACOS_TRAFFIC_LIGHTS_RESERVE_PT};
    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSApplication, NSEvent, NSEventMask};
    use std::cell::RefCell;
    use std::ptr::NonNull;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Once;
    use tauri::AppHandle;

    static ACTIVE_NS_WINDOW_PTR: AtomicUsize = AtomicUsize::new(0);
    thread_local! {
        static DRAG_MONITOR: RefCell<Option<Retained<AnyObject>>> = const { RefCell::new(None) };
    }
    static MONITOR_INIT: Once = Once::new();

    pub(super) fn set_active_ns_window(ptr: usize) {
        ACTIVE_NS_WINDOW_PTR.store(ptr, Ordering::SeqCst);
    }

    pub(super) fn clear_active_ns_window_if_matches(expected_ptr: usize) {
        if expected_ptr != 0 {
            let _ = ACTIVE_NS_WINDOW_PTR.compare_exchange(
                expected_ptr,
                0,
                Ordering::SeqCst,
                Ordering::SeqCst,
            );
        }
    }

    /// Return true on the main thread when the image viewer NSWindow is currently AppKit's key window.
    /// Avoids calling blocking Tauri getters (`is_focused` / `ns_window`) inside menu event callbacks.
    pub(crate) fn is_image_viewer_key_window() -> bool {
        let target_ptr = ACTIVE_NS_WINDOW_PTR.load(Ordering::SeqCst);
        if target_ptr == 0 {
            return false;
        }
        let Some(mtm) = MainThreadMarker::new() else {
            return false;
        };
        NSApplication::sharedApplication(mtm)
            .keyWindow()
            .is_some_and(|kw| Retained::as_ptr(&kw) as usize == target_ptr)
    }

    /// Install a process-wide main-thread LeftMouseDown monitor scoped strictly to `image-viewer`
    /// so macOS `TitleBarStyle::Overlay` supports native window dragging without exposing Tauri IPC.
    pub(super) fn install_drag_monitor(app: &AppHandle) {
        let app_c = app.clone();
        MONITOR_INIT.call_once(move || {
            let _ = app_c.run_on_main_thread(move || {
                let block = RcBlock::new(move |ev_ptr: NonNull<NSEvent>| -> *mut NSEvent {
                    let target_ptr = ACTIVE_NS_WINDOW_PTR.load(Ordering::SeqCst);
                    if target_ptr != 0 {
                        let ev: &NSEvent = unsafe { ev_ptr.as_ref() };
                        if let Some(mtm) = MainThreadMarker::new() {
                            if let Some(ev_win) = ev.window(mtm) {
                                if Retained::as_ptr(&ev_win) as usize == target_ptr {
                                    let content_h = ev_win
                                        .contentView()
                                        .map(|v| v.frame().size.height)
                                        .unwrap_or_else(|| ev_win.frame().size.height);
                                    let loc = ev.locationInWindow();
                                    if content_h > 0.0
                                        && loc.y >= content_h - MACOS_TITLEBAR_HEIGHT_PT
                                        && loc.y <= content_h
                                        && loc.x >= MACOS_TRAFFIC_LIGHTS_RESERVE_PT
                                    {
                                        if ev.clickCount() == 2 {
                                            ev_win.performZoom(None);
                                            return std::ptr::null_mut();
                                        }
                                        if ev.clickCount() == 1 {
                                            ev_win.performWindowDragWithEvent(ev);
                                            return std::ptr::null_mut();
                                        }
                                    }
                                }
                            }
                        }
                    }
                    ev_ptr.as_ptr()
                });

                if let Some(mon) = unsafe {
                    NSEvent::addLocalMonitorForEventsMatchingMask_handler(
                        NSEventMask::LeftMouseDown,
                        &block,
                    )
                } {
                    DRAG_MONITOR.with(|slot| {
                        *slot.borrow_mut() = Some(mon);
                    });
                }
            });
        });
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn is_image_viewer_key_window() -> bool {
    macos_drag::is_image_viewer_key_window()
}

/// Open or focus-reuse the independent native Desktop chat image viewer window.
pub(crate) fn ensure_image_viewer_window(
    coord: &TauriUiCoordinator,
    app: &AppHandle,
    viewer_id: &str,
    title: &str,
) -> Result<(), String> {
    let _guard = IMAGE_VIEWER_WINDOW_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if coord.explicit_quit.load(Ordering::SeqCst) {
        return Err("Desktop is quitting".into());
    }

    let next_route = format!("/image-viewer?viewer={}", viewer_id);

    if let Some(win) = app.get_webview_window(IMAGE_VIEWER_WINDOW_LABEL) {
        let _ = win.set_title(title);
        let _ = win.show();
        if win.is_minimized().unwrap_or(false) {
            let _ = win.unminimize();
        }
        let _ = win.set_focus();
        if let (Ok(encoded_id), Ok(encoded_route)) = (
            serde_json::to_string(viewer_id),
            serde_json::to_string(&next_route),
        ) {
            // Readiness-aware switch: dispatch event if React viewer is mounted, else navigate cleanly.
            let js = format!(
                "if (window.__CREWDEN_IMAGE_VIEWER_READY__) {{ window.dispatchEvent(new CustomEvent('crewden:image-viewer-updated', {{ detail: {{ viewerId: {0} }} }})); }} else if (window.location.origin.startsWith('http://127.0.0.1:')) {{ window.location.assign({1}); }}",
                encoded_id, encoded_route
            );
            let _ = win.eval(&js);
        }
        return Ok(());
    }

    let url = coord
        .build_bootstrap_url(&next_route)
        .ok_or_else(|| "桌面本地回环引导地址尚未初始化".to_string())?;
    let expected_port = coord.expected_loopback_port();
    let paths_for_log = app
        .try_state::<Arc<HostSharedState>>()
        .map(|s| s.paths.clone());

    let builder = WebviewWindowBuilder::new(
        app,
        IMAGE_VIEWER_WINDOW_LABEL,
        WebviewUrl::External(url),
    )
    .title(title)
    .inner_size(DEFAULT_VIEWER_WIDTH, DEFAULT_VIEWER_HEIGHT)
    .min_inner_size(MIN_VIEWER_WIDTH, MIN_VIEWER_HEIGHT)
    .resizable(true)
    .prevent_overflow()
    .visible(true)
    .focused(true)
    .disable_drag_drop_handler();

    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);

    #[cfg(target_os = "windows")]
    let builder = builder
        .center()
        .data_directory(app.state::<Arc<HostSharedState>>().paths.webview_data_dir.clone());

    let builder = builder
        .on_document_title_changed(|window, next_title| {
            let trimmed = next_title.trim();
            if !trimmed.is_empty() {
                let _ = window.set_title(trimmed);
            }
        })
        .on_navigation(move |nav_url| {
            matches!(nav_url.scheme(), "about" | "blob")
                || is_loopback_host_url(nav_url, expected_port)
        })
        .on_new_window(|_win_url, _features| NewWindowResponse::Deny);

    let win = builder.build().map_err(|e| {
        let msg = format!("无法创建独立看图窗口：{}", e);
        append_host_log(paths_for_log.as_ref(), "ERROR", &msg);
        msg
    })?;
    append_host_log(
        paths_for_log.as_ref(),
        "INFO",
        &format!("Opened image viewer window (viewer_id={})", viewer_id),
    );

    let my_gen = ACTIVE_WINDOW_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    #[cfg(target_os = "macos")]
    let created_ns_ptr = {
        let ptr = win.ns_window().map(|raw| raw as usize).unwrap_or(0);
        if ptr != 0 {
            macos_drag::set_active_ns_window(ptr);
        }
        macos_drag::install_drag_monitor(app);
        ptr
    };

    let state_for_destroy = app
        .try_state::<Arc<HostSharedState>>()
        .map(|s| s.inner().clone());
    win.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            #[cfg(target_os = "macos")]
            macos_drag::clear_active_ns_window_if_matches(created_ns_ptr);
            if ACTIVE_WINDOW_GEN.load(Ordering::SeqCst) == my_gen {
                if let Some(ref st) = state_for_destroy {
                    st.image_viewer_store.lock().unwrap().clear();
                }
            }
        }
    });

    Ok(())
}

/// Close the independent chat image viewer window if currently open.
pub(crate) fn close_image_viewer_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(IMAGE_VIEWER_WINDOW_LABEL) {
        let _ = win.close();
    }
}
