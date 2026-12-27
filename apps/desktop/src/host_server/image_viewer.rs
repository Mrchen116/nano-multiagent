use super::identity::authenticate_local_session_caller;
use super::*;
use serde::Serialize;
use std::collections::VecDeque;

const MAX_ITEMS_PER_VIEWER: usize = 500;
const MAX_ACTIVE_SLOTS: usize = 4;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct ImageViewerItem {
    pub url: String,
    pub file_name: String,
    pub message_id: String,
}

#[derive(Debug, Clone)]
struct StoredImageViewerEntry {
    viewer_id: String,
    storage_key: String,
    user_id: String,
    context_epoch: u64,
    conversation_id: String,
    source_kind: String,
    thread_root_message_id: Option<String>,
    items: Vec<ImageViewerItem>,
    initial_index: usize,
}

/// Pure in-memory store for Desktop independent chat image viewer sessions (never persisted to disk).
#[derive(Default)]
pub(crate) struct ImageViewerStore {
    entries: VecDeque<StoredImageViewerEntry>,
}

impl ImageViewerStore {
    fn insert(&mut self, entry: StoredImageViewerEntry) {
        // Evict entries from any older principal/workspace/epoch immediately.
        self.entries.retain(|existing| {
            existing.storage_key == entry.storage_key
                && existing.user_id == entry.user_id
                && existing.context_epoch == entry.context_epoch
        });
        while self.entries.len() >= MAX_ACTIVE_SLOTS {
            self.entries.pop_front();
        }
        self.entries.push_back(entry);
    }

    fn get(
        &self,
        viewer_id: &str,
        storage_key: &str,
        user_id: &str,
        context_epoch: u64,
    ) -> Option<&StoredImageViewerEntry> {
        self.entries.iter().rev().find(|entry| {
            entry.viewer_id == viewer_id
                && entry.storage_key == storage_key
                && entry.user_id == user_id
                && entry.context_epoch == context_epoch
        })
    }

    /// Remove entries matching `conversation_id`. Returns true if the active (latest) entry was removed.
    pub(crate) fn invalidate_conversation(&mut self, conversation_id: &str) -> bool {
        let active_hit = self
            .entries
            .back()
            .is_some_and(|entry| entry.conversation_id == conversation_id);
        self.entries
            .retain(|entry| entry.conversation_id != conversation_id);
        active_hit
    }

    pub(crate) fn clear(&mut self) {
        self.entries.clear();
    }

    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.entries.len()
    }
}

#[derive(Deserialize)]
pub(super) struct ImageViewerOpenBody {
    context_epoch: u64,
    conversation_id: String,
    source_kind: String,
    #[serde(default)]
    thread_root_message_id: Option<String>,
    items: Vec<ImageViewerItem>,
    initial_index: usize,
}

#[derive(Deserialize)]
pub(super) struct ImageViewerInvalidateBody {
    context_epoch: u64,
    conversation_id: String,
}

/// Strictly validate a normalized relative protected IM image path and ensure it belongs to `conversation_id`.
pub(crate) fn validate_protected_image_path(raw: &str, conversation_id: &str) -> bool {
    if !is_valid_im_id_segment(conversation_id) {
        return false;
    }
    if raw.contains('?') || raw.contains('#') || raw.contains('\\') || raw.contains("..") {
        return false;
    }
    let parts: Vec<&str> = raw.split('/').collect();
    if parts.len() != 7 {
        return false;
    }
    parts[0].is_empty()
        && parts[1] == "im"
        && parts[2] == "v1"
        && parts[3] == "conversations"
        && parts[4] == conversation_id
        && matches!(parts[5], "images" | "attachments")
        && is_valid_im_id_segment(parts[6])
}

pub(super) async fn handle_image_viewer_open(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<ImageViewerOpenBody>,
) -> Response {
    let (storage_key, _im_origin, epoch, caller) =
        match authenticate_local_session_caller(&state, &headers).await {
            Ok(v) => v,
            Err(resp) => return resp,
        };
    if body.context_epoch != epoch {
        return json_error(StatusCode::CONFLICT, "当前团队或会话上下文已切换");
    }
    if !is_valid_im_id_segment(&body.conversation_id) {
        return json_error(StatusCode::BAD_REQUEST, "Invalid conversation_id");
    }
    if !matches!(body.source_kind.as_str(), "chat" | "thread") {
        return json_error(StatusCode::BAD_REQUEST, "Invalid source_kind");
    }
    if body.items.is_empty() || body.items.len() > MAX_ITEMS_PER_VIEWER {
        return json_error(StatusCode::BAD_REQUEST, "Invalid image viewer items count");
    }
    if body.initial_index >= body.items.len() {
        return json_error(StatusCode::BAD_REQUEST, "initial_index out of bounds");
    }
    for item in &body.items {
        if item.file_name.trim().is_empty()
            || item.message_id.trim().is_empty()
            || !validate_protected_image_path(&item.url, &body.conversation_id)
        {
            return json_error(StatusCode::BAD_REQUEST, "Invalid protected image item");
        }
    }
    let thread_root = body
        .thread_root_message_id
        .filter(|id| !id.trim().is_empty());
    if let Some(ref root_id) = thread_root {
        if !is_valid_im_id_segment(root_id) {
            return json_error(StatusCode::BAD_REQUEST, "Invalid thread_root_message_id");
        }
    }

    let viewer_id = random_hex_token(16);
    let initial_item = &body.items[body.initial_index];
    let window_title = format!(
        "{} · {} / {}",
        initial_item.file_name.trim(),
        body.initial_index + 1,
        body.items.len()
    );

    let entry = StoredImageViewerEntry {
        viewer_id: viewer_id.clone(),
        storage_key,
        user_id: caller.user_id,
        context_epoch: epoch,
        conversation_id: body.conversation_id,
        source_kind: body.source_kind,
        thread_root_message_id: thread_root,
        items: body.items,
        initial_index: body.initial_index,
    };

    state.image_viewer_store.lock().unwrap().insert(entry);
    state
        .ui_bridge
        .open_image_viewer_window(&viewer_id, &window_title);

    Json(json!({
        "ok": true,
        "viewer_id": viewer_id,
    }))
    .into_response()
}

pub(super) async fn handle_image_viewer_state(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Query(query): Query<desktop_http::ImageViewerStateQuery>,
) -> Response {
    let (storage_key, _im_origin, epoch, caller) =
        match authenticate_local_session_caller(&state, &headers).await {
            Ok(v) => v,
            Err(resp) => return resp,
        };
    let viewer_id = query.viewer.trim();
    if viewer_id.is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "Missing viewer id");
    }
    let snapshot = {
        let store = state.image_viewer_store.lock().unwrap();
        store
            .get(viewer_id, &storage_key, &caller.user_id, epoch)
            .cloned()
    };
    let Some(entry) = snapshot else {
        return json_error(StatusCode::NOT_FOUND, "Image viewer session not found");
    };
    Json(json!({
        "ok": true,
        "viewer_id": entry.viewer_id,
        "context_epoch": entry.context_epoch,
        "conversation_id": entry.conversation_id,
        "source_kind": entry.source_kind,
        "thread_root_message_id": entry.thread_root_message_id,
        "items": entry.items,
        "initial_index": entry.initial_index,
    }))
    .into_response()
}

pub(super) async fn handle_image_viewer_invalidate(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<ImageViewerInvalidateBody>,
) -> Response {
    let (_storage_key, _im_origin, epoch, _caller) =
        match authenticate_local_session_caller(&state, &headers).await {
            Ok(v) => v,
            Err(resp) => return resp,
        };
    if body.context_epoch != epoch {
        return json_error(StatusCode::CONFLICT, "当前团队或会话上下文已切换");
    }
    if !is_valid_im_id_segment(&body.conversation_id) {
        return json_error(StatusCode::BAD_REQUEST, "Invalid conversation_id");
    }
    let active_hit = state
        .image_viewer_store
        .lock()
        .unwrap()
        .invalidate_conversation(&body.conversation_id);
    if active_hit {
        state.ui_bridge.close_image_viewer_window();
    }
    Json(json!({ "ok": true })).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::DesktopCliOptions;
    use crate::notifications::NoopUiBridge;

    async fn start_test_host(origin: &str) -> (tempfile::TempDir, RunningHostServer) {
        let tmp = tempfile::tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(tmp.path().to_owned()),
            ..Default::default()
        })
        .unwrap();
        let ui = Arc::new(NoopUiBridge::default());
        let host = start_host_server(paths, Some(origin), None, ui)
            .await
            .unwrap();
        (tmp, host)
    }

    #[test]
    fn validate_protected_image_path_enforces_conversation_match_and_clean_segments() {
        assert!(validate_protected_image_path(
            "/im/v1/conversations/conv_1/attachments/att_1",
            "conv_1"
        ));
        assert!(validate_protected_image_path(
            "/im/v1/conversations/conv_1/images/img_2",
            "conv_1"
        ));
        // Cross-conversation mismatch rejected
        assert!(!validate_protected_image_path(
            "/im/v1/conversations/conv_other/attachments/att_1",
            "conv_1"
        ));
        // Query string / traversal / non-image path rejected
        assert!(!validate_protected_image_path(
            "/im/v1/conversations/conv_1/attachments/att_1?token=abc",
            "conv_1"
        ));
        assert!(!validate_protected_image_path(
            "/im/v1/conversations/conv_1/messages/m_1",
            "conv_1"
        ));
        assert!(!validate_protected_image_path(
            "https://evil.example/im/v1/conversations/conv_1/images/img_1",
            "conv_1"
        ));
    }

    #[tokio::test]
    async fn image_viewer_open_state_multi_slot_and_invalidation_lifecycle() {
        let (_tmp, host) = start_test_host("http://127.0.0.1:19999").await;
        let cap_cookie = format!("{}={}", CAP_COOKIE_NAME, host.state.cap_token);
        let storage_key = host.state.host_config.read().unwrap().storage_key();
        {
            let mut sessions = host.state.sessions.write().unwrap();
            sessions.by_origin.insert(
                storage_key.clone(),
                StoredSessionEntry {
                    username: "user_a".into(),
                    user_id: "user_a".into(),
                    owner_id: "user_a".into(),
                    refresh_token: "rt_a".into(),
                    updated_at: 1,
                    cached_user: None,
                },
            );
        }
        let epoch = host.state.host_config.read().unwrap().context_epoch;
        let client = reqwest::Client::new();
        let base = format!("http://127.0.0.1:{}", host.port);

        // 1. Open viewer with 2 items -> returns viewer_id and opens window
        let res1 = client
            .post(format!("{}{}", base, desktop_http::IMAGE_VIEWER_OPEN.path))
            .header("Cookie", &cap_cookie)
            .json(&json!({
                "context_epoch": epoch,
                "conversation_id": "conv_1",
                "source_kind": "chat",
                "items": [
                    { "url": "/im/v1/conversations/conv_1/attachments/img_1", "file_name": "a.png", "message_id": "m1" },
                    { "url": "/im/v1/conversations/conv_1/attachments/img_2", "file_name": "b.png", "message_id": "m2" }
                ],
                "initial_index": 1
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(res1.status(), StatusCode::OK);
        let body1: Value = res1.json().await.unwrap();
        let viewer_id_1 = body1["viewer_id"].as_str().unwrap().to_string();

        // 2. Rapid second click keeps first slot reachable in same context (no cold-start 404 race)
        let res2 = client
            .post(format!("{}{}", base, desktop_http::IMAGE_VIEWER_OPEN.path))
            .header("Cookie", &cap_cookie)
            .json(&json!({
                "context_epoch": epoch,
                "conversation_id": "conv_1",
                "source_kind": "chat",
                "items": [
                    { "url": "/im/v1/conversations/conv_1/attachments/img_1", "file_name": "a.png", "message_id": "m1" }
                ],
                "initial_index": 0
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(res2.status(), StatusCode::OK);
        let viewer_id_2 = res2.json::<Value>().await.unwrap()["viewer_id"]
            .as_str()
            .unwrap()
            .to_string();
        assert_ne!(viewer_id_1, viewer_id_2);

        // Both viewer_id_1 and viewer_id_2 readable while context matches
        for vid in [&viewer_id_1, &viewer_id_2] {
            let st = client
                .get(format!(
                    "{}{}?viewer={}",
                    base,
                    desktop_http::IMAGE_VIEWER_STATE.path,
                    vid
                ))
                .header("Cookie", &cap_cookie)
                .send()
                .await
                .unwrap();
            assert_eq!(st.status(), StatusCode::OK);
        }

        // 3. Cross-conversation URL in payload is rejected
        let bad = client
            .post(format!("{}{}", base, desktop_http::IMAGE_VIEWER_OPEN.path))
            .header("Cookie", &cap_cookie)
            .json(&json!({
                "context_epoch": epoch,
                "conversation_id": "conv_1",
                "source_kind": "chat",
                "items": [
                    { "url": "/im/v1/conversations/conv_2/attachments/img_x", "file_name": "x.png", "message_id": "m9" }
                ],
                "initial_index": 0
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(bad.status(), StatusCode::BAD_REQUEST);

        // 4. Invalidate conversation wipes both slots and closes window
        let inv = client
            .post(format!(
                "{}{}",
                base,
                desktop_http::IMAGE_VIEWER_INVALIDATE.path
            ))
            .header("Cookie", &cap_cookie)
            .json(&json!({
                "context_epoch": epoch,
                "conversation_id": "conv_1"
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(inv.status(), StatusCode::OK);
        assert_eq!(host.state.image_viewer_store.lock().unwrap().len(), 0);

        let after_inv = client
            .get(format!(
                "{}{}?viewer={}",
                base,
                desktop_http::IMAGE_VIEWER_STATE.path,
                viewer_id_2
            ))
            .header("Cookie", &cap_cookie)
            .send()
            .await
            .unwrap();
        assert_eq!(after_inv.status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn clear_auth_session_and_close_and_clear_wipe_image_viewer_store() {
        let (_tmp, host) = start_test_host("http://127.0.0.1:19999").await;
        let storage_key = host.state.host_config.read().unwrap().storage_key();
        let epoch = host.state.host_config.read().unwrap().context_epoch;
        {
            let mut sessions = host.state.sessions.write().unwrap();
            sessions.by_origin.insert(
                storage_key.clone(),
                StoredSessionEntry {
                    username: "user_a".into(),
                    user_id: "user_a".into(),
                    owner_id: "user_a".into(),
                    refresh_token: "rt_a".into(),
                    updated_at: 1,
                    cached_user: None,
                },
            );
        }
        host.state
            .image_viewer_store
            .lock()
            .unwrap()
            .insert(StoredImageViewerEntry {
                viewer_id: "v1".into(),
                storage_key: storage_key.clone(),
                user_id: "user_a".into(),
                context_epoch: epoch,
                conversation_id: "conv_1".into(),
                source_kind: "chat".into(),
                thread_root_message_id: None,
                items: vec![ImageViewerItem {
                    url: "/im/v1/conversations/conv_1/attachments/img_1".into(),
                    file_name: "a.png".into(),
                    message_id: "m1".into(),
                }],
                initial_index: 0,
            });
        assert_eq!(host.state.image_viewer_store.lock().unwrap().len(), 1);
        // Ordinary background host context updates (LAN IP refresh, node supervision, proxy changes)
        // must NOT close or wipe the user's active standalone image viewer.
        host.state.ui_bridge.notify_host_context_updated();
        assert_eq!(host.state.image_viewer_store.lock().unwrap().len(), 1);

        clear_auth_session_for_origin(&host.state, &storage_key, Some("rt_a"));
        assert_eq!(host.state.image_viewer_store.lock().unwrap().len(), 0);
    }
}
