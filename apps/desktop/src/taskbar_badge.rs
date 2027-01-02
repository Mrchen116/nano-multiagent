//! Cross-platform window unread, taskbar attention, and Windows tray unread-dot dispatcher.
//!
//! macOS uses Tauri's native Dock `set_badge_count` and monochrome menu-bar template icon,
//! while Windows 10/11 uses Win32 `FlashWindowEx` (`FLASHW_TRAY` / `FLASHW_STOP`) to highlight
//! the taskbar button and composites a clean, digit-free red unread dot onto the colorful
//! system tray icon.

use crate::notifications::{DeliveredNotificationMeta, DismissFilter};

const MAX_ZERO_UNREAD_ALERTS: usize = 128;

fn sanitize_alert_route(route: &str) -> Option<String> {
    let trimmed = route.trim();
    if trimmed.starts_with('/') && !trimmed.starts_with("//") {
        Some(trimmed.to_string())
    } else {
        None
    }
}

/// Build sanitized zero-unread alert metadata for the taskbar attention ledger.
///
/// Returns `None` when `is_zero_unread_alert` is `false` or when no valid app-local
/// route is available.
pub fn build_zero_unread_alert_meta(
    target_route: Option<&str>,
    is_zero_unread_alert: bool,
    meta: Option<&DeliveredNotificationMeta>,
) -> Option<DeliveredNotificationMeta> {
    if !is_zero_unread_alert {
        return None;
    }
    if let Some(m) = meta {
        let route = sanitize_alert_route(&m.route)
            .or_else(|| target_route.and_then(sanitize_alert_route))?;
        return Some(DeliveredNotificationMeta { route, ..m.clone() });
    }
    let route = target_route.and_then(sanitize_alert_route)?;
    Some(DeliveredNotificationMeta {
        scope: String::new(),
        route,
        kind: None,
        request_id: None,
        permission_tag: None,
    })
}

/// Ordered ledger of active zero-unread alerts (pending tool approval, muted `@mention`,
/// or admin join request) backing tray click routing and the Windows tray red dot.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct ZeroUnreadAlertLedger {
    entries: Vec<DeliveredNotificationMeta>,
}

impl ZeroUnreadAlertLedger {
    /// Append and deduplicate a zero-unread alert so the newest active alert stays last.
    ///
    /// Returns `true` when the alert had a valid local route and was recorded.
    pub fn record(&mut self, mut meta: DeliveredNotificationMeta) -> bool {
        let Some(route) = sanitize_alert_route(&meta.route) else {
            return false;
        };
        meta.route = route;
        self.entries.retain(|existing| {
            if existing.scope != meta.scope {
                return true;
            }
            match (&existing.request_id, &meta.request_id) {
                (Some(a), Some(b)) => a != b,
                (None, None) => !(existing.route == meta.route && existing.kind == meta.kind),
                _ => true,
            }
        });
        if self.entries.len() >= MAX_ZERO_UNREAD_ALERTS {
            self.entries.remove(0);
        }
        self.entries.push(meta);
        true
    }

    /// Remove all entries matched by `filter` and return whether at least one was removed.
    pub fn dismiss_matching(&mut self, filter: &DismissFilter) -> bool {
        let before = self.entries.len();
        self.entries.retain(|meta| !filter.matches(meta));
        self.entries.len() != before
    }

    /// Remove entries targeting `route` after the user navigates directly to that route.
    pub fn remove_route(&mut self, route: &str) -> bool {
        let Some(normalized) = sanitize_alert_route(route) else {
            return false;
        };
        let before = self.entries.len();
        self.entries.retain(|meta| meta.route != normalized);
        self.entries.len() != before
    }

    /// Return the newest active zero-unread alert route without consuming it.
    pub fn latest_route(&self) -> Option<&str> {
        self.entries.last().map(|meta| meta.route.as_str())
    }

    /// Pop and return the newest active zero-unread alert route for tray left-click navigation.
    pub fn take_latest_route(&mut self) -> Option<String> {
        self.entries.pop().map(|meta| meta.route)
    }

    /// Clear all recorded zero-unread alerts.
    pub fn clear(&mut self) {
        self.entries.clear();
    }

    /// Return whether no unresolved zero-unread alerts remain.
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Return the count of currently unresolved zero-unread alerts.
    pub fn len(&self) -> usize {
        self.entries.len()
    }
}

/// Desired Windows taskbar attention transition for the main desktop window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowsTaskbarAttentionAction {
    /// Leave the taskbar button state unchanged.
    Noop,
    /// Highlight the taskbar button via Win32 `FLASHW_TRAY`.
    Highlight,
    /// Clear any active taskbar highlight via Win32 `FLASHW_STOP`.
    Clear,
}

/// Pure state machine tracking unread transitions, Windows taskbar highlight, tray unread dot,
/// and the active zero-unread alert ledger.
///
/// Kept unconditionally compiled across all platforms so unit tests and cross-platform tray
/// click routing share one authoritative implementation on macOS, Linux, and Windows alike.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct WindowsTaskbarAttentionTracker {
    /// Last observed unread total for the active session (`None` until first sync establishes baseline).
    last_unread: Option<u64>,
    highlighted: bool,
    /// Ordered ledger of unresolved zero-unread alerts (muted `@mention`, pending approval,
    /// or join request); keeps the tray dot and click target accurate until dismissed, focused, or cleared.
    zero_unread_alerts: ZeroUnreadAlertLedger,
}

impl WindowsTaskbarAttentionTracker {
    /// Advance unread tracking and return the taskbar attention action for Windows.
    ///
    /// - The first update after cold start or session switch (`last_unread == None`) only
    ///   establishes the session baseline so historical unreads do not falsely flash.
    /// - Clearing on `total_unread == 0` requires a real positive-to-zero transition and no
    ///   remaining unresolved zero-unread alerts so pending approvals or muted `@mention`s are
    ///   not extinguished by unrelated conversation updates.
    pub fn on_unread_updated(
        &mut self,
        total_unread: u64,
        has_taskbar_button: bool,
        is_focused: bool,
    ) -> WindowsTaskbarAttentionAction {
        let prev = self.last_unread;
        self.last_unread = Some(total_unread);

        let Some(prev_unread) = prev else {
            return WindowsTaskbarAttentionAction::Noop;
        };

        if total_unread == 0 {
            if prev_unread > 0 && self.zero_unread_alerts.is_empty() && self.highlighted {
                self.highlighted = false;
                return if has_taskbar_button {
                    WindowsTaskbarAttentionAction::Clear
                } else {
                    WindowsTaskbarAttentionAction::Noop
                };
            }
            return WindowsTaskbarAttentionAction::Noop;
        }

        if total_unread > prev_unread && has_taskbar_button && !is_focused && !self.highlighted {
            self.highlighted = true;
            return WindowsTaskbarAttentionAction::Highlight;
        }

        WindowsTaskbarAttentionAction::Noop
    }

    /// Trigger Windows taskbar highlight (and record any zero-unread alert metadata) when an
    /// eligible background OS notification arrives.
    ///
    /// Covers events that do not increment total unread (muted `@mention`, pending tool
    /// permission approval, admin join request) even when the main window is hidden to the
    /// system tray or running in `--background` without a window yet.
    pub fn on_eligible_notification(
        &mut self,
        has_taskbar_button: bool,
        is_focused: bool,
        zero_unread_alert: Option<DeliveredNotificationMeta>,
    ) -> WindowsTaskbarAttentionAction {
        if !is_focused {
            if let Some(meta) = zero_unread_alert {
                self.zero_unread_alerts.record(meta);
            }
        }
        if has_taskbar_button && !is_focused && !self.highlighted {
            self.highlighted = true;
            return WindowsTaskbarAttentionAction::Highlight;
        }
        WindowsTaskbarAttentionAction::Noop
    }

    /// Dismiss active zero-unread alerts matching `filter` and stop taskbar flashing when
    /// the last unresolved zero-unread alert clears at zero unread.
    pub fn on_notifications_dismissed(
        &mut self,
        filter: &DismissFilter,
        has_taskbar_button: bool,
    ) -> WindowsTaskbarAttentionAction {
        if self.zero_unread_alerts.dismiss_matching(filter) && self.zero_unread_alerts.is_empty() {
            return self.on_zero_unread_alerts_cleared(has_taskbar_button);
        }
        WindowsTaskbarAttentionAction::Noop
    }

    /// Remove any zero-unread alerts matching `route` after direct navigation to that route.
    pub fn on_route_visited(
        &mut self,
        route: &str,
        has_taskbar_button: bool,
    ) -> WindowsTaskbarAttentionAction {
        if self.zero_unread_alerts.remove_route(route) && self.zero_unread_alerts.is_empty() {
            return self.on_zero_unread_alerts_cleared(has_taskbar_button);
        }
        WindowsTaskbarAttentionAction::Noop
    }

    /// Reconcile taskbar highlight once all active zero-unread alerts have cleared.
    pub fn on_zero_unread_alerts_cleared(
        &mut self,
        has_taskbar_button: bool,
    ) -> WindowsTaskbarAttentionAction {
        if self.last_unread.unwrap_or(0) == 0 && self.highlighted {
            self.highlighted = false;
            return if has_taskbar_button {
                WindowsTaskbarAttentionAction::Clear
            } else {
                WindowsTaskbarAttentionAction::Noop
            };
        }
        WindowsTaskbarAttentionAction::Noop
    }

    /// Clear highlight and zero-unread tray alert state when the main window gains focus or is activated.
    pub fn on_window_focused(&mut self) -> WindowsTaskbarAttentionAction {
        self.zero_unread_alerts.clear();
        if self.highlighted {
            self.highlighted = false;
            return WindowsTaskbarAttentionAction::Clear;
        }
        WindowsTaskbarAttentionAction::Noop
    }

    /// Reset highlight state when the main window hides to the system tray (taskbar button destroyed).
    pub fn on_window_hidden(&mut self) {
        self.highlighted = false;
    }

    /// Reset unread baseline, zero-unread alert ledger, and active highlight on logout or account/server switch.
    pub fn on_session_cleared(
        &mut self,
        has_taskbar_button: bool,
    ) -> WindowsTaskbarAttentionAction {
        self.last_unread = None;
        self.zero_unread_alerts.clear();
        if self.highlighted {
            self.highlighted = false;
            return if has_taskbar_button {
                WindowsTaskbarAttentionAction::Clear
            } else {
                WindowsTaskbarAttentionAction::Noop
            };
        }
        WindowsTaskbarAttentionAction::Noop
    }

    /// Return the newest active zero-unread alert route without consuming it.
    pub fn pending_alert_route(&self) -> Option<&str> {
        self.zero_unread_alerts.latest_route()
    }

    /// Consume and return the newest active zero-unread alert route for tray left-click navigation.
    pub fn take_pending_alert_route(&mut self) -> Option<String> {
        self.zero_unread_alerts.take_latest_route()
    }

    /// Return whether at least one unresolved zero-unread alert is currently active.
    pub fn has_zero_unread_alerts(&self) -> bool {
        !self.zero_unread_alerts.is_empty()
    }

    /// Return whether the tracker currently considers the taskbar button highlighted.
    pub fn is_highlighted(&self) -> bool {
        self.highlighted
    }

    /// Return whether the Windows system tray icon should display the digit-free unread red dot.
    pub fn show_tray_unread_dot(&self) -> bool {
        self.last_unread.unwrap_or(0) > 0 || self.has_zero_unread_alerts()
    }
}

/// Composite a clean, digit-free red unread dot onto the top-right corner of a Windows tray PNG.
///
/// Returns `(rgba, width, height)` ready for `tauri::image::Image::new_owned`. When
/// `show_unread_dot` is `false`, returns the unmodified decoded base icon RGBA bytes.
pub fn render_windows_tray_icon_rgba(
    base_png: &[u8],
    show_unread_dot: bool,
) -> Result<(Vec<u8>, u32, u32), String> {
    let base = tauri::image::Image::from_bytes(base_png).map_err(|e| e.to_string())?;
    let width = base.width();
    let height = base.height();
    let mut rgba = base.rgba().to_vec();
    if !show_unread_dot || width == 0 || height == 0 {
        return Ok((rgba, width, height));
    }

    const DOT_FILL_RGB: [f32; 3] = [240.0, 68.0, 56.0]; // #F04438
    const RING_RGB: [f32; 3] = [255.0, 255.0, 255.0];
    let min_dim = width.min(height) as f32;
    let cx = width as f32 * 0.78;
    let cy = height as f32 * 0.22;
    let outer_r = min_dim * 0.205;
    let inner_r = min_dim * 0.155;

    let min_x = ((cx - outer_r - 1.0).floor().max(0.0)) as u32;
    let max_x = ((cx + outer_r + 1.0).ceil().min(width as f32)) as u32;
    let min_y = ((cy - outer_r - 1.0).floor().max(0.0)) as u32;
    let max_y = ((cy + outer_r + 1.0).ceil().min(height as f32)) as u32;

    // 4x4 supersampled anti-aliased white halo + solid red dot blended source-over the base icon.
    for y in min_y..max_y {
        for x in min_x..max_x {
            let mut covered = 0u32;
            let mut r_sum = 0.0f32;
            let mut g_sum = 0.0f32;
            let mut b_sum = 0.0f32;
            for sy in 0..4 {
                let sample_y = y as f32 + (sy as f32 + 0.5) / 4.0;
                let dy = sample_y - cy;
                for sx in 0..4 {
                    let sample_x = x as f32 + (sx as f32 + 0.5) / 4.0;
                    let dx = sample_x - cx;
                    let dist = (dx * dx + dy * dy).sqrt();
                    if dist <= outer_r {
                        covered += 1;
                        let rgb = if dist <= inner_r { DOT_FILL_RGB } else { RING_RGB };
                        r_sum += rgb[0];
                        g_sum += rgb[1];
                        b_sum += rgb[2];
                    }
                }
            }
            if covered == 0 {
                continue;
            }
            let src_a = covered as f32 / 16.0;
            let src_r = r_sum / covered as f32;
            let src_g = g_sum / covered as f32;
            let src_b = b_sum / covered as f32;

            let offset = ((y * width + x) * 4) as usize;
            let dst_a = rgba[offset + 3] as f32 / 255.0;
            let out_a = src_a + dst_a * (1.0 - src_a);
            if out_a > 0.0 {
                let dst_r = rgba[offset] as f32;
                let dst_g = rgba[offset + 1] as f32;
                let dst_b = rgba[offset + 2] as f32;
                let out_r = (src_r * src_a + dst_r * dst_a * (1.0 - src_a)) / out_a;
                let out_g = (src_g * src_a + dst_g * dst_a * (1.0 - src_a)) / out_a;
                let out_b = (src_b * src_a + dst_b * dst_a * (1.0 - src_a)) / out_a;
                rgba[offset] = out_r.round().clamp(0.0, 255.0) as u8;
                rgba[offset + 1] = out_g.round().clamp(0.0, 255.0) as u8;
                rgba[offset + 2] = out_b.round().clamp(0.0, 255.0) as u8;
                rgba[offset + 3] = (out_a * 255.0).round().clamp(0.0, 255.0) as u8;
            }
        }
    }

    Ok((rgba, width, height))
}

/// Render the platform-appropriate tray / menu bar icon RGBA bytes and template flag.
///
/// - On Windows: always uses the colorful brand icon (`is_template = false`), compositing the
///   red unread dot when `show_unread_dot` is `true`.
/// - On macOS: uses the monochrome menu-bar template icon (`is_template = true`) when idle so
///   AppKit adapts cleanly to light/dark menu bars, and switches atomically to the high-contrast
///   brand icon with `#F04438` red dot (`is_template = false`) when `show_unread_dot` is `true`.
pub fn render_tray_icon_for_platform(
    is_macos: bool,
    template_png: &[u8],
    color_png: &[u8],
    show_unread_dot: bool,
) -> Result<(Vec<u8>, u32, u32, bool), String> {
    if is_macos && !show_unread_dot {
        let base = tauri::image::Image::from_bytes(template_png).map_err(|e| e.to_string())?;
        return Ok((base.rgba().to_vec(), base.width(), base.height(), true));
    }
    let (rgba, width, height) = render_windows_tray_icon_rgba(color_png, show_unread_dot)?;
    Ok((rgba, width, height, false))
}

/// Apply a Windows native taskbar highlight or stop command directly via Win32 `FlashWindowEx`.
///
/// Using `FlashWindowEx` directly ensures `FLASHW_STOP` executes unconditionally even when the
/// window just became active (bypassing `tao`'s `GetActiveWindow()` early return).
pub fn apply_windows_taskbar_attention(
    win: &tauri::Window,
    action: WindowsTaskbarAttentionAction,
) {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{
            FlashWindowEx, FLASHWINFO, FLASHW_STOP, FLASHW_TRAY,
        };

        let (flags, count) = match action {
            WindowsTaskbarAttentionAction::Noop => return,
            WindowsTaskbarAttentionAction::Highlight => (FLASHW_TRAY, 4),
            WindowsTaskbarAttentionAction::Clear => (FLASHW_STOP, 0),
        };
        let Ok(raw_hwnd) = win.hwnd() else {
            return;
        };
        let flash_info = FLASHWINFO {
            cbSize: std::mem::size_of::<FLASHWINFO>() as u32,
            hwnd: HWND(raw_hwnd.0 as *mut _),
            dwFlags: flags,
            uCount: count,
            dwTimeout: 0,
        };
        // SAFETY: `raw_hwnd` comes from a live Tauri main window on the UI thread, and
        // `flash_info.cbSize` matches the Win32 `FLASHWINFO` struct size.
        unsafe {
            let _ = FlashWindowEx(&flash_info);
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (win, action);
    }
}

/// Apply or clear the native Dock unread count badge on non-Windows desktop platforms (macOS).
pub fn apply_macos_dock_badge(win: &tauri::Window, total_unread: u64) {
    #[cfg(not(target_os = "windows"))]
    {
        let badge = if total_unread > 0 {
            Some(total_unread.min(i64::MAX as u64) as i64)
        } else {
            None
        };
        let _ = win.set_badge_count(badge);
    }
    #[cfg(target_os = "windows")]
    {
        let _ = (win, total_unread);
    }
}

#[cfg(test)]
#[path = "taskbar_badge_tests.rs"]
mod tests;
