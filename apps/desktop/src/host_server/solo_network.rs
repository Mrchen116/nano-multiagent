use super::*;

pub(super) async fn handle_get_solo_network(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let status = reconcile_or_inspect_solo_network(&state, false, None).await;
    Json(status).into_response()
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(super) struct UpdateSoloNetworkBody {
    lan_enabled: Option<bool>,
    tailscale_enabled: Option<bool>,
}

pub(super) async fn handle_put_solo_network(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<UpdateSoloNetworkBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    let _solo_guard = state.solo_transition_lock.lock().await;
    let (is_solo, prev_lan, prev_ts, prev_port) = {
        let cfg = state.host_config.read().unwrap();
        (
            cfg.is_solo(),
            cfg.solo_lan_enabled,
            cfg.solo_tailscale_enabled,
            cfg.solo_im_port,
        )
    };
    let next_lan = body.lan_enabled.unwrap_or(prev_lan);
    let next_ts = body.tailscale_enabled.unwrap_or(prev_ts);
    {
        let mut cfg = state.host_config.write().unwrap();
        cfg.solo_lan_enabled = next_lan;
        cfg.solo_tailscale_enabled = next_ts;
        if let Err(msg) = write_private_json(&state.paths.host_config_path(), &*cfg) {
            return json_error(StatusCode::INTERNAL_SERVER_ERROR, msg);
        }
    }

    let restore_flags = |lan_flag: bool, ts_flag: bool| {
        let mut cfg = state.host_config.write().unwrap();
        cfg.solo_lan_enabled = lan_flag;
        cfg.solo_tailscale_enabled = ts_flag;
        let _ = write_private_json(&state.paths.host_config_path(), &*cfg);
    };

    let mut old_port_opt = Some(prev_port);
    let mut im_restarted_for_lan = false;
    let mut restarted_bundle: Option<ActiveBundlePaths> = None;
    let solo_active = is_solo || state.is_solo_process_running();
    if solo_active && state.is_seed_ready() {
        let need_im_restart = {
            let proc_guard = state.solo_im.lock().unwrap();
            match proc_guard.as_ref() {
                Some(proc) => proc.lan_enabled != next_lan,
                None => next_lan != prev_lan && state.is_solo_ready(),
            }
        };
        if need_im_restart {
            let bundle = match resolve_active_bundle(
                &state.paths,
                SOLO_STORAGE_KEY,
                state.dev_repo_root.as_deref(),
            ) {
                Ok(b) => b,
                Err(err) => {
                    restore_flags(prev_lan, prev_ts);
                    return json_error(StatusCode::INTERNAL_SERVER_ERROR, err);
                }
            };
            match start_and_rebootstrap_solo_im_process(&state, &bundle, None).await {
                Ok((session_view, old_p)) => {
                    im_restarted_for_lan = true;
                    restarted_bundle = Some(bundle.clone());
                    old_port_opt = Some(old_p);
                    let new_port = state.host_config.read().unwrap().solo_im_port;
                    let runtime_origin = state.active_solo_runtime_origin();
                    if new_port != old_p {
                        let user_stopped = fs::read_to_string(
                            state.paths.solo_connection_dir().join(".desktop-active.json"),
                        )
                        .ok()
                        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
                        .and_then(|v| v["user_stopped"].as_bool())
                        .unwrap_or(false);
                        if !user_stopped {
                            let user_id = session_view["user"]["id"].as_str().unwrap_or("");
                            let owner_id = session_view["user"]["owner_id"]
                                .as_str()
                                .unwrap_or(user_id)
                                .to_string();
                            let state_for_node = state.clone();
                            let bundle_for_node = bundle.clone();
                            let _ = tokio::task::spawn_blocking(move || {
                                let lock = state_for_node.node_lifecycle_lock(SOLO_STORAGE_KEY);
                                let _guard = lock.lock().unwrap();
                                let _ = run_local_admin_sync(
                                    &state_for_node.paths,
                                    &bundle_for_node,
                                    &runtime_origin,
                                    LocalAdminCommand::Lifecycle,
                                    Some(&owner_id),
                                    None,
                                    Some(&json!({ "action": "restart" })),
                                    Some(SOLO_STORAGE_KEY),
                                );
                            })
                            .await;
                        }
                    }
                    state.set_solo_ready();
                    state.ui_bridge.notify_host_context_updated();
                }
                Err(fail) => {
                    let msg = fail.into_message();
                    restore_flags(prev_lan, prev_ts);
                    state.set_solo_failed(msg.clone());
                    state.ui_bridge.notify_host_context_updated();
                    return json_error(StatusCode::SERVICE_UNAVAILABLE, msg);
                }
            }
        }
        let net_status = crate::local_im::reconcile_or_inspect_solo_network_with_intent(
            &state,
            true,
            old_port_opt,
            prev_ts && !next_ts,
        )
        .await;
        if !next_ts && prev_ts {
            if let Some(ref ts_err) = net_status.tailscale_error {
                restore_flags(next_lan, prev_ts);
                // Keep Solo IM's access policy and LAN monitor consistent with any committed LAN toggle.
                if im_restarted_for_lan {
                    let synced_status =
                        reconcile_or_inspect_solo_network(&state, false, old_port_opt).await;
                    let policy_ok = sync_solo_access_policy(&state, &synced_status).await;
                    if !next_lan && prev_lan {
                        lan::disable(&state);
                    } else if policy_ok && next_lan && !prev_lan {
                        let _ = lan::record(&state, synced_status.primary_lan_origin.clone());
                    }
                }
                return json_error(StatusCode::BAD_GATEWAY, ts_err.clone());
            }
        }
        if !sync_solo_access_policy(&state, &net_status).await {
            restore_flags(prev_lan, prev_ts);
            // Revert Tailscale serve and/or Solo IM listen mode back to the previous committed state.
            if next_ts != prev_ts {
                let _ = crate::local_im::reconcile_or_inspect_solo_network_with_intent(
                    &state,
                    true,
                    old_port_opt,
                    next_ts && !prev_ts,
                )
                .await;
            }
            if im_restarted_for_lan {
                if let Some(bundle) = restarted_bundle.as_ref() {
                    if start_and_rebootstrap_solo_im_process(&state, bundle, None)
                        .await
                        .is_ok()
                    {
                        let reverted_status =
                            reconcile_or_inspect_solo_network(&state, false, None).await;
                        let _ = sync_solo_access_policy(&state, &reverted_status).await;
                    }
                }
            }
            return json_error(
                StatusCode::BAD_GATEWAY,
                "同步本机工作区访问策略失败，请重试",
            );
        }
        if !next_lan && prev_lan {
            lan::disable(&state);
        } else if next_lan && !prev_lan {
            if let Err(err) = lan::record(&state, net_status.primary_lan_origin.clone()) {
                return json_error(StatusCode::INTERNAL_SERVER_ERROR, err);
            }
        }
        return Json(net_status).into_response();
    }

    if !next_ts {
        if let Err(err) =
            crate::local_im::disable_tailscale_serve_for_solo_explicit(&state, prev_ts).await
        {
            restore_flags(prev_lan, prev_ts);
            return json_error(StatusCode::BAD_GATEWAY, err);
        }
    }
    if !next_lan && prev_lan {
        lan::disable(&state);
    }
    let net_status = reconcile_or_inspect_solo_network(&state, false, None).await;
    Json(net_status).into_response()
}
