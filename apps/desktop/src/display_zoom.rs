//! Machine-local display zoom and native View menu management for Crewden Desktop.

use crate::config::write_private_json;
use crate::host_server::HostSharedState;
use axum::http::StatusCode;
use tauri::Webview;

#[cfg(target_os = "macos")]
use tauri::{
    menu::{Menu, MenuItem, MenuItemKind, PredefinedMenuItem, Submenu},
    AppHandle,
};

pub const DEFAULT_DISPLAY_ZOOM_PERCENT: u16 = 100;
pub const MIN_DISPLAY_ZOOM_PERCENT: u16 = 80;
pub const MAX_DISPLAY_ZOOM_PERCENT: u16 = 150;
pub const DISPLAY_ZOOM_STOPS: &[u16] = &[80, 90, 100, 110, 125, 140, 150];
pub const DISPLAY_ZOOM_GLOBAL: &str = "__CREWDEN_DISPLAY_ZOOM__";

#[cfg(target_os = "macos")]
pub const MENU_ID_ZOOM_RESET: &str = "display-zoom-reset";
#[cfg(target_os = "macos")]
pub const MENU_ID_ZOOM_IN: &str = "display-zoom-in";
#[cfg(target_os = "macos")]
pub const MENU_ID_ZOOM_OUT: &str = "display-zoom-out";

/// Clamp any persisted or requested zoom percentage into the supported `[80, 150]` bounds.
pub fn clamp_display_zoom(raw: u16) -> u16 {
    if raw == 0 {
        return DEFAULT_DISPLAY_ZOOM_PERCENT;
    }
    raw.clamp(MIN_DISPLAY_ZOOM_PERCENT, MAX_DISPLAY_ZOOM_PERCENT)
}

/// Step the display zoom along `DISPLAY_ZOOM_STOPS` or reset to `100%`.
pub fn step_display_zoom(current: u16, action: &str) -> Option<u16> {
    let clamped = clamp_display_zoom(current);
    match action {
        "zoom_reset" => Some(DEFAULT_DISPLAY_ZOOM_PERCENT),
        "zoom_in" => Some(
            DISPLAY_ZOOM_STOPS
                .iter()
                .copied()
                .find(|&stop| stop > clamped)
                .unwrap_or(MAX_DISPLAY_ZOOM_PERCENT),
        ),
        "zoom_out" => Some(
            DISPLAY_ZOOM_STOPS
                .iter()
                .rev()
                .copied()
                .find(|&stop| stop < clamped)
                .unwrap_or(MIN_DISPLAY_ZOOM_PERCENT),
        ),
        _ => None,
    }
}

/// Normalize a UI locale string into the supported `"zh"` or `"en"` desktop locale tags.
pub fn normalize_display_locale(raw: &str) -> Option<&'static str> {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.starts_with("en") {
        Some("en")
    } else if lower.starts_with("zh") {
        Some("zh")
    } else {
        None
    }
}

/// Apply native page zoom to the main WebView and return the clamped zoom percentage.
pub fn apply_zoom_to_webview(wv: &Webview, zoom_percent: u16) -> u16 {
    let clamped = clamp_display_zoom(zoom_percent);
    let _ = wv.set_zoom(f64::from(clamped) / 100.0);
    clamped
}

/// Validate, persist, and apply machine-local display zoom and/or UI locale updates.
pub fn update_display_preferences(
    state: &HostSharedState,
    zoom_percent: Option<u16>,
    action: Option<&str>,
    locale: Option<&str>,
) -> Result<(u16, Option<String>), (StatusCode, String)> {
    if zoom_percent.is_none() && action.is_none() && locale.is_none() {
        return Err((
            StatusCode::BAD_REQUEST,
            "At least one of zoom_percent, action, or locale must be provided".to_string(),
        ));
    }

    let normalized_locale = match locale {
        Some(raw) => match normalize_display_locale(raw) {
            Some(loc) => Some(loc.to_string()),
            None => {
                return Err((
                    StatusCode::BAD_REQUEST,
                    format!("Unsupported display locale: {}", raw),
                ));
            }
        },
        None => None,
    };

    // Serialize persist + host_config commit + ui_bridge apply so concurrent HTTP
    // and native menu updates cannot apply display zoom out of commit order.
    let _prefs_guard = state.display_prefs_lock.lock().unwrap();
    let (next_zoom, persisted_locale, apply_zoom) = {
        let mut cfg = state.host_config.write().unwrap();
        let current = clamp_display_zoom(cfg.display_zoom_percent);
        let (target_zoom, zoom_requested) = if let Some(raw_zoom) = zoom_percent {
            (clamp_display_zoom(raw_zoom), true)
        } else if let Some(act) = action {
            let Some(stepped) = step_display_zoom(current, act) else {
                return Err((
                    StatusCode::BAD_REQUEST,
                    format!("Unsupported display zoom action: {}", act),
                ));
            };
            (stepped, true)
        } else {
            (current, false)
        };

        let mut next_cfg = cfg.clone();
        next_cfg.display_zoom_percent = target_zoom;
        if let Some(ref loc) = normalized_locale {
            next_cfg.display_locale = Some(loc.clone());
        }
        // Persist before committing to memory so disk failures never leave
        // host_config diverged from disk or the live WebView.
        if let Err(err) = write_private_json(&state.paths.host_config_path(), &next_cfg) {
            return Err((
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to persist display preferences: {}", err),
            ));
        }
        let persisted_locale = next_cfg.display_locale.clone();
        *cfg = next_cfg;
        (target_zoom, persisted_locale, zoom_requested)
    };

    if apply_zoom {
        state.ui_bridge.apply_display_zoom(next_zoom);
    }
    if let Some(ref loc) = normalized_locale {
        state.ui_bridge.set_locale(loc);
    }
    Ok((next_zoom, persisted_locale))
}

#[cfg(target_os = "macos")]
#[derive(Clone)]
pub struct DisplayZoomMenuHandles {
    pub submenu: Submenu<tauri::Wry>,
    pub reset: MenuItem<tauri::Wry>,
    pub zoom_in: MenuItem<tauri::Wry>,
    pub zoom_out: MenuItem<tauri::Wry>,
}

/// Locate the existing `"View"` submenu created by `Menu::default` and insert display zoom items
/// in place while preserving the native Fullscreen item underneath.
#[cfg(target_os = "macos")]
pub fn install_view_zoom_menu(
    app: &AppHandle,
    menu: &Menu<tauri::Wry>,
    zh: bool,
    initial_zoom: u16,
) -> tauri::Result<Option<DisplayZoomMenuHandles>> {
    let mut view_submenu: Option<Submenu<tauri::Wry>> = None;
    for top_item in menu.items()? {
        if let MenuItemKind::Submenu(sub) = top_item {
            let text = sub.text().unwrap_or_default();
            if text == "View" || text == "显示" {
                view_submenu = Some(sub);
                break;
            }
        }
    }
    let Some(submenu) = view_submenu else {
        return Ok(None);
    };

    let reset = MenuItem::with_id(
        app,
        MENU_ID_ZOOM_RESET,
        if zh { "实际大小" } else { "Actual Size" },
        true,
        Some("Cmd+0"),
    )?;
    let zoom_in = MenuItem::with_id(
        app,
        MENU_ID_ZOOM_IN,
        if zh { "放大" } else { "Zoom In" },
        true,
        Some("Cmd+="),
    )?;
    let zoom_out = MenuItem::with_id(
        app,
        MENU_ID_ZOOM_OUT,
        if zh { "缩小" } else { "Zoom Out" },
        true,
        Some("Cmd+-"),
    )?;
    let sep = PredefinedMenuItem::separator(app)?;

    submenu.insert(&reset, 0)?;
    submenu.insert(&zoom_in, 1)?;
    submenu.insert(&zoom_out, 2)?;
    submenu.insert(&sep, 3)?;

    let handles = DisplayZoomMenuHandles {
        submenu,
        reset,
        zoom_in,
        zoom_out,
    };
    update_menu_locale(&handles, zh);
    update_menu_enabled(&handles, initial_zoom);
    Ok(Some(handles))
}

#[cfg(target_os = "macos")]
pub fn update_menu_locale(handles: &DisplayZoomMenuHandles, zh: bool) {
    let _ = handles.submenu.set_text(if zh { "显示" } else { "View" });
    let _ = handles
        .reset
        .set_text(if zh { "实际大小" } else { "Actual Size" });
    let _ = handles
        .zoom_in
        .set_text(if zh { "放大" } else { "Zoom In" });
    let _ = handles
        .zoom_out
        .set_text(if zh { "缩小" } else { "Zoom Out" });
}

#[cfg(target_os = "macos")]
pub fn update_menu_enabled(handles: &DisplayZoomMenuHandles, zoom_percent: u16) {
    let clamped = clamp_display_zoom(zoom_percent);
    let _ = handles.zoom_in.set_enabled(clamped < MAX_DISPLAY_ZOOM_PERCENT);
    let _ = handles.zoom_out.set_enabled(clamped > MIN_DISPLAY_ZOOM_PERCENT);
    let _ = handles
        .reset
        .set_enabled(clamped != DEFAULT_DISPLAY_ZOOM_PERCENT);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{DesktopCliOptions, DesktopPaths, PersistedHostConfig};
    use crate::host_server::start_host_server_full;
    use crate::notifications::NoopUiBridge;
    use std::sync::Arc;

    #[test]
    fn clamp_and_step_respect_discrete_stops_and_bounds() {
        assert_eq!(clamp_display_zoom(0), 100);
        assert_eq!(clamp_display_zoom(50), 80);
        assert_eq!(clamp_display_zoom(125), 125);
        assert_eq!(clamp_display_zoom(220), 150);

        assert_eq!(step_display_zoom(100, "zoom_in"), Some(110));
        assert_eq!(step_display_zoom(110, "zoom_in"), Some(125));
        assert_eq!(step_display_zoom(125, "zoom_in"), Some(140));
        assert_eq!(step_display_zoom(140, "zoom_in"), Some(150));
        assert_eq!(step_display_zoom(150, "zoom_in"), Some(150));

        assert_eq!(step_display_zoom(100, "zoom_out"), Some(90));
        assert_eq!(step_display_zoom(90, "zoom_out"), Some(80));
        assert_eq!(step_display_zoom(80, "zoom_out"), Some(80));

        // Non-stop intermediate values step cleanly to the next stop in direction.
        assert_eq!(step_display_zoom(115, "zoom_in"), Some(125));
        assert_eq!(step_display_zoom(115, "zoom_out"), Some(110));

        assert_eq!(step_display_zoom(140, "zoom_reset"), Some(100));
        assert_eq!(step_display_zoom(100, "invalid"), None);
    }

    #[test]
    fn legacy_host_config_defaults_zoom_to_100_and_locale_to_none() {
        let raw = r#"{"persisted_port":19000,"im_origin":"https://im.example.com","context_epoch":1}"#;
        let cfg: PersistedHostConfig = serde_json::from_str(raw).unwrap();
        assert_eq!(cfg.display_zoom_percent, 100);
        assert_eq!(cfg.display_locale, None);
    }

    #[tokio::test]
    async fn display_preferences_endpoint_persists_zoom_and_locale_across_context_and_boot() {
        let tmp = tempfile::tempdir().unwrap();
        let fake_repo = tmp.path().join("repo");
        let dist = fake_repo.join("src/IM/frontend/dist");
        std::fs::create_dir_all(&dist).unwrap();
        std::fs::write(
            dist.join("index.html"),
            "<!doctype html><html><head><title>Crewden</title></head><body></body></html>",
        )
        .unwrap();

        let cli = DesktopCliOptions {
            isolated_root: Some(tmp.path().join("iso")),
            dev_repo_root: Some(fake_repo),
            ..Default::default()
        };
        let paths = DesktopPaths::resolve(&cli).unwrap();
        let ui = Arc::new(NoopUiBridge::default());
        let host = start_host_server_full(
            paths.clone(),
            None,
            None,
            cli.dev_repo_root.clone(),
            None,
            ui.clone(),
        )
        .await
        .unwrap();

        let origin = format!("http://127.0.0.1:{}", host.port);
        let cookie = format!("__crewden_desktop_cap={}", host.state.cap_token);
        let client = reqwest::Client::builder().no_proxy().build().unwrap();

        // Unauthenticated mutation is rejected.
        let unauth = crate::host_server::desktop_http::DISPLAY_UPDATE_PREFS
            .request(&client, &origin, &serde_json::json!({ "zoom_percent": 125 }))
            .send()
            .await
            .unwrap();
        assert_eq!(unauth.status(), reqwest::StatusCode::FORBIDDEN);

        // Set zoom to 125% and locale to "en".
        let res = crate::host_server::desktop_http::DISPLAY_UPDATE_PREFS
            .request(
                &client,
                &origin,
                &serde_json::json!({ "zoom_percent": 125, "locale": "en" }),
            )
            .header("Cookie", &cookie)
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), reqwest::StatusCode::OK);
        let body: serde_json::Value = res.json().await.unwrap();
        assert_eq!(body["zoom_percent"], 125);
        assert_eq!(body["locale"], "en");
        assert_eq!(*ui.display_zoom_percent.lock().unwrap(), Some(125));
        assert_eq!(ui.locale.lock().unwrap().as_deref(), Some("en"));

        // Step zoom_in twice to verify upper clamp at 150%.
        for expected in [140, 150, 150] {
            let step = crate::host_server::desktop_http::DISPLAY_UPDATE_PREFS
                .request(&client, &origin, &serde_json::json!({ "action": "zoom_in" }))
                .header("Cookie", &cookie)
                .send()
                .await
                .unwrap();
            assert_eq!(step.status(), reqwest::StatusCode::OK);
            let step_body: serde_json::Value = step.json().await.unwrap();
            assert_eq!(step_body["zoom_percent"], expected);
        }

        // Verify persisted config on disk survives restart and context exposes display_zoom_percent.
        let persisted: PersistedHostConfig =
            serde_json::from_str(&std::fs::read_to_string(paths.host_config_path()).unwrap())
                .unwrap();
        assert_eq!(persisted.display_zoom_percent, 150);
        assert_eq!(persisted.display_locale.as_deref(), Some("en"));

        let ctx = crate::host_server::desktop_http::CONTEXT
            .request(&client, &origin)
            .header("Cookie", &cookie)
            .send()
            .await
            .unwrap();
        assert_eq!(ctx.status(), reqwest::StatusCode::OK);
        let ctx_body: serde_json::Value = ctx.json().await.unwrap();
        assert_eq!(ctx_body["display_zoom_percent"], 150);

        // Verify index.html boot payload injects displayZoomPercent synchronously.
        let html = client
            .get(format!("{}/chat", origin))
            .header("Cookie", &cookie)
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert!(
            html.contains("\"displayZoomPercent\":150"),
            "expected displayZoomPercent in boot script, got: {}",
            html
        );

        // Locale-only update preserves existing zoom and updates locale.
        let loc_only = crate::host_server::desktop_http::DISPLAY_UPDATE_PREFS
            .request(&client, &origin, &serde_json::json!({ "locale": "zh" }))
            .header("Cookie", &cookie)
            .send()
            .await
            .unwrap();
        assert_eq!(loc_only.status(), reqwest::StatusCode::OK);
        let loc_body: serde_json::Value = loc_only.json().await.unwrap();
        assert_eq!(loc_body["zoom_percent"], 150);
        assert_eq!(loc_body["locale"], "zh");
        assert_eq!(ui.locale.lock().unwrap().as_deref(), Some("zh"));
    }

    #[tokio::test]
    async fn persist_failure_leaves_in_memory_config_and_ui_bridge_unchanged() {
        use crate::config::{DesktopCliOptions, DesktopPaths};
        use crate::host_server::start_host_server;
        use crate::notifications::NoopUiBridge;
        use std::sync::Arc;

        let tmp = tempfile::tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(tmp.path().to_path_buf()),
            ..Default::default()
        })
        .unwrap();
        let ui = Arc::new(NoopUiBridge::default());
        let host = start_host_server(paths.clone(), Some("https://im.example.com"), None, ui.clone())
            .await
            .unwrap();

        // Replace host-config.json with a directory so write_private_json fails.
        let cfg_path = paths.host_config_path();
        if cfg_path.exists() {
            std::fs::remove_file(&cfg_path).unwrap();
        }
        std::fs::create_dir_all(&cfg_path).unwrap();

        let err = update_display_preferences(&host.state, Some(125), None, Some("en"))
            .expect_err("persist failure must return 500");
        assert_eq!(err.0, StatusCode::INTERNAL_SERVER_ERROR);

        // In-memory state and UI bridge must remain untouched at 100 / None.
        let cfg = host.state.host_config.read().unwrap();
        assert_eq!(cfg.display_zoom_percent, 100);
        assert_eq!(cfg.display_locale, None);
        assert_eq!(*ui.display_zoom_percent.lock().unwrap(), None);
        assert_eq!(*ui.locale.lock().unwrap(), None);
    }

    #[tokio::test]
    async fn concurrent_display_zoom_updates_serialize_config_and_ui_bridge_apply() {
        use crate::config::{DesktopCliOptions, DesktopPaths};
        use crate::host_server::start_host_server;
        use crate::notifications::{DesktopUiBridge, WindowAttentionState};
        use std::sync::{Arc, Condvar, Mutex};
        use std::time::Duration;

        struct RecordingZoomBridge {
            applied: Mutex<Vec<u16>>,
            host_state: Mutex<Option<Arc<HostSharedState>>>,
            first_apply_entered: (Mutex<bool>, Condvar),
            release_first_apply: (Mutex<bool>, Condvar),
        }

        impl RecordingZoomBridge {
            fn new() -> Self {
                Self {
                    applied: Mutex::new(Vec::new()),
                    host_state: Mutex::new(None),
                    first_apply_entered: (Mutex::new(false), Condvar::new()),
                    release_first_apply: (Mutex::new(false), Condvar::new()),
                }
            }
        }

        impl DesktopUiBridge for RecordingZoomBridge {
            fn window_attention(&self) -> WindowAttentionState {
                WindowAttentionState::default()
            }

            fn update_current_route(&self, _route: &str) -> Option<String> {
                None
            }

            fn update_unread_badge(&self, _total_unread: u64) {}
            fn activate_route(&self, _target_route: &str) {}
            fn reload_webview(&self, _target_route: Option<&str>) {}

            fn apply_display_zoom(&self, zoom_percent: u16) {
                let is_first = {
                    let mut entered = self.first_apply_entered.0.lock().unwrap();
                    if !*entered {
                        *entered = true;
                        self.first_apply_entered.1.notify_all();
                        true
                    } else {
                        false
                    }
                };
                if is_first {
                    let (lock, cvar) = &self.release_first_apply;
                    let mut released = lock.lock().unwrap();
                    while !*released {
                        let (next, _) = cvar
                            .wait_timeout(released, Duration::from_secs(2))
                            .unwrap();
                        released = next;
                        if !*released {
                            break;
                        }
                    }
                }
                // Reading host_config while applying must not deadlock and must match
                // the exact zoom value being applied.
                if let Some(state) = self.host_state.lock().unwrap().as_ref() {
                    let committed = state.host_config.read().unwrap().display_zoom_percent;
                    assert_eq!(committed, zoom_percent);
                }
                self.applied.lock().unwrap().push(zoom_percent);
            }
        }

        let tmp = tempfile::tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(tmp.path().to_path_buf()),
            ..Default::default()
        })
        .unwrap();
        let bridge = Arc::new(RecordingZoomBridge::new());
        let host = start_host_server(
            paths.clone(),
            Some("https://im.example.com"),
            None,
            bridge.clone(),
        )
        .await
        .unwrap();
        *bridge.host_state.lock().unwrap() = Some(host.state.clone());

        let state_a = host.state.clone();
        let thread_a = std::thread::spawn(move || {
            update_display_preferences(&state_a, Some(110), None, None).unwrap()
        });

        // Wait until request A has committed 110 and entered ui_bridge.apply_display_zoom.
        {
            let (lock, cvar) = &bridge.first_apply_entered;
            let mut entered = lock.lock().unwrap();
            while !*entered {
                entered = cvar.wait(entered).unwrap();
            }
        }

        // Launch request B (125%) while request A is still inside apply_display_zoom.
        let state_b = host.state.clone();
        let thread_b = std::thread::spawn(move || {
            update_display_preferences(&state_b, Some(125), None, None).unwrap()
        });

        // Give thread B a brief window to contend on display_prefs_lock, then release A.
        std::thread::sleep(Duration::from_millis(40));
        {
            let (lock, cvar) = &bridge.release_first_apply;
            *lock.lock().unwrap() = true;
            cvar.notify_all();
        }

        assert_eq!(thread_a.join().unwrap().0, 110);
        assert_eq!(thread_b.join().unwrap().0, 125);

        let applied = bridge.applied.lock().unwrap().clone();
        assert_eq!(applied, vec![110, 125]);
        assert_eq!(host.state.host_config.read().unwrap().display_zoom_percent, 125);
        let persisted: PersistedHostConfig =
            serde_json::from_str(&std::fs::read_to_string(paths.host_config_path()).unwrap())
                .unwrap();
        assert_eq!(persisted.display_zoom_percent, 125);
    }
}
