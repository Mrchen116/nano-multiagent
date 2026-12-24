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
