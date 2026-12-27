use super::*;

#[test]
fn consumes_notification_hint_for_external_shadow_work_short_circuit_and_mute_override() {
    let mut muted = HashMap::new();
    muted.insert("muted-grp".to_string(), true);
    let titles = HashMap::new();
    let hidden = WindowAttentionState {
        visible_and_focused: false,
        current_route: "/chat".to_string(),
        ..Default::default()
    };

    // 1. Owner's own Feishu/WeChat mirror message (`eligible: false`) is suppressed
    let self_mirror_frame = json!({
        "op": "event",
        "event_type": "message.created",
        "notification_hint": {
            "eligible": false,
            "dedupe_key": "message:m-self-wx",
            "is_muted": false,
            "mentions_viewer": false,
            "conversation_id": "wx-shadow",
            "target_route": "/chat/wx-shadow"
        }
    });
    let self_hint = parse_frame_notification_hint(&self_mirror_frame).unwrap();
    assert!(classify_from_notification_hint(&self_hint, &muted, &titles, &hidden, "zh").is_none());

    // 2. External peer inbound message (`eligible: true`) notifies even though `sender_user_id == owner`
    let peer_frame = json!({
        "op": "event",
        "event_type": "message.created",
        "notification_hint": {
            "eligible": true,
            "kind": "human_message",
            "dedupe_key": "message:m-peer-wx",
            "is_muted": false,
            "mentions_viewer": false,
            "conversation_id": "wx-shadow",
            "conversation_title": "客户微信",
            "sender_name": "张客户",
            "preview_text": "合同已发你",
            "target_route": "/chat/wx-shadow"
        }
    });
    let peer_hint = parse_frame_notification_hint(&peer_frame).unwrap();
    let peer_notif = classify_from_notification_hint(&peer_hint, &muted, &titles, &hidden, "zh").unwrap();
    assert_eq!(peer_notif.kind, "human_message");
    assert_eq!(peer_notif.title, "张客户");
    assert_eq!(peer_notif.body, "合同已发你");
    assert_eq!(peer_notif.target_route, "/chat/wx-shadow");

    // 3. Muted @mention passes while ordinary muted message is suppressed
    let muted_mention_hint = parse_frame_notification_hint(&json!({
        "notification_hint": {
            "eligible": true,
            "kind": "mention",
            "dedupe_key": "message:m-men",
            "is_muted": true,
            "mentions_viewer": true,
            "conversation_id": "muted-grp",
            "sender_name": "小林",
            "preview_text": "@Owner 请确认",
            "target_route": "/chat/muted-grp?thread=root-1"
        }
    }))
    .unwrap();
    let men_notif =
        classify_from_notification_hint(&muted_mention_hint, &muted, &titles, &hidden, "zh").unwrap();
    assert_eq!(men_notif.kind, "mention");
    assert_eq!(men_notif.target_route, "/chat/muted-grp?thread=root-1");

    // 4. Retired `work_permission` wire hint decodes as Unknown and is safely ignored
    let retired_work_perm = parse_frame_notification_hint(&json!({
        "notification_hint": {
            "eligible": true,
            "kind": "work_permission",
            "dedupe_key": "work-perm:pa_main:s1:t1",
            "is_muted": false,
            "mentions_viewer": false,
            "agent_id": "pa_main",
            "sender_name": "PA Main",
            "target_route": "/settings/agents/pa_main?view=work"
        }
    }))
    .unwrap();
    assert!(classify_from_notification_hint(&retired_work_perm, &muted, &titles, &hidden, "en").is_none());

    // 5. Read-only observer conversations (`eligible: false` and `is_observer: true`) never notify or increment unread
    let observer_hint = parse_frame_notification_hint(&json!({
        "notification_hint": {
            "eligible": false,
            "dedupe_key": "message:m-obs",
            "is_muted": false,
            "mentions_viewer": false,
            "conversation_id": "bob-pa",
            "conversation_unread": 0,
            "target_route": "/chat/bob-pa"
        }
    }))
    .unwrap();
    assert!(classify_from_notification_hint(&observer_hint, &muted, &titles, &hidden, "zh").is_none());

    let center = NotificationCenterState::default();
    let ui = NoopUiBridge::default();
    center.replace_conversations(
        &[
            json!({ "id": "member-1", "title": "Alice", "unread_count": 2, "is_muted": false, "is_observer": false }),
            json!({ "id": "bob-pa", "title": "Bob ↔ PA", "unread_count": 5, "is_muted": false, "is_observer": true }),
        ],
        &ui,
    );
    assert_eq!(center.unread(), 2);
    center.on_message_created("bob-pa", false, Some(1), &ui);
    assert_eq!(center.unread(), 2);
}

#[test]
fn thread_title_in_notification_and_thread_scoped_focus_suppression_for_alerts_and_unread() {
    let muted = HashMap::new();
    let titles = HashMap::new();
    let hint = parse_frame_notification_hint(&json!({
        "notification_hint": {
            "eligible": true,
            "kind": "message_completed",
            "dedupe_key": "message:m-t2",
            "is_muted": false,
            "mentions_viewer": false,
            "conversation_id": "conv-a",
            "conversation_title": "项目群",
            "conversation_unread": 3,
            "thread_root_message_id": "root-2",
            "thread_title": "排查登录 502 超时",
            "sender_name": "Coder",
            "preview_text": "已定位原因",
            "target_route": "/chat/conv-a?thread=root-2"
        }
    }))
    .unwrap();

    // Viewing main chat of conv-a (no ?thread=) MUST NOT suppress root-2 notification or unread update.
    let viewing_main = WindowAttentionState {
        visible_and_focused: true,
        current_route: "/chat/conv-a".to_string(),
        ..Default::default()
    };
    let notif_main = classify_from_notification_hint(&hint, &muted, &titles, &viewing_main, "zh").unwrap();
    assert_eq!(notif_main.title, "Coder · 排查登录 502 超时");
    assert_eq!(notif_main.target_route, "/chat/conv-a?thread=root-2");

    // Viewing another thread (?thread=root-1) MUST NOT suppress root-2 notification OR unread badge update.
    let viewing_other_thread = WindowAttentionState {
        visible_and_focused: true,
        current_route: "/chat/conv-a?thread=root-1".to_string(),
        ..Default::default()
    };
    let notif_other =
        classify_from_notification_hint(&hint, &muted, &titles, &viewing_other_thread, "zh").unwrap();
    assert_eq!(notif_other.title, "Coder · 排查登录 502 超时");

    let center = NotificationCenterState::default();
    let ui = NoopUiBridge::default();
    apply_hint_conversation_unread(
        &center,
        &ui,
        &viewing_other_thread,
        &json!({ "conversation_id": "conv-a", "thread_root_message_id": "root-2" }),
        &hint,
    );
    assert_eq!(center.unread(), 3);

    // Viewing the exact same thread (?thread=root-2&panel=work) MUST suppress notification and unread bump.
    let viewing_same_thread = WindowAttentionState {
        visible_and_focused: true,
        current_route: "/chat/conv-a?panel=work&thread=root-2".to_string(),
        ..Default::default()
    };
    assert!(classify_from_notification_hint(&hint, &muted, &titles, &viewing_same_thread, "zh").is_none());

    let center_same = NotificationCenterState::default();
    apply_hint_conversation_unread(
        &center_same,
        &ui,
        &viewing_same_thread,
        &json!({ "conversation_id": "conv-a", "thread_root_message_id": "root-2" }),
        &hint,
    );
    assert_eq!(center_same.unread(), 0);
}
