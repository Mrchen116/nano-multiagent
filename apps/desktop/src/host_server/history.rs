use super::*;

enum HistoryRequest {
    State,
    Read(HistoryRead),
    Write(HistoryWrite),
}

type HistoryOwner = (String, String, u64);

async fn history_result(state: Arc<HostSharedState>, op: HistoryRequest, owner: Option<HistoryOwner>) -> Result<Value, StatusCode> {
    tokio::task::spawn_blocking(move || {
        // Keep this lock order through disk commit and identity replacement alike.
        let config = state.host_config.read().unwrap();
        let storage_key = config.storage_key();
        let sessions = state.sessions.read().unwrap();
        let Some(user) = sessions.by_origin.get(&storage_key) else {
            return Err(StatusCode::UNAUTHORIZED);
        };
        if let Some((expected_key,user_id,epoch)) = owner {
            if expected_key != storage_key || user_id != user.user_id || epoch != config.context_epoch {
                return Err(StatusCode::CONFLICT);
            }
        }
        let scope = HistoryScope::new(&storage_key, &user.user_id);
        let mut history = state.read_history.lock().unwrap();
        let generation = history.generation(config.context_epoch, &scope);
        let expected = match &op {
            HistoryRequest::Read(r) => Some(&r.generation),
            HistoryRequest::Write(w) => Some(&w.generation),
            HistoryRequest::State => None,
        };
        if expected.is_some_and(|token| token != &generation) {
            return Err(StatusCode::CONFLICT);
        }
        let response = match op {
            HistoryRequest::State => {
                let (usage, conversations) = match history.state(&scope) {
                    Ok((bytes, conversations)) => (Some(bytes), conversations),
                    Err(_) => (history.usage().ok(), Vec::new()),
                };
                Ok(json!({"generation":generation,"user_id":user.user_id,"im_origin":config.im_origin,
                    "bytes":usage.unwrap_or(0), "usage_known":usage.is_some(), "conversations":conversations}))
            },
            HistoryRequest::Read(r) => history.read(&scope,&r.conversation_id,r.root_id.as_deref()).map(|(messages,topics)| json!({
                "generation":generation, "messages":messages, "topics":topics,
            })),
            HistoryRequest::Write(w) => history.apply(&scope,w.action).map(|bytes| json!({
                "generation":history.generation(config.context_epoch,&scope), "bytes":bytes,
            })),
        };
        response.map_err(|_:std::io::Error| StatusCode::SERVICE_UNAVAILABLE)
    }).await.map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
}

async fn history_response(state: Arc<HostSharedState>, headers: HeaderMap, op: HistoryRequest) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) { return err; }
    let mut response = match history_result(state, op, None).await {
        Ok(value) => Json(value).into_response(),
        Err(status) => json_error(status, "Desktop history is unavailable in this context"),
    };
    response.headers_mut().insert("cache-control", HeaderValue::from_static("no-store"));
    response
}

#[derive(Deserialize)]
#[serde(tag="action", rename_all="snake_case")]
enum HistorySocketRequest {
    State { seq: u64 },
    Read { seq: u64, #[serde(flatten)] read: HistoryRead },
}

// WebViews limit concurrent HTTP/1 requests per origin. IM proxy requests on slow networks
// can otherwise queue an entirely local text read behind several remote round trips.
pub(super) async fn handle_history_socket(State(state): State<Arc<HostSharedState>>, headers: HeaderMap, upgrade: WebSocketUpgrade) -> Response {
    if let Err(err) = verify_capability_guard(&state,&headers) { return err; }
    let owner = {
        let cfg = state.host_config.read().unwrap();
        let storage_key = cfg.storage_key();
        let sessions = state.sessions.read().unwrap();
        let Some(session) = sessions.by_origin.get(&storage_key) else {
            return json_error(StatusCode::UNAUTHORIZED, "Desktop login required");
        };
        (storage_key, session.user_id.clone(), cfg.context_epoch)
    };
    upgrade.max_message_size(16 * 1024).on_upgrade(move |mut socket| async move {
        while let Some(Ok(frame)) = socket.recv().await {
            let text = match frame {
                AxumWsMessage::Text(text) => text,
                AxumWsMessage::Close(_) => break,
                _ => continue,
            };
            let (seq, op) = match serde_json::from_str::<HistorySocketRequest>(&text) {
                Ok(HistorySocketRequest::State {seq}) => (seq, HistoryRequest::State),
                Ok(HistorySocketRequest::Read {seq,read}) => (seq, HistoryRequest::Read(read)),
                Err(_) => break,
            };
            let (status,result) = match history_result(state.clone(),op,Some(owner.clone())).await {
                Ok(result) => (StatusCode::OK,result),
                Err(status) => (status,Value::Null),
            };
            let reply = json!({"seq":seq,"status":status.as_u16(),"result":result});
            if socket.send(AxumWsMessage::Text(reply.to_string().into())).await.is_err() { break; }
        }
    })
}

pub(super) async fn handle_history_state(State(state): State<Arc<HostSharedState>>, headers: HeaderMap) -> Response {
    history_response(state, headers, HistoryRequest::State).await
}
pub(super) async fn handle_history_read(State(state): State<Arc<HostSharedState>>, headers: HeaderMap, Json(body): Json<HistoryRead>) -> Response {
    history_response(state, headers, HistoryRequest::Read(body)).await
}
pub(super) async fn handle_history_write(State(state): State<Arc<HostSharedState>>, headers: HeaderMap, Json(body): Json<HistoryWrite>) -> Response {
    history_response(state, headers, HistoryRequest::Write(body)).await
}
