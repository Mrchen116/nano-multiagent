use super::identity::verify_reload_token;
use super::*;

/// Evaluate a `crewden-desktop://...` deep link uniformly across cold start, Windows forward, and macOS `Opened`.
pub fn handle_deep_link_url(state: &HostSharedState, raw_url: &str) {
    match classify_deep_link_connect(raw_url) {
        DeepLinkConnectOutcome::Valid {
            origin,
            is_cleartext_http,
            pairing_code,
            pairing_kind,
        } => {
            *state.deep_link_error.lock().unwrap() = None;
            let cfg = state.host_config.read().unwrap().clone();
            if pairing_code.is_some() || cfg.is_solo() || origin != cfg.im_origin {
                *state.pending_server_switch.lock().unwrap() = Some(PendingServerSwitch {
                    target_origin: origin,
                    is_cleartext_http,
                    pairing_code,
                    pairing_kind,
                });
                state.ui_bridge.focus_window();
                state.ui_bridge.notify_host_context_updated();
            } else {
                *state.pending_server_switch.lock().unwrap() = None;
                state.ui_bridge.focus_window();
            }
        }
        DeepLinkConnectOutcome::RejectedPublicHttp { attempted_origin } => {
            *state.pending_server_switch.lock().unwrap() = None;
            let msg = format!(
                "已拦截不安全的明文连接请求（{}）。官方与公网 IM 服务必须使用 https:// 加密连接，当前服务保持不变。",
                attempted_origin
            );
            append_host_log(Some(&state.paths), "WARN", &msg);
            *state.deep_link_error.lock().unwrap() = Some(msg);
            state.ui_bridge.focus_window();
            state.ui_bridge.notify_host_context_updated();
        }
        DeepLinkConnectOutcome::Invalid(reason) => {
            let msg = format!("无法识别的服务连接请求：{}", reason);
            append_host_log(Some(&state.paths), "WARN", &msg);
            *state.deep_link_error.lock().unwrap() = Some(msg);
            state.ui_bridge.focus_window();
            state.ui_bridge.notify_host_context_updated();
        }
        DeepLinkConnectOutcome::NotConnectUrl => {
            match crate::config::classify_deep_link_oauth(raw_url) {
                crate::config::DeepLinkOAuthOutcome::NotOAuthUrl => {
                    if let Ok(Some((scope, route))) = crate::config::parse_notification_link(raw_url) {
                        let active = state.session_tx.borrow();
                        if active.as_ref().is_some_and(|session| session.notification_scope() == scope) {
                            state.ui_bridge.activate_route(&route);
                        }
                    } else {
                        state.ui_bridge.focus_window();
                    }
                }
                oauth_outcome => {
                    oauth::handle_oauth_deep_link(state, oauth_outcome);
                }
            }
        }
    }
}

pub(super) async fn handle_bootstrap(
    State(state): State<Arc<HostSharedState>>,
    Query(query): Query<desktop_http::BootstrapQuery>,
) -> Response {
    if query.nonce != state.boot_nonce {
        return json_error(StatusCode::FORBIDDEN, "Invalid bootstrap nonce");
    }
    let next = query
        .next
        .as_deref()
        .filter(|p| p.starts_with('/') && !p.starts_with("//"))
        .unwrap_or("/chat");
    let cookie = format!(
        "{}={}; HttpOnly; SameSite=Strict; Path=/",
        CAP_COOKIE_NAME, state.cap_token
    );
    let mut res = Redirect::temporary(next).into_response();
    if let Ok(val) = HeaderValue::from_str(&cookie) {
        res.headers_mut().insert(axum::http::header::SET_COOKIE, val);
    }
    res.headers_mut().insert(
        axum::http::header::CACHE_CONTROL,
        HeaderValue::from_static("no-store"),
    );
    res
}

pub(super) async fn handle_internal_reload(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = verify_reload_token(&state, &headers) {
        return err;
    }
    let origin = headers.get("x-crewden-im-origin").and_then(|header| header.to_str().ok());
    if let Some(origin) = origin {
        crate::updater::on_internal_reload_assets(&state, origin);
    }
    Json(json!({ "ok": true })).into_response()
}

#[derive(Deserialize)]
pub(super) struct DeepLinkBody {
    url: Option<String>,
    route: Option<String>,
}

pub(super) async fn handle_internal_deep_link(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<DeepLinkBody>,
) -> Response {
    if let Err(err) = verify_reload_token(&state, &headers) {
        return err;
    }
    if let Some(ref raw_url) = body.url {
        handle_deep_link_url(&state, raw_url);
        return Json(json!({
            "ok": true,
            "im_origin": state.host_config.read().unwrap().im_origin,
            "pending_server_switch": state.pending_server_switch.lock().unwrap().clone(),
            "deep_link_error": state.deep_link_error.lock().unwrap().clone(),
        }))
        .into_response();
    }
    if let Some(ref target) = body.route {
        if !target.trim().is_empty() {
            state.ui_bridge.activate_route(target);
            return Json(json!({ "ok": true, "route": target })).into_response();
        }
    }
    state.ui_bridge.focus_window();
    Json(json!({ "ok": true })).into_response()
}

#[derive(Deserialize)]
pub(super) struct AttentionBody {
    #[serde(default)]
    current_route: String,
    has_unsaved_form: Option<bool>,
    window_visible: Option<bool>,
    loaded_ui_sha: Option<String>,
}

pub(super) async fn handle_internal_attention(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<AttentionBody>,
) -> Response {
    if let Err(err) = verify_reload_token(&state, &headers) {
        return err;
    }
    if let Some(visible) = body.window_visible {
        state.ui_bridge.set_window_visibility(visible);
    }
    if let Some(dirty) = body.has_unsaved_form {
        state.ui_bridge.set_unsaved_form(dirty);
    }
    let redirect = if body.current_route.is_empty() {
        None
    } else {
        state.ui_bridge.update_current_route(&body.current_route)
    };
    crate::updater::maybe_auto_apply_when_hidden(&state);
    Json(json!({ "ok": true, "route": redirect.as_deref().unwrap_or(&body.current_route), "navigate_to": redirect })).into_response()
}

pub(super) async fn handle_v1_attention(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<AttentionBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    if let Some(sha) = &body.loaded_ui_sha {
        let storage_key = state.host_config.read().unwrap().storage_key();
        crate::updater::finish_ui_boot(&state, &storage_key, sha, true);
    }
    if let Some(dirty) = body.has_unsaved_form {
        state.ui_bridge.set_unsaved_form(dirty);
    }
    let redirect = state.ui_bridge.update_current_route(&body.current_route);
    crate::updater::maybe_auto_apply_when_hidden(&state);
    Json(json!({ "ok": true, "route": redirect.as_deref().unwrap_or(&body.current_route), "navigate_to": redirect })).into_response()
}

#[derive(Deserialize, Default)]
pub(super) struct UpdaterCheckBody {
    #[serde(default)]
    manual: bool,
}

#[derive(Deserialize)]
pub(super) struct UpdaterPrefsBody {
    auto_update: bool,
}

#[derive(Deserialize)]
pub(super) struct UpdaterDismissBody {
    kind: String,
}

pub(super) async fn handle_get_updater(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    Json(crate::updater::build_updater_snapshot(&state)).into_response()
}

pub(super) async fn handle_post_updater_check(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    body: Option<Json<UpdaterCheckBody>>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let manual = body.map(|Json(b)| b.manual).unwrap_or(true);
    Json(crate::updater::check_for_updates(state, manual).await).into_response()
}

#[derive(Deserialize)]
pub(super) struct DisplayPrefsBody {
    #[serde(default)]
    zoom_percent: Option<u16>,
    #[serde(default)]
    action: Option<String>,
    #[serde(default)]
    locale: Option<String>,
}

pub(super) async fn handle_put_display_preferences(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<DisplayPrefsBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    match crate::display_zoom::update_display_preferences(
        &state,
        body.zoom_percent,
        body.action.as_deref(),
        body.locale.as_deref(),
    ) {
        Ok((zoom_percent, locale)) => {
            let mut payload = json!({ "zoom_percent": zoom_percent });
            if let Some(loc) = locale {
                payload["locale"] = Value::String(loc);
            }
            Json(payload).into_response()
        }
        Err((status, msg)) => json_error(status, msg),
    }
}

#[derive(Deserialize)]
pub(super) struct NotificationPrefsBody {
    popup_mode: String,
}

pub(super) async fn handle_put_notification_preferences(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<NotificationPrefsBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let Some(mode) = crate::config::DesktopNotificationPopupMode::parse(&body.popup_mode) else {
        return json_error(
            StatusCode::BAD_REQUEST,
            format!("Unsupported notification popup mode: {}", body.popup_mode),
        );
    };
    match crate::notifications::set_notification_popup_mode(&state, mode) {
        Ok(saved) => Json(json!({
            "popup_mode": saved.as_str(),
            "popups_paused": saved.is_paused(),
        }))
        .into_response(),
        Err((status, msg)) => json_error(status, msg),
    }
}

pub(super) async fn handle_put_updater_preferences(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<UpdaterPrefsBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    match crate::updater::set_auto_update_preference(state, body.auto_update).await {
        Ok(snap) => Json(snap).into_response(),
        Err(err) => json_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

pub(super) async fn handle_post_updater_apply(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(_body): Json<EmptyUpdaterBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let bearer = extract_bearer_token(&headers);
    match crate::updater::apply_desktop_update(state, bearer).await {
        Ok(snap) => Json(snap).into_response(),
        Err(err) => json_error(StatusCode::CONFLICT, err),
    }
}

pub(super) async fn handle_post_updater_cancel(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(_body): Json<EmptyUpdaterBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let bearer = extract_bearer_token(&headers);
    match crate::updater::cancel_desktop_update(state, bearer).await {
        Ok(snap) => Json(snap).into_response(),
        Err(err) => json_error(StatusCode::CONFLICT, err),
    }
}

pub(super) async fn handle_post_updater_open_installer(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(_body): Json<EmptyUpdaterBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    match crate::updater::open_downloaded_installer(state).await {
        Ok(snap) => Json(snap).into_response(),
        Err(err) => json_error(StatusCode::BAD_REQUEST, err),
    }
}

pub(super) async fn handle_post_updater_dismiss(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<UpdaterDismissBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    Json(crate::updater::dismiss_updater_notice(&state, &body.kind)).into_response()
}

pub(super) async fn handle_internal_shutdown(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = verify_reload_token(&state, &headers) {
        return err;
    }
    let shutdown = state.shutdown_tx.lock().unwrap().take();

    if let Some(tx) = shutdown { let _ = tx.send(()); }
    Json(json!({ "ok": true })).into_response()
}

#[derive(Deserialize)]
pub(super) struct OpenExternalBody {
    url: String,
}

pub(super) async fn handle_open_external(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<OpenExternalBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    match open_external_url(&state.paths, &body.url) {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(msg) => json_error(StatusCode::BAD_REQUEST, msg),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct OpenDesktopPermissionsBody {
    target: String,
    #[serde(default = "default_ensure_running")]
    ensure_running: bool,
}

fn default_ensure_running() -> bool {
    true
}

pub(super) async fn handle_open_desktop_permissions(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<OpenDesktopPermissionsBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let paths = state.paths.clone();
    let seed_dir = state.seed_archives_dir.clone();
    let target = body.target;
    let ensure_running = body.ensure_running;
    let outcome = tokio::task::spawn_blocking(move || {
        crate::local_node::open_macos_desktop_permissions(
            &paths,
            seed_dir.as_deref(),
            &target,
            ensure_running,
        )
    })
    .await;
    match outcome {
        Ok(Ok(())) => Json(json!({ "ok": true })).into_response(),
        Ok(Err((code, detail))) => {
            let status = if code == "desktop_launch_failed" {
                StatusCode::INTERNAL_SERVER_ERROR
            } else {
                StatusCode::BAD_REQUEST
            };
            (status, Json(json!({ "code": code, "detail": detail }))).into_response()
        }
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({
                "code": "desktop_launch_failed",
                "detail": "Failed to open System Settings",
            })),
        )
            .into_response(),
    }
}
