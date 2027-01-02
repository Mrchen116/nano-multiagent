use super::*;

#[derive(Deserialize)]
pub(super) struct SidebarUpdatePrefsBody {
    link_open_mode: Option<crate::sidebar_state::SidebarLinkOpenMode>,
    search_engine: Option<crate::sidebar_state::SidebarSearchEngine>,
}

#[derive(Deserialize)]
pub(super) struct SidebarEpochBody {
    pub(super) context_epoch: u64,
}

#[derive(Deserialize)]
pub(super) struct SidebarBoundsBody {
    x: i64,
    y: i64,
    width: i64,
    height: i64,
}

#[derive(Deserialize)]
pub(super) struct SidebarBrowserOpenBody {
    context_epoch: u64,
    tab_id: String,
    conversation_id: String,
    url: String,
    #[allow(dead_code)]
    bounds: SidebarBoundsBody,
    #[serde(default)]
    force_navigate: bool,
}

#[derive(Deserialize)]
pub(super) struct SidebarBrowserActionBody {
    context_epoch: u64,
    tab_id: String,
    action: String,
    #[allow(dead_code)]
    url: Option<String>,
    muted: Option<bool>,
    zoom_percent: Option<i64>,
    #[allow(dead_code)]
    query: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct SidebarBrowserSnapshotBody {
    context_epoch: u64,
    #[allow(dead_code)]
    tab_id: String,
    #[allow(dead_code)]
    hide_after: bool,
}

#[derive(Deserialize)]
pub(super) struct SidebarBrowserDownloadActionBody {
    context_epoch: u64,
    #[allow(dead_code)]
    download_id: String,
    #[allow(dead_code)]
    action: String,
}

#[derive(Deserialize)]
pub(super) struct SidebarRecentDeleteBody {
    context_epoch: u64,
    url: String,
}

#[derive(Deserialize)]
pub(super) struct SidebarConversationCloseBody {
    context_epoch: u64,
    conversation_id: String,
    #[allow(dead_code)]
    reason: String,
}

pub(super) fn json_error_with_code(status: StatusCode, code: &str, detail: impl Into<String>) -> Response {
    (status, Json(json!({ "code": code, "detail": detail.into() }))).into_response()
}

pub(super) fn sidebar_session_snapshot(
    state: &HostSharedState,
    headers: &HeaderMap,
    expected_epoch: Option<u64>,
) -> Result<(u64, String, String), Response> {
    verify_capability_guard(state, headers)?;
    let cfg = state.host_config.read().unwrap();
    let storage_key = cfg.storage_key();
    let epoch = cfg.context_epoch;
    if expected_epoch.is_some_and(|e| e != epoch) {
        return Err(json_error_with_code(
            StatusCode::CONFLICT,
            "desktop_session_changed",
            "桌面会话上下文已变更，请重试",
        ));
    }
    let sessions = state.sessions.read().unwrap();
    let user_id = sessions
        .by_origin
        .get(&storage_key)
        .map(|entry| entry.user_id.clone())
        .unwrap_or_default();
    Ok((epoch, storage_key, user_id))
}

pub(crate) fn sidebar_blocked_solo_ports(state: &HostSharedState) -> Vec<u16> {
    let mut ports = Vec::new();
    let cfg_port = state.host_config.read().unwrap().solo_im_port;
    if cfg_port > 0 {
        ports.push(cfg_port);
    }
    if let Some(solo) = state.solo_im.lock().unwrap().as_ref() {
        if solo.port > 0 && !ports.contains(&solo.port) {
            ports.push(solo.port);
        }
    }
    let broker_port = state.network_proxy.broker_port();
    if broker_port > 0 && !ports.contains(&broker_port) {
        ports.push(broker_port);
    }
    ports
}

pub(super) async fn handle_sidebar_bootstrap(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
) -> Response {
    let Ok((epoch, storage_key, user_id)) = sidebar_session_snapshot(&state, &headers, None) else {
        return json_error(StatusCode::FORBIDDEN, "Missing desktop capability");
    };
    let store = state.sidebar_store.lock().unwrap();
    let prefs = store.preferences();
    let account = if user_id.is_empty() {
        crate::sidebar_state::SidebarAccountStateFile::default()
    } else {
        store.load_account_state(&storage_key, &user_id)
    };
    let active_audio = state.sidebar_browser.active_audio_items();
    Json(json!({
        "context_epoch": epoch,
        "preferences": prefs,
        "conversations": account.conversations,
        "recent_urls": account.recent_urls,
        "active_audio": active_audio,
    }))
    .into_response()
}

pub(super) async fn handle_sidebar_update_prefs(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<SidebarUpdatePrefsBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let mut store = state.sidebar_store.lock().unwrap();
    match store.update_preferences(body.link_open_mode, body.search_engine) {
        Ok(prefs) => Json(json!({ "ok": true, "preferences": prefs })).into_response(),
        Err(msg) => json_error(StatusCode::INTERNAL_SERVER_ERROR, msg),
    }
}

pub(super) async fn handle_sidebar_events_prepare(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<SidebarEpochBody>,
) -> Response {
    let (epoch, storage_key, user_id) = match sidebar_session_snapshot(&state, &headers, Some(body.context_epoch)) {
        Ok(v) => v,
        Err(err) => return err,
    };
    let ticket = random_hex_token(24);
    let mut tickets = state.sidebar_events_tickets.lock().unwrap();
    let now = Instant::now();
    tickets.retain(|_, v| v.expires_at > now);
    tickets.insert(
        ticket.clone(),
        crate::sidebar_state::SidebarEventsTicket {
            storage_key,
            user_id,
            epoch,
            expires_at: now + crate::sidebar_state::SIDEBAR_TICKET_TTL,
        },
    );
    Json(json!({ "ticket": ticket })).into_response()
}

pub(super) async fn handle_sidebar_events_ws(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Query(query): Query<desktop_http::SidebarEventsSocketQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let entry = {
        let mut tickets = state.sidebar_events_tickets.lock().unwrap();
        tickets.remove(&query.ticket)
    };
    let Some(entry) = entry else {
        return json_error(StatusCode::UNAUTHORIZED, "Invalid or expired sidebar events ticket");
    };
    if entry.expires_at <= Instant::now() {
        return json_error(StatusCode::UNAUTHORIZED, "Sidebar events ticket expired");
    }
    let epoch_rx = {
        let cfg = state.host_config.read().unwrap();
        if cfg.context_epoch != entry.epoch || cfg.storage_key() != entry.storage_key {
            return json_error(StatusCode::CONFLICT, "桌面会话上下文已变更");
        }
        state.session_epoch_tx.subscribe()
    };
    let rx = state.sidebar_store.lock().unwrap().subscribe_events();
    let browser = state.sidebar_browser.clone();
    ws.on_upgrade(move |socket| run_sidebar_events_ws(socket, rx, epoch_rx, browser))
}

async fn run_sidebar_events_ws(
    mut ws: WebSocket,
    mut rx: tokio::sync::broadcast::Receiver<Value>,
    mut epoch_rx: watch::Receiver<u64>,
    browser: Arc<crate::sidebar_browser::SidebarBrowserManager>,
) {
    loop {
        tokio::select! {
            biased;
            _ = epoch_rx.changed() => {
                let _ = ws.send(AxumWsMessage::Text(json!({"type": "revoked", "reason": "session_changed"}).to_string())).await;
                break;
            }
            ev = rx.recv() => {
                match ev {
                    Ok(payload) => {
                        if ws.send(AxumWsMessage::Text(payload.to_string())).await.is_err() {
                            break;
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(_) => break,
                }
            }
            incoming = ws.recv() => {
                match incoming {
                    Some(Ok(AxumWsMessage::Close(_))) | None => break,
                    Some(Ok(AxumWsMessage::Text(text))) => {
                        if let Ok(msg) = serde_json::from_str::<Value>(&text) {
                            match msg["type"].as_str() {
                                Some("bounds") => {
                                    if let (Some(tab_id), Some(x), Some(y), Some(w), Some(h)) = (
                                        msg["tab_id"].as_str(),
                                        msg["x"].as_f64(),
                                        msg["y"].as_f64(),
                                        msg["width"].as_f64(),
                                        msg["height"].as_f64(),
                                    ) {
                                        browser.set_bounds(
                                            tab_id,
                                            crate::sidebar_browser::LogicalBounds {
                                                x,
                                                y,
                                                width: w,
                                                height: h,
                                            },
                                        );
                                    }
                                }
                                Some("sidebar_focus") => {
                                    if let Some(focused) = msg["focused"].as_bool() {
                                        browser.set_sidebar_focus(focused);
                                    }
                                }
                                _ => {}
                            }
                        }
                    }
                    Some(Ok(_)) => {}
                    Some(Err(_)) => break,
                }
            }
        }
    }
}

pub(super) async fn handle_sidebar_browser_open(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<SidebarBrowserOpenBody>,
) -> Response {
    let (_epoch, storage_key, user_id) = match sidebar_session_snapshot(&state, &headers, Some(body.context_epoch)) {
        Ok(v) => v,
        Err(err) => return err,
    };
    let blocked_ports = sidebar_blocked_solo_ports(&state);
    state.sidebar_browser.update_blocked_solo_ports(blocked_ports.clone());
    match crate::sidebar_state::validate_sidebar_url(&body.url, state.port, &blocked_ports) {
        crate::sidebar_state::SidebarUrlDecision::Allow(parsed) => {
            let bounds = crate::sidebar_browser::LogicalBounds {
                x: body.bounds.x as f64,
                y: body.bounds.y as f64,
                width: body.bounds.width as f64,
                height: body.bounds.height as f64,
            };
            match state.sidebar_browser.open_or_activate_tab(
                &storage_key,
                &user_id,
                &body.conversation_id,
                &body.tab_id,
                parsed.clone(),
                bounds,
                body.force_navigate,
            ) {
                Ok(evicted_tab_ids) => {
                    // Persist into recent_urls and lazy-restore ONLY upon confirmed successful navigation (< 400)
                    // in SidebarBrowserManager::record_nav_update — never eagerly on open (blocks failed/404 leaks).
                    Json(json!({ "ok": true, "evicted_tab_ids": evicted_tab_ids })).into_response()
                }
                Err(msg) => json_error(StatusCode::INTERNAL_SERVER_ERROR, msg),
            }
        }
        crate::sidebar_state::SidebarUrlDecision::BlockedInternalPort(_) => json_error_with_code(
            StatusCode::FORBIDDEN,
            "blocked_internal_port",
            "无法在侧边栏浏览应用内部受保护端口",
        ),
        crate::sidebar_state::SidebarUrlDecision::ExternalScheme { scheme, .. } => json_error_with_code(
            StatusCode::BAD_REQUEST,
            "external_scheme",
            format!("外部协议 {scheme}: 需由系统应用打开"),
        ),
        crate::sidebar_state::SidebarUrlDecision::RejectedScheme(scheme) => json_error_with_code(
            StatusCode::BAD_REQUEST,
            "invalid_scheme",
            format!("不支持在侧边栏打开 {scheme}: 协议"),
        ),
        crate::sidebar_state::SidebarUrlDecision::InvalidUrl(msg) => {
            json_error_with_code(StatusCode::BAD_REQUEST, "invalid_scheme", msg)
        }
    }
}

pub(super) async fn handle_sidebar_browser_action(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<SidebarBrowserActionBody>,
) -> Response {
    let (_epoch, storage_key, user_id) = match sidebar_session_snapshot(&state, &headers, Some(body.context_epoch)) {
        Ok(v) => v,
        Err(err) => return err,
    };
    let blocked_ports = sidebar_blocked_solo_ports(&state);
    state.sidebar_browser.update_blocked_solo_ports(blocked_ports);
    if body.action == "close" && !user_id.is_empty() {
        let store = state.sidebar_store.lock().unwrap();
        let _ = store.remove_persisted_tab(&storage_key, &user_id, &body.tab_id);
    }
    match state.sidebar_browser.perform_action(
        &body.tab_id,
        &body.action,
        body.url.as_deref(),
        body.muted,
        body.zoom_percent,
        body.query.as_deref(),
    ) {
        Ok((zoom_opt, muted_opt)) => {
            let mut out = json!({ "ok": true });
            if let Some(zoom) = zoom_opt {
                out["zoom_percent"] = json!(zoom);
            }
            if let Some(muted) = muted_opt {
                out["muted"] = json!(muted);
            }
            Json(out).into_response()
        }
        Err((status, code, detail)) => json_error_with_code(
            StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_REQUEST),
            code,
            detail,
        ),
    }
}

pub(super) async fn handle_sidebar_browser_snapshot(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<SidebarBrowserSnapshotBody>,
) -> Response {
    if let Err(err) = sidebar_session_snapshot(&state, &headers, Some(body.context_epoch)) {
        return err;
    }
    let (snapshot_seq, timed_out) = state
        .sidebar_browser
        .capture_snapshot(&body.tab_id, body.hide_after)
        .await;
    Json(json!({ "ok": true, "snapshot_seq": snapshot_seq, "timed_out": timed_out })).into_response()
}

pub(super) async fn handle_sidebar_browser_snapshot_bytes(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Query(query): Query<desktop_http::SidebarBrowserSnapshotBytesQuery>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let Ok(seq) = query.v.parse::<u64>() else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    match state.sidebar_browser.get_snapshot_bytes(&query.tab_id, seq) {
        Some(png) => (
            StatusCode::OK,
            [
                (axum::http::header::CONTENT_TYPE, "image/png"),
                (axum::http::header::CACHE_CONTROL, "no-store"),
            ],
            png,
        )
            .into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

pub(super) async fn handle_sidebar_browser_download_action(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<SidebarBrowserDownloadActionBody>,
) -> Response {
    let (_epoch, storage_key, user_id) = match sidebar_session_snapshot(&state, &headers, Some(body.context_epoch)) {
        Ok(v) => v,
        Err(err) => return err,
    };
    match state.sidebar_browser.handle_download_action(
        &body.download_id,
        &body.action,
        &storage_key,
        &user_id,
    ) {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err((status, code, detail)) => json_error_with_code(
            StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_REQUEST),
            code,
            detail,
        ),
    }
}

pub(super) async fn handle_sidebar_recent_delete(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<SidebarRecentDeleteBody>,
) -> Response {
    let (_epoch, storage_key, user_id) = match sidebar_session_snapshot(&state, &headers, Some(body.context_epoch)) {
        Ok(v) => v,
        Err(err) => return err,
    };
    if !user_id.is_empty() {
        let store = state.sidebar_store.lock().unwrap();
        if let Err(msg) = store.delete_recent_url(&storage_key, &user_id, &body.url) {
            return json_error(StatusCode::INTERNAL_SERVER_ERROR, msg);
        }
    }
    Json(json!({ "ok": true })).into_response()
}

pub(super) async fn handle_sidebar_conversation_close(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<SidebarConversationCloseBody>,
) -> Response {
    let (_epoch, storage_key, user_id) = match sidebar_session_snapshot(&state, &headers, Some(body.context_epoch)) {
        Ok(v) => v,
        Err(err) => return err,
    };
    state.sidebar_browser.teardown_conversation(&body.conversation_id);
    state.sidebar_terminal.teardown_conversation(&body.conversation_id);
    if !user_id.is_empty() {
        let store = state.sidebar_store.lock().unwrap();
        let _ = store.remove_conversation_tabs(&storage_key, &user_id, &body.conversation_id);
    }
    Json(json!({ "ok": true })).into_response()
}
