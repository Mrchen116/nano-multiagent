use super::startup::solo_startup_unavailable_detail;
use super::*;

type RefreshError = (StatusCode, String);
type RefreshResult = Result<(Value, String), RefreshError>;

pub(super) struct RefreshFlight {
    storage_key: String,
    runtime_origin: String,
    epoch: u64,
    refresh_token: String,
    result: watch::Receiver<Option<RefreshResult>>,
}

impl RefreshFlight {
    fn matches_session(&self, state: &HostSharedState, token: &str) -> bool {
        let config = state.host_config.read().unwrap();
        config.storage_key() == self.storage_key
            && config.context_epoch == self.epoch
            && state
                .sessions
                .read()
                .unwrap()
                .by_origin
                .get(&self.storage_key)
                .is_some_and(|entry| entry.refresh_token == token)
    }
}

fn session_changed() -> RefreshError {
    (StatusCode::CONFLICT, "Desktop session changed".into())
}

pub(crate) fn persist_auth_session_from_im(
    state: &HostSharedState,
    storage_key: &str,
    upstream_json: &Value,
    refreshing_token: Option<&str>,
) -> Result<Value, String> {
    let session: desktop_http::ProgramSession = serde_json::from_value(upstream_json.clone())
        .map_err(|_| "Invalid program session from IM server".to_string())?;
    let access_token = session.access_token;
    let refresh_token = session.refresh_token;
    let user_id = session.user.id;
    let owner_id = session.user.owner_id;
    let username = session.user.username;
    let user = &upstream_json["user"];
    // Strip any token keys defensively so cached_user only persists non-sensitive profile data.
    let mut cached_user_value = user.clone();
    if let Some(obj) = cached_user_value.as_object_mut() {
        obj.remove("access_token");
        obj.remove("refresh_token");
    }

    let entry = StoredSessionEntry {
        user_id: user_id.clone(),
        owner_id,
        username,
        refresh_token,
        updated_at: now_secs(),
        cached_user: cached_user_value.is_object().then_some(cached_user_value),
    };

    let mut config = state.host_config.write().unwrap();
    let mut sessions = state.sessions.write().unwrap();
    if let Some(token) = refreshing_token {
        let previous = sessions.by_origin.get(storage_key);
        if previous.is_none_or(|s| s.refresh_token != token) {
            return Err("Desktop session changed during refresh".into());
        }
    }
    let mut lan_hosts_changed = false;
    let bound;
    let storage_key = if refreshing_token.is_none() && storage_key != SOLO_STORAGE_KEY {
        if let Some(id) = session.lan_im_id.as_deref() {
            if config.storage_key() != storage_key {
                return Err("当前团队已切换".into());
            }
            if !crate::config::is_lan_uuid(id) || !lan::private_origin(&config.im_origin) {
                return Err("无效的局域网团队标识".into());
            }
            if config.lan_id_for_key(storage_key) == Some(id) {
                storage_key
            } else {
                bound = format!("lan://{id}");
                let mut next = config.clone();
                lan::bind(&mut next, &bound, entry.updated_at)?;
                write_private_json(&state.paths.host_config_path(), &next)?;
                *config = next;
                lan_hosts_changed = true;
                &bound
            }
        } else {
            storage_key
        }
    } else if refreshing_token.is_some() && storage_key != SOLO_STORAGE_KEY {
        if let Some(id) = session.lan_im_id.as_deref() {
            let ws_origin = if config.storage_key() == storage_key {
                config.im_origin.clone()
            } else {
                config.origin_for_key(storage_key)
            };
            if crate::config::is_lan_uuid(id) && lan::private_origin(&ws_origin) {
                if let Some(existing) = config.lan_id_for_key(storage_key) {
                    if existing != id {
                        return Err("团队编号不符".into());
                    }
                } else if !config.has_lan_id(id, Some(storage_key)) {
                    let mut next = config.clone();
                    next.upsert_workspace(
                        storage_key,
                        WorkspaceMode::Remote,
                        &ws_origin,
                        None,
                        entry.updated_at,
                    );
                    if let Some(ws) = next
                        .saved_workspaces
                        .iter_mut()
                        .find(|w| w.storage_key == storage_key)
                    {
                        ws.lan_im_id = Some(id.to_string());
                    }
                    write_private_json(&state.paths.host_config_path(), &next)?;
                    *config = next;
                    lan_hosts_changed = true;
                }
            }
        }
        storage_key
    } else {
        storage_key
    };
    let previous = sessions.by_origin.get(storage_key);
    let mut retired_sidebar_uuids = Vec::new();
    let principal_changed = previous.is_none_or(|s| s.user_id != user_id);
    if principal_changed {
        let mut history = state.read_history.lock().unwrap();
        if let Some(old) = previous {
            let _ = history.forget_identity(&HistoryScope::new(storage_key, &old.user_id));
            retired_sidebar_uuids.extend(
                state
                    .sidebar_store
                    .lock()
                    .unwrap()
                    .retire_identity(storage_key, &old.user_id),
            );
        }
        // A fresh login cannot inherit a previously interrupted logout for this principal.
        let _ = history.forget_identity(&HistoryScope::new(storage_key, &user_id));
    }
    let active_key = config.storage_key();
    let replaces_active = principal_changed && previous.is_some() && active_key == storage_key;
    let mut updated = sessions.clone();
    updated.by_origin.insert(storage_key.to_string(), entry.clone());
    write_private_json(&state.paths.sessions_path(), &updated)?;
    *sessions = updated;
    if user["membership_status"] != "active" { state.usage.invalidate(storage_key); }
    if replaces_active {
        state.pending_oauth_flows.lock().unwrap().clear();
        state.work_tickets.lock().unwrap().clear();
        state.sidebar_events_tickets.lock().unwrap().clear();
        state.sidebar_terminal_tickets.lock().unwrap().clear();
        state
            .sidebar_browser
            .teardown_and_wipe_partitions(retired_sidebar_uuids);
        state.sidebar_terminal.teardown_all_async();
        state.close_and_clear_image_viewer();
        config.context_epoch += 1;
        let _ = state.session_epoch_tx.send(config.context_epoch);
    } else if !retired_sidebar_uuids.is_empty() {
        state
            .sidebar_browser
            .teardown_origin_and_wipe_partitions(storage_key, retired_sidebar_uuids);
        state.sidebar_terminal.teardown_storage_key(storage_key);
    }
    if refreshing_token.is_none() && storage_key != SOLO_STORAGE_KEY {
        if let Ok(norm) = normalize_im_origin(storage_key) {
            let ws_origin = if config.storage_key() == norm {
                config.im_origin.clone()
            } else {
                config.origin_for_key(&norm)
            };
            config.upsert_workspace(&norm, WorkspaceMode::Remote, &ws_origin, None, entry.updated_at);
            let _ = write_private_json(&state.paths.host_config_path(), &*config);
        }
    } else if replaces_active {
        let _ = write_private_json(&state.paths.host_config_path(), &*config);
    }
    if lan_hosts_changed {
        state.network_proxy.sync_verified_lan_direct_hosts(&config);
    }
    if active_key == storage_key && (refreshing_token.is_none() || principal_changed) {
        state.set_notification_session(Some(ActiveDaemonSession {
            storage_key: storage_key.to_string(),
            im_origin: config.runtime_im_origin(),
            session: entry,
        }));
    }

    let mut out = json!({
        "access_token": access_token,
        "user": user,
    });
    if let Some(id) = crate::config::lan_id(storage_key) { out["lan_im_id"] = json!(id); }
    if let Some(kind) = upstream_json
        .get("kind")
        .and_then(Value::as_str)
        .filter(|k| matches!(*k, "client" | "node"))
    {
        out["kind"] = json!(kind);
    }
    if let Some(is_new_user) = upstream_json.get("is_new_user").and_then(Value::as_bool) {
        out["is_new_user"] = json!(is_new_user);
    }
    if let Some(return_to) = upstream_json.get("return_to") {
        if return_to.is_string() || return_to.is_null() {
            out["return_to"] = return_to.clone();
        }
    }
    Ok(out)
}

fn sanitize_upstream_error_summary(raw: &str, secret_token: &str) -> String {
    let extracted = serde_json::from_str::<Value>(raw)
        .ok()
        .and_then(|v| v.get("detail").and_then(Value::as_str).map(str::to_owned))
        .unwrap_or_else(|| raw.to_owned());
    let without_secret = if secret_token.is_empty() {
        extracted
    } else {
        extracted.replace(secret_token, "[redacted]")
    };
    let mut cleaned = String::new();
    let mut prev_bearer = false;
    for part in without_secret.split(|c: char| c.is_whitespace() || c.is_control()) {
        if part.is_empty() {
            continue;
        }
        if !cleaned.is_empty() {
            cleaned.push(' ');
        }
        if prev_bearer {
            cleaned.push_str("[redacted]");
            prev_bearer = false;
            continue;
        }
        if part.eq_ignore_ascii_case("bearer") {
            cleaned.push_str("Bearer");
            prev_bearer = true;
            continue;
        }
        let trimmed = part.trim_matches(|c: char| matches!(c, '"' | '\'' | ',' | ';' | ')' | '(' | '[' | ']'));
        if trimmed.starts_with("eyJ") && trimmed.len() >= 16 {
            cleaned.push_str("[redacted-jwt]");
        } else {
            cleaned.push_str(part);
        }
    }
    let truncated: String = cleaned.chars().take(160).collect();
    if truncated.is_empty() {
        "empty body".to_string()
    } else {
        truncated
    }
}

pub(super) fn clear_auth_session_for_origin(state: &HostSharedState, storage_key: &str, expected_token: Option<&str>) -> bool {
    clear_auth_session_for_origin_with_outcome(state, storage_key, expected_token).1
}

/// Remove a stored session for `storage_key`, returning `(removed_stored, cleared_active)`.
fn clear_auth_session_for_origin_with_outcome(
    state: &HostSharedState,
    storage_key: &str,
    expected_token: Option<&str>,
) -> (bool, bool) {
    let mut config = state.host_config.write().unwrap();
    let mut sessions = state.sessions.write().unwrap();
    if expected_token.is_some_and(|t| sessions.by_origin.get(storage_key).is_none_or(|s| s.refresh_token != t)) {
        return (false, false);
    }
    let retired_sidebar_uuids = if let Some(old) = sessions.by_origin.get(storage_key) {
        // Revocation proceeds even if the disk is full. The deletion is retried on
        // recovery and again before a fresh login can expose this principal.
        let _ = state.read_history.lock().unwrap().forget_identity(&HistoryScope::new(storage_key, &old.user_id));
        state
            .sidebar_store
            .lock()
            .unwrap()
            .retire_identity(storage_key, &old.user_id)
    } else {
        Vec::new()
    };
    let removed_stored = sessions.by_origin.remove(storage_key).is_some();
    state.usage.invalidate(storage_key);
    let _ = write_private_json(&state.paths.sessions_path(), &*sessions);
    // A late rejection still removes the old service's credentials, but must
    // leave the newly selected service's WebView and pending refresh intact.
    if config.storage_key() != storage_key {
        if !retired_sidebar_uuids.is_empty() {
            state
                .sidebar_browser
                .teardown_origin_and_wipe_partitions(storage_key, retired_sidebar_uuids);
            state.sidebar_terminal.teardown_storage_key(storage_key);
        }
        return (removed_stored, false);
    }
    state.auth_cache.lock().unwrap().clear();
    state.pending_oauth_flows.lock().unwrap().clear();
    state.trajectory_tickets.lock().unwrap().clear();
    state.work_tickets.lock().unwrap().clear();
    state.workspace_html_tickets.lock().unwrap().clear();
    state.sidebar_events_tickets.lock().unwrap().clear();
    state.sidebar_terminal_tickets.lock().unwrap().clear();
    state
        .sidebar_browser
        .teardown_and_wipe_partitions(retired_sidebar_uuids);
    state.sidebar_terminal.teardown_all_async();
    state.close_and_clear_image_viewer();
    config.context_epoch += 1;
    let _ = state.session_epoch_tx.send(config.context_epoch);
    state.set_notification_session(None);
    (removed_stored, true)
}

/// Share one upstream exchange among concurrent consumers of the same rotating credential.
pub async fn refresh_stored_session_serialized(
    state: &Arc<HostSharedState>,
    storage_key: &str,
) -> Result<Value, (StatusCode, String)> {
    let maybe_missing_solo = {
        let config = state.host_config.read().unwrap();
        if config.storage_key() != storage_key {
            return Err(session_changed());
        }
        if let Some(detail) = solo_startup_unavailable_detail(state, storage_key) {
            return Err((StatusCode::SERVICE_UNAVAILABLE, detail));
        }
        let sessions = state.sessions.read().unwrap();
        config.is_solo() && !sessions.by_origin.contains_key(storage_key)
    };
    if maybe_missing_solo {
        let _guard = state.refresh_lock.lock().await;
        if state.finishing_session.load(std::sync::atomic::Ordering::SeqCst) {
            return Err((StatusCode::SERVICE_UNAVAILABLE, "Desktop is closing".into()));
        }
        if !state.host_config.read().unwrap().is_solo() {
            return Err(session_changed());
        }
        let (view, _) = rebootstrap_active_solo_session(state).await?;
        return Ok(view);
    }

    let flight = {
        let config = state.host_config.read().unwrap();
        if config.storage_key() != storage_key { return Err(session_changed()); }
        let runtime_origin = config.runtime_im_origin();
        let sessions = state.sessions.read().unwrap();
        let entry = sessions.by_origin.get(storage_key)
            .ok_or_else(|| (StatusCode::UNAUTHORIZED, "Not signed in".to_string()))?;
        let mut active = state.refresh_flight.lock().unwrap();
        if let Some(flight) = active.upgrade().filter(|f| {
            f.storage_key == storage_key
                && f.epoch == config.context_epoch
                && f.refresh_token == entry.refresh_token
                && f.result.borrow().is_none()
        }) {
            flight
        } else {
            let (sender, result) = watch::channel(None);
            let flight = Arc::new(RefreshFlight {
                storage_key: storage_key.to_owned(),
                runtime_origin,
                epoch: config.context_epoch,
                refresh_token: entry.refresh_token.clone(),
                result,
            });
            *active = Arc::downgrade(&flight);
            let host = Arc::clone(state);
            let exchange = Arc::clone(&flight);
            // A closed window must not abandon a refresh already accepted by IM.
            tokio::spawn(async move {
                let _guard = host.refresh_lock.lock().await;
                let result = if host.finishing_session.load(std::sync::atomic::Ordering::SeqCst) {
                    Err((StatusCode::SERVICE_UNAVAILABLE, "Desktop is closing".into()))
                } else if !exchange.matches_session(&host, &exchange.refresh_token) {
                    Err(session_changed())
                } else {
                    exchange_refresh_token(
                        &host,
                        &exchange.storage_key,
                        &exchange.runtime_origin,
                        &exchange.refresh_token,
                    )
                    .await
                };
                // Clear the slot before publishing so a same-second identical token or 503 never
                // lets a subsequent caller join an already-settled flight.
                {
                    let mut slot = host.refresh_flight.lock().unwrap();
                    if slot.ptr_eq(&Arc::downgrade(&exchange)) {
                        *slot = std::sync::Weak::new();
                    }
                }
                sender.send_replace(Some(result));
            });
            flight
        }
    };
    let mut receiver = flight.result.clone();
    let ready = receiver.wait_for(Option::is_some).await
        .map_err(|_| (StatusCode::SERVICE_UNAVAILABLE, "Desktop refresh interrupted".to_owned()))?;
    let (view, rotated) = ready.as_ref().unwrap().as_ref().map_err(Clone::clone)?;
    if !flight.matches_session(state, rotated) { return Err(session_changed()); }
    Ok(view.clone())
}

async fn exchange_refresh_token(
    state: &HostSharedState,
    storage_key: &str,
    runtime_origin: &str,
    token: &str,
) -> RefreshResult {
    lan::check(state, storage_key, runtime_origin).await.map_err(|e| (StatusCode::SERVICE_UNAVAILABLE, e))?;
    let res = match desktop_http::AUTH_REFRESH.request(&state.im_api_client(storage_key), runtime_origin, &json!({ "refresh_token": token }))
        .send()
        .await
    {
        Ok(r) => r,
        Err(_) => {
            return Err((
                StatusCode::SERVICE_UNAVAILABLE,
                "Upstream IM temporarily unreachable; session preserved".to_string(),
            ));
        }
    };

    let code = res.status().as_u16();
    if code == 401 {
        // D4.4: In Solo mode (foreground or background keep-alive), 30-day refresh token expiration
        // auto-heals via in-memory `solo-bootstrap` instead of clearing the local session.
        if storage_key == SOLO_STORAGE_KEY
            && (state.host_config.read().unwrap().is_solo() || state.is_solo_process_running())
        {
            return rebootstrap_active_solo_session(state).await;
        }
        let body = res.text().await.unwrap_or_default();
        let summary = sanitize_upstream_error_summary(&body, token);
        let (removed_stored, cleared_active) =
            clear_auth_session_for_origin_with_outcome(state, storage_key, Some(token));
        if removed_stored {
            crate::config::append_host_log(
                Some(&state.paths),
                "WARN",
                &format!(
                    "Cleared Desktop session for {storage_key} after upstream refresh HTTP 401: {summary}"
                ),
            );
        }
        if !cleared_active {
            return Err(session_changed());
        }
        return Err((
            StatusCode::UNAUTHORIZED,
            "Session expired or revoked".to_string(),
        ));
    }
    if code == 403 {
        let body = res.text().await.unwrap_or_default();
        let summary = sanitize_upstream_error_summary(&body, token);
        crate::config::append_host_log(
            Some(&state.paths),
            "WARN",
            &format!(
                "Preserved Desktop session for {storage_key} after non-revocation upstream refresh HTTP 403: {summary}"
            ),
        );
        return Err((
            StatusCode::SERVICE_UNAVAILABLE,
            "Upstream IM refresh rejected by intermediary (HTTP 403); session preserved".to_string(),
        ));
    }
    if code >= 500 {
        return Err((
            StatusCode::SERVICE_UNAVAILABLE,
            "Upstream IM returned server error; session preserved".to_string(),
        ));
    }
    if !res.status().is_success() {
        let status = StatusCode::from_u16(code).unwrap_or(StatusCode::BAD_GATEWAY);
        let detail = res.text().await.unwrap_or_else(|_| "Refresh failed".to_string());
        return Err((status, detail));
    }

    let Ok(parsed) = res.json::<Value>().await else {
        return Err((
            StatusCode::SERVICE_UNAVAILABLE,
            "Malformed refresh payload".to_string(),
        ));
    };
    let view = persist_auth_session_from_im(state, storage_key, &parsed, Some(token))
        .map_err(|msg| (StatusCode::BAD_GATEWAY, msg))?;
    Ok((view, parsed["refresh_token"].as_str().unwrap().to_owned()))
}

impl HostSharedState {
    /// Let an accepted rotating-token exchange persist its result within the quit budget.
    pub async fn finish_auth_for_exit(&self, remaining: Duration) -> bool {
        self.finishing_session.store(true, std::sync::atomic::Ordering::SeqCst);
        tokio::time::timeout(remaining, self.refresh_lock.lock()).await.is_ok()
    }

    /// Hold the session read lock through a notification side effect so a switch cannot overtake it.
    pub(crate) fn with_notification_session(&self, expected: &ActiveDaemonSession, action: impl FnOnce()) {
        let current = self.session_tx.borrow();
        if current.as_ref().is_some_and(|s| s.same_principal(expected)) {
            action();
        }
    }

    pub(crate) fn set_notification_session(&self, next: Option<ActiveDaemonSession>) {
        self.session_tx.send_modify(|current| {
            let changed = match (current.as_ref(), next.as_ref()) {
                (Some(old), Some(new)) => !old.same_principal(new),
                (None, None) => false,
                _ => true,
            };
            if changed {
                clear_stale_notifications(&self.paths, None);
                self.close_and_clear_image_viewer();
                self.ui_bridge.clear_session_navigation();
                self.notification_center.clear_conversations(self.ui_bridge.as_ref());
                self.notification_center.set_ws_connected(false);
            }
            *current = next;
        });
    }
}
