use std::sync::{Mutex, RwLock};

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
    fn activate_route(&self, target_route: &str);
    fn clear_session_navigation(&self) {}
    fn focus_window(&self) {}
    fn notify_host_context_updated(&self) {}
    fn reload_webview(&self, target_route: Option<&str>);
    fn open_image_viewer_window(&self, _viewer_id: &str, _title: &str) {}
    fn close_image_viewer_window(&self) {}
    fn set_locale(&self, _locale: &str) {}
    fn apply_display_zoom(&self, _zoom_percent: u16) {}
}

#[derive(Default)]
pub struct NoopUiBridge {
    pub badge_count: Mutex<u64>,
    pub activated_routes: Mutex<Vec<String>>,
    pub focus_count: Mutex<u64>,
    pub context_update_count: Mutex<u64>,
    pub opened_image_viewers: Mutex<Vec<(String, String)>>,
    pub closed_image_viewers: Mutex<u64>,
    pub attention: RwLock<WindowAttentionState>,
    pub pending_route: Mutex<Option<String>>,
    pub display_zoom_percent: Mutex<Option<u16>>,
    pub locale: Mutex<Option<String>>,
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

    fn open_image_viewer_window(&self, viewer_id: &str, title: &str) {
        self.opened_image_viewers
            .lock()
            .unwrap()
            .push((viewer_id.to_string(), title.to_string()));
    }

    fn close_image_viewer_window(&self) {
        *self.closed_image_viewers.lock().unwrap() += 1;
    }
}
