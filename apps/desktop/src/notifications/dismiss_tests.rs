use super::dismiss::*;
use serde_json::json;

fn meta(
    scope: &str,
    route: &str,
    kind: Option<&str>,
    req_id: Option<&str>,
) -> DeliveredNotificationMeta {
    DeliveredNotificationMeta {
        scope: scope.to_string(),
        route: route.to_string(),
        kind: kind.map(str::to_string),
        request_id: req_id.map(str::to_string),
        permission_tag: req_id.map(permission_toast_tag),
    }
}

#[test]
fn isolation_guards_protect_production_macos_and_all_windows_isolated_hosts() {
    assert!(!is_macos_bundle_allowed(false, None));
    assert!(is_macos_bundle_allowed(
        false,
        Some(MACOS_PRODUCTION_BUNDLE_ID)
    ));
    assert!(!is_macos_bundle_allowed(
        true,
        Some(MACOS_PRODUCTION_BUNDLE_ID)
    ));
    assert!(is_macos_bundle_allowed(
        true,
        Some("work.crewden.desktop.e2e-1156")
    ));

    assert!(is_windows_notification_allowed(false));
    assert!(!is_windows_notification_allowed(true));
}

#[test]
fn route_parser_decodes_percent_encoded_segments_and_query_params() {
    assert_eq!(
        parse_notification_route_target("/chat/conv%201"),
        NotificationRouteTarget::ConversationMain {
            conversation_id: "conv 1".into(),
        }
    );
    assert_eq!(
        parse_notification_route_target("/chat/team+ops&1"),
        NotificationRouteTarget::ConversationMain {
            conversation_id: "team+ops&1".into(),
        }
    );
    assert_eq!(
        parse_notification_route_target("/chat/c-grp?foo=1&thread=root%3A42"),
        NotificationRouteTarget::ConversationThread {
            conversation_id: "c-grp".into(),
            thread_root_id: "root:42".into(),
        }
    );
    assert_eq!(
        parse_notification_route_target("/chat?join_requests=1"),
        NotificationRouteTarget::JoinRequests
    );
    assert_eq!(
        parse_notification_route_target("/settings/agents/pa_main?view=work"),
        NotificationRouteTarget::Other
    );
}

#[test]
fn dismiss_filter_isolates_scope_conversation_main_thread_permission_and_join_requests() {
    let s1 = "scope-a";
    let s2 = "scope-b";
    let main_a = meta(s1, "/chat/c1", Some("human_message"), None);
    let thread_t1 = meta(s1, "/chat/c1?thread=t1", Some("human_message"), None);
    let thread_t2 = meta(s1, "/chat/c1?thread=t2", Some("human_message"), None);
    let perm_1 = meta(s1, "/chat/c1", Some("chat_permission"), Some("req-1"));
    let perm_2 = meta(s1, "/chat/c1?thread=t1", Some("chat_permission"), Some("req-2"));
    let conv_b = meta(s1, "/chat/c2", Some("human_message"), None);
    let other_acct = meta(s2, "/chat/c1", Some("human_message"), None);
    let join_req = meta(s1, "/chat?join_requests=1", Some("join_request"), None);

    // 1. Thread T1 read -> only non-permission T1 items, NOT main, NOT T2, NOT pending permissions, NOT conv_b, NOT other_acct
    let f_t1 = DismissFilter::ConversationThread {
        scope: s1.into(),
        conversation_id: "c1".into(),
        thread_root_id: "t1".into(),
    };
    assert!(!f_t1.matches(&main_a));
    assert!(f_t1.matches(&thread_t1));
    assert!(!f_t1.matches(&thread_t2));
    assert!(!f_t1.matches(&perm_1));
    assert!(!f_t1.matches(&perm_2), "reading messages must not dismiss pending permission approval");
    assert!(!f_t1.matches(&conv_b));
    assert!(!f_t1.matches(&other_acct));
    assert!(!f_t1.matches(&join_req));

    // 2. Main timeline read -> only non-permission main items, NOT threads, NOT pending permissions
    let f_main = DismissFilter::ConversationMain {
        scope: s1.into(),
        conversation_id: "c1".into(),
    };
    assert!(f_main.matches(&main_a));
    assert!(!f_main.matches(&perm_1), "reading main messages must not dismiss pending permission approval");
    assert!(!f_main.matches(&thread_t1));
    assert!(!f_main.matches(&thread_t2));
    assert!(!f_main.matches(&conv_b));

    // 3. Permission req-1 resolved -> ONLY perm_1, leaves unread main_a and perm_2 intact
    let f_perm = DismissFilter::PermissionRequest {
        scope: s1.into(),
        conversation_id: "c1".into(),
        request_id: "req-1".into(),
    };
    assert!(f_perm.matches(&perm_1));
    assert!(!f_perm.matches(&main_a));
    assert!(!f_perm.matches(&perm_2));
    // Windows tag-only match (no plaintext request_id)
    let win_perm_1 = DeliveredNotificationMeta {
        scope: s1.into(),
        route: "/chat/c1".into(),
        kind: None,
        request_id: None,
        permission_tag: Some(permission_toast_tag("req-1")),
    };
    assert!(f_perm.matches(&win_perm_1));

    // 4. Whole conversation read -> clears non-permission main + threads in c1, preserves pending permissions, c2, other_acct, join_req
    let f_all = DismissFilter::ConversationAll {
        scope: s1.into(),
        conversation_id: "c1".into(),
    };
    assert!(f_all.matches(&main_a));
    assert!(f_all.matches(&thread_t1));
    assert!(f_all.matches(&thread_t2));
    assert!(!f_all.matches(&perm_1), "unread clearing must not wipe pending permission banners");
    assert!(!f_all.matches(&perm_2), "unread clearing must not wipe pending thread permission banners");
    assert!(!f_all.matches(&conv_b));
    assert!(!f_all.matches(&other_acct));
    assert!(!f_all.matches(&join_req));

    // 5. Join requests cleared -> ONLY join_req
    let f_join = DismissFilter::JoinRequests { scope: s1.into() };
    assert!(f_join.matches(&join_req));
    assert!(!f_join.matches(&main_a));
    assert!(!f_join.matches(&conv_b));
}

#[test]
fn reconcile_snapshot_handles_muted_mentions_partial_main_thread_read_and_removed_chats() {
    let s1 = "scope-a";
    let filter = dismiss_filter_for_sync_items(
        s1,
        &[
            json!({ "id": "c-muted", "is_muted": true, "unread_count": 2, "main_unread_count": 2, "unread_thread_count": 0 }),
            json!({ "id": "c-split", "unread_count": 1, "main_unread_count": 0, "unread_thread_count": 1 }),
            json!({ "id": "c-read", "unread_count": 0, "main_unread_count": 0, "unread_thread_count": 0 }),
            json!({ "id": "c-removed", "unread_count": 0, "is_member": false }),
            json!({ "id": "c-legacy", "unread_count": 3 }),
        ],
    );

    assert!(!filter.matches(&meta(s1, "/chat/c-muted", Some("mention"), None)));
    assert!(filter.matches(&meta(s1, "/chat/c-split", Some("human_message"), None)));
    assert!(!filter.matches(&meta(s1, "/chat/c-split?thread=t1", Some("human_message"), None)));
    assert!(filter.matches(&meta(s1, "/chat/c-read", Some("human_message"), None)));
    assert!(filter.matches(&meta(s1, "/chat/c-read?thread=t1", Some("human_message"), None)));
    // Pending permission in an active conversation with unread_count == 0 MUST survive sync reconciliation!
    assert!(!filter.matches(&meta(s1, "/chat/c-read", Some("chat_permission"), Some("req-still-pending"))));
    assert!(!filter.matches(&meta(s1, "/chat/c-read?thread=t1", Some("chat_permission"), Some("req-thread-pending"))));
    // Removed member (`is_member: false`) or dissolved chat MUST clear both message and permission banners!
    assert!(filter.matches(&meta(s1, "/chat/c-removed", Some("human_message"), None)));
    assert!(filter.matches(&meta(s1, "/chat/c-removed", Some("chat_permission"), Some("req-removed"))));
    assert!(!filter.matches(&meta(s1, "/chat/c-legacy", Some("human_message"), None)));
    assert!(!filter.matches(&meta(s1, "/chat/c-legacy?thread=t1", Some("human_message"), None)));
    assert!(filter.matches(&meta(s1, "/chat/c-deleted", Some("human_message"), None)));
    assert!(filter.matches(&meta(s1, "/chat/c-deleted", Some("chat_permission"), Some("req-deleted"))));
    assert!(filter.matches(&meta(s1, "/chat/c-deleted?thread=t1", Some("human_message"), None)));
    assert!(!filter.matches(&meta(s1, "/chat?join_requests=1", Some("join_request"), None)));
}

#[test]
fn windows_tags_and_groups_stay_within_winrt_limits_and_are_unique() {
    let g_main = windows_toast_group("scope-1", "/chat/c1", None);
    let g_thread = windows_toast_group("scope-1", "/chat/c1?thread=t1", None);
    let g_perm = windows_toast_group("scope-1", "/chat/c1", Some("req-42"));
    let g_other = windows_toast_group("scope-1", "/chat/c2", None);
    let g_join = windows_toast_group("scope-1", "/chat?join_requests=1", None);
    assert_eq!(g_main, g_thread, "same conversation messages share one Windows group");
    assert_ne!(g_main, g_perm, "pending permissions use a dedicated Windows group so message read never wipes them");
    assert_ne!(g_main, g_other);
    assert_ne!(g_main, g_join);
    assert!(g_main.len() <= 64 && g_perm.len() <= 64 && g_join.len() <= 64);

    let t1 = windows_toast_tag(None);
    let t2 = windows_toast_tag(None);
    assert_ne!(t1, t2);
    assert!(t1.starts_with("n-") && t1.len() <= 64);
    assert_eq!(t1.split('-').count(), 3, "must include random boot prefix");

    let tp = windows_toast_tag(Some("req-42"));
    assert_eq!(tp, permission_toast_tag("req-42"));
    assert!(tp.starts_with("p-") && tp.len() <= 64);

    assert_eq!(
        windows_direct_remove_group(&DismissFilter::ConversationAll {
            scope: "scope-1".into(),
            conversation_id: "c1".into(),
        }),
        Some(g_main)
    );
    assert_eq!(
        windows_direct_remove_group(&DismissFilter::JoinRequests {
            scope: "scope-1".into(),
        }),
        Some(g_join)
    );
    assert_eq!(
        windows_direct_remove_permission(&DismissFilter::PermissionRequest {
            scope: "scope-1".into(),
            conversation_id: "c1".into(),
            request_id: "req-42".into(),
        }),
        Some((tp, g_perm))
    );
    assert_eq!(
        windows_direct_remove_group(&DismissFilter::ConversationMain {
            scope: "scope-1".into(),
            conversation_id: "c1".into(),
        }),
        None
    );
    assert_eq!(
        windows_direct_remove_group(&DismissFilter::ConversationThread {
            scope: "scope-1".into(),
            conversation_id: "c1".into(),
            thread_root_id: "t1".into(),
        }),
        None
    );
    assert_eq!(
        windows_direct_remove_group(&DismissFilter::PermissionRequest {
            scope: "scope-1".into(),
            conversation_id: "c1".into(),
            request_id: "req-42".into(),
        }),
        None
    );
}

#[test]
fn conversation_read_and_permission_invalidation_extractors_cover_all_paths() {
    let scope = "scope-1";
    assert_eq!(
        dismiss_filter_for_conversation_read(
            scope,
            &json!({ "conversation_id": "c1", "unread_count": 3, "main_unread_count": 3, "unread_thread_count": 0 })
        ),
        None
    );
    assert_eq!(
        dismiss_filter_for_conversation_read(
            scope,
            &json!({ "conversation_id": "c1", "unread_count": 1, "main_unread_count": 0, "unread_thread_count": 1 })
        ),
        Some(DismissFilter::ConversationMain {
            scope: scope.into(),
            conversation_id: "c1".into(),
        })
    );
    assert_eq!(
        dismiss_filter_for_conversation_read(
            scope,
            &json!({ "conversation_id": "c1", "unread_count": 2, "main_unread_count": 2, "thread_root_message_id": "t1", "thread_unread_count": 0 })
        ),
        Some(DismissFilter::ConversationThread {
            scope: scope.into(),
            conversation_id: "c1".into(),
            thread_root_id: "t1".into(),
        })
    );
    assert_eq!(
        dismiss_filter_for_conversation_read(
            scope,
            &json!({ "conversation_id": "c1", "unread_count": 0, "main_unread_count": 0, "unread_thread_count": 0 })
        ),
        Some(DismissFilter::ConversationAll {
            scope: scope.into(),
            conversation_id: "c1".into(),
        })
    );

    assert_eq!(
        extract_permission_request_id(&json!({ "request_id": "req-top" }), Some("perm:req-hint")),
        Some("req-top".into())
    );
    assert_eq!(
        extract_permission_request_id(
            &json!({ "permission_request": { "request_id": "req-nested" } }),
            None
        ),
        Some("req-nested".into())
    );
    assert_eq!(
        extract_permission_request_id(&json!({}), Some("perm:req-hint")),
        Some("req-hint".into())
    );

    let mut idx = PendingPermissionIndex::default();
    idx.record("m-watchdog", "c1", "req-wd");
    let completed_filters = permission_dismiss_filters_for_event(
        scope,
        "message.completed",
        &json!({
            "conversation_id": "c1",
            "permission_requests": [
                { "request_id": "req-still-pending", "status": "pending" },
                { "request_id": "req-invalidated", "status": "invalidated" },
            ]
        }),
        &mut idx,
    );
    assert_eq!(
        completed_filters,
        vec![DismissFilter::PermissionRequest {
            scope: scope.into(),
            conversation_id: "c1".into(),
            request_id: "req-invalidated".into(),
        }]
    );
    let watchdog_filters = permission_dismiss_filters_for_event(
        scope,
        "relay.failed",
        &json!({ "conversation_id": "c1", "message_id": "m-watchdog" }),
        &mut idx,
    );
    assert_eq!(
        watchdog_filters,
        vec![DismissFilter::PermissionRequest {
            scope: scope.into(),
            conversation_id: "c1".into(),
            request_id: "req-wd".into(),
        }]
    );
    assert!(idx.take_for_message("m-watchdog").is_empty());
}
