use super::*;
use crate::notifications::ConversationUnreadSnapshot;
use std::collections::HashMap;

fn permission_meta(scope: &str, cid: &str, request_id: &str) -> DeliveredNotificationMeta {
    DeliveredNotificationMeta {
        scope: scope.to_string(),
        route: format!("/chat/{cid}"),
        kind: Some("chat_permission".to_string()),
        request_id: Some(request_id.to_string()),
        permission_tag: None,
    }
}

fn mention_meta(scope: &str, route: &str) -> DeliveredNotificationMeta {
    DeliveredNotificationMeta {
        scope: scope.to_string(),
        route: route.to_string(),
        kind: Some("mention".to_string()),
        request_id: None,
        permission_tag: None,
    }
}

fn join_request_meta(scope: &str) -> DeliveredNotificationMeta {
    DeliveredNotificationMeta {
        scope: scope.to_string(),
        route: "/chat?join_requests=1".to_string(),
        kind: Some("join_request".to_string()),
        request_id: None,
        permission_tag: None,
    }
}

#[test]
fn cold_start_baseline_does_not_flash_but_shows_tray_dot_and_highlights_on_increment() {
    let mut tracker = WindowsTaskbarAttentionTracker::default();
    assert!(!tracker.show_tray_unread_dot());

    assert_eq!(
        tracker.on_unread_updated(5, true, false),
        WindowsTaskbarAttentionAction::Noop
    );
    assert!(!tracker.is_highlighted());
    assert!(tracker.show_tray_unread_dot());

    assert_eq!(
        tracker.on_unread_updated(5, true, false),
        WindowsTaskbarAttentionAction::Noop
    );

    assert_eq!(
        tracker.on_unread_updated(6, true, false),
        WindowsTaskbarAttentionAction::Highlight
    );
    assert!(tracker.is_highlighted());
    assert!(tracker.show_tray_unread_dot());

    assert_eq!(
        tracker.on_unread_updated(7, true, false),
        WindowsTaskbarAttentionAction::Noop
    );
    assert_eq!(
        tracker.on_unread_updated(2, true, false),
        WindowsTaskbarAttentionAction::Noop
    );
    assert!(tracker.is_highlighted());
    assert!(tracker.show_tray_unread_dot());

    assert_eq!(
        tracker.on_unread_updated(0, true, false),
        WindowsTaskbarAttentionAction::Clear
    );
    assert!(!tracker.is_highlighted());
    assert!(!tracker.show_tray_unread_dot());
}

#[test]
fn focused_or_hidden_window_never_highlights_and_focus_clears_active_highlight() {
    let mut tracker = WindowsTaskbarAttentionTracker::default();
    assert_eq!(
        tracker.on_unread_updated(0, true, true),
        WindowsTaskbarAttentionAction::Noop
    );

    assert_eq!(
        tracker.on_unread_updated(1, true, true),
        WindowsTaskbarAttentionAction::Noop
    );
    assert!(!tracker.is_highlighted());
    assert!(tracker.show_tray_unread_dot());

    tracker.on_window_hidden();
    assert_eq!(
        tracker.on_unread_updated(2, false, false),
        WindowsTaskbarAttentionAction::Noop
    );
    assert!(!tracker.is_highlighted());
    assert!(tracker.show_tray_unread_dot());

    assert_eq!(
        tracker.on_unread_updated(3, true, false),
        WindowsTaskbarAttentionAction::Highlight
    );
    assert!(tracker.is_highlighted());
    assert_eq!(
        tracker.on_window_focused(),
        WindowsTaskbarAttentionAction::Clear
    );
    assert!(!tracker.is_highlighted());
    assert!(tracker.show_tray_unread_dot());
    assert_eq!(
        tracker.on_window_focused(),
        WindowsTaskbarAttentionAction::Noop
    );
}

#[test]
fn zero_unread_notification_lights_tray_dot_even_in_background_and_survives_zero_updates() {
    let mut tracker = WindowsTaskbarAttentionTracker::default();
    assert_eq!(
        tracker.on_unread_updated(0, false, false),
        WindowsTaskbarAttentionAction::Noop
    );
    assert!(!tracker.show_tray_unread_dot());

    assert_eq!(
        tracker.on_eligible_notification(
            false,
            false,
            Some(mention_meta("s1", "/chat/c-muted"))
        ),
        WindowsTaskbarAttentionAction::Noop
    );
    assert!(!tracker.is_highlighted());
    assert!(tracker.show_tray_unread_dot());
    assert_eq!(tracker.pending_alert_route(), Some("/chat/c-muted"));

    assert_eq!(
        tracker.on_unread_updated(0, false, false),
        WindowsTaskbarAttentionAction::Noop
    );
    assert!(tracker.show_tray_unread_dot());

    assert_eq!(
        tracker.on_window_focused(),
        WindowsTaskbarAttentionAction::Noop
    );
    assert!(!tracker.show_tray_unread_dot());
    assert_eq!(tracker.pending_alert_route(), None);

    assert_eq!(
        tracker.on_eligible_notification(
            true,
            false,
            Some(permission_meta("s1", "c-perm", "req-1"))
        ),
        WindowsTaskbarAttentionAction::Highlight
    );
    assert!(tracker.is_highlighted());
    assert!(tracker.show_tray_unread_dot());
    assert_eq!(
        tracker.on_unread_updated(0, true, false),
        WindowsTaskbarAttentionAction::Noop
    );
    assert!(tracker.is_highlighted());
    assert!(tracker.show_tray_unread_dot());

    assert_eq!(
        tracker.on_session_cleared(true),
        WindowsTaskbarAttentionAction::Clear
    );
    assert!(!tracker.is_highlighted());
    assert!(!tracker.show_tray_unread_dot());
    assert_eq!(tracker.pending_alert_route(), None);
}

#[test]
fn remote_permission_dismiss_clears_zero_unread_dot_highlight_and_route() {
    let mut tracker = WindowsTaskbarAttentionTracker::default();
    assert_eq!(
        tracker.on_unread_updated(0, true, false),
        WindowsTaskbarAttentionAction::Noop
    );

    assert_eq!(
        tracker.on_eligible_notification(
            true,
            false,
            Some(permission_meta("scope-a", "c-perm", "req-42"))
        ),
        WindowsTaskbarAttentionAction::Highlight
    );
    assert!(tracker.is_highlighted());
    assert!(tracker.show_tray_unread_dot());
    assert_eq!(tracker.pending_alert_route(), Some("/chat/c-perm"));

    // Wrong scope or different request_id must NOT clear the active approval alert.
    assert_eq!(
        tracker.on_notifications_dismissed(
            &DismissFilter::PermissionRequest {
                scope: "scope-b".to_string(),
                conversation_id: "c-perm".to_string(),
                request_id: "req-42".to_string(),
            },
            true,
        ),
        WindowsTaskbarAttentionAction::Noop
    );
    assert!(tracker.show_tray_unread_dot());

    // Message read in same conversation must NOT dismiss a still-pending permission approval.
    assert_eq!(
        tracker.on_notifications_dismissed(
            &DismissFilter::ConversationAll {
                scope: "scope-a".to_string(),
                conversation_id: "c-perm".to_string(),
            },
            true,
        ),
        WindowsTaskbarAttentionAction::Noop
    );
    assert!(tracker.is_highlighted());
    assert!(tracker.show_tray_unread_dot());

    // Matching remote permission.resolved clears dot, sends FLASHW_STOP, and clears stale route.
    assert_eq!(
        tracker.on_notifications_dismissed(
            &DismissFilter::PermissionRequest {
                scope: "scope-a".to_string(),
                conversation_id: "c-perm".to_string(),
                request_id: "req-42".to_string(),
            },
            true,
        ),
        WindowsTaskbarAttentionAction::Clear
    );
    assert!(!tracker.is_highlighted());
    assert!(!tracker.show_tray_unread_dot());
    assert_eq!(tracker.pending_alert_route(), None);
}

#[test]
fn multiple_zero_unread_alerts_fall_back_to_remaining_alert_until_all_dismissed() {
    let mut tracker = WindowsTaskbarAttentionTracker::default();
    let _ = tracker.on_unread_updated(0, true, false);

    // Muted mention B arrives first, then pending approval A arrives second (becomes newest target).
    assert_eq!(
        tracker.on_eligible_notification(
            true,
            false,
            Some(mention_meta("s1", "/chat/c-muted?thread=t1"))
        ),
        WindowsTaskbarAttentionAction::Highlight
    );
    assert_eq!(
        tracker.on_eligible_notification(
            true,
            false,
            Some(permission_meta("s1", "c-perm", "req-a"))
        ),
        WindowsTaskbarAttentionAction::Noop
    );
    assert_eq!(tracker.pending_alert_route(), Some("/chat/c-perm"));

    // Dismissing approval A leaves muted mention B active and falls back click target to B.
    assert_eq!(
        tracker.on_notifications_dismissed(
            &DismissFilter::PermissionRequest {
                scope: "s1".to_string(),
                conversation_id: "c-perm".to_string(),
                request_id: "req-a".to_string(),
            },
            true,
        ),
        WindowsTaskbarAttentionAction::Noop
    );
    assert!(tracker.is_highlighted());
    assert!(tracker.show_tray_unread_dot());
    assert_eq!(
        tracker.pending_alert_route(),
        Some("/chat/c-muted?thread=t1")
    );

    // Dismissing muted mention B via thread read empties ledger and stops flashing.
    assert_eq!(
        tracker.on_notifications_dismissed(
            &DismissFilter::ConversationThread {
                scope: "s1".to_string(),
                conversation_id: "c-muted".to_string(),
                thread_root_id: "t1".to_string(),
            },
            true,
        ),
        WindowsTaskbarAttentionAction::Clear
    );
    assert!(!tracker.is_highlighted());
    assert!(!tracker.show_tray_unread_dot());
    assert_eq!(tracker.pending_alert_route(), None);
}

#[test]
fn positive_unread_keeps_dot_lit_when_zero_unread_alert_dismissed_and_join_requests_clear() {
    let mut tracker = WindowsTaskbarAttentionTracker::default();
    let _ = tracker.on_unread_updated(1, true, false);
    assert_eq!(
        tracker.on_unread_updated(2, true, false),
        WindowsTaskbarAttentionAction::Highlight
    );

    // Admin join request arrives while normal unread > 0.
    let _ = tracker.on_eligible_notification(true, false, Some(join_request_meta("s1")));
    assert_eq!(tracker.pending_alert_route(), Some("/chat?join_requests=1"));

    // Join requests cleared remotely: stale route disappears, but normal unread=2 keeps dot & highlight.
    assert_eq!(
        tracker.on_notifications_dismissed(
            &DismissFilter::JoinRequests {
                scope: "s1".to_string(),
            },
            true,
        ),
        WindowsTaskbarAttentionAction::Noop
    );
    assert_eq!(tracker.pending_alert_route(), None);
    assert!(tracker.show_tray_unread_dot());
    assert!(tracker.is_highlighted());

    // Normal unread dropping to 0 now clears highlight and dot cleanly.
    assert_eq!(
        tracker.on_unread_updated(0, true, false),
        WindowsTaskbarAttentionAction::Clear
    );
    assert!(!tracker.show_tray_unread_dot());
    assert!(!tracker.is_highlighted());

    // Reverse order: pending approval arrives while unread=2; normal unread drops 2 -> 0
    // MUST keep dot & highlight active until the approval itself is resolved remotely.
    assert_eq!(
        tracker.on_unread_updated(2, true, false),
        WindowsTaskbarAttentionAction::Highlight
    );
    assert_eq!(
        tracker.on_eligible_notification(
            true,
            false,
            Some(permission_meta("s1", "c-perm", "req-keep"))
        ),
        WindowsTaskbarAttentionAction::Noop
    );
    assert_eq!(
        tracker.on_unread_updated(0, true, false),
        WindowsTaskbarAttentionAction::Noop
    );
    assert!(tracker.show_tray_unread_dot());
    assert!(tracker.is_highlighted());
    assert_eq!(tracker.pending_alert_route(), Some("/chat/c-perm"));
    assert_eq!(
        tracker.on_notifications_dismissed(
            &DismissFilter::PermissionRequest {
                scope: "s1".to_string(),
                conversation_id: "c-perm".to_string(),
                request_id: "req-keep".to_string(),
            },
            true,
        ),
        WindowsTaskbarAttentionAction::Clear
    );
    assert!(!tracker.show_tray_unread_dot());
    assert!(!tracker.is_highlighted());
    assert_eq!(tracker.pending_alert_route(), None);

    // Reconnect reconcile clears muted alert read on another device while offline.
    let _ = tracker.on_eligible_notification(
        false,
        false,
        Some(mention_meta("s1", "/chat/c-muted")),
    );
    assert!(tracker.show_tray_unread_dot());
    assert_eq!(
        tracker.on_notifications_dismissed(
            &DismissFilter::ReconcileUnreadConversations {
                scope: "s1".to_string(),
                conversations: HashMap::from([(
                    "c-muted".to_string(),
                    ConversationUnreadSnapshot {
                        has_main_unread: false,
                        has_thread_unread: false,
                    },
                )]),
            },
            false,
        ),
        WindowsTaskbarAttentionAction::Noop
    );
    assert!(!tracker.show_tray_unread_dot());
    assert_eq!(tracker.pending_alert_route(), None);
}

#[test]
fn session_switch_resets_baseline_so_new_account_historical_unreads_do_not_flash() {
    let mut tracker = WindowsTaskbarAttentionTracker::default();
    assert_eq!(
        tracker.on_unread_updated(1, true, false),
        WindowsTaskbarAttentionAction::Noop
    );
    assert_eq!(
        tracker.on_unread_updated(2, true, false),
        WindowsTaskbarAttentionAction::Highlight
    );

    assert_eq!(
        tracker.on_session_cleared(true),
        WindowsTaskbarAttentionAction::Clear
    );
    assert!(!tracker.show_tray_unread_dot());
    assert_eq!(
        tracker.on_session_cleared(true),
        WindowsTaskbarAttentionAction::Noop
    );

    assert_eq!(
        tracker.on_unread_updated(4, true, false),
        WindowsTaskbarAttentionAction::Noop
    );
    assert!(!tracker.is_highlighted());
    assert!(tracker.show_tray_unread_dot());

    assert_eq!(
        tracker.on_unread_updated(5, true, false),
        WindowsTaskbarAttentionAction::Highlight
    );
    assert!(tracker.is_highlighted());

    assert_eq!(
        tracker.on_session_cleared(true),
        WindowsTaskbarAttentionAction::Clear
    );
    assert_eq!(
        tracker.on_unread_updated(0, true, false),
        WindowsTaskbarAttentionAction::Noop
    );
    assert!(!tracker.show_tray_unread_dot());
    assert_eq!(
        tracker.on_unread_updated(1, true, false),
        WindowsTaskbarAttentionAction::Highlight
    );
    assert!(tracker.show_tray_unread_dot());
}

#[test]
fn windows_tray_icon_dot_renderer_draws_clean_top_right_red_dot_without_clipping() {
    let base_png: &[u8] = include_bytes!("../icons/128x128.png");
    let (plain, w, h) = render_windows_tray_icon_rgba(base_png, false).unwrap();
    let (dotted, w2, h2) = render_windows_tray_icon_rgba(base_png, true).unwrap();
    assert_eq!((w, h), (128, 128));
    assert_eq!((w2, h2), (128, 128));
    assert_ne!(plain, dotted);

    let px = |buf: &[u8], x: u32, y: u32| -> [u8; 4] {
        let o = ((y * w + x) * 4) as usize;
        [buf[o], buf[o + 1], buf[o + 2], buf[o + 3]]
    };

    assert_eq!(px(&dotted, 100, 28), [240, 68, 56, 255]);
    assert_eq!(px(&dotted, 100, 51), [255, 255, 255, 255]);
    assert_eq!(px(&dotted, 100, 0), px(&plain, 100, 0));
    assert_eq!(px(&dotted, 127, 28), px(&plain, 127, 28));
    assert_eq!(px(&dotted, 64, 64), px(&plain, 64, 64));
    assert_eq!(px(&dotted, 32, 96), px(&plain, 32, 96));
}

#[test]
fn platform_tray_renderer_switches_macos_between_template_idle_and_color_red_dot() {
    let template_png: &[u8] = include_bytes!("../icons/tray.png");
    let color_png: &[u8] = include_bytes!("../icons/128x128.png");

    // macOS idle: monochrome template icon with is_template = true.
    let (_mac_idle, _w_idle, _h_idle, mac_idle_template) =
        render_tray_icon_for_platform(true, template_png, color_png, false).unwrap();
    assert!(mac_idle_template);

    // macOS unread: high-contrast color brand icon + #F04438 red dot with is_template = false.
    let (mac_dot, w_dot, h_dot, mac_dot_template) =
        render_tray_icon_for_platform(true, template_png, color_png, true).unwrap();
    assert!(!mac_dot_template);
    assert_eq!((w_dot, h_dot), (128, 128));
    let o = ((28 * w_dot + 100) * 4) as usize;
    assert_eq!([mac_dot[o], mac_dot[o + 1], mac_dot[o + 2], mac_dot[o + 3]], [240, 68, 56, 255]);

    // Windows idle & unread both keep is_template = false.
    let (_, _, _, win_idle_template) =
        render_tray_icon_for_platform(false, template_png, color_png, false).unwrap();
    let (_, _, _, win_dot_template) =
        render_tray_icon_for_platform(false, template_png, color_png, true).unwrap();
    assert!(!win_idle_template);
    assert!(!win_dot_template);
}
