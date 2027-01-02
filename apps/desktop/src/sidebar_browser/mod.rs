//! Native Desktop sidebar child-WebView manager (macOS WKWebView + Windows WebView2).
//!
//! All Tauri `unstable` multi-webview operations (`Window::add_child`, `set_bounds`, isolated
//! storage partitions, OAuth `NewWindowResponse::Create` popups, snapshot-before-hide, downloads,
//! and platform delegates) are encapsulated behind this module.

pub(crate) mod downloads;
mod geometry;
#[cfg(target_os = "macos")]
pub(crate) mod macos;
#[cfg(target_os = "macos")]
pub(crate) mod macos_bounds;
#[cfg(target_os = "windows")]
mod profile_cleanup;
#[cfg(target_os = "windows")]
pub(crate) mod windows;

pub use downloads::{unique_downloads_destination, unique_path_in_dir, DownloadCancelOutcome};
pub use geometry::{is_oauth_popup_request, pick_lru_eviction_candidate, LogicalBounds};
use geometry::resolve_child_bounds_on_main_thread;

use crate::config::{append_host_log, DesktopPaths};
use crate::local_node::open_external_scheme_url;
use crate::sidebar_state::{
    validate_sidebar_url, SidebarAudioItem, SidebarStore, SidebarUrlDecision,
};
use crate::tray::MAIN_WINDOW_LABEL;
use serde_json::{json, Value};
use std::collections::HashMap;
#[cfg(target_os = "windows")]
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::webview::{NewWindowResponse, WebviewBuilder};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, WebviewUrl, WebviewWindowBuilder};
use url::Url;
use uuid::Uuid;

pub const MAX_LIVE_BROWSER_WEBVIEWS: usize = 6;
pub const SNAPSHOT_TIMEOUT: Duration = Duration::from_millis(120);
pub const SIDEBAR_WEBVIEW_PREFIX: &str = "sidebar-web-";
pub const SIDEBAR_POPUP_PREFIX: &str = "sidebar-popup-";

#[derive(Debug, Clone)]
pub struct LiveBrowserTab {
    pub tab_id: String,
    pub label: String,
    pub conversation_id: String,
    pub storage_key: String,
    pub user_id: String,
    pub url: String,
    pub title: String,
    pub favicon_url: Option<String>,
    /// Immutable generation token minted once when this live tab entry is inserted.
    /// Used exclusively to pair native WebView creation / rollback without colliding with LRU bumps.
    pub creation_gen: u64,
    /// Monotonic LRU access counter updated on activation and `show` for eviction ordering.
    pub last_used_seq: u64,
    pub visible: bool,
    pub is_playing_audio: bool,
    pub is_muted: bool,
    pub zoom_percent: i64,
    pub can_go_back: bool,
    pub can_go_forward: bool,
    pub last_http_status: Option<u16>,
    pub last_nav_failed: bool,
    pub visibility_gen: u64,
    pub last_bounds: Option<LogicalBounds>,
}

#[derive(Debug, Clone)]
pub struct TrackedDownload {
    pub download_id: String,
    pub storage_key: String,
    pub user_id: String,
    pub tab_id: String,
    pub source_url: String,
    pub file_name: String,
    pub dest_path: PathBuf,
    pub status: String,
    pub received_bytes: u64,
    pub total_bytes: Option<u64>,
}

#[derive(Debug, Clone)]
struct TrackedPopup {
    label: String,
    conversation_id: String,
}

#[derive(Default)]
pub(super) struct BrowserManagerInner {
    pub(super) app: Option<AppHandle>,
    pub(super) bootstrap_port: u16,
    pub(super) blocked_solo_ports: Vec<u16>,
    pub(super) live_tabs: HashMap<String, LiveBrowserTab>,
    popups: HashMap<String, TrackedPopup>,
    pub(super) downloads: HashMap<String, TrackedDownload>,
    pub(super) snapshots: HashMap<String, (u64, Vec<u8>)>,
    /// Tracks whether the active right-sidebar panel currently holds focus (either in main-ui DOM or child WebView).
    pub(super) sidebar_has_focus: bool,
}

pub struct SidebarBrowserManager {
    pub(super) paths: DesktopPaths,
    pub(super) inner: Mutex<BrowserManagerInner>,
    seq: AtomicU64,
    store: Arc<Mutex<SidebarStore>>,
}

impl SidebarBrowserManager {
    pub fn new(paths: DesktopPaths, store: Arc<Mutex<SidebarStore>>) -> Self {
        Self {
            paths,
            inner: Mutex::new(BrowserManagerInner::default()),
            seq: AtomicU64::new(1),
            store,
        }
    }

    pub fn bind_app(&self, app: AppHandle, bootstrap_port: u16, blocked_solo_ports: Vec<u16>) {
        let mut guard = self.inner.lock().unwrap();
        guard.app = Some(app.clone());
        guard.bootstrap_port = bootstrap_port;
        guard.blocked_solo_ports = blocked_solo_ports;
        drop(guard);

        #[cfg(target_os = "macos")]
        {
            macos::install_global_event_monitors(app, self.store.clone());
        }
    }

    pub fn update_blocked_solo_ports(&self, ports: Vec<u16>) {
        self.inner.lock().unwrap().blocked_solo_ports = ports;
    }

    pub fn set_sidebar_focus(&self, focused: bool) {
        self.inner.lock().unwrap().sidebar_has_focus = focused;
    }

    pub fn has_focused_sidebar_pane(&self) -> bool {
        self.inner.lock().unwrap().sidebar_has_focus
    }

    pub fn is_tab_muted(&self, tab_id: &str) -> bool {
        self.inner
            .lock()
            .unwrap()
            .live_tabs
            .get(tab_id)
            .map(|t| t.is_muted)
            .unwrap_or(false)
    }

    pub fn active_audio_items(&self) -> Vec<SidebarAudioItem> {
        let guard = self.inner.lock().unwrap();
        guard
            .live_tabs
            .values()
            .filter(|t| t.is_playing_audio)
            .map(|t| SidebarAudioItem {
                tab_id: t.tab_id.clone(),
                conversation_id: t.conversation_id.clone(),
                is_playing: t.is_playing_audio,
                is_muted: t.is_muted,
            })
            .collect()
    }

    pub fn tab_url(&self, tab_id: &str) -> Option<String> {
        self.inner
            .lock()
            .unwrap()
            .live_tabs
            .get(tab_id)
            .map(|t| t.url.clone())
    }

    pub fn get_snapshot_bytes(&self, tab_id: &str, expected_seq: u64) -> Option<Vec<u8>> {
        let guard = self.inner.lock().unwrap();
        let (seq, bytes) = guard.snapshots.get(tab_id)?;
        if *seq == expected_seq {
            Some(bytes.clone())
        } else {
            None
        }
    }

    pub fn store_snapshot(&self, tab_id: &str, png: Vec<u8>) -> u64 {
        let seq = self.seq.fetch_add(1, Ordering::Relaxed);
        self.inner
            .lock()
            .unwrap()
            .snapshots
            .insert(tab_id.to_string(), (seq, png));
        seq
    }

    pub fn emit_event(&self, payload: Value) {
        self.store.lock().unwrap().emit_event(payload);
    }

    pub fn reset_http_status(&self, tab_id: &str) {
        if let Some(tab) = self.inner.lock().unwrap().live_tabs.get_mut(tab_id) {
            tab.last_http_status = None;
        }
    }

    pub fn record_nav_failure(
        &self,
        tab_id: &str,
        conversation_id: &str,
        url: String,
        code: i64,
        message: String,
        is_loopback: bool,
    ) {
        let resolved_url = {
            let mut guard = self.inner.lock().unwrap();
            if let Some(tab) = guard.live_tabs.get_mut(tab_id) {
                tab.last_nav_failed = true;
                if !url.is_empty() {
                    tab.url = url.clone();
                }
                tab.url.clone()
            } else {
                url
            }
        };
        self.emit_event(json!({
            "type": "navigation_failed",
            "tab_id": tab_id,
            "conversation_id": conversation_id,
            "url": resolved_url,
            "code": code,
            "message": message,
            "is_loopback": is_loopback,
        }));
    }

    pub fn record_nav_update(
        &self,
        tab_id: &str,
        url: Option<String>,
        title: Option<String>,
        favicon_url: Option<String>,
        is_loading: Option<bool>,
        can_go_back: Option<bool>,
        can_go_forward: Option<bool>,
        http_status: Option<u16>,
    ) {
        let persist_info = {
            let mut guard = self.inner.lock().unwrap();
            let Some(tab) = guard.live_tabs.get_mut(tab_id) else {
                return;
            };
            // While a tab is in a failed-navigation state, ignore passive error-page callbacks
            // (`DocumentTitleChanged`, `HistoryChanged`, `FaviconChanged`) so they do not clobber
            // the error card back to `"live"`. Only explicit load start/completion clears failure.
            if tab.last_nav_failed {
                if is_loading.is_none() {
                    return;
                }
                tab.last_nav_failed = false;
            }
            if let Some(u) = url {
                tab.url = u;
            }
            if let Some(t) = title {
                if !t.trim().is_empty() {
                    tab.title = t;
                }
            }
            if let Some(f) = favicon_url {
                tab.favicon_url = Some(f);
            }
            if let Some(b) = can_go_back {
                tab.can_go_back = b;
            }
            if let Some(f) = can_go_forward {
                tab.can_go_forward = f;
            }
            if let Some(code) = http_status {
                tab.last_http_status = Some(code);
            }
            (
                tab.storage_key.clone(),
                tab.user_id.clone(),
                tab.conversation_id.clone(),
                tab.url.clone(),
                tab.title.clone(),
                tab.favicon_url.clone(),
                tab.can_go_back,
                tab.can_go_forward,
                tab.last_http_status,
            )
        };

        let (storage_key, user_id, conversation_id, cur_url, cur_title, cur_favicon, back, fwd, status) =
            persist_info;

        if is_loading == Some(false) && !user_id.is_empty() && status.map_or(true, |s| s < 400) {
            let _ = self.store.lock().unwrap().record_loaded_tab(
                &storage_key,
                &user_id,
                &conversation_id,
                tab_id,
                &cur_url,
                &cur_title,
                cur_favicon.clone(),
                status,
            );
        }

        self.emit_event(json!({
            "type": "nav_state",
            "tab_id": tab_id,
            "conversation_id": conversation_id,
            "url": cur_url,
            "title": cur_title,
            "favicon_url": cur_favicon,
            "is_loading": is_loading,
            "can_go_back": back,
            "can_go_forward": fwd,
            "http_status": status,
        }));
    }

    pub fn update_audio_state(&self, tab_id: &str, is_playing: bool, is_muted_override: Option<bool>) {
        let event_payload = {
            let mut guard = self.inner.lock().unwrap();
            let Some(tab) = guard.live_tabs.get_mut(tab_id) else {
                return;
            };
            let next_muted = is_muted_override.unwrap_or(tab.is_muted);
            if tab.is_playing_audio == is_playing && tab.is_muted == next_muted {
                return;
            }
            tab.is_playing_audio = is_playing;
            tab.is_muted = next_muted;
            json!({
                "type": "audio_state_changed",
                "tab_id": tab.tab_id,
                "conversation_id": tab.conversation_id,
                "is_playing": tab.is_playing_audio,
                "is_muted": tab.is_muted,
            })
        };
        self.emit_event(event_payload);
    }

    fn rollback_pending_tab(&self, tab_id: &str, expected_creation_gen: u64) {
        let mut guard = self.inner.lock().unwrap();
        let matches_gen = guard
            .live_tabs
            .get(tab_id)
            .is_some_and(|t| t.creation_gen == expected_creation_gen);
        if matches_gen {
            guard.live_tabs.remove(tab_id);
            guard.snapshots.remove(tab_id);
        }
    }

    fn is_tab_live_with_creation_gen(&self, tab_id: &str, expected_creation_gen: u64) -> bool {
        self.inner
            .lock()
            .unwrap()
            .live_tabs
            .get(tab_id)
            .is_some_and(|t| t.creation_gen == expected_creation_gen)
    }

    pub fn open_or_activate_tab(
        self: &Arc<Self>,
        storage_key: &str,
        user_id: &str,
        conversation_id: &str,
        tab_id: &str,
        parsed_url: Url,
        bounds: LogicalBounds,
        force_navigate: bool,
    ) -> Result<Vec<String>, String> {
        let now_seq = self.seq.fetch_add(1, Ordering::Relaxed);
        let label = format!("{SIDEBAR_WEBVIEW_PREFIX}{tab_id}");

        let (app, bootstrap_port, blocked_ports, existing_activation, evicted) = {
            let mut guard = self.inner.lock().unwrap();
            let app = guard.app.clone();
            let bootstrap_port = guard.bootstrap_port;
            let blocked_ports = guard.blocked_solo_ports.clone();

            // Hide all other visible sibling webviews so only the active tab occupies the viewport.
            let siblings_to_hide: Vec<String> = guard
                .live_tabs
                .values_mut()
                .filter(|t| t.tab_id != tab_id && t.visible)
                .map(|t| {
                    t.visible = false;
                    t.visibility_gen = t.visibility_gen.wrapping_add(1);
                    t.label.clone()
                })
                .collect();

            if let Some(app_ref) = app.as_ref() {
                for sib in siblings_to_hide {
                    let app_c = app_ref.clone();
                    let _ = app_ref.run_on_main_thread(move || {
                        if let Some(wv) = app_c.get_webview(&sib) {
                            let _ = wv.hide();
                        }
                    });
                }
            }

            if let Some(existing) = guard.live_tabs.get_mut(tab_id) {
                existing.last_used_seq = now_seq;
                existing.visible = true;
                existing.visibility_gen = existing.visibility_gen.wrapping_add(1);
                existing.last_bounds = Some(bounds.clamped());
                let target_url = parsed_url.to_string();
                let should_navigate =
                    existing.last_nav_failed || (force_navigate && existing.url != target_url);
                let nav_target = if should_navigate {
                    existing.last_nav_failed = false;
                    existing.last_http_status = None;
                    if existing.url != target_url {
                        existing.url = target_url;
                        existing.title = parsed_url
                            .host_str()
                            .unwrap_or(parsed_url.as_str())
                            .to_string();
                        existing.favicon_url = None;
                    }
                    Some(parsed_url.clone())
                } else {
                    None
                };
                let snap = json!({
                    "type": "nav_state",
                    "tab_id": existing.tab_id,
                    "conversation_id": existing.conversation_id,
                    "url": existing.url,
                    "title": existing.title,
                    "favicon_url": existing.favicon_url,
                    "is_loading": nav_target.is_some(),
                    "can_go_back": existing.can_go_back,
                    "can_go_forward": existing.can_go_forward,
                    "http_status": existing.last_http_status,
                });
                (app, bootstrap_port, blocked_ports, Some((snap, nav_target)), Vec::new())
            } else {
                let mut evicted_ids = Vec::new();
                while guard.live_tabs.len() >= MAX_LIVE_BROWSER_WEBVIEWS {
                    let Some(victim_id) = pick_lru_eviction_candidate(&guard.live_tabs, tab_id) else {
                        break;
                    };
                    if let Some(victim) = guard.live_tabs.remove(&victim_id) {
                        guard.snapshots.remove(&victim_id);
                        if let Some(app_ref) = app.as_ref() {
                            let v_lbl = victim.label.clone();
                            let app_c = app_ref.clone();
                            let _ = app_ref.run_on_main_thread(move || {
                                if let Some(wv) = app_c.get_webview(&v_lbl) {
                                    let _ = wv.close();
                                }
                            });
                            #[cfg(target_os = "macos")]
                            macos::cleanup_tab_delegates(app_ref, &victim.tab_id);
                        }
                        if victim.is_playing_audio {
                            self.store.lock().unwrap().emit_event(json!({
                                "type": "audio_state_changed",
                                "tab_id": victim.tab_id,
                                "conversation_id": victim.conversation_id,
                                "is_playing": false,
                                "is_muted": victim.is_muted,
                            }));
                        }
                        evicted_ids.push(victim_id);
                    }
                }

                let host_title = parsed_url.host_str().unwrap_or(parsed_url.as_str()).to_string();
                guard.live_tabs.insert(
                    tab_id.to_string(),
                    LiveBrowserTab {
                        tab_id: tab_id.to_string(),
                        label: label.clone(),
                        conversation_id: conversation_id.to_string(),
                        storage_key: storage_key.to_string(),
                        user_id: user_id.to_string(),
                        url: parsed_url.to_string(),
                        title: host_title,
                        favicon_url: None,
                        creation_gen: now_seq,
                        last_used_seq: now_seq,
                        visible: true,
                        is_playing_audio: false,
                        is_muted: false,
                        zoom_percent: 100,
                        can_go_back: false,
                        can_go_forward: false,
                        last_http_status: None,
                        last_nav_failed: false,
                        visibility_gen: 1,
                        last_bounds: Some(bounds.clamped()),
                    },
                );
                (app, bootstrap_port, blocked_ports, None, evicted_ids)
            }
        };

        // Headless test mode (no Tauri AppHandle attached): logical state is updated above.
        let Some(app) = app else {
            if let Some((snap, _)) = existing_activation {
                self.emit_event(snap);
            }
            return Ok(evicted);
        };

        if let Some((snap, nav_target)) = existing_activation {
            let app_c = app.clone();
            let label_c = label.clone();
            let mgr_c = self.clone();
            // Healthy live tabs preserve SPA pushState/hash, scroll, and forms on passive reactivation;
            // explicit user navigation (`force_navigate`) and failed-tab retries navigate to `nav_target`.
            let _ = app.run_on_main_thread(move || {
                if let Some(wv) = app_c.get_webview(&label_c) {
                    // Emit loading state before initiating navigation so a fast failure callback never precedes it.
                    mgr_c.emit_event(snap);
                    let rect = resolve_child_bounds_on_main_thread(&app_c, bounds).to_tauri_rect();
                    let _ = wv.set_bounds(rect);
                    let _ = wv.show();
                    if let Some(target) = nav_target {
                        let _ = wv.navigate(target);
                    }
                }
            });
            return Ok(evicted);
        }

        let creation_gen = now_seq;
        let partition_uuid = if user_id.is_empty() {
            Uuid::new_v4()
        } else {
            match self
                .store
                .lock()
                .unwrap()
                .ensure_partition_uuid(storage_key, user_id)
            {
                Ok(id) => id,
                Err(e) => {
                    self.rollback_pending_tab(tab_id, creation_gen);
                    return Err(e);
                }
            }
        };
        let profile_dir = self.store.lock().unwrap().profile_dir_for_uuid(partition_uuid);

        let manager = self.clone();
        let tab_id_owned = tab_id.to_string();
        let conv_id_owned = conversation_id.to_string();
        let storage_key_owned = storage_key.to_string();
        let user_id_owned = user_id.to_string();
        let app_for_main = app.clone();
        let clamped = bounds.clamped();
        let (tx, rx) = std::sync::mpsc::channel();

        let schedule_res = app.run_on_main_thread(move || {
            let result = create_native_child_webview(
                &app_for_main,
                manager.clone(),
                &label,
                &tab_id_owned,
                &conv_id_owned,
                &storage_key_owned,
                &user_id_owned,
                parsed_url,
                clamped,
                partition_uuid,
                &profile_dir,
                bootstrap_port,
                blocked_ports,
            );
            // If the caller timed out and rolled back `live_tabs`, close any late-arriving view.
            // Compare immutable `creation_gen` (not LRU `last_used_seq`) so concurrent `show` or
            // reactivation during creation never closes the live WebView.
            if result.is_ok() && !manager.is_tab_live_with_creation_gen(&tab_id_owned, creation_gen)
            {
                if let Some(wv) = app_for_main.get_webview(&label) {
                    let _ = wv.close();
                }
                #[cfg(target_os = "macos")]
                macos::cleanup_tab_delegates_on_main_thread(&tab_id_owned);
            }
            let _ = tx.send(result);
        });
        if let Err(err) = schedule_res {
            self.rollback_pending_tab(tab_id, creation_gen);
            return Err(format!("无法在主线程创建侧栏浏览器: {err}"));
        }
        match rx.recv_timeout(Duration::from_secs(5)) {
            Ok(Ok(())) => Ok(evicted),
            Ok(Err(e)) => {
                self.rollback_pending_tab(tab_id, creation_gen);
                Err(e)
            }
            Err(_) => {
                self.rollback_pending_tab(tab_id, creation_gen);
                Err("创建侧栏浏览器视图超时".into())
            }
        }
    }

    pub fn set_bounds(&self, tab_id: &str, bounds: LogicalBounds) {
        let clamped = bounds.clamped();
        let (app, label) = {
            let mut guard = self.inner.lock().unwrap();
            let label = {
                let Some(tab) = guard.live_tabs.get_mut(tab_id) else {
                    return;
                };
                tab.last_bounds = Some(clamped);
                tab.label.clone()
            };
            (guard.app.clone(), label)
        };
        let Some(app) = app else { return; };
        let app_c = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(wv) = app_c.get_webview(&label) {
                let rect = resolve_child_bounds_on_main_thread(&app_c, clamped).to_tauri_rect();
                let _ = wv.set_bounds(rect);
            }
        });
    }

    /// Re-apply the active visible sidebar tab bounds using `scale_factor` after a Windows
    /// mixed-DPI multi-monitor move (`WindowEvent::ScaleFactorChanged`).
    #[cfg(target_os = "windows")]
    pub fn resync_visible_bounds_for_scale_factor(&self, scale_factor: f64) {
        let (app, targets) = {
            let guard = self.inner.lock().unwrap();
            let targets: Vec<(String, LogicalBounds)> = guard
                .live_tabs
                .values()
                .filter(|t| t.visible)
                .filter_map(|t| t.last_bounds.map(|b| (t.label.clone(), b)))
                .collect();
            (guard.app.clone(), targets)
        };
        let Some(app) = app else { return; };
        if targets.is_empty() {
            return;
        }
        let app_c = app.clone();
        let _ = app.run_on_main_thread(move || {
            for (label, bounds) in targets {
                if let Some(wv) = app_c.get_webview(&label) {
                    let _ = wv.set_bounds(bounds.to_physical_rect(scale_factor));
                }
            }
        });
    }

    pub fn perform_action(
        &self,
        tab_id: &str,
        action: &str,
        url: Option<&str>,
        muted: Option<bool>,
        zoom_percent: Option<i64>,
        query: Option<&str>,
    ) -> Result<(Option<i64>, Option<bool>), (u16, &'static str, String)> {
        let (app, label, bootstrap_port, blocked_ports, cur_zoom, cur_muted, failed_reload_url) = {
            let mut guard = self.inner.lock().unwrap();
            let app = guard.app.clone();
            let bp = guard.bootstrap_port;
            let sp = guard.blocked_solo_ports.clone();
            if action == "open_external_scheme" {
                drop(guard);
                let raw = url.ok_or_else(|| (400, "invalid_scheme", "缺少外部协议地址".to_string()))?;
                open_external_scheme_url(&self.paths, raw)
                    .map_err(|e| (400, "invalid_scheme", e))?;
                return Ok((None, None));
            }
            if action == "close" {
                let removed = guard.live_tabs.remove(tab_id);
                guard.snapshots.remove(tab_id);
                if let Some(tab) = removed {
                    if let Some(app_ref) = app.as_ref() {
                        let lbl = tab.label.clone();
                        let app_c = app_ref.clone();
                        let _ = app_ref.run_on_main_thread(move || {
                            if let Some(wv) = app_c.get_webview(&lbl) {
                                let _ = wv.close();
                            }
                        });
                        #[cfg(target_os = "macos")]
                        macos::cleanup_tab_delegates(app_ref, &tab.tab_id);
                    }
                    if tab.is_playing_audio {
                        self.store.lock().unwrap().emit_event(json!({
                            "type": "audio_state_changed",
                            "tab_id": tab.tab_id,
                            "conversation_id": tab.conversation_id,
                            "is_playing": false,
                            "is_muted": tab.is_muted,
                        }));
                    }
                }
                return Ok((None, None));
            }
            let Some(tab) = guard.live_tabs.get_mut(tab_id) else {
                return Ok((zoom_percent, muted));
            };
            if action == "show" {
                tab.visible = true;
                tab.visibility_gen = tab.visibility_gen.wrapping_add(1);
                tab.last_used_seq = self.seq.fetch_add(1, Ordering::Relaxed);
            } else if action == "hide" {
                tab.visible = false;
                tab.visibility_gen = tab.visibility_gen.wrapping_add(1);
            }
            let failed_reload_url = if action == "reload" && tab.last_nav_failed {
                tab.last_nav_failed = false;
                tab.last_http_status = None;
                Url::parse(&tab.url).ok()
            } else {
                None
            };
            if action == "set_zoom" {
                if let Some(z) = zoom_percent {
                    tab.zoom_percent = z.clamp(50, 200);
                }
            }
            if action == "set_muted" {
                if let Some(m) = muted {
                    tab.is_muted = m;
                }
            }
            (app, tab.label.clone(), bp, sp, tab.zoom_percent, tab.is_muted, failed_reload_url)
        };

        if action == "set_muted" {
            let playing = self
                .inner
                .lock()
                .unwrap()
                .live_tabs
                .get(tab_id)
                .map(|t| t.is_playing_audio)
                .unwrap_or(false);
            let conv_id = self
                .inner
                .lock()
                .unwrap()
                .live_tabs
                .get(tab_id)
                .map(|t| t.conversation_id.clone())
                .unwrap_or_default();
            self.emit_event(json!({
                "type": "audio_state_changed",
                "tab_id": tab_id,
                "conversation_id": conv_id,
                "is_playing": playing,
                "is_muted": cur_muted,
            }));
        }

        let validated_nav_url = if action == "navigate" {
            let raw = url.ok_or_else(|| (400, "invalid_scheme", "缺少目标网址".to_string()))?;
            match validate_sidebar_url(raw, bootstrap_port, &blocked_ports) {
                SidebarUrlDecision::Allow(u) => {
                    if let Some(tab) = self.inner.lock().unwrap().live_tabs.get_mut(tab_id) {
                        tab.last_nav_failed = false;
                        tab.last_http_status = None;
                    }
                    Some(u)
                }
                SidebarUrlDecision::BlockedInternalPort(_) => {
                    return Err((403, "blocked_internal_port", "无法在侧边栏浏览应用内部受保护端口".into()));
                }
                SidebarUrlDecision::ExternalScheme { scheme, .. } => {
                    return Err((400, "external_scheme", format!("外部协议 {scheme}: 需由系统应用打开")));
                }
                SidebarUrlDecision::RejectedScheme(s) => {
                    return Err((400, "invalid_scheme", format!("不支持在侧边栏打开 {s}: 协议")));
                }
                SidebarUrlDecision::InvalidUrl(m) => {
                    return Err((400, "invalid_scheme", m));
                }
            }
        } else {
            None
        };

        let Some(app) = app else {
            return Ok((Some(cur_zoom), Some(cur_muted)));
        };

        let action_owned = action.to_string();
        let query_owned = query.map(str::to_string);
        let tab_id_owned = tab_id.to_string();
        let app_c = app.clone();
        let _ = app.run_on_main_thread(move || {
            let Some(wv) = app_c.get_webview(&label) else {
                return;
            };
            match action_owned.as_str() {
                "navigate" => {
                    if let Some(u) = validated_nav_url {
                        let _ = wv.navigate(u);
                    }
                }
                "show" => {
                    let _ = wv.show();
                }
                "hide" => {
                    let _ = wv.hide();
                }
                "reload" => {
                    if let Some(target) = failed_reload_url {
                        let _ = wv.navigate(target);
                    } else {
                        let _ = wv.reload();
                    }
                }
                "set_zoom" => {
                    let _ = wv.set_zoom((cur_zoom as f64) / 100.0);
                }
                _ => {
                    #[cfg(target_os = "macos")]
                    macos::perform_platform_action(
                        &wv,
                        &tab_id_owned,
                        &action_owned,
                        cur_muted,
                        query_owned.as_deref(),
                    );
                    #[cfg(target_os = "windows")]
                    windows::perform_platform_action(
                        &wv,
                        &tab_id_owned,
                        &action_owned,
                        cur_muted,
                        query_owned.as_deref(),
                    );
                }
            }
        });

        Ok((Some(cur_zoom), Some(cur_muted)))
    }

    pub async fn capture_snapshot(self: &Arc<Self>, tab_id: &str, hide_after: bool) -> (u64, bool) {
        let (app, label, start_gen) = {
            let guard = self.inner.lock().unwrap();
            let Some(tab) = guard.live_tabs.get(tab_id) else {
                return (0, true);
            };
            (guard.app.clone(), tab.label.clone(), tab.visibility_gen)
        };
        let Some(app) = app else {
            return (0, true);
        };

        let (tx, rx) = tokio::sync::oneshot::channel::<Option<Vec<u8>>>();
        let app_c = app.clone();
        let label_c = label.clone();
        let _ = app.run_on_main_thread(move || {
            let Some(wv) = app_c.get_webview(&label_c) else {
                let _ = tx.send(None);
                return;
            };
            #[cfg(target_os = "macos")]
            macos::capture_snapshot_png(&wv, tx);
            #[cfg(target_os = "windows")]
            windows::capture_snapshot_png(&wv, tx);
            #[cfg(not(any(target_os = "macos", target_os = "windows")))]
            {
                let _ = tx.send(None);
            }
        });

        let captured = tokio::time::timeout(SNAPSHOT_TIMEOUT, rx).await;
        let (seq, timed_out) = match captured {
            Ok(Ok(Some(png))) if !png.is_empty() => (self.store_snapshot(tab_id, png), false),
            _ => (0, true),
        };

        // Guard against rapid un-occlusion race (<120ms): only hide if no newer show/hide arrived in flight.
        if hide_after {
            let still_matching = self
                .inner
                .lock()
                .unwrap()
                .live_tabs
                .get(tab_id)
                .map(|t| t.visibility_gen == start_gen)
                .unwrap_or(false);
            if still_matching {
                let _ = self.perform_action(tab_id, "hide", None, None, None, None);
            }
        }

        (seq, timed_out)
    }

    pub fn on_web_content_process_terminated(&self, webview_label: &str) {
        let Some(tab_id) = webview_label.strip_prefix(SIDEBAR_WEBVIEW_PREFIX) else {
            return;
        };
        let (app, payload) = {
            let mut guard = self.inner.lock().unwrap();
            let app = guard.app.clone();
            let Some(tab) = guard.live_tabs.remove(tab_id) else {
                return;
            };
            guard.snapshots.remove(tab_id);
            (
                app,
                json!({
                    "type": "crashed",
                    "tab_id": tab.tab_id,
                    "conversation_id": tab.conversation_id,
                    "url": tab.url,
                }),
            )
        };
        if let Some(app_ref) = app.as_ref() {
            let lbl = webview_label.to_string();
            let app_c = app_ref.clone();
            let _ = app_ref.run_on_main_thread(move || {
                if let Some(wv) = app_c.get_webview(&lbl) {
                    let _ = wv.close();
                }
            });
            #[cfg(target_os = "macos")]
            macos::cleanup_tab_delegates(app_ref, tab_id);
        }
        self.emit_event(payload);
    }

    pub fn teardown_conversation(&self, conversation_id: &str) {
        let (app, labels_to_close, popups_to_close, audible_cleared) = {
            let mut guard = self.inner.lock().unwrap();
            let app = guard.app.clone();
            let tab_ids: Vec<String> = guard
                .live_tabs
                .values()
                .filter(|t| t.conversation_id == conversation_id)
                .map(|t| t.tab_id.clone())
                .collect();
            let mut labels = Vec::new();
            let mut audible = Vec::new();
            for id in tab_ids {
                guard.snapshots.remove(&id);
                if let Some(tab) = guard.live_tabs.remove(&id) {
                    labels.push(tab.label);
                    if tab.is_playing_audio {
                        audible.push(tab.tab_id);
                    }
                }
            }
            let popup_keys: Vec<String> = guard
                .popups
                .values()
                .filter(|p| p.conversation_id == conversation_id)
                .map(|p| p.label.clone())
                .collect();
            for pk in &popup_keys {
                guard.popups.remove(pk);
            }
            (app, labels, popup_keys, audible)
        };
        for tid in audible_cleared {
            self.emit_event(json!({
                "type": "audio_state_changed",
                "tab_id": tid,
                "conversation_id": conversation_id,
                "is_playing": false,
                "is_muted": false,
            }));
        }
        close_native_views(app, labels_to_close, popups_to_close, false, None);
    }

    /// Tear down all live child webviews and OAuth popups (used on team switch & app quit).
    /// Preserves persisted partitions and tabs on disk.
    pub fn teardown_live_all(&self) {
        let (app, labels, popups) = {
            let mut guard = self.inner.lock().unwrap();
            let app = guard.app.clone();
            let labels: Vec<String> = guard.live_tabs.drain().map(|(_, t)| t.label).collect();
            let popups: Vec<String> = guard.popups.drain().map(|(_, p)| p.label).collect();
            guard.snapshots.clear();
            guard.downloads.clear();
            guard.sidebar_has_focus = false;
            (app, labels, popups)
        };
        close_native_views(app.clone(), labels, popups, false, None);
        #[cfg(target_os = "macos")]
        if let Some(app_handle) = app {
            macos::cleanup_all_tab_delegates(&app_handle);
        }
    }

    /// Tear down all live child webviews/popups AND wipe browsing data + remove retired OS storage partitions
    /// (used on logout, account switch, or team removal).
    pub fn teardown_and_wipe_partitions(&self, retired_uuids: Vec<Uuid>) {
        let (app, labels, popups) = {
            let mut guard = self.inner.lock().unwrap();
            let app = guard.app.clone();
            let labels: Vec<String> = guard.live_tabs.drain().map(|(_, t)| t.label).collect();
            let popups: Vec<String> = guard.popups.drain().map(|(_, p)| p.label).collect();
            guard.snapshots.clear();
            guard.downloads.clear();
            guard.sidebar_has_focus = false;
            (app, labels, popups)
        };
        #[cfg(target_os = "windows")]
        let after_close = self.build_windows_profile_cleanup(retired_uuids.clone(), app.is_some());
        #[cfg(not(target_os = "windows"))]
        let after_close: Option<Box<dyn FnOnce() + Send + 'static>> = None;

        close_native_views(app.clone(), labels, popups, true, after_close);

        #[cfg(target_os = "macos")]
        if let Some(app_handle) = app {
            macos::cleanup_all_tab_delegates(&app_handle);
            macos::remove_data_stores(&app_handle, retired_uuids);
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        let _ = retired_uuids;
    }

    /// Tear down live views belonging to a specific `storage_key` AND remove retired OS storage partitions
    /// without disrupting live views of another active workspace.
    pub fn teardown_origin_and_wipe_partitions(&self, storage_key: &str, retired_uuids: Vec<Uuid>) {
        let (app, labels, popups) = {
            let mut guard = self.inner.lock().unwrap();
            let app = guard.app.clone();
            let victim_ids: Vec<String> = guard
                .live_tabs
                .values()
                .filter(|t| t.storage_key == storage_key)
                .map(|t| t.tab_id.clone())
                .collect();
            let mut labels = Vec::new();
            for id in victim_ids {
                guard.snapshots.remove(&id);
                if let Some(tab) = guard.live_tabs.remove(&id) {
                    labels.push(tab.label);
                }
            }
            guard.downloads.retain(|_, d| d.storage_key != storage_key);
            let popups: Vec<String> = if labels.is_empty() {
                Vec::new()
            } else {
                guard.popups.drain().map(|(_, p)| p.label).collect()
            };
            (app, labels, popups)
        };
        #[cfg(target_os = "windows")]
        let after_close = self.build_windows_profile_cleanup(retired_uuids.clone(), app.is_some());
        #[cfg(not(target_os = "windows"))]
        let after_close: Option<Box<dyn FnOnce() + Send + 'static>> = None;

        close_native_views(app.clone(), labels, popups, true, after_close);

        #[cfg(target_os = "macos")]
        if let Some(app_handle) = app {
            macos::remove_data_stores(&app_handle, retired_uuids);
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        let _ = retired_uuids;
    }

    #[cfg(target_os = "windows")]
    fn build_windows_profile_cleanup(
        &self,
        retired_uuids: Vec<Uuid>,
        run_in_background: bool,
    ) -> Option<Box<dyn FnOnce() + Send + 'static>> {
        if retired_uuids.is_empty() {
            return None;
        }
        // Persist immediately before closing views so any crash/exit leaves UUIDs queued for cold-start sweep.
        self.store
            .lock()
            .unwrap()
            .record_pending_cleanup_uuids(&retired_uuids);
        let store = self.store.clone();
        Some(Box::new(move || {
            profile_cleanup::cleanup_retired_profiles(store, retired_uuids, run_in_background);
        }))
    }

    pub fn track_popup(&self, label: String, conversation_id: String) {
        self.inner.lock().unwrap().popups.insert(
            label.clone(),
            TrackedPopup {
                label,
                conversation_id,
            },
        );
    }

    pub fn paths(&self) -> &DesktopPaths {
        &self.paths
    }
}

fn close_native_views(
    app: Option<AppHandle>,
    webview_labels: Vec<String>,
    popup_labels: Vec<String>,
    clear_browsing_data: bool,
    after_close: Option<Box<dyn FnOnce() + Send + 'static>>,
) {
    let Some(app) = app else {
        if let Some(cb) = after_close {
            cb();
        }
        return;
    };
    if webview_labels.is_empty() && popup_labels.is_empty() {
        if let Some(cb) = after_close {
            cb();
        }
        return;
    }
    #[cfg(target_os = "macos")]
    {
        for lbl in &webview_labels {
            if let Some(tid) = lbl.strip_prefix(SIDEBAR_WEBVIEW_PREFIX) {
                macos::cleanup_tab_delegates(&app, tid);
            }
        }
        for plbl in &popup_labels {
            macos::cleanup_popup_delegate(&app, plbl);
        }
    }
    let app_c = app.clone();
    let _ = app.run_on_main_thread(move || {
        for lbl in webview_labels {
            if let Some(wv) = app_c.get_webview(&lbl) {
                if clear_browsing_data {
                    let _ = wv.clear_all_browsing_data();
                }
                let _ = wv.close();
            }
        }
        for plbl in popup_labels {
            if let Some(win) = app_c.get_webview_window(&plbl) {
                if clear_browsing_data {
                    let _ = win.clear_all_browsing_data();
                }
                let _ = win.close();
            }
        }
        if let Some(cb) = after_close {
            cb();
        }
    });
}

#[allow(clippy::too_many_arguments)]
fn create_native_child_webview(
    app: &AppHandle,
    manager: Arc<SidebarBrowserManager>,
    label: &str,
    tab_id: &str,
    conversation_id: &str,
    storage_key: &str,
    user_id: &str,
    url: Url,
    bounds: LogicalBounds,
    _partition_uuid: Uuid,
    _profile_dir: &Path,
    bootstrap_port: u16,
    blocked_solo_ports: Vec<u16>,
) -> Result<(), String> {
    let main_win = app
        .get_window(MAIN_WINDOW_LABEL)
        .ok_or_else(|| "主窗口尚未创建".to_string())?;

    let mut builder = WebviewBuilder::new(label, WebviewUrl::External(url.clone()))
        .disable_drag_drop_handler()
        .zoom_hotkeys_enabled(false);

    #[cfg(target_os = "macos")]
    {
        builder = builder.data_store_identifier(_partition_uuid.into_bytes());
    }
    #[cfg(target_os = "windows")]
    {
        let _ = fs::create_dir_all(_profile_dir);
        builder = builder.data_directory(_profile_dir.to_path_buf());
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let _ = (_partition_uuid, _profile_dir);

    let nav_manager = manager.clone();
    let nav_tab_id = tab_id.to_string();
    let nav_conv_id = conversation_id.to_string();
    let nav_blocked_ports = blocked_solo_ports.clone();
    builder = builder.on_navigation(move |nav_url| {
        match validate_sidebar_url(nav_url.as_str(), bootstrap_port, &nav_blocked_ports) {
            SidebarUrlDecision::Allow(_) => true,
            SidebarUrlDecision::BlockedInternalPort(port) => {
                nav_manager.emit_event(json!({
                    "type": "navigation_blocked",
                    "tab_id": nav_tab_id,
                    "conversation_id": nav_conv_id,
                    "url": nav_url.as_str(),
                    "reason": "internal_host_port",
                    "port": port,
                }));
                false
            }
            SidebarUrlDecision::ExternalScheme { scheme, raw } => {
                nav_manager.emit_event(json!({
                    "type": "external_scheme_requested",
                    "tab_id": nav_tab_id,
                    "conversation_id": nav_conv_id,
                    "scheme": scheme,
                    "url": raw,
                }));
                false
            }
            SidebarUrlDecision::RejectedScheme(scheme) => {
                nav_manager.emit_event(json!({
                    "type": "navigation_blocked",
                    "tab_id": nav_tab_id,
                    "conversation_id": nav_conv_id,
                    "url": nav_url.as_str(),
                    "reason": "invalid_scheme",
                    "scheme": scheme,
                }));
                false
            }
            SidebarUrlDecision::InvalidUrl(_) => false,
        }
    });

    let nw_app = app.clone();
    let nw_manager = manager.clone();
    let nw_tab_id = tab_id.to_string();
    let nw_conv_id = conversation_id.to_string();
    let nw_blocked_ports = blocked_solo_ports.clone();
    builder = builder.on_new_window(move |target_url, features| {
        if !matches!(target_url.scheme(), "http" | "https" | "about") {
            if let SidebarUrlDecision::ExternalScheme { scheme, raw } =
                validate_sidebar_url(target_url.as_str(), bootstrap_port, &nw_blocked_ports)
            {
                nw_manager.emit_event(json!({
                    "type": "external_scheme_requested",
                    "tab_id": nw_tab_id,
                    "conversation_id": nw_conv_id,
                    "scheme": scheme,
                    "url": raw,
                }));
            }
            return NewWindowResponse::Deny;
        }
        if target_url.scheme() != "about" {
            if !matches!(
                validate_sidebar_url(target_url.as_str(), bootstrap_port, &nw_blocked_ports),
                SidebarUrlDecision::Allow(_)
            ) {
                return NewWindowResponse::Deny;
            }
        }

        let has_explicit_size = features.size().is_some();
        if !is_oauth_popup_request(&target_url, has_explicit_size) {
            nw_manager.emit_event(json!({
                "type": "new_tab_requested",
                "parent_tab_id": nw_tab_id,
                "conversation_id": nw_conv_id,
                "url": target_url.as_str(),
            }));
            return NewWindowResponse::Deny;
        }

        // Controlled isolated OAuth / login popup sharing the exact sidebar storage configuration.
        let popup_label = format!("{SIDEBAR_POPUP_PREFIX}{}", Uuid::new_v4().simple());
        let popup_size = features
            .size()
            .unwrap_or_else(|| LogicalSize::new(520.0, 680.0));
        let title = target_url
            .host_str()
            .map(|h| format!("登录 · {h}"))
            .unwrap_or_else(|| "第三方登录".to_string());
        let popup_blocked = nw_blocked_ports.clone();
        let mut popup_builder =
            WebviewWindowBuilder::new(&nw_app, &popup_label, WebviewUrl::External(target_url))
                .title(title)
                .inner_size(popup_size.width.clamp(380.0, 960.0), popup_size.height.clamp(420.0, 900.0))
                .center()
                .disable_drag_drop_handler()
                .on_navigation(move |u| {
                    if u.as_str().eq_ignore_ascii_case("about:blank") {
                        return true;
                    }
                    matches!(
                        validate_sidebar_url(u.as_str(), bootstrap_port, &popup_blocked),
                        SidebarUrlDecision::Allow(_)
                    )
                });
        #[cfg(target_os = "macos")]
        {
            popup_builder =
                popup_builder.with_webview_configuration(features.opener().target_configuration.clone());
        }
        #[cfg(target_os = "windows")]
        {
            popup_builder = popup_builder.with_environment(features.opener().environment.clone());
        }

        match popup_builder.build() {
            Ok(window) => {
                #[cfg(target_os = "macos")]
                macos::attach_popup_permission_hooks(
                    &window,
                    nw_manager.clone(),
                    nw_conv_id.clone(),
                    popup_label.clone(),
                );
                #[cfg(target_os = "windows")]
                windows::attach_popup_permission_hooks(
                    &window,
                    nw_manager.clone(),
                    nw_conv_id.clone(),
                    popup_label.clone(),
                );
                nw_manager.track_popup(popup_label, nw_conv_id.clone());
                NewWindowResponse::Create { window }
            }
            Err(err) => {
                append_host_log(
                    Some(nw_manager.paths()),
                    "WARN",
                    &format!("sidebar oauth popup build failed: {err}"),
                );
                NewWindowResponse::Deny
            }
        }
    });

    let native_bounds = resolve_child_bounds_on_main_thread(app, bounds);
    let child = main_win
        .add_child(
            builder,
            LogicalPosition::new(native_bounds.x, native_bounds.y),
            LogicalSize::new(native_bounds.width, native_bounds.height),
        )
        .map_err(|e| format!("创建侧栏网页视图失败: {e}"))?;

    #[cfg(target_os = "macos")]
    macos::attach_platform_hooks(
        &child,
        manager,
        tab_id.to_string(),
        conversation_id.to_string(),
        storage_key.to_string(),
        user_id.to_string(),
    );

    #[cfg(target_os = "windows")]
    windows::attach_platform_hooks(
        &child,
        manager,
        tab_id.to_string(),
        conversation_id.to_string(),
        storage_key.to_string(),
        user_id.to_string(),
    );

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let _ = (child, manager, tab_id, conversation_id, storage_key, user_id);

    Ok(())
}

#[cfg(test)]
mod tests;
#[cfg(test)]
mod nav_generation_tests;
