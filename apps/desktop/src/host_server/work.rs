use super::identity::authenticate_caller;
use super::*;

#[derive(Clone)]
pub(crate) struct LocalWorkTicket {
    storage_key: String,
    epoch: u64,
    agent_id: String,
    owner_id: String,
    bridge_endpoint: String,
    expires_at: Instant,
}

#[derive(Deserialize)]
pub(super) struct WorkPrepareBody {
    agent_id: String,
}

async fn check_local_work_bridge(
    endpoint: &str,
    agent_id: &str,
    owner_id: &str,
) -> Option<Value> {
    let timeout_dur = Duration::from_millis(600);
    let Ok(Ok((reader, mut writer))) =
        tokio::time::timeout(timeout_dur, connect_local_bridge_ipc(endpoint)).await
    else {
        return None;
    };
    write_local_bridge(
        &mut writer,
        LocalBridgeMethod::WorkCheck,
        json!({ "id": "work-check", "agentId": agent_id, "ownerId": owner_id }),
    )
    .await
    .ok()?;
    let mut lines = BufReader::new(reader).lines();
    let line = tokio::time::timeout(timeout_dur, lines.next_line())
        .await
        .ok()?
        .ok()??;
    let parsed: Value = serde_json::from_str(&line).ok()?;
    if parsed["id"] == "work-check" && LocalBridgeReply::WorkCheck.valid(&parsed) {
        Some(parsed["result"].clone())
    } else {
        None
    }
}

pub(super) async fn handle_local_work_prepare(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<WorkPrepareBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    if body.agent_id.trim().is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "Missing agent_id");
    }
    let (storage_key, im_origin, epoch) = {
        let cfg = state.host_config.read().unwrap();
        (cfg.storage_key(), cfg.runtime_im_origin(), cfg.context_epoch)
    };
    let (_access_token, caller) = match authenticate_caller(&state, &headers).await {
        Ok(v) => v,
        Err(err) => return err,
    };
    if lan::check(&state, &storage_key, &im_origin).await.is_err()
        || state.host_config.read().unwrap().context_epoch != epoch
    {
        return json_error(StatusCode::SERVICE_UNAVAILABLE, "当前团队连接不可用");
    }

    let Ok(config_path) = state.paths.connection_config_path(&storage_key) else {
        return Json(json!({ "mode": "remote" })).into_response();
    };
    if !config_path.is_file() {
        return Json(json!({ "mode": "remote" })).into_response();
    }
    let endpoint = local_node_bridge_endpoint(&config_path);
    let Some(check) = check_local_work_bridge(&endpoint, &body.agent_id, &caller.owner_id).await else {
        return Json(json!({ "mode": "remote" })).into_response();
    };
    let available = check["available"].as_bool().unwrap_or(false);
    let node_id = check["node_id"].as_str().unwrap_or("").to_string();
    if !available || node_id.is_empty() {
        return Json(json!({ "mode": "remote" })).into_response();
    }

    let ticket = random_hex_token(24);
    {
        let cfg = state.host_config.read().unwrap();
        if cfg.context_epoch != epoch {
            return json_error(StatusCode::CONFLICT, "团队连接已变更");
        }
        let mut tickets = state.work_tickets.lock().unwrap();
        tickets.retain(|_, v| v.expires_at > Instant::now());
        tickets.insert(
            ticket.clone(),
            LocalWorkTicket {
                storage_key,
                epoch,
                agent_id: body.agent_id,
                owner_id: caller.owner_id,
                bridge_endpoint: endpoint,
                expires_at: Instant::now() + Duration::from_secs(20),
            },
        );
    }
    Json(json!({ "mode": "local", "ticket": ticket, "node_id": node_id })).into_response()
}

pub(super) async fn handle_local_work_ws(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Query(query): Query<desktop_http::WorkSocketQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let ticket_entry = {
        let mut guard = state.work_tickets.lock().unwrap();
        guard.remove(&query.ticket)
    };
    let Some(entry) = ticket_entry else {
        return json_error(StatusCode::UNAUTHORIZED, "Invalid or expired local work ticket");
    };
    if entry.expires_at <= Instant::now() || entry.agent_id != query.agent_id {
        return json_error(StatusCode::UNAUTHORIZED, "Local work ticket mismatch");
    }

    let epoch_rx = {
        let cfg = state.host_config.read().unwrap();
        if cfg.context_epoch != entry.epoch || cfg.storage_key() != entry.storage_key {
            return json_error(StatusCode::CONFLICT, "团队连接已变更");
        }
        state.session_epoch_tx.subscribe()
    };
    ws.on_upgrade(move |socket| run_local_work_ws_bridge(socket, entry, epoch_rx))
}

async fn run_local_work_ws_bridge(
    mut ws_socket: WebSocket,
    ticket: LocalWorkTicket,
    mut epoch_rx: watch::Receiver<u64>,
) {
    tokio::select! {
        biased;
        _ = epoch_rx.changed() => {},
        _ = forward_local_work(&mut ws_socket, ticket) => {}
    }
}

async fn forward_local_work(ws_socket: &mut WebSocket, ticket: LocalWorkTicket) {
    let Ok((ipc_read, mut ipc_write)) = connect_local_bridge_ipc(&ticket.bridge_endpoint).await else {
        let _ = ws_socket
            .send(AxumWsMessage::Text(
                json!({ "type": "work_error", "observerId": "", "code": "bridge_unavailable", "message": "无法连接本机节点 IPC 通道" }).to_string(),
            ))
            .await;
        let _ = ws_socket.close().await;
        return;
    };

    let observer_id = format!("desktop-work-{}", random_hex_token(10));
    let prepare = json!({
        "id": "work-prep",
        "observerId": observer_id,
        "agentId": ticket.agent_id,
        "ownerId": ticket.owner_id,
    });
    if write_local_bridge(&mut ipc_write, LocalBridgeMethod::WorkPrepare, prepare).await.is_err() {
        let _ = ws_socket.close().await;
        return;
    }

    let mut ipc_lines = BufReader::new(ipc_read).lines();

    loop {
        tokio::select! {
            ipc_line = ipc_lines.next_line() => {
                match ipc_line {
                    Ok(Some(line)) => {
                        if line.trim().is_empty() {
                            continue;
                        }
                        let Ok(parsed) = serde_json::from_str::<Value>(&line) else { break; };
                        if !generated_desktop_local::valid_local_bridge_reply(&parsed) { break; }
                        if parsed["ok"].as_bool() == Some(false) && parsed["id"].as_str() == Some("work-prep") {
                            let code = parsed["code"].as_str().unwrap_or("work_unavailable");
                            let msg = parsed["message"].as_str().unwrap_or("该助手工作记录不可访问");
                            let _ = ws_socket
                                .send(AxumWsMessage::Text(
                                    json!({ "type": "work_error", "observerId": observer_id, "code": code, "message": msg }).to_string(),
                                ))
                                .await;
                            break;
                        }
                        if ws_socket.send(AxumWsMessage::Text(line)).await.is_err() {
                            break;
                        }
                    }
                    _ => break,
                }
            }
            ws_msg = ws_socket.recv() => {
                match ws_msg {
                    Some(Ok(AxumWsMessage::Text(text))) => {
                        let Ok(req_val) = serde_json::from_str::<Value>(&text) else {
                            continue;
                        };
                        let Some(req_id) = req_val["requestId"].as_str().filter(|s| !s.is_empty()) else {
                            continue;
                        };
                        let Some(action) = req_val["action"].as_str().filter(|a| matches!(*a, "turns" | "item")) else {
                            let _ = ws_socket
                                .send(AxumWsMessage::Text(
                                    json!({ "type": "work_error", "observerId": observer_id, "requestId": req_id, "code": "read_only", "message": "只允许读取工作记录" }).to_string(),
                                ))
                                .await;
                            continue;
                        };
                        let mut rpc = json!({
                            "observerId": observer_id,
                            "requestId": req_id,
                            "action": action,
                        });
                        if let Some(v) = req_val["sessionId"].as_str() { rpc["sessionId"] = json!(v); }
                        if let Some(v) = req_val["turnId"].as_str() { rpc["turnId"] = json!(v); }
                        if let Some(v) = req_val["itemId"].as_str() { rpc["itemId"] = json!(v); }
                        if let Some(v) = req_val["beforeSeq"].as_u64() { rpc["beforeSeq"] = json!(v); }
                        if let Some(v) = req_val["beforeTurn"].as_str() { rpc["beforeTurn"] = json!(v); }
                        if let Some(v) = req_val["limit"].as_i64() { rpc["limit"] = json!(v); }
                        if write_local_bridge(&mut ipc_write, LocalBridgeMethod::WorkRequest, rpc).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(AxumWsMessage::Close(_))) | None => break,
                    _ => {}
                }
            }
        }
    }

    let _ = write_local_bridge(&mut ipc_write, LocalBridgeMethod::WorkClose, json!({ "observerId": observer_id })).await;
}
