//! Sidebar child-WebView geometry, OAuth popup classification, and LRU eviction helpers.

use super::LiveBrowserTab;
use std::collections::HashMap;
use tauri::{AppHandle, LogicalPosition, LogicalSize, PhysicalPosition, PhysicalSize, Rect};
use url::Url;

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

    /// Convert logical CSS/DIP bounds to physical pixels using an explicit monitor scale factor
    /// (used on Windows `WindowEvent::ScaleFactorChanged` so mixed-DPI moves never desync).
    pub fn to_physical_rect(self, scale_factor: f64) -> Rect {
        let c = self.clamped();
        let scale = if scale_factor.is_finite() && scale_factor > 0.0 {
            scale_factor
        } else {
            1.0
        };
        Rect {
            position: PhysicalPosition::new(
                (c.x * scale).round() as i32,
                (c.y * scale).round() as i32,
            )
            .into(),
            size: PhysicalSize::new(
                (c.width * scale).round().max(1.0) as u32,
                (c.height * scale).round().max(1.0) as u32,
            )
            .into(),
        }
    }
}

pub(super) fn resolve_child_bounds_on_main_thread(
    app: &AppHandle,
    bounds: LogicalBounds,
) -> LogicalBounds {
    #[cfg(target_os = "macos")]
    {
        super::macos_bounds::resolve_native_bounds(app, bounds)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        bounds.clamped()
    }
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
