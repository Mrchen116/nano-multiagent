use super::*;

#[test]
fn classifies_canonical_im_ws_user_data_envelopes_and_respects_mute_and_focus() {
    let mut muted = HashMap::new();
    muted.insert("muted-conv".to_string(), true);
    let mut titles = HashMap::new();
    titles.insert("c1".to_string(), "研发群".to_string());
    let mut pending_agents = HashMap::new();
    pending_agents.insert("m-agent-1".to_string(), "研发助手 PA".to_string());

    let hidden = WindowAttentionState {
        visible_and_focused: false,
        current_route: "/chat/c1".to_string(),
        ..Default::default()
    };
    let focused_same = WindowAttentionState {
        window_visible: true,
        visible_and_focused: true,
        current_route: "/chat/c1".to_string(),
        ..Default::default()
    };

    // 1. Canonical non-streaming `message.completed` (where `sender` came from earlier `message.created` in `data`)
    let completed_frame = json!({
        "op": "event",
        "event_type": "message.completed",
        "event_id": 12,
        "conversation_id": "c1",
        "data": {
            "message_id": "m-agent-1",
            "content": "整理完毕",
            "token_usage": null,
            "delivery_status": "completed"
        }
    });
    let (et, body, eid) = unwrap_user_stream_frame(&completed_frame).unwrap();
    assert_eq!(eid, Some(12));
    let completed = classify_user_stream_event_with_senders(
        &et,
        &body,
        "u-self",
        &muted,
        &titles,
        &pending_agents,
        &hidden,
    )
    .unwrap();
    assert_eq!(completed.kind, "message_completed");
    assert_eq!(completed.title, "研发助手 PA · 回复完成");
    assert_eq!(completed.target_route, "/chat/c1");
    assert!(classify_user_stream_event(
        "message.completed",
        &json!({ "conversation_id": "c1", "content": "整理完毕" }),
        "u-self",
        &muted,
        &titles,
        &focused_same,
    )
    .is_none());
    assert!(classify_user_stream_event(
        "message.completed",
        &json!({ "conversation_id": "muted-conv", "content": "quiet" }),
        "u-self",
        &muted,
        &titles,
        &hidden,
    )
    .is_none());

    // 2. Canonical `message.created` with top-level `sender_type` + `sender_user_id` inside `data`
    let self_frame = json!({
        "op": "event",
        "event_type": "message.created",
        "conversation_id": "c1",
        "data": {
            "message_id": "m-self",
            "sender_type": "user",
            "sender_user_id": "u-self",
            "content": "mine"
        }
    });
    let (et_self, body_self, _) = unwrap_user_stream_frame(&self_frame).unwrap();
    assert!(classify_user_stream_event(
        &et_self,
        &body_self,
        "u-self",
        &muted,
        &titles,
        &hidden,
    )
    .is_none());

    let mention_frame = json!({
        "op": "event",
        "event_type": "message.created",
        "conversation_id": "muted-conv",
        "data": {
            "message_id": "m-mention",
            "sender_type": "user",
            "sender_user_id": "u-peer",
            "sender": { "type": "user", "id": "u-peer", "display_name": "小林" },
            "content": "请看下 <mention type=\"user\" target_id=\"u-self\" /> 这个构建"
        }
    });
    let (et_men, body_men, _) = unwrap_user_stream_frame(&mention_frame).unwrap();
    let mention = classify_user_stream_event(
        &et_men,
        &body_men,
        "u-self",
        &muted,
        &titles,
        &hidden,
    )
    .unwrap();
    assert_eq!(mention.kind, "mention");
    assert_eq!(mention.target_route, "/chat/muted-conv");

    // 3. Canonical `permission.request` (`permission_request` nested inside `data`) -> /chat/<id>
    let perm_frame = json!({
        "op": "event",
        "event_type": "permission.request",
        "conversation_id": "c1",
        "data": {
            "message_id": "m-perm",
            "permission_request": {
                "request_id": "req-1",
                "tool_name": "bash",
                "tool_input": { "command": "ls" },
                "question": "Allow bash?",
                "options": ["allow", "deny"],
                "status": "pending"
            }
        }
    });
    let (et_perm, body_perm, _) = unwrap_user_stream_frame(&perm_frame).unwrap();
    let chat_perm = classify_user_stream_event(
        &et_perm,
        &body_perm,
        "u-self",
        &muted,
        &titles,
        &hidden,
    )
    .unwrap();
    assert_eq!(chat_perm.kind, "chat_permission");
    assert_eq!(chat_perm.target_route, "/chat/c1");

    // 4. `agent.work.updated` never triggers native OS notifications (active approvals live in chat)
    assert!(classify_user_stream_event(
        "agent.work.updated",
        &json!({ "agent_id": "eng-1", "display_name": "研发助手 E1", "main_execution": "waiting_permission" }),
        "u-self",
        &muted,
        &titles,
        &hidden,
    )
    .is_none());

    // 5. Muted conversation suppresses `permission.request`, and English locale formats localized copy
    assert!(classify_user_stream_event(
        "permission.request",
        &json!({ "conversation_id": "muted-conv", "permission_request": { "tool_name": "bash", "status": "pending" } }),
        "u-self",
        &muted,
        &titles,
        &hidden,
    )
    .is_none());

    let en_done = classify_user_stream_event_localized(
        "message.completed",
        &json!({ "conversation_id": "c1", "message_id": "m-agent-1", "content": "All done" }),
        "u-self",
        &muted,
        &titles,
        &pending_agents,
        &hidden,
        "en-US",
    )
    .unwrap();
    assert_eq!(en_done.title, "研发助手 PA · Reply ready");
}

#[test]
fn filters_unfollowed_group_threads_and_deep_links_followed_threads_and_interactive_cards() {
    let muted = HashMap::new();
    let mut titles = HashMap::new();
    titles.insert("c-group".to_string(), "产品讨论群".to_string());
    let mut pending_agents = HashMap::new();
    pending_agents.insert("m-card-done".to_string(), "交互助手".to_string());

    let hidden = WindowAttentionState {
        visible_and_focused: false,
        current_route: "/chat".to_string(),
        ..Default::default()
    };
    let focused_prefix_neighbor = WindowAttentionState {
        window_visible: true,
        visible_and_focused: true,
        current_route: "/chat/c-group-2".to_string(),
        ..Default::default()
    };

    // 1. Unfollowed group thread reply (`thread_notify_user_ids` excludes `u-self`) is suppressed
    assert!(classify_user_stream_event(
        "message.created",
        &json!({
            "conversation_id": "c-group",
            "message_id": "m-t1",
            "thread_root_message_id": "root-42",
            "thread_notify_user_ids": ["u-other"],
            "sender_type": "user",
            "sender_user_id": "u-peer",
            "sender_display_name": "阿杰",
            "content": "这个话题里继续讨论"
        }),
        "u-self",
        &muted,
        &titles,
        &hidden,
    )
    .is_none());

    // 2. Followed group thread reply (`thread_notify_user_ids` includes `u-self`) deep-links to `?thread=root-42`
    //    and is NOT falsely suppressed when focused on a prefix-neighbor route `/chat/c-group-2`
    let followed_thread = classify_user_stream_event(
        "message.created",
        &json!({
            "conversation_id": "c-group",
            "message_id": "m-t2",
            "thread_root_message_id": "root-42",
            "thread_notify_user_ids": ["u-other", "u-self"],
            "sender_type": "user",
            "sender_user_id": "u-peer",
            "sender_display_name": "阿杰",
            "content": "已同步给你"
        }),
        "u-self",
        &muted,
        &titles,
        &focused_prefix_neighbor,
    )
    .unwrap();
    assert_eq!(followed_thread.kind, "human_message");
    assert_eq!(followed_thread.target_route, "/chat/c-group?thread=root-42");

    // 3. Thread-scoped `permission.request` respects `thread_notify_user_ids` and deep-links to `?thread=`
    assert!(classify_user_stream_event(
        "permission.request",
        &json!({
            "conversation_id": "c-group",
            "thread_root_message_id": "root-42",
            "thread_notify_user_ids": ["u-other"],
            "permission_request": { "tool_name": "bash", "status": "pending" }
        }),
        "u-self",
        &muted,
        &titles,
        &hidden,
    )
    .is_none());
    let thread_perm = classify_user_stream_event(
        "permission.request",
        &json!({
            "conversation_id": "c-group",
            "thread_root_message_id": "root-42",
            "thread_notify_user_ids": ["u-self"],
            "permission_request": { "tool_name": "bash", "status": "pending" }
        }),
        "u-self",
        &muted,
        &titles,
        &hidden,
    )
    .unwrap();
    assert_eq!(thread_perm.target_route, "/chat/c-group?thread=root-42");

    // 4. Card-only Agent completion (`has_interactive_card` or terminal `publishAgent` `message.created`)
    let card_completed = classify_user_stream_event_with_senders(
        "message.completed",
        &json!({
            "conversation_id": "c-group",
            "message_id": "m-card-done",
            "content": "",
            "has_interactive_card": true,
            "delivery_status": "completed"
        }),
        "u-self",
        &muted,
        &titles,
        &pending_agents,
        &hidden,
    )
    .unwrap();
    assert_eq!(card_completed.kind, "message_completed");
    assert_eq!(card_completed.body, "[交互卡片]");

    let publish_card_created = classify_user_stream_event_localized(
        "message.created",
        &json!({
            "conversation_id": "c-group",
            "message_id": "m-pub-card",
            "thread_root_message_id": "root-99",
            "thread_notify_user_ids": ["u-self"],
            "sender_type": "agent",
            "sender_user_id": "agent:pa",
            "sender_display_name": "PA",
            "content": "",
            "delivery_status": "completed",
            "interactive": { "format": "openui", "source": "root = Text(\"Hi\")" }
        }),
        "u-self",
        &muted,
        &titles,
        &pending_agents,
        &hidden,
        "en",
    )
    .unwrap();
    assert_eq!(publish_card_created.kind, "message_completed");
    assert_eq!(publish_card_created.title, "PA · Reply ready");
    assert_eq!(publish_card_created.body, "[Interactive card]");
    assert_eq!(publish_card_created.target_route, "/chat/c-group?thread=root-99");
}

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
