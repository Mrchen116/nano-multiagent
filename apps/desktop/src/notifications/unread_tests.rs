use super::*;
use serde::Deserialize;

#[test]
fn receipt_badge_is_viewer_scoped_and_requires_an_authoritative_count() {
    let center = NotificationCenterState::default();
    let ui = NoopUiBridge::default();
    center.replace_conversations(&[
        json!({"id":"one","unread_count":3}),
        json!({"id":"two","unread_count":2}),
        json!({"id":"watch","is_observer":true}),
    ], &ui);
    for (cid, muted, total) in [("one",false,3), ("watch",false,3), ("two",true,1)] {
        let payload = json!({"conversation_id":cid});
        let mut hint = parse_frame_notification_hint(&json!({"notification_hint":{
            "conversation_id":cid, "eligible":false, "replayed":true, "dedupe_key":"receipt:8",
            "is_muted":muted, "mentions_viewer":false, "conversation_unread":1, "target_route":"/chat"
        }})).unwrap();
        let update = receipt_badge_update(&payload, Some(&hint)).unwrap();
        center.upsert_conversation(&update, &ui);
        assert_eq!(center.unread(), total);
        assert!(receipt_badge_update(&json!({"conversation_id":"other"}), Some(&hint)).is_none());
        hint.conversation_unread = None;
        assert!(receipt_badge_update(&payload, Some(&hint)).is_none());
    }
    assert!(receipt_badge_update(&json!({}), None).is_none());
}

#[test]
fn matches_shared_unread_badge_golden_vectors_and_syncs_read_and_mute_frames() {
    #[derive(Deserialize)]
    struct VectorFile {
        cases: Vec<UnreadCase>,
    }
    #[derive(Deserialize)]
    struct UnreadCase {
        id: String,
        conversations: Vec<Value>,
        expected_row_unread: HashMap<String, u64>,
        expected_badge_total: u64,
    }

    let raw = include_str!("../../../../src/IM/shared/unread-badge-test-cases.json");
    let parsed: VectorFile = serde_json::from_str(raw).expect("valid unread vector json");
    let center = NotificationCenterState::default();
    let ui = NoopUiBridge::default();

    for case in parsed.cases {
        for item in &case.conversations {
            let cid = item["id"].as_str().unwrap();
            let row = compute_conversation_row_unread(
                item["unread_count"].as_i64(),
                item["local_unseen"].as_bool().unwrap_or(false),
            );
            assert_eq!(row, case.expected_row_unread[cid], "{}:{}", case.id, cid);
        }
        assert_eq!(
            compute_unread_badge_total(&case.conversations),
            case.expected_badge_total,
            "pure {}",
            case.id
        );
        center.replace_conversations(&case.conversations, &ui);
        assert_eq!(center.unread(), case.expected_badge_total, "center {}", case.id);
        assert_eq!(
            *ui.badge_count.lock().unwrap(),
            case.expected_badge_total,
            "badge {}",
            case.id
        );
    }

    // Verify live `conversation.read` and `conversation.preference_updated` badge sync
    center.replace_conversations(
        &[
            json!({ "id": "c-agent", "unread_count": 4, "is_muted": false }),
            json!({ "id": "c-team", "unread_count": 2, "is_muted": false }),
        ],
        &ui,
    );
    assert_eq!(center.unread(), 6);

    center.upsert_conversation(
        &json!({ "conversation_id": "c-agent", "unread_count": 0, "is_muted": false }),
        &ui,
    );
    assert_eq!(center.unread(), 2);
    assert_eq!(*ui.badge_count.lock().unwrap(), 2);

    center.upsert_conversation(
        &json!({ "conversation_id": "c-team", "unread_count": 2, "is_muted": true }),
        &ui,
    );
    assert_eq!(center.unread(), 0);
    assert_eq!(*ui.badge_count.lock().unwrap(), 0);

    // Verify `message.completed` (e.g. streaming Agent @mention in a group thread) and
    // `permission.request` materialize `conversation_unread` on the Desktop badge unless focused
    let unfocused = WindowAttentionState {
        window_visible: true,
        visible_and_focused: false,
        current_route: "/chat/other".to_string(),
        ..Default::default()
    };
    let completed_hint = parse_frame_notification_hint(&json!({
        "notification_hint": {
            "eligible": true,
            "kind": "mention",
            "dedupe_key": "message:m-stream-men",
            "is_muted": false,
            "mentions_viewer": true,
            "conversation_id": "c-agent",
            "conversation_title": "Agent Thread",
            "conversation_unread": 1,
            "target_route": "/chat/c-agent?thread=root-1"
        }
    }))
    .unwrap();
    apply_hint_conversation_unread(
        &center,
        &ui,
        &unfocused,
        &json!({ "conversation_id": "c-agent" }),
        &completed_hint,
    );
    assert_eq!(center.unread(), 1);
    assert_eq!(*ui.badge_count.lock().unwrap(), 1);

    let focused_same_chat = WindowAttentionState {
        window_visible: true,
        visible_and_focused: true,
        current_route: "/chat/c-agent?thread=root-1".to_string(),
        ..Default::default()
    };
    let perm_hint = parse_frame_notification_hint(&json!({
        "notification_hint": {
            "eligible": true,
            "kind": "chat_permission",
            "dedupe_key": "perm:req-1",
            "is_muted": false,
            "mentions_viewer": false,
            "conversation_id": "c-agent",
            "conversation_unread": 3,
            "target_route": "/chat/c-agent?thread=root-1"
        }
    }))
    .unwrap();
    apply_hint_conversation_unread(
        &center,
        &ui,
        &focused_same_chat,
        &json!({ "conversation_id": "c-agent" }),
        &perm_hint,
    );
    assert_eq!(center.unread(), 1, "focused active chat must not inflate badge");
    apply_hint_conversation_unread(
        &center,
        &ui,
        &unfocused,
        &json!({}),
        &perm_hint,
    );
    assert_eq!(center.unread(), 3);
    assert_eq!(*ui.badge_count.lock().unwrap(), 3);
}
