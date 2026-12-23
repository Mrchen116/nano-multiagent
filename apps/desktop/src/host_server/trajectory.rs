use super::identity::authenticate_caller;
use super::*;

#[derive(Clone)]
pub(super) struct LocalTrajectoryTicket {
    pub(super) storage_key: String,
    pub(super) epoch: u64,
    pub(super) agent_id: String,
    pub(super) session_id: String,
    pub(super) owner_id: String,
    pub(super) node_epoch: i64,
    pub(super) access_token: String,
    pub(super) im_origin: String,
    pub(super) bridge_endpoint: String,
    pub(super) expires_at: Instant,
}

#[derive(Deserialize)]
pub(super) struct TrajectoryPrepareBody {
    pub(super) agent_id: String,
    pub(super) session_id: String,
}

pub(super) async fn handle_local_trajectory_prepare(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<TrajectoryPrepareBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let (storage_key, im_origin, epoch) = {
        let cfg = state.host_config.read().unwrap();
        (cfg.storage_key(), cfg.runtime_im_origin(),cfg.context_epoch)
    };
    let (access_token, caller) = match authenticate_caller(&state, &headers).await {
        Ok(v) => v,
        Err(err) => return err,
    };
    if lan::check(&state,&storage_key,&im_origin).await.is_err()
        || state.host_config.read().unwrap().context_epoch != epoch {
        return json_error(StatusCode::SERVICE_UNAVAILABLE,"当前团队连接不可用");
    }

    // Step 1: Verify IM Agent-level trajectory authorization first (rejects deleted executions 410 and unauthorized 403)
    let upstream = match desktop_http::TRAJECTORY_AUTHORIZE.with_id(&state.im_api_client(&storage_key), &im_origin, &body.agent_id, &json!({ "session_id": body.session_id }))
        .bearer_auth(&access_token)
        .send()
        .await
    {
        Ok(r) => r,
        Err(_) => return Json(json!({ "mode": "remote" })).into_response(),
    };

    if upstream.status() == reqwest::StatusCode::GONE {
        let bytes = upstream.bytes().await.unwrap_or_default();
        return Response::builder()
            .status(StatusCode::GONE)
            .header("content-type", "application/json")
            .body(Body::from(bytes))
            .unwrap();
    }
    if upstream.status() == reqwest::StatusCode::FORBIDDEN
        || upstream.status() == reqwest::StatusCode::NOT_FOUND
        || upstream.status() == reqwest::StatusCode::CONFLICT
    {
        let status = StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::FORBIDDEN);
        let bytes = upstream.bytes().await.unwrap_or_default();
        return Response::builder()
            .status(status)
            .header("content-type", "application/json")
            .body(Body::from(bytes))
            .unwrap();
    }
    if !upstream.status().is_success() {
        return Json(json!({ "mode": "remote" })).into_response();
    }
    let auth_body: Value = match upstream.json().await {
        Ok(v) if desktop_http::valid_trajectory_authorize(&v) => v,
        _ => return Json(json!({ "mode": "remote" })).into_response(),
    };
    let target_node_id = auth_body["node_id"].as_str().unwrap_or("").to_string();
    let target_owner_id = auth_body["owner_id"].as_str().unwrap_or("").to_string();
    let target_epoch = auth_body["node_epoch"].as_i64().unwrap_or(0);

    // Step 2 (R2-R1): Short-circuit to remote if local node does not belong to this caller or isn't target_node_id
    if target_owner_id != caller.owner_id {
        return Json(json!({ "mode": "remote" })).into_response();
    }
    let Ok(config_path) = state.paths.connection_config_path(&storage_key) else {
        return Json(json!({ "mode": "remote" })).into_response();
    };
    if !config_path.is_file() {
        return Json(json!({ "mode": "remote" })).into_response();
    }
    let endpoint = local_node_bridge_endpoint(&config_path);
    let Some(ping) = ping_local_bridge(&endpoint).await else {
        return Json(json!({ "mode": "remote" })).into_response();
    };
    let local_node_id = ping["node_id"].as_str().unwrap_or("");
    let local_owner_id = ping["owner_id"].as_str().unwrap_or("");
    let local_ready = ping["ready"].as_bool().unwrap_or(false);
    if !local_ready || local_node_id != target_node_id || local_owner_id != caller.owner_id {
        return Json(json!({ "mode": "remote" })).into_response();
    }

    let ticket = random_hex_token(24);
    {
        let cfg = state.host_config.read().unwrap();
        if cfg.context_epoch != epoch { return json_error(StatusCode::CONFLICT, "团队连接已变更"); }
        let mut tickets = state.trajectory_tickets.lock().unwrap();
        tickets.retain(|_, v| v.expires_at > Instant::now());
        tickets.insert(
            ticket.clone(),
            LocalTrajectoryTicket {
                storage_key,
                epoch,
                agent_id: body.agent_id,
                session_id: body.session_id,
                owner_id: caller.owner_id,
                node_epoch: target_epoch,
                access_token,
                im_origin,
                bridge_endpoint: endpoint,
                expires_at: Instant::now() + Duration::from_secs(20),
            },
        );
    }
    Json(json!({ "mode": "local", "ticket": ticket })).into_response()
}

pub(super) async fn handle_local_trajectory_ws(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Query(query): Query<desktop_http::TrajectorySocketQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let ticket_entry = {
        let mut guard = state.trajectory_tickets.lock().unwrap();
        guard.remove(&query.ticket)
    };
    let Some(entry) = ticket_entry else {
        return json_error(StatusCode::UNAUTHORIZED, "Invalid or expired trajectory ticket");
    };
    if entry.expires_at <= Instant::now()
        || entry.agent_id != query.agent_id
        || entry.session_id != query.session_id
    {
        return json_error(StatusCode::UNAUTHORIZED, "Trajectory ticket mismatch");
    }

    let epoch_rx = {
        let cfg = state.host_config.read().unwrap();
        if cfg.context_epoch != entry.epoch { return json_error(StatusCode::CONFLICT,"团队连接已变更"); }
        state.session_epoch_tx.subscribe()
    };
    ws.on_upgrade(move |socket| run_local_trajectory_ws_bridge(state, socket, entry, epoch_rx))
}

async fn run_local_trajectory_ws_bridge(
    state: Arc<HostSharedState>,
    mut ws_socket: WebSocket,
    ticket: LocalTrajectoryTicket,
    mut epoch_rx: watch::Receiver<u64>,
) {
    // Dropping the IPC stream also releases observers in the node's socket-close handler.
    tokio::select! {
        biased;
        // Drop the old socket without flushing an already buffered frame.
        _ = epoch_rx.changed() => {},
        _ = forward_local_trajectory(&state, &mut ws_socket, ticket) => {}
    }
}

async fn forward_local_trajectory(
    state: &HostSharedState,
    ws_socket: &mut WebSocket,
    ticket: LocalTrajectoryTicket,
) {
    let Ok((ipc_read, mut ipc_write)) = connect_local_bridge_ipc(&ticket.bridge_endpoint).await else {
        let _ = ws_socket
            .send(AxumWsMessage::Text(
                json!({ "type": "failed", "message": "无法连接本机节点 IPC 通道" }).to_string(),
            ))
            .await;
        let _ = ws_socket.close().await;
        return;
    };

    let observer_id = format!("desktop-obs-{}", random_hex_token(10));
    let prepare = json!({
        "id": "prep", "observerId": observer_id, "agentId": ticket.agent_id, "sessionId": ticket.session_id,
        "ownerId": ticket.owner_id, "nodeEpoch": ticket.node_epoch,
    });
    if write_local_bridge(&mut ipc_write, LocalBridgeMethod::Prepare, prepare).await.is_err() {
        let _ = ws_socket.close().await;
        return;
    }

    let mut ipc_lines = BufReader::new(ipc_read).lines();
    let mut pending_attachments: HashMap<String, Value> = HashMap::new();
    let mut attachment_seq: u64 = 0;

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
                        {
                            if parsed["ok"].as_bool() == Some(false) && parsed["id"].as_str() == Some("prep") {
                                let msg = parsed["message"].as_str().unwrap_or("该执行不可访问");
                                let _ = ws_socket.send(AxumWsMessage::Text(json!({ "type": "failed", "message": msg }).to_string())).await;
                                break;
                            }
                            if let Some(rpc_id) = parsed["id"].as_str() {
                                if let Some(orig_req) = pending_attachments.remove(rpc_id) {
                                    let req_id = orig_req["requestId"].as_str().unwrap_or("").to_string();
                                    let sources = parsed["sources"].clone();
                                    let non_empty_sources = sources
                                        .as_array()
                                        .map(|arr| !arr.is_empty())
                                        .unwrap_or(false);
                                    let allowed = if LocalBridgeReply::Sources.valid(&parsed) && non_empty_sources {
                                        authorize_chat_attachment(state, &ticket, &sources).await
                                    } else {
                                        false
                                    };
                                    if allowed {
                                        let rpc = json!({
                                            "observerId": observer_id,
                                            "hostAttachmentAuthorized": true,
                                            "request": orig_req,
                                        });
                                        if write_local_bridge(&mut ipc_write, LocalBridgeMethod::Request, rpc).await.is_err() {
                                            break;
                                        }
                                    } else {
                                        let err_frame = json!({
                                            "type": "error",
                                            "requestId": req_id,
                                            "code": "attachment_forbidden",
                                            "message": "无法验证附件访问权限",
                                        });
                                        if ws_socket.send(AxumWsMessage::Text(err_frame.to_string())).await.is_err() {
                                            break;
                                        }
                                    }
                                    continue;
                                }
                            }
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
                        let Ok(mut req_val) = serde_json::from_str::<Value>(&text) else {
                            continue;
                        };
                        if let Some(obj) = req_val.as_object_mut() {
                            obj.remove("attachmentAuthorized");
                        }
                        // Resolve authoritative attachment provenance from DSH (`trajectory/attachment-source`)
                        // and verify against IM server fail-closed; never trust client-supplied `params.sources`.
                        if req_val["method"].as_str() == Some("session/attachment") {
                            attachment_seq += 1;
                            let src_rpc_id = format!("att-src-{}", attachment_seq);
                            let src_rpc = json!({
                                "id": src_rpc_id,
                                "observerId": observer_id,
                                "params": req_val["params"],
                            });
                            pending_attachments.insert(src_rpc_id, req_val);
                            if write_local_bridge(&mut ipc_write, LocalBridgeMethod::AttachmentSources, src_rpc).await.is_err() {
                                break;
                            }
                            continue;
                        }
                        let rpc = json!({
                            "observerId": observer_id,
                            "request": req_val,
                        });
                        if write_local_bridge(&mut ipc_write, LocalBridgeMethod::Request, rpc).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(AxumWsMessage::Close(_))) | None => break,
                    _ => {}
                }
            }
        }
    }

    let _ = write_local_bridge(&mut ipc_write, LocalBridgeMethod::Close, json!({"observerId":observer_id})).await;
}

pub(super) async fn authorize_chat_attachment(
    state: &HostSharedState,
    ticket: &LocalTrajectoryTicket,
    sources: &Value,
) -> bool {
    if lan::check(state,&ticket.storage_key,&ticket.im_origin).await.is_err()
        || state.host_config.read().unwrap().context_epoch != ticket.epoch {return false;}
    let Ok(res) = desktop_http::ATTACHMENT_AUTHORIZE.with_id(&state.im_api_client(&ticket.storage_key), &ticket.im_origin, &ticket.agent_id, &json!({ "sources": sources }))
        .bearer_auth(&ticket.access_token)
        .send()
        .await
    else {
        return false;
    };
    if !res.status().is_success() {
        return false;
    }
    let allowed = res.json::<Value>()
        .await
        .ok()
        .filter(desktop_http::valid_trajectory_attachment)
        .and_then(|v| v["allowed"].as_bool())
        .unwrap_or(false);
    allowed && state.host_config.read().unwrap().context_epoch == ticket.epoch
}
