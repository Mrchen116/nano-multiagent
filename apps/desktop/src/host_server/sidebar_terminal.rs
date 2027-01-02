use super::identity::authenticate_local_session_caller;
use super::sidebar::{json_error_with_code, sidebar_session_snapshot};
use super::*;

#[derive(Deserialize)]
pub(super) struct SidebarTerminalCreateBody {
    context_epoch: u64,
    #[allow(dead_code)]
    tab_id: String,
    #[allow(dead_code)]
    conversation_id: String,
    #[allow(dead_code)]
    agent_id: Option<String>,
    #[allow(dead_code)]
    cols: i64,
    #[allow(dead_code)]
    rows: i64,
    #[serde(default)]
    force_new: bool,
}

#[derive(Deserialize)]
pub(super) struct SidebarTerminalCloseBody {
    context_epoch: u64,
    #[allow(dead_code)]
    session_id: String,
}

/// Resolve an optional local Agent workspace directory through the host's pure-local
/// session auth (`authenticate_local_session_caller`) + `ResolveWorkspace` check,
/// falling back gracefully to user home.
async fn resolve_terminal_cwd(
    state: &Arc<HostSharedState>,
    headers: &HeaderMap,
    storage_key: &str,
    agent_id: Option<&str>,
) -> PathBuf {
    let home = crate::sidebar_terminal::default_home_dir();
    let Some(agent_id) = agent_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return home;
    };
    let Ok((resolved_sk, im_origin, epoch, caller)) =
        authenticate_local_session_caller(state, headers).await
    else {
        return home;
    };
    if resolved_sk != storage_key || state.host_config.read().unwrap().context_epoch != epoch {
        return home;
    }

    let paths = state.paths.clone();
    let dev_root = state.dev_repo_root.clone();
    let owner_id = caller.owner_id.clone();
    let sk = storage_key.to_string();
    let aid = agent_id.to_string();
    let resolved = tokio::task::spawn_blocking(move || {
        let bundle = resolve_active_bundle(&paths, &sk, dev_root.as_deref()).ok()?;
        let res = run_local_admin_sync(
            &paths,
            &bundle,
            &im_origin,
            LocalAdminCommand::ResolveWorkspace,
            Some(&owner_id),
            None,
            Some(&json!({
                "agent_id": aid,
                "target_path": ".",
                "mode": "open",
            })),
            Some(&sk),
        )
        .ok()?;
        if !res.ok {
            return None;
        }
        let path_str = res.body["resolved_path"].as_str()?;
        let candidate =
            crate::local_node::normalize_windows_verbatim_path(PathBuf::from(path_str));
        if candidate.is_dir() {
            Some(candidate)
        } else {
            None
        }
    })
    .await
    .ok()
    .flatten();

    resolved.unwrap_or(home)
}

fn sidebar_terminal_context_matches(
    state: &HostSharedState,
    expected_epoch: u64,
    expected_storage_key: &str,
    expected_user_id: &str,
    expected_teardown_gen: u64,
) -> bool {
    let cfg = state.host_config.read().unwrap();
    if cfg.context_epoch != expected_epoch || cfg.storage_key() != expected_storage_key {
        return false;
    }
    let sessions = state.sessions.read().unwrap();
    let current_user_id = sessions
        .by_origin
        .get(expected_storage_key)
        .map(|entry| entry.user_id.as_str())
        .unwrap_or("");
    current_user_id == expected_user_id
        && state.sidebar_terminal.teardown_generation() == expected_teardown_gen
}

fn session_changed_conflict() -> Response {
    json_error_with_code(
        StatusCode::CONFLICT,
        "desktop_session_changed",
        "桌面会话上下文已变更，请重试",
    )
}

pub(super) async fn handle_sidebar_terminal_create(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<SidebarTerminalCreateBody>,
) -> Response {
    let (epoch, storage_key, user_id) =
        match sidebar_session_snapshot(&state, &headers, Some(body.context_epoch)) {
            Ok(v) => v,
            Err(err) => return err,
        };
    let expected_teardown_gen = state.sidebar_terminal.teardown_generation();
    let cols = body.cols.clamp(10, 500) as u16;
    let rows = body.rows.clamp(4, 500) as u16;

    // Serialize create/attach/restart per `(storage_key, user_id, conversation_id, tab_id)` so
    // concurrent calls cannot TOCTOU double-spawn orphan PTYs.
    let tab_lock = state.sidebar_terminal.tab_lock(
        &storage_key,
        &user_id,
        &body.conversation_id,
        &body.tab_id,
    );
    let _tab_guard = tab_lock.lock().await;

    if !sidebar_terminal_context_matches(
        &state,
        epoch,
        &storage_key,
        &user_id,
        expected_teardown_gen,
    ) {
        return session_changed_conflict();
    }

    let (created, reattached) = if !body.force_new {
        if let Some(existing) = state.sidebar_terminal.attach_running_session_for_tab(
            &storage_key,
            &user_id,
            &body.conversation_id,
            &body.tab_id,
            cols,
            rows,
        ) {
            (existing, true)
        } else {
            let cwd =
                resolve_terminal_cwd(&state, &headers, &storage_key, body.agent_id.as_deref())
                    .await;
            if !sidebar_terminal_context_matches(
                &state,
                epoch,
                &storage_key,
                &user_id,
                expected_teardown_gen,
            ) {
                return session_changed_conflict();
            }
            match state.sidebar_terminal.create_session_checked(
                &storage_key,
                &user_id,
                &body.conversation_id,
                &body.tab_id,
                cwd,
                cols,
                rows,
                expected_teardown_gen,
                || {
                    sidebar_terminal_context_matches(
                        &state,
                        epoch,
                        &storage_key,
                        &user_id,
                        expected_teardown_gen,
                    )
                },
            ) {
                Ok(info) => (info, false),
                Err(crate::sidebar_terminal::CreateSessionError::SessionChanged) => {
                    return session_changed_conflict();
                }
                Err(crate::sidebar_terminal::CreateSessionError::SpawnFailed(msg)) => {
                    return json_error(StatusCode::INTERNAL_SERVER_ERROR, msg);
                }
            }
        }
    } else {
        let cwd =
            resolve_terminal_cwd(&state, &headers, &storage_key, body.agent_id.as_deref()).await;
        if !sidebar_terminal_context_matches(
            &state,
            epoch,
            &storage_key,
            &user_id,
            expected_teardown_gen,
        ) {
            return session_changed_conflict();
        }
        state.sidebar_terminal.close_sessions_for_tab(
            &storage_key,
            &user_id,
            &body.conversation_id,
            &body.tab_id,
        );
        match state.sidebar_terminal.create_session_checked(
            &storage_key,
            &user_id,
            &body.conversation_id,
            &body.tab_id,
            cwd,
            cols,
            rows,
            expected_teardown_gen,
            || {
                sidebar_terminal_context_matches(
                    &state,
                    epoch,
                    &storage_key,
                    &user_id,
                    expected_teardown_gen,
                )
            },
        ) {
            Ok(info) => (info, false),
            Err(crate::sidebar_terminal::CreateSessionError::SessionChanged) => {
                return session_changed_conflict();
            }
            Err(crate::sidebar_terminal::CreateSessionError::SpawnFailed(msg)) => {
                return json_error(StatusCode::INTERNAL_SERVER_ERROR, msg);
            }
        }
    };

    let ticket = random_hex_token(24);
    let now = Instant::now();
    {
        let mut tickets = state.sidebar_terminal_tickets.lock().unwrap();
        tickets.retain(|_, v| v.expires_at > now);
        tickets.insert(
            ticket.clone(),
            crate::sidebar_state::SidebarTerminalTicket {
                session_id: created.session_id.clone(),
                storage_key,
                user_id,
                epoch,
                expires_at: now + crate::sidebar_state::SIDEBAR_TICKET_TTL,
            },
        );
    }

    Json(json!({
        "session_id": created.session_id,
        "ticket": ticket,
        "cwd": created.cwd,
        "cwd_label": created.cwd_label,
        "shell_name": created.shell,
        "reattached": reattached,
    }))
    .into_response()
}

pub(super) async fn handle_sidebar_terminal_ws(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Query(query): Query<desktop_http::SidebarTerminalSocketQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let entry = {
        let mut tickets = state.sidebar_terminal_tickets.lock().unwrap();
        tickets.remove(&query.ticket)
    };
    let Some(entry) = entry else {
        return json_error(StatusCode::UNAUTHORIZED, "Invalid or expired terminal ticket");
    };
    if entry.expires_at <= Instant::now() || entry.session_id != query.session_id {
        return json_error(StatusCode::UNAUTHORIZED, "Invalid or expired terminal ticket");
    }
    let epoch_rx = {
        let cfg = state.host_config.read().unwrap();
        if cfg.context_epoch != entry.epoch || cfg.storage_key() != entry.storage_key {
            return json_error(StatusCode::CONFLICT, "桌面会话上下文已变更");
        }
        state.session_epoch_tx.subscribe()
    };
    let Some((snapshot, rx, subscriber_guard)) = state.sidebar_terminal.subscribe_session(
        &entry.session_id,
        &entry.storage_key,
        &entry.user_id,
    ) else {
        return json_error(StatusCode::NOT_FOUND, "Terminal session not found");
    };
    let mgr = state.sidebar_terminal.clone();
    ws.on_upgrade(move |socket| {
        run_sidebar_terminal_ws(
            socket,
            mgr,
            entry.session_id,
            entry.storage_key,
            entry.user_id,
            snapshot,
            rx,
            subscriber_guard,
            epoch_rx,
        )
    })
}

#[allow(clippy::too_many_arguments)]
async fn run_sidebar_terminal_ws(
    mut ws: WebSocket,
    mgr: Arc<crate::sidebar_terminal::SidebarTerminalManager>,
    session_id: String,
    storage_key: String,
    user_id: String,
    snapshot: crate::sidebar_terminal::TerminalSubscriptionSnapshot,
    mut rx: tokio::sync::broadcast::Receiver<crate::sidebar_terminal::TerminalStreamEvent>,
    subscriber_guard: crate::sidebar_terminal::TerminalSubscriberGuard,
    mut epoch_rx: watch::Receiver<u64>,
) {
    let mut last_sent_seq = snapshot.seq;
    if snapshot.is_reattach {
        let mut frame = json!({ "type": "resync", "data": snapshot.replay });
        if snapshot.truncated_bytes > 0 {
            frame["truncated_bytes"] = json!(snapshot.truncated_bytes);
        }
        if ws
            .send(AxumWsMessage::Text(frame.to_string()))
            .await
            .is_err()
        {
            return;
        }
    } else if !snapshot.replay.is_empty() {
        if ws
            .send(AxumWsMessage::Text(
                json!({ "type": "output", "data": snapshot.replay }).to_string(),
            ))
            .await
            .is_err()
        {
            return;
        }
    }
    if !snapshot.running {
        let _ = ws
            .send(AxumWsMessage::Text(
                json!({ "type": "exit", "exit_code": snapshot.exit_code }).to_string(),
            ))
            .await;
    }

    loop {
        tokio::select! {
            biased;
            _ = epoch_rx.changed() => {
                let _ = ws.send(AxumWsMessage::Text(json!({ "type": "revoked", "reason": "session_changed" }).to_string())).await;
                break;
            }
            ev = rx.recv() => {
                match ev {
                    Ok(crate::sidebar_terminal::TerminalStreamEvent::Output { seq, data }) => {
                        if seq <= last_sent_seq {
                            continue;
                        }
                        last_sent_seq = seq;
                        if ws.send(AxumWsMessage::Text(json!({ "type": "output", "data": data }).to_string())).await.is_err() {
                            break;
                        }
                    }
                    Ok(crate::sidebar_terminal::TerminalStreamEvent::Exit { seq, exit_code }) => {
                        if seq <= last_sent_seq {
                            continue;
                        }
                        last_sent_seq = seq;
                        if ws.send(AxumWsMessage::Text(json!({ "type": "exit", "exit_code": exit_code }).to_string())).await.is_err() {
                            break;
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(skipped)) => {
                        let Some((resync, new_rx)) = mgr.resync_session(&session_id, &storage_key, &user_id) else {
                            break;
                        };
                        rx = new_rx;
                        last_sent_seq = resync.seq;
                        if ws
                            .send(AxumWsMessage::Text(
                                json!({
                                    "type": "resync",
                                    "data": resync.replay,
                                    "skipped": skipped,
                                })
                                .to_string(),
                            ))
                            .await
                            .is_err()
                        {
                            break;
                        }
                        if !resync.running {
                            let _ = ws
                                .send(AxumWsMessage::Text(
                                    json!({ "type": "exit", "exit_code": resync.exit_code }).to_string(),
                                ))
                                .await;
                        }
                    }
                    Err(_) => break,
                }
            }
            incoming = ws.recv() => {
                match incoming {
                    Some(Ok(AxumWsMessage::Close(_))) | None => break,
                    Some(Ok(AxumWsMessage::Text(text))) => {
                        if let Ok(msg) = serde_json::from_str::<Value>(&text) {
                            match msg["type"].as_str() {
                                Some("input") => {
                                    if let Some(data) = msg["data"].as_str() {
                                        let _ = mgr.write_input(&session_id, &storage_key, &user_id, data.as_bytes());
                                    }
                                }
                                Some("resize") => {
                                    if let (Some(cols), Some(rows)) = (msg["cols"].as_u64(), msg["rows"].as_u64()) {
                                        let _ = mgr.resize(&session_id, &storage_key, &user_id, cols.min(500) as u16, rows.min(500) as u16);
                                    }
                                }
                                Some("pause") => {
                                    subscriber_guard.set_paused(true);
                                }
                                Some("resume") => {
                                    subscriber_guard.set_paused(false);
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

pub(super) async fn handle_sidebar_terminal_status(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Query(query): Query<desktop_http::SidebarTerminalStatusQuery>,
) -> Response {
    let Ok(epoch) = query.context_epoch.parse::<u64>() else {
        return json_error(StatusCode::BAD_REQUEST, "Invalid context_epoch");
    };
    let (_epoch, storage_key, user_id) = match sidebar_session_snapshot(&state, &headers, Some(epoch)) {
        Ok(v) => v,
        Err(err) => return err,
    };
    let status = state
        .sidebar_terminal
        .status(&query.session_id, &storage_key, &user_id)
        .unwrap_or(crate::sidebar_terminal::TerminalStatusSnapshot {
            running: false,
            exit_code: None,
            has_active_child: false,
            active_process_name: None,
        });
    Json(status).into_response()
}

pub(super) async fn handle_sidebar_terminal_close(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<SidebarTerminalCloseBody>,
) -> Response {
    let (_epoch, storage_key, user_id) = match sidebar_session_snapshot(&state, &headers, Some(body.context_epoch)) {
        Ok(v) => v,
        Err(err) => return err,
    };
    state
        .sidebar_terminal
        .close_session(&body.session_id, &storage_key, &user_id);
    Json(json!({ "ok": true })).into_response()
}
