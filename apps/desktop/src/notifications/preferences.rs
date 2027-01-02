//! Machine-local Desktop notification popup preferences and tray quick-pause state machine.

use crate::config::{write_private_json, DesktopNotificationPopupMode};
use crate::host_server::HostSharedState;
use axum::http::StatusCode;

/// Global JS cache updated alongside `WINDOW_NOTIFICATIONS` so unmounted Settings routes stay fresh.
pub const NOTIFICATION_PREFS_GLOBAL: &str = "__CREWDEN_NOTIFICATION_PREFS__";

/// Read the currently active machine-local notification popup mode.
pub fn effective_notification_popup_mode(state: &HostSharedState) -> DesktopNotificationPopupMode {
    state.host_config.read().unwrap().notification_popup_mode
}

/// Persist and apply an explicit notification popup mode (`all`, `important`, or `none`).
///
/// Updates `last_active_notification_popup_mode` whenever an active mode (`all` / `important`)
/// is chosen or when pausing from an active mode, writes `host-config.json` before mutating
/// in-memory state, and notifies the tray menu and main WebView.
pub fn set_notification_popup_mode(
    state: &HostSharedState,
    next_mode: DesktopNotificationPopupMode,
) -> Result<DesktopNotificationPopupMode, (StatusCode, String)> {
    let _prefs_guard = state.notification_prefs_lock.lock().unwrap();
    {
        let mut cfg = state.host_config.write().unwrap();
        let mut next_cfg = cfg.clone();
        next_cfg.notification_popup_mode = next_mode;
        next_cfg.last_active_notification_popup_mode = match next_mode {
            DesktopNotificationPopupMode::None => match cfg.notification_popup_mode {
                DesktopNotificationPopupMode::None => {
                    cfg.last_active_notification_popup_mode.normalize_last_active()
                }
                active => active.normalize_last_active(),
            },
            active => active.normalize_last_active(),
        };
        if let Err(err) = write_private_json(&state.paths.host_config_path(), &next_cfg) {
            return Err((
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to persist notification preferences: {}", err),
            ));
        }
        *cfg = next_cfg;
    }
    state.ui_bridge.notification_preferences_changed(next_mode);
    Ok(next_mode)
}

/// Toggle tray/menu-bar "Pause desktop popups" while preserving the previous active tier.
///
/// When pausing from `important`, stores `important` so unpausing restores `important` rather
/// than resetting to `all`. If disk persistence fails, re-emits the current mode to roll back
/// the native menu checkmark immediately.
pub fn toggle_pause_notification_popups(
    state: &HostSharedState,
) -> Result<DesktopNotificationPopupMode, String> {
    let _prefs_guard = state.notification_prefs_lock.lock().unwrap();
    let (current_mode, next_mode) = {
        let mut cfg = state.host_config.write().unwrap();
        let current = cfg.notification_popup_mode;
        let mut next_cfg = cfg.clone();
        let target = if current.is_paused() {
            let restored = cfg.last_active_notification_popup_mode.normalize_last_active();
            next_cfg.notification_popup_mode = restored;
            next_cfg.last_active_notification_popup_mode = restored;
            restored
        } else {
            let saved = current.normalize_last_active();
            next_cfg.notification_popup_mode = DesktopNotificationPopupMode::None;
            next_cfg.last_active_notification_popup_mode = saved;
            DesktopNotificationPopupMode::None
        };
        if let Err(err) = write_private_json(&state.paths.host_config_path(), &next_cfg) {
            drop(cfg);
            state.ui_bridge.notification_preferences_changed(current);
            return Err(format!("保存桌面通知设置失败：{}", err));
        }
        *cfg = next_cfg;
        (current, target)
    };
    let _ = current_mode;
    state.ui_bridge.notification_preferences_changed(next_mode);
    Ok(next_mode)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{DesktopCliOptions, DesktopPaths, PersistedHostConfig};
    use crate::host_server::start_host_server;
    use crate::notifications::NoopUiBridge;
    use std::fs;
    use std::sync::Arc;

    #[test]
    fn popup_mode_filtering_matches_all_five_notification_kinds_and_unknown_fails_quiet() {
        let all_kinds = [
            "human_message",
            "message_completed",
            "mention",
            "chat_permission",
            "join_request",
            "unknown_future_kind",
        ];
        for kind in all_kinds {
            assert!(DesktopNotificationPopupMode::All.allows_os_popup(kind));
            assert!(!DesktopNotificationPopupMode::None.allows_os_popup(kind));
        }
        assert!(DesktopNotificationPopupMode::Important.allows_os_popup("mention"));
        assert!(DesktopNotificationPopupMode::Important.allows_os_popup("chat_permission"));
        assert!(!DesktopNotificationPopupMode::Important.allows_os_popup("human_message"));
        assert!(!DesktopNotificationPopupMode::Important.allows_os_popup("message_completed"));
        assert!(!DesktopNotificationPopupMode::Important.allows_os_popup("join_request"));
        assert!(!DesktopNotificationPopupMode::Important.allows_os_popup("unknown_future_kind"));
    }

    #[test]
    fn legacy_host_config_without_notification_fields_defaults_to_all_and_normalizes_last_active() {
        let raw = r#"{
            "persisted_port": 19123,
            "im_origin": "https://im.crewden.work",
            "context_epoch": 2
        }"#;
        let parsed: PersistedHostConfig = serde_json::from_str(raw).unwrap();
        assert_eq!(parsed.notification_popup_mode, DesktopNotificationPopupMode::All);
        assert_eq!(
            parsed.last_active_notification_popup_mode.normalize_last_active(),
            DesktopNotificationPopupMode::All
        );
        assert_eq!(
            DesktopNotificationPopupMode::None.normalize_last_active(),
            DesktopNotificationPopupMode::All
        );
    }

    #[tokio::test]
    async fn tray_pause_preserves_important_tier_persists_to_disk_and_rolls_back_on_write_error() {
        let tmp = tempfile::tempdir().unwrap();
        let cli = DesktopCliOptions {
            isolated_root: Some(tmp.path().join("iso")),
            ..Default::default()
        };
        let paths = DesktopPaths::resolve(&cli).unwrap();
        let ui = Arc::new(NoopUiBridge::default());
        let host = start_host_server(paths.clone(), Some("https://im.crewden.work"), None, ui.clone())
            .await
            .unwrap();

        // Set Important -> Pause -> Unpause restores Important (not All).
        assert_eq!(
            set_notification_popup_mode(&host.state, DesktopNotificationPopupMode::Important).unwrap(),
            DesktopNotificationPopupMode::Important
        );
        assert_eq!(
            *ui.notification_popup_mode.lock().unwrap(),
            Some(DesktopNotificationPopupMode::Important)
        );

        assert_eq!(
            toggle_pause_notification_popups(&host.state).unwrap(),
            DesktopNotificationPopupMode::None
        );
        assert_eq!(
            *ui.notification_popup_mode.lock().unwrap(),
            Some(DesktopNotificationPopupMode::None)
        );
        assert_eq!(
            toggle_pause_notification_popups(&host.state).unwrap(),
            DesktopNotificationPopupMode::Important
        );

        // Hand-edited `last_active_notification_popup_mode: none` still restores `all` safely.
        {
            let mut cfg = host.state.host_config.write().unwrap();
            cfg.notification_popup_mode = DesktopNotificationPopupMode::None;
            cfg.last_active_notification_popup_mode = DesktopNotificationPopupMode::None;
        }
        assert_eq!(
            toggle_pause_notification_popups(&host.state).unwrap(),
            DesktopNotificationPopupMode::All
        );

        // Persisted disk file matches committed mode.
        let disk_raw = fs::read_to_string(paths.host_config_path()).unwrap();
        let disk_cfg: PersistedHostConfig = serde_json::from_str(&disk_raw).unwrap();
        assert_eq!(disk_cfg.notification_popup_mode, DesktopNotificationPopupMode::All);

        // Inject a disk persistence failure by replacing host-config.json with a non-empty directory.
        let cfg_path = paths.host_config_path();
        fs::remove_file(&cfg_path).unwrap();
        fs::create_dir_all(&cfg_path).unwrap();
        fs::write(cfg_path.join("blocker"), b"cannot overwrite dir").unwrap();

        // `set_notification_popup_mode` must fail without mutating in-memory config.
        *ui.notification_popup_mode.lock().unwrap() = None;
        let set_err = set_notification_popup_mode(
            &host.state,
            DesktopNotificationPopupMode::Important,
        );
        assert!(set_err.is_err());
        assert_eq!(
            effective_notification_popup_mode(&host.state),
            DesktopNotificationPopupMode::All
        );
        assert_eq!(*ui.notification_popup_mode.lock().unwrap(), None);

        // `toggle_pause_notification_popups` must fail, keep in-memory state intact,
        // and re-emit the previous mode so the OS-flipped tray checkmark reverts cleanly.
        let toggle_err = toggle_pause_notification_popups(&host.state);
        assert!(toggle_err.is_err());
        assert_eq!(
            effective_notification_popup_mode(&host.state),
            DesktopNotificationPopupMode::All
        );
        assert_eq!(
            *ui.notification_popup_mode.lock().unwrap(),
            Some(DesktopNotificationPopupMode::All)
        );
    }
}
