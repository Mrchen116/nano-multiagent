use super::dismiss::{DeliveredNotificationMeta, DismissFilter};
use std::path::PathBuf;
use std::sync::{Mutex, RwLock};
use tokio::sync::oneshot;

#[derive(Debug, Clone, Default)]
pub struct WindowAttentionState {
    pub window_visible: bool,
    pub visible_and_focused: bool,
    pub has_unsaved_form: bool,
    pub current_route: String,
}

pub trait DesktopUiBridge: Send + Sync {
    fn login_autostart_changed(&self, _enabled: bool) {}
    fn updater_state_changed(&self, _phase: &str, _target_version: Option<&str>, _auto_update: bool) {}
    fn set_unsaved_form(&self, _dirty: bool) {}
    fn set_window_visibility(&self, _visible: bool) {}
    fn window_attention(&self) -> WindowAttentionState;
    fn update_current_route(&self, route: &str) -> Option<String>;
    fn update_unread_badge(&self, total_unread: u64);
    /// Sync the most recently updated still-unread conversation route for tray left-click navigation.
    fn update_unread_target(&self, _latest_route: Option<&str>) {}
    /// Reset unread badge/attention state during logout, account switch, or server switch.
    fn clear_unread_badge(&self) {
        self.update_unread_badge(0);
    }
    /// Request platform taskbar attention (Windows taskbar highlight / tray dot) and record a
    /// zero-unread alert entry when `is_zero_unread_alert` is true.
    fn request_taskbar_attention(
        &self,
        _target_route: Option<&str>,
        _is_zero_unread_alert: bool,
        _meta: Option<&DeliveredNotificationMeta>,
    ) {}
    /// Dismiss matching zero-unread alert entries from taskbar highlight and tray click routing.
    fn dismiss_taskbar_attention(&self, _filter: &DismissFilter) {}
    fn activate_route(&self, target_route: &str);
    fn clear_session_navigation(&self) {}
    fn focus_window(&self) {}
    fn notify_host_context_updated(&self) {}
    fn reload_webview(&self, target_route: Option<&str>);
    fn open_image_viewer_window(&self, _viewer_id: &str, _title: &str) {}
    fn close_image_viewer_window(&self) {}
    fn set_locale(&self, _locale: &str) {}
    fn apply_display_zoom(&self, _zoom_percent: u16) {}
    fn notification_preferences_changed(&self, _mode: crate::config::DesktopNotificationPopupMode) {}
    fn pick_directory(
        &self,
        _initial_dir: Option<PathBuf>,
        _title: Option<String>,
        guard: crate::directory_picker::PickerGuard,
    ) -> oneshot::Receiver<Result<Option<PathBuf>, String>> {
        drop(guard);
        let (tx, rx) = oneshot::channel();
        let _ = tx.send(Err("Directory picker is not available in this host".to_string()));
        rx
    }
}

pub type DirectoryPickerHook = Box<
    dyn FnMut(
            Option<PathBuf>,
            Option<String>,
            crate::directory_picker::PickerGuard,
        ) -> oneshot::Receiver<Result<Option<PathBuf>, String>>
        + Send,
>;

#[derive(Default)]
pub struct NoopUiBridge {
    pub badge_count: Mutex<u64>,
    pub latest_unread_route: Mutex<Option<String>>,
    pub taskbar_attention_count: Mutex<u64>,
    pub last_attention_route: Mutex<Option<String>>,
    pub last_attention_meta: Mutex<Option<DeliveredNotificationMeta>>,
    pub dismissed_attention_filters: Mutex<Vec<DismissFilter>>,
    pub activated_routes: Mutex<Vec<String>>,
    pub focus_count: Mutex<u64>,
    pub context_update_count: Mutex<u64>,
    pub opened_image_viewers: Mutex<Vec<(String, String)>>,
    pub closed_image_viewers: Mutex<u64>,
    pub attention: RwLock<WindowAttentionState>,
    pub pending_route: Mutex<Option<String>>,
    pub display_zoom_percent: Mutex<Option<u16>>,
    pub locale: Mutex<Option<String>>,
    pub notification_popup_mode: Mutex<Option<crate::config::DesktopNotificationPopupMode>>,
    pub directory_picker_hook: Mutex<Option<DirectoryPickerHook>>,
}

impl NoopUiBridge {
    pub fn with_window_visible(window_visible: bool) -> Self {
        let bridge = Self::default();
        bridge.attention.write().unwrap().window_visible = window_visible;
        bridge
    }
}

impl DesktopUiBridge for NoopUiBridge {
    fn window_attention(&self) -> WindowAttentionState {
        self.attention.read().unwrap().clone()
    }

    fn set_unsaved_form(&self, dirty: bool) {
        self.attention.write().unwrap().has_unsaved_form = dirty;
    }

    fn set_window_visibility(&self, visible: bool) {
        let mut attn = self.attention.write().unwrap();
        attn.window_visible = visible;
        if !visible {
            attn.visible_and_focused = false;
        }
    }

    fn update_current_route(&self, route: &str) -> Option<String> {
        if let Some(target) = self.pending_route.lock().unwrap().take() {
            if target != route {
                self.attention.write().unwrap().current_route = target.clone();
                return Some(target);
            }
        }
        self.attention.write().unwrap().current_route = route.to_string();
        None
    }

    fn update_unread_badge(&self, total_unread: u64) {
        *self.badge_count.lock().unwrap() = total_unread;
    }

    fn update_unread_target(&self, latest_route: Option<&str>) {
        *self.latest_unread_route.lock().unwrap() = latest_route.map(str::to_string);
    }

    fn request_taskbar_attention(
        &self,
        target_route: Option<&str>,
        _is_zero_unread_alert: bool,
        meta: Option<&DeliveredNotificationMeta>,
    ) {
        *self.taskbar_attention_count.lock().unwrap() += 1;
        *self.last_attention_route.lock().unwrap() = target_route.map(str::to_string);
        *self.last_attention_meta.lock().unwrap() = meta.cloned();
    }

    fn dismiss_taskbar_attention(&self, filter: &DismissFilter) {
        self.dismissed_attention_filters
            .lock()
            .unwrap()
            .push(filter.clone());
    }

    fn activate_route(&self, target_route: &str) {
        *self.pending_route.lock().unwrap() = Some(target_route.to_string());
        self.attention.write().unwrap().current_route = target_route.to_string();
        self.activated_routes
            .lock()
            .unwrap()
            .push(target_route.to_string());
    }

    fn clear_session_navigation(&self) {
        self.pending_route.lock().unwrap().take();
        self.attention.write().unwrap().current_route.clear();
    }

    fn focus_window(&self) {
        *self.focus_count.lock().unwrap() += 1;
    }

    fn notify_host_context_updated(&self) {
        *self.context_update_count.lock().unwrap() += 1;
    }

    fn reload_webview(&self, _target_route: Option<&str>) {}

    fn set_locale(&self, locale: &str) {
        *self.locale.lock().unwrap() = Some(locale.to_string());
    }

    fn apply_display_zoom(&self, zoom_percent: u16) {
        *self.display_zoom_percent.lock().unwrap() = Some(zoom_percent);
    }

    fn notification_preferences_changed(&self, mode: crate::config::DesktopNotificationPopupMode) {
        *self.notification_popup_mode.lock().unwrap() = Some(mode);
    }

    fn open_image_viewer_window(&self, viewer_id: &str, title: &str) {
        self.opened_image_viewers
            .lock()
            .unwrap()
            .push((viewer_id.to_string(), title.to_string()));
    }

    fn close_image_viewer_window(&self) {
        *self.closed_image_viewers.lock().unwrap() += 1;
    }

    fn pick_directory(
        &self,
        initial_dir: Option<PathBuf>,
        title: Option<String>,
        guard: crate::directory_picker::PickerGuard,
    ) -> oneshot::Receiver<Result<Option<PathBuf>, String>> {
        if let Some(hook) = self.directory_picker_hook.lock().unwrap().as_mut() {
            return hook(initial_dir, title, guard);
        }
        drop(guard);
        let (tx, rx) = oneshot::channel();
        let _ = tx.send(Err("Directory picker hook not configured".to_string()));
        rx
    }
}
