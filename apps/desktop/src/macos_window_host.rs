//! macOS native content-view container for multi-webview Tauri windows.
//!
//! When `tauri::Window::add_child` attaches a child `WKWebView` on macOS, `wry` skips its
//! single-webview `WryWebViewParent` wrapper and adds the `WKWebView` directly under `tao`'s
//! `TaoView` (`NSTextInputClient`). Unhandled boundary `keyDown:` events (such as ArrowRight at
//! the end of a `<textarea>` or ArrowLeft at the start) then bubble into `TaoView::keyDown:`,
//! which calls `interpretKeyEvents:` while `WKWebView` still owns the active `NSTextInputContext`,
//! injecting raw ASCII control characters (`U+001D` / `U+001C`) back into the focused web input.
//!
//! Replacing the window's `contentView` once right after `WindowBuilder::build()` with a plain
//! `NSView` mirrors `wry`'s single-webview architecture: `tao`'s `ns_view()` dynamically reads
//! `window.contentView()`, so `main-ui` and every subsequent `add_child` sidebar webview mount
//! directly under this container with `TaoView` completely removed from the responder chain.

#![allow(non_snake_case)]

use objc2::rc::Retained;
use objc2::{define_class, msg_send, ClassType, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSApplication, NSAutoresizingMaskOptions, NSEvent, NSEventModifierFlags, NSView, NSWindow,
};
use objc2_foundation::{NSObjectProtocol, NSRect, NSSize};
use tauri::Window;

/// Decide whether an unhandled `keyDown:` bubbling out of a child `WKWebView` should be offered
/// to `NSApp.mainMenu.performKeyEquivalent:`.
///
/// Only Command/Control-modified shortcuts belong to application menu key equivalents; bare
/// navigation keys (arrows, Escape, Function/NumericPad keys) must never be re-interpreted as text
/// or trigger menu lookups.
pub(crate) fn should_forward_key_down_to_main_menu(flags: NSEventModifierFlags) -> bool {
    flags.contains(NSEventModifierFlags::Command) || flags.contains(NSEventModifierFlags::Control)
}

pub(crate) struct CrewdenWebViewHostViewIvars {
    /// Detached `TaoView` kept off the responder chain while mirroring content-view size changes
    /// so `tao::Window::inner_size()` and `tauri::WindowEvent::Resized` stay live on resize.
    replaced_view: Option<Retained<NSView>>,
}

define_class!(
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[ivars = CrewdenWebViewHostViewIvars]
    pub(crate) struct CrewdenWebViewHostView;

    unsafe impl NSObjectProtocol for CrewdenWebViewHostView {}

    impl CrewdenWebViewHostView {
        /// Stop unhandled `WKWebView` `keyDown:` events from reaching `TaoView::interpretKeyEvents:`.
        ///
        /// Mirrors `wry`'s `WryWebViewParent::keyDown:` by offering only Command/Control key
        /// equivalents to the main menu instead of invoking `super` or text input interpretation.
        #[unsafe(method(keyDown:))]
        fn key_down(&self, event: &NSEvent) {
            if !should_forward_key_down_to_main_menu(event.modifierFlags()) {
                return;
            }
            if let Some(mtm) = MainThreadMarker::new() {
                let app = NSApplication::sharedApplication(mtm);
                if let Some(menu) = app.mainMenu() {
                    let _ = menu.performKeyEquivalent(event);
                }
            }
        }

        /// Mirror content-view resize onto the detached `TaoView` before `windowDidResize:` fires.
        ///
        /// `tao::WindowDelegate::inner_size()` reads the original `TaoView`'s frame even when
        /// `NSWindow.contentView` has been replaced; in multi-webview windows (`has_children`),
        /// `tauri-runtime-wry` delegates `Window::inner_size()` and `WindowEvent::Resized` to it.
        #[unsafe(method(setFrameSize:))]
        fn set_frame_size(&self, new_size: NSSize) {
            let _: () = unsafe { msg_send![super(self), setFrameSize: new_size] };
            if let Some(replaced) = &self.ivars().replaced_view {
                replaced.setFrameSize(new_size);
            }
        }
    }
);

impl CrewdenWebViewHostView {
    /// Allocate and initialize a full-bounds auto-resizing host container view on the main thread.
    pub(crate) fn new(
        mtm: MainThreadMarker,
        frame: NSRect,
        replaced_view: Option<Retained<NSView>>,
    ) -> Retained<Self> {
        let allocated = mtm
            .alloc::<Self>()
            .set_ivars(CrewdenWebViewHostViewIvars { replaced_view });
        let view: Retained<Self> = unsafe { msg_send![super(allocated), initWithFrame: frame] };
        view.setAutoresizingMask(
            NSAutoresizingMaskOptions::ViewWidthSizable
                | NSAutoresizingMaskOptions::ViewHeightSizable,
        );
        view
    }
}

/// Replace `ns_window`'s `contentView` with `CrewdenWebViewHostView` on the AppKit main thread.
///
/// Must be called on the main thread after `WindowBuilder::build()` and before the first
/// `Window::add_child(...)`. Idempotent if `CrewdenWebViewHostView` is already installed.
fn install_on_ns_window(ns_window_ptr: usize, mtm: MainThreadMarker) -> Result<(), String> {
    if ns_window_ptr == 0 {
        return Err("主窗口原生句柄为空".to_string());
    }
    // SAFETY: Caller passed a live Tauri-owned `NSWindow` pointer on the macOS main thread.
    let ns_window: &NSWindow = unsafe { &*(ns_window_ptr as *const NSWindow) };
    let existing = ns_window.contentView();
    if let Some(ref view) = existing {
        if view.isKindOfClass(CrewdenWebViewHostView::class()) {
            return Ok(());
        }
        // Prevent detached `TaoView::frameDidChange:` from updating tracking rects without a window.
        view.setPostsFrameChangedNotifications(false);
    }
    let frame = existing
        .as_ref()
        .map(|view| view.frame())
        .unwrap_or_else(|| ns_window.contentLayoutRect());
    let host_view = CrewdenWebViewHostView::new(mtm, frame, existing);
    ns_window.setContentView(Some(&host_view));
    // Clear `tao`'s stale `initialFirstResponder` pointer to the detached `TaoView`.
    ns_window.setInitialFirstResponder(None);
    Ok(())
}

/// Install `CrewdenWebViewHostView` as the macOS main window's `contentView` before adding child
/// webviews so `TaoView` never sits in any child `WKWebView`'s responder chain.
///
/// Safe to call from either the AppKit main thread (runs synchronously without re-entering
/// `run_on_main_thread`) or a background/Tokio thread (dispatches and waits synchronously).
pub(crate) fn install_webview_host_content_view(win: &Window) -> Result<(), String> {
    if let Some(mtm) = MainThreadMarker::new() {
        let raw_ptr = win
            .ns_window()
            .map_err(|e| format!("获取主窗口原生句柄失败：{e}"))?;
        return install_on_ns_window(raw_ptr as usize, mtm);
    }

    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    let win_for_main = win.clone();
    win.run_on_main_thread(move || {
        let result = match MainThreadMarker::new() {
            Some(mtm) => win_for_main
                .ns_window()
                .map_err(|e| format!("获取主窗口原生句柄失败：{e}"))
                .and_then(|ptr| install_on_ns_window(ptr as usize, mtm)),
            None => Err("无法在 macOS 主线程初始化窗口容器视图".to_string()),
        };
        let _ = tx.send(result);
    })
    .map_err(|e| format!("派发主线程窗口容器初始化失败：{e}"))?;

    rx.recv()
        .map_err(|_| "等待主线程窗口容器初始化结果失败".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use objc2::runtime::AnyProtocol;
    use objc2::sel;

    #[test]
    fn menu_forwarding_rejects_bare_and_navigation_modifiers() {
        let bare = NSEventModifierFlags::empty();
        let arrow_flags = NSEventModifierFlags::NumericPad | NSEventModifierFlags::Function;
        let shift_arrow = arrow_flags | NSEventModifierFlags::Shift;
        let option_arrow = arrow_flags | NSEventModifierFlags::Option;

        assert!(!should_forward_key_down_to_main_menu(bare));
        assert!(!should_forward_key_down_to_main_menu(arrow_flags));
        assert!(!should_forward_key_down_to_main_menu(shift_arrow));
        assert!(!should_forward_key_down_to_main_menu(option_arrow));
    }

    #[test]
    fn menu_forwarding_allows_command_and_control_shortcuts() {
        assert!(should_forward_key_down_to_main_menu(
            NSEventModifierFlags::Command
        ));
        assert!(should_forward_key_down_to_main_menu(
            NSEventModifierFlags::Control
        ));
        assert!(should_forward_key_down_to_main_menu(
            NSEventModifierFlags::Command | NSEventModifierFlags::Shift
        ));
        assert!(should_forward_key_down_to_main_menu(
            NSEventModifierFlags::Command
                | NSEventModifierFlags::NumericPad
                | NSEventModifierFlags::Function
        ));
    }

    #[test]
    fn host_view_class_overrides_keydown_and_frame_mirror_without_text_input_client_protocol() {
        let cls = CrewdenWebViewHostView::class();
        assert_eq!(cls.superclass(), Some(NSView::class()));
        assert!(
            cls.instance_method(sel!(keyDown:)).is_some(),
            "CrewdenWebViewHostView must override keyDown: to stop TaoView bubbling"
        );
        assert!(
            cls.instance_method(sel!(setFrameSize:)).is_some(),
            "CrewdenWebViewHostView must override setFrameSize: to keep detached TaoView size synced"
        );
        if let Some(proto) = AnyProtocol::get(c"NSTextInputClient") {
            assert!(
                !cls.conforms_to(proto),
                "CrewdenWebViewHostView must NOT conform to NSTextInputClient"
            );
        }
    }
}
