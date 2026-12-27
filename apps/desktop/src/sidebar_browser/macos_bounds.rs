//! macOS coordinate conversion between `main-ui` DOM viewport bounds and `NSWindow.contentView`.
//!
//! Tauri 2 defaults macOS windows (`TitleBarStyle::Visible`) to `NSWindowStyleMask::FullSizeContentView`
//! with an opaque titlebar, so `contentView` spans behind the titlebar (`28pt` on macOS 15 SDK,
//! `32pt` on macOS 26 SDK) while `main-ui`'s `WKWebView` insets its DOM viewport below
//! `NSWindow.contentLayoutRect`. Child sidebar `WKWebView`s positioned via `wry::WebView::set_bounds`
//! / `Window::add_child` are measured from the top of `contentView`, so raw DOM `y` must be offset
//! by the live top content-layout inset (`0pt` in fullscreen or non-fullsize windows).

use super::LogicalBounds;
use crate::tray::MAIN_WINDOW_LABEL;
use objc2::MainThreadMarker;
use objc2_app_kit::NSWindow;
use tauri::{AppHandle, Manager, Window};

/// Compute the vertical distance (in AppKit logical points) between the top edge of `contentView`
/// and the top edge of `NSWindow.contentLayoutRect` expressed in `contentView`'s local coordinates.
pub(crate) fn compute_top_content_inset(
    content_origin_y: f64,
    content_height: f64,
    layout_origin_y: f64,
    layout_height: f64,
    is_flipped: bool,
) -> f64 {
    if !content_origin_y.is_finite()
        || !content_height.is_finite()
        || !layout_origin_y.is_finite()
        || !layout_height.is_finite()
    {
        return 0.0;
    }
    let inset = if is_flipped {
        layout_origin_y - content_origin_y
    } else {
        (content_origin_y + content_height) - (layout_origin_y + layout_height)
    };
    if inset.is_finite() && inset > 0.0 {
        inset
    } else {
        0.0
    }
}

/// Read the live top content-layout inset for an `NSWindow` on the macOS main thread.
///
/// Uses only public AppKit APIs (`contentView`, `contentLayoutRect`, `convertRect:fromView:`) and
/// works identically whether `contentView` is `tao`'s `TaoView` or a replacement container view.
pub(crate) fn top_content_inset_for_ns_window(ns_win: &NSWindow) -> f64 {
    if MainThreadMarker::new().is_none() {
        return 0.0;
    }
    let Some(content_view) = ns_win.contentView() else {
        return 0.0;
    };
    let content_bounds = content_view.bounds();
    let layout_in_window = ns_win.contentLayoutRect();
    let layout_in_content = content_view.convertRect_fromView(layout_in_window, None);
    compute_top_content_inset(
        content_bounds.origin.y,
        content_bounds.size.height,
        layout_in_content.origin.y,
        layout_in_content.size.height,
        content_view.isFlipped(),
    )
}

/// Read the live top content-layout inset for a Tauri `Window` on the macOS main thread.
pub(crate) fn top_content_inset_for_window(window: &Window) -> f64 {
    if MainThreadMarker::new().is_none() {
        return 0.0;
    }
    let Ok(raw_win) = window.ns_window() else {
        return 0.0;
    };
    if raw_win.is_null() {
        return 0.0;
    }
    // SAFETY: Tauri owns this `NSWindow` and `MainThreadMarker::new()` above verified main-thread execution.
    let ns_win = unsafe { &*raw_win.cast::<NSWindow>() };
    top_content_inset_for_ns_window(ns_win)
}

/// Translate `main-ui` DOM viewport logical bounds into `contentView`-relative logical bounds
/// suitable for `Window::add_child` and `Webview::set_bounds` on macOS.
pub(crate) fn resolve_native_bounds(app: &AppHandle, bounds: LogicalBounds) -> LogicalBounds {
    let top_inset = app
        .get_window(MAIN_WINDOW_LABEL)
        .map(|win| top_content_inset_for_window(&win))
        .unwrap_or(0.0);
    bounds.with_top_inset(top_inset)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_titlebar_inset_for_fullsize_macos_15_and_26_windows() {
        // macOS 15 SDK (28pt titlebar): contentView height 861pt, contentLayoutRect height 833pt.
        assert_eq!(compute_top_content_inset(0.0, 861.0, 0.0, 833.0, false), 28.0);
        // macOS 26 SDK (32pt titlebar): contentView height 861pt, contentLayoutRect height 829pt.
        assert_eq!(compute_top_content_inset(0.0, 861.0, 0.0, 829.0, false), 32.0);
    }

    #[test]
    fn returns_zero_for_standard_titled_or_fullscreen_windows() {
        assert_eq!(compute_top_content_inset(0.0, 833.0, 0.0, 833.0, false), 0.0);
        assert_eq!(compute_top_content_inset(0.0, 956.0, 0.0, 956.0, false), 0.0);
    }

    #[test]
    fn handles_flipped_views_nonzero_origins_and_invalid_values() {
        assert_eq!(compute_top_content_inset(0.0, 861.0, 28.0, 833.0, true), 28.0);
        assert_eq!(compute_top_content_inset(10.0, 861.0, 10.0, 833.0, false), 28.0);
        // Negative / overflowed layout or non-finite inputs clamp safely to 0.
        assert_eq!(compute_top_content_inset(0.0, 800.0, 0.0, 820.0, false), 0.0);
        assert_eq!(compute_top_content_inset(0.0, f64::NAN, 0.0, 800.0, false), 0.0);
        assert_eq!(compute_top_content_inset(0.0, f64::INFINITY, 0.0, 800.0, false), 0.0);
    }

    #[test]
    fn wry_bottom_left_origin_aligns_child_below_toolbar_with_zero_bottom_gap() {
        // Reproduce J's screenshot geometry: 1470x861pt FullSizeContentView window, 28pt titlebar,
        // 38pt tabstrip + 36pt browser toolbar = 74pt DOM top, 759pt viewport height.
        let content_height = 861.0;
        let layout_height = 833.0;
        let dom_bounds = LogicalBounds {
            x: 870.0,
            y: 74.0,
            width: 600.0,
            height: 759.0,
        };
        let top_inset = compute_top_content_inset(0.0, content_height, 0.0, layout_height, false);
        let native_bounds = dom_bounds.with_top_inset(top_inset);

        assert_eq!(native_bounds.x, 870.0);
        assert_eq!(native_bounds.y, 102.0);
        assert_eq!(native_bounds.width, 600.0);
        assert_eq!(native_bounds.height, 759.0);

        // Mirrors wry::wkwebview::window_position for non-flipped NSView:
        // origin.y = content_height - native_bounds.y - native_bounds.height.
        let appkit_origin_y = content_height - native_bounds.y - native_bounds.height;
        assert_eq!(appkit_origin_y, 0.0);
        // Top of child WKWebView in contentView top-down coords = titlebar (28) + tabstrip (38) + toolbar (36) = 102pt.
        let child_top_from_window_top = content_height - (appkit_origin_y + native_bounds.height);
        assert_eq!(child_top_from_window_top, 102.0);
    }
}
