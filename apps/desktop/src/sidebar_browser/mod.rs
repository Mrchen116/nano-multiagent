//! Native Desktop sidebar child-WebView manager (macOS WKWebView + Windows WebView2).
//!
//! All Tauri `unstable` multi-webview operations (`Window::add_child`, `set_bounds`, isolated
//! storage partitions, OAuth `NewWindowResponse::Create` popups, snapshot-before-hide, downloads,
//! and platform delegates) are encapsulated behind this module.

#[cfg(target_os = "macos")]
pub(crate) mod macos;
#[cfg(target_os = "macos")]
pub(crate) mod macos_bounds;
#[cfg(target_os = "windows")]
pub(crate) mod windows;

use crate::config::{append_host_log, DesktopPaths};
use crate::local_node::{open_external_scheme_url, open_or_reveal_workspace_path};
use crate::sidebar_state::{
    validate_sidebar_url, SidebarAudioItem, SidebarStore, SidebarUrlDecision,
};
use crate::tray::MAIN_WINDOW_LABEL;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::webview::{NewWindowResponse, WebviewBuilder};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Rect, WebviewUrl, WebviewWindowBuilder};
use url::Url;
use uuid::Uuid;

pub const MAX_LIVE_BROWSER_WEBVIEWS: usize = 6;
pub const SNAPSHOT_TIMEOUT: Duration = Duration::from_millis(120);
pub const SIDEBAR_WEBVIEW_PREFIX: &str = "sidebar-web-";
pub const SIDEBAR_POPUP_PREFIX: &str = "sidebar-popup-";

#[derive(Debug, Clone, Copy)]
pub struct LogicalBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl LogicalBounds {
    pub fn clamped(self) -> Self {
        Self {
            x: self.x.max(0.0),
            y: self.y.max(0.0),
            width: self.width.max(1.0),
            height: self.height.max(1.0),
        }
    }

    /// Shift DOM-relative `y` downward by a non-negative finite top content inset (macOS titlebar).
    pub fn with_top_inset(self, top_inset: f64) -> Self {
        let clamped = self.clamped();
        let offset = if top_inset.is_finite() && top_inset > 0.0 {
            top_inset
        } else {
            0.0
        };
        Self {
            y: clamped.y + offset,
            ..clamped
        }
    }

    pub fn to_tauri_rect(self) -> Rect {
        let c = self.clamped();
        Rect {
            position: LogicalPosition::new(c.x, c.y).into(),
            size: LogicalSize::new(c.width, c.height).into(),
        }
    }
}

fn resolve_child_bounds_on_main_thread(app: &AppHandle, bounds: LogicalBounds) -> LogicalBounds {
    #[cfg(target_os = "macos")]
    {
        macos_bounds::resolve_native_bounds(app, bounds)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        bounds.clamped()
    }
}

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
    pub last_used_seq: u64,
    pub visible: bool,
    pub is_playing_audio: bool,
    pub is_muted: bool,
    pub zoom_percent: i64,
    pub can_go_back: bool,
    pub can_go_forward: bool,
    pub last_http_status: Option<u16>,
    pub visibility_gen: u64,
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
struct BrowserManagerInner {
    app: Option<AppHandle>,
    bootstrap_port: u16,
    blocked_solo_ports: Vec<u16>,
    live_tabs: HashMap<String, LiveBrowserTab>,
    popups: HashMap<String, TrackedPopup>,
    downloads: HashMap<String, TrackedDownload>,
    snapshots: HashMap<String, (u64, Vec<u8>)>,
    /// Tracks whether the active right-sidebar panel currently holds focus (either in main-ui DOM or child WebView).
    sidebar_has_focus: bool,
}

pub struct SidebarBrowserManager {
    paths: DesktopPaths,
    inner: Mutex<BrowserManagerInner>,
    seq: AtomicU64,
    store: Arc<Mutex<SidebarStore>>,
}

/// Classify whether a `window.open` / `target="_blank"` request should open in a controlled isolated OAuth popup
/// rather than a new sidebar tab.
pub fn is_oauth_popup_request(url: &Url, has_explicit_size: bool) -> bool {
    if has_explicit_size {
        return true;
    }
    let raw = url.as_str();
    if raw.eq_ignore_ascii_case("about:blank") {
        return true;
    }
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    let path = url.path().to_ascii_lowercase();
    if matches!(
        host.as_str(),
        "accounts.google.com"
            | "login.microsoftonline.com"
            | "appleid.apple.com"
            | "passport.feishu.cn"
            | "passport.larksuite.com"
            | "open.feishu.cn"
            | "open.larksuite.com"
    ) {
        return true;
    }
    if host == "github.com" && path.starts_with("/login/oauth") {
        return true;
    }
    path.contains("/oauth") || path.contains("/authorize") || path.contains("/login/oauth")
}

/// Sanitize a suggested filename and generate a unique non-overwriting destination inside OS Downloads.
pub fn unique_downloads_destination(suggested: &str) -> Result<(String, PathBuf), String> {
    let base_dir = dirs::download_dir()
        .or_else(|| dirs::home_dir().map(|h| h.join("Downloads")))
        .ok_or_else(|| "无法确定系统下载目录".to_string())?;
    fs::create_dir_all(&base_dir).map_err(|e| format!("无法准备系统下载目录: {e}"))?;
    unique_path_in_dir(&base_dir, suggested)
}

pub fn unique_path_in_dir(base_dir: &Path, suggested: &str) -> Result<(String, PathBuf), String> {
    let raw_leaf = Path::new(suggested)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("download")
        .trim();
    let sanitized: String = raw_leaf
        .chars()
        .map(|c| {
            if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect();
    let sanitized = sanitized.trim_matches('.').trim();
    let clean_name = if sanitized.is_empty() {
        "download".to_string()
    } else {
        sanitized.to_string()
    };

    let candidate = base_dir.join(&clean_name);
    if !candidate.exists() {
        return Ok((clean_name, candidate));
    }

    let path_obj = Path::new(&clean_name);
    let stem = path_obj
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("download");
    let ext = path_obj.extension().and_then(|s| s.to_str());
    for n in 1..=9999 {
        let numbered = match ext {
            Some(e) if !e.is_empty() => format!("{stem} ({n}).{e}"),
            _ => format!("{stem} ({n})"),
        };
        let next = base_dir.join(&numbered);
        if !next.exists() {
            return Ok((numbered, next));
        }
    }
    Err("下载目录存在过多同名文件".into())
}

/// Select least-recently-used tab to evict when live count exceeds `MAX_LIVE_BROWSER_WEBVIEWS`.
/// Prefers non-audible tabs before audible tabs, never evicting `protect_tab_id`.
pub fn pick_lru_eviction_candidate(
    tabs: &HashMap<String, LiveBrowserTab>,
    protect_tab_id: &str,
) -> Option<String> {
    let non_audible = tabs
        .values()
        .filter(|t| t.tab_id != protect_tab_id && !t.is_playing_audio)
        .min_by_key(|t| t.last_used_seq)
        .map(|t| t.tab_id.clone());
    if non_audible.is_some() {
        return non_audible;
    }
    tabs.values()
        .filter(|t| t.tab_id != protect_tab_id)
        .min_by_key(|t| t.last_used_seq)
        .map(|t| t.tab_id.clone())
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

    pub fn register_download(&self, dl: TrackedDownload) {
        let payload = json!({
            "type": "download_updated",
            "download_id": dl.download_id,
            "tab_id": dl.tab_id,
            "file_name": dl.file_name,
            "status": dl.status,
            "received_bytes": dl.received_bytes,
            "total_bytes": dl.total_bytes,
        });
        self.inner
            .lock()
            .unwrap()
            .downloads
            .insert(dl.download_id.clone(), dl);
        self.emit_event(payload);
    }

    pub fn update_download_progress(
        &self,
        download_id: &str,
        status: &str,
        received_bytes: u64,
        total_bytes: Option<u64>,
        error: Option<&str>,
    ) {
        let payload = {
            let mut guard = self.inner.lock().unwrap();
            let Some(dl) = guard.downloads.get_mut(download_id) else {
                return;
            };
            dl.status = status.to_string();
            dl.received_bytes = received_bytes;
            if total_bytes.is_some() {
                dl.total_bytes = total_bytes;
            }
            json!({
                "type": "download_updated",
                "download_id": dl.download_id,
                "tab_id": dl.tab_id,
                "file_name": dl.file_name,
                "status": dl.status,
                "received_bytes": dl.received_bytes,
                "total_bytes": dl.total_bytes,
                "error": error,
            })
        };
        self.emit_event(payload);
    }

    pub fn handle_download_action(
        &self,
        download_id: &str,
        action: &str,
        storage_key: &str,
        user_id: &str,
    ) -> Result<(), (u16, &'static str, String)> {
        let dl = {
            let guard = self.inner.lock().unwrap();
            guard
                .downloads
                .get(download_id)
                .filter(|d| d.storage_key == storage_key && d.user_id == user_id)
                .cloned()
        }
        .ok_or_else(|| (404, "download_missing", "未找到对应下载记录".to_string()))?;

        match action {
            "reveal" => {
                if !dl.dest_path.exists() {
                    return Err((404, "download_missing", "已下载文件已被移动或删除".into()));
                }
                open_or_reveal_workspace_path(&self.paths, &dl.dest_path, true)
                    .map_err(|e| (500, "desktop_launch_failed", e))
            }
            "cancel" => {
                let app = self.inner.lock().unwrap().app.clone();
                if let Some(app_ref) = app.as_ref() {
                    #[cfg(target_os = "macos")]
                    macos::cancel_download(app_ref, download_id);
                    #[cfg(target_os = "windows")]
                    windows::cancel_download(app_ref, download_id);
                    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
                    let _ = app_ref;
                }
                let _ = fs::remove_file(&dl.dest_path);
                self.update_download_progress(download_id, "cancelled", dl.received_bytes, dl.total_bytes, None);
                Ok(())
            }
            "retry" => {
                let app = self.inner.lock().unwrap().app.clone();
                let label = format!("{SIDEBAR_WEBVIEW_PREFIX}{}", dl.tab_id);
                let Some(app) = app else {
                    return Err((409, "download_retry_unavailable", "窗口不可用".into()));
                };
                if app.get_webview(&label).is_none() {
                    return Err((409, "download_retry_unavailable", "原网页标签已关闭，请在浏览器中重新下载".into()));
                }
                #[cfg(target_os = "macos")]
                macos::retry_download(&app, &label, &dl.source_url)
                    .map_err(|e| (500, "download_retry_failed", e))?;
                #[cfg(target_os = "windows")]
                windows::retry_download(&app, &label, &dl.source_url)
                    .map_err(|e| (500, "download_retry_failed", e))?;
                Ok(())
            }
            _ => Err((400, "download_invalid", "不支持的下载操作".into())),
        }
    }

    pub fn open_or_activate_tab(
        self: &Arc<Self>,
        storage_key: &str,
        user_id: &str,
        conversation_id: &str,
        tab_id: &str,
        parsed_url: Url,
        bounds: LogicalBounds,
    ) -> Result<Vec<String>, String> {
        let now_seq = self.seq.fetch_add(1, Ordering::Relaxed);
        let label = format!("{SIDEBAR_WEBVIEW_PREFIX}{tab_id}");

        let (app, bootstrap_port, blocked_ports, existing_snapshot, evicted) = {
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
                let snap = json!({
                    "type": "nav_state",
                    "tab_id": existing.tab_id,
                    "conversation_id": existing.conversation_id,
                    "url": existing.url,
                    "title": existing.title,
                    "favicon_url": existing.favicon_url,
                    "is_loading": false,
                    "can_go_back": existing.can_go_back,
                    "can_go_forward": existing.can_go_forward,
                    "http_status": existing.last_http_status,
                });
                (app, bootstrap_port, blocked_ports, Some(snap), Vec::new())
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
                        last_used_seq: now_seq,
                        visible: true,
                        is_playing_audio: false,
                        is_muted: false,
                        zoom_percent: 100,
                        can_go_back: false,
                        can_go_forward: false,
                        last_http_status: None,
                        visibility_gen: 1,
                    },
                );
                (app, bootstrap_port, blocked_ports, None, evicted_ids)
            }
        };

        // Headless test mode (no Tauri AppHandle attached): logical state is updated above.
        let Some(app) = app else {
            if let Some(snap) = existing_snapshot {
                self.emit_event(snap);
            }
            return Ok(evicted);
        };

        if let Some(snap) = existing_snapshot {
            let app_c = app.clone();
            let label_c = label.clone();
            let mgr_c = self.clone();
            // Do NOT force re-navigation on an already-live tab so SPA pushState/hash, scroll, and forms stay intact.
            let _ = app.run_on_main_thread(move || {
                if let Some(wv) = app_c.get_webview(&label_c) {
                    let rect = resolve_child_bounds_on_main_thread(&app_c, bounds).to_tauri_rect();
                    let _ = wv.set_bounds(rect);
                    let _ = wv.show();
                }
                mgr_c.emit_event(snap);
            });
            return Ok(evicted);
        }

        let partition_uuid = if user_id.is_empty() {
            Uuid::new_v4()
        } else {
            self.store
                .lock()
                .unwrap()
                .ensure_partition_uuid(storage_key, user_id)?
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
                manager,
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
            let _ = tx.send(result);
        });
        if let Err(err) = schedule_res {
            return Err(format!("无法在主线程创建侧栏浏览器: {err}"));
        }
        match rx.recv_timeout(Duration::from_secs(5)) {
            Ok(Ok(())) => Ok(evicted),
            Ok(Err(e)) => Err(e),
            Err(_) => Err("创建侧栏浏览器视图超时".into()),
        }
    }

    pub fn set_bounds(&self, tab_id: &str, bounds: LogicalBounds) {
        let (app, label) = {
            let guard = self.inner.lock().unwrap();
            let Some(tab) = guard.live_tabs.get(tab_id) else {
                return;
            };
            (guard.app.clone(), tab.label.clone())
        };
        let Some(app) = app else { return; };
        let app_c = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(wv) = app_c.get_webview(&label) {
                let rect = resolve_child_bounds_on_main_thread(&app_c, bounds).to_tauri_rect();
                let _ = wv.set_bounds(rect);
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
        let (app, label, bootstrap_port, blocked_ports, cur_zoom, cur_muted) = {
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
            (app, tab.label.clone(), bp, sp, tab.zoom_percent, tab.is_muted)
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
                SidebarUrlDecision::Allow(u) => Some(u),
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
                    let _ = wv.reload();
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
        close_native_views(app, labels_to_close, popups_to_close, false);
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
        close_native_views(app.clone(), labels, popups, false);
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
        close_native_views(app.clone(), labels, popups, true);

        #[cfg(target_os = "macos")]
        if let Some(app_handle) = app {
            macos::cleanup_all_tab_delegates(&app_handle);
            macos::remove_data_stores(&app_handle, retired_uuids);
        }
        #[cfg(not(target_os = "macos"))]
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
        close_native_views(app.clone(), labels, popups, true);

        #[cfg(target_os = "macos")]
        if let Some(app_handle) = app {
            macos::remove_data_stores(&app_handle, retired_uuids);
        }
        #[cfg(not(target_os = "macos"))]
        let _ = retired_uuids;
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
) {
    let Some(app) = app else { return; };
    if webview_labels.is_empty() && popup_labels.is_empty() {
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
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn logical_bounds_with_top_inset_shifts_only_y_and_guards_invalid_offsets() {
        let b = LogicalBounds {
            x: 870.0,
            y: 74.0,
            width: 600.0,
            height: 759.0,
        };
        let shifted = b.with_top_inset(28.0);
        assert_eq!(shifted.x, 870.0);
        assert_eq!(shifted.y, 102.0);
        assert_eq!(shifted.width, 600.0);
        assert_eq!(shifted.height, 759.0);

        let unchanged = b.with_top_inset(-12.0);
        assert_eq!(unchanged.y, 74.0);
        let nan_safe = b.with_top_inset(f64::NAN);
        assert_eq!(nan_safe.y, 74.0);
    }

    #[test]
    fn oauth_popup_classifier_distinguishes_normal_target_blank_from_login_popups() {
        let doc = Url::parse("https://v2.tauri.app/develop/").unwrap();
        assert!(!is_oauth_popup_request(&doc, false));
        assert!(is_oauth_popup_request(&doc, true));

        let google = Url::parse("https://accounts.google.com/o/oauth2/v2/auth?client_id=1").unwrap();
        assert!(is_oauth_popup_request(&google, false));

        let gh = Url::parse("https://github.com/login/oauth/authorize?client_id=1").unwrap();
        assert!(is_oauth_popup_request(&gh, false));

        let blank = Url::parse("about:blank").unwrap();
        assert!(is_oauth_popup_request(&blank, false));
    }

    #[test]
    fn unique_path_in_dir_numbers_duplicates_and_blocks_traversal() {
        let dir = TempDir::new().unwrap();
        let (n1, p1) = unique_path_in_dir(dir.path(), "../../report.pdf").unwrap();
        assert_eq!(n1, "report.pdf");
        assert_eq!(p1, dir.path().join("report.pdf"));
        fs::write(&p1, b"first").unwrap();

        let (n2, p2) = unique_path_in_dir(dir.path(), "report.pdf").unwrap();
        assert_eq!(n2, "report (1).pdf");
        assert_eq!(p2, dir.path().join("report (1).pdf"));
    }

    #[test]
    fn lru_eviction_prefers_oldest_non_audible_before_audible() {
        let mut map = HashMap::new();
        for (idx, (id, audible)) in [("a", true), ("b", false), ("c", false)].into_iter().enumerate() {
            map.insert(
                id.to_string(),
                LiveBrowserTab {
                    tab_id: id.to_string(),
                    label: format!("sidebar-web-{id}"),
                    conversation_id: "c1".into(),
                    storage_key: "sk".into(),
                    user_id: "u1".into(),
                    url: "https://example.com".into(),
                    title: id.into(),
                    favicon_url: None,
                    last_used_seq: idx as u64,
                    visible: false,
                    is_playing_audio: audible,
                    is_muted: false,
                    zoom_percent: 100,
                    can_go_back: false,
                    can_go_forward: false,
                    last_http_status: Some(200),
                    visibility_gen: 0,
                },
            );
        }
        // "a" is oldest (seq 0) but audible, so "b" (seq 1, non-audible) is evicted first.
        assert_eq!(pick_lru_eviction_candidate(&map, "c").as_deref(), Some("b"));
        map.remove("b");
        // Now only audible "a" remains besides protected "c", so "a" is evicted.
        assert_eq!(pick_lru_eviction_candidate(&map, "c").as_deref(), Some("a"));
    }

    #[test]
    fn open_external_scheme_allows_mailto_and_rejects_dangerous_schemes() {
        let dir = TempDir::new().unwrap();
        let paths = DesktopPaths::resolve(&crate::config::DesktopCliOptions {
            isolated_root: Some(dir.path().to_path_buf()),
            ..Default::default()
        })
        .unwrap();
        std::env::set_var("CREWDEN_SUPPRESS_OS_OPEN", "1");
        assert!(open_external_scheme_url(&paths, "mailto:test@example.com").is_ok());
        assert!(open_external_scheme_url(&paths, "file:///etc/passwd").is_err());
        assert!(open_external_scheme_url(&paths, "javascript:alert(1)").is_err());
        assert!(open_external_scheme_url(&paths, "https://example.com").is_err());
    }
}
