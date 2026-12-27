use super::identity::local_node_caller;
use super::node_admin::invoke_local_admin;
use super::node_lifecycle::change_local_node;
use super::*;

pub(super) async fn handle_local_solo_assets(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
) -> Result<LocalAdminResult, Response> {
    let (_, caller) = local_node_caller(&state, &headers).await?;
    if state.host_config.read().unwrap().is_solo() {
        return Err(json_error(
            StatusCode::CONFLICT,
            "当前已在本机团队，请切换到其他团队后导入",
        ));
    }
    invoke_local_admin(
        state,
        LocalAdminCommand::InspectSoloAssets,
        caller.owner_id,
        None,
        None,
    )
    .await
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(super) struct ImportSoloModelsBody {
    providers: Option<Vec<String>>,
}

pub(super) async fn handle_local_import_solo_models(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    body: Option<Json<ImportSoloModelsBody>>,
) -> Result<LocalAdminResult, Response> {
    let (_, caller) = local_node_caller(&state, &headers).await?;
    if state.host_config.read().unwrap().is_solo() {
        return Err(json_error(
            StatusCode::CONFLICT,
            "当前已在本机团队，请切换到其他团队后导入",
        ));
    }
    let owner_id = caller.owner_id;
    let stdin_payload = match body.and_then(|Json(b)| b.providers) {
        Some(providers) => json!({ "providers": providers }),
        None => json!({}),
    };
    change_local_node(state, move |state, bundle, storage_key, runtime_origin| {
        run_local_admin_sync(
            &state.paths,
            bundle,
            runtime_origin,
            LocalAdminCommand::ImportSoloModels,
            Some(&owner_id),
            None,
            Some(&stdin_payload),
            Some(storage_key),
        )
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct CloneSoloAgentBody {
    source_agent_id: String,
    display_name: Option<String>,
    collaboration_scope: String,
    workspace_strategy: String,
    memory_strategy: String,
    auto_import_required_models: Option<bool>,
}

async fn cleanup_failed_solo_agent_clone(
    state: Arc<HostSharedState>,
    owner_id: String,
    target_agent_id: String,
) {
    let _ = change_local_node(state, move |state, bundle, storage_key, runtime_origin| {
        run_local_admin_sync(
            &state.paths,
            bundle,
            runtime_origin,
            LocalAdminCommand::CleanupSoloAgentClone,
            Some(&owner_id),
            None,
            Some(&json!({ "target_agent_id": target_agent_id })),
            Some(storage_key),
        )
    })
    .await;
}

pub(super) async fn handle_local_clone_solo_agent(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<CloneSoloAgentBody>,
) -> Response {
    let (access_token, caller) = match local_node_caller(&state, &headers).await {
        Ok(pair) => pair,
        Err(err) => return err,
    };
    let (is_solo, im_origin, storage_key) = {
        let cfg = state.host_config.read().unwrap();
        (cfg.is_solo(), cfg.runtime_im_origin(),cfg.storage_key())
    };
    if is_solo {
        return json_error(
            StatusCode::CONFLICT,
            "当前已在本机团队，请切换到其他团队后导入",
        );
    }
    if !matches!(
        body.collaboration_scope.as_str(),
        "team" | "project" | "owner_only"
    ) {
        return json_error(StatusCode::BAD_REQUEST, "无效的协作可见范围");
    }
    if !matches!(
        body.workspace_strategy.as_str(),
        "reuse_source" | "new_isolated"
    ) {
        return json_error(StatusCode::BAD_REQUEST, "无效的工作目录策略");
    }
    if !matches!(body.memory_strategy.as_str(), "empty" | "copy_snapshot") {
        return json_error(StatusCode::BAD_REQUEST, "无效的知识记忆策略");
    }

    let mut prepare_input = json!({
        "source_agent_id": body.source_agent_id,
        "collaboration_scope": body.collaboration_scope,
        "workspace_strategy": body.workspace_strategy,
        "memory_strategy": body.memory_strategy,
    });
    if let Some(name) = body.display_name {
        prepare_input["display_name"] = json!(name);
    }
    if let Some(auto_import) = body.auto_import_required_models {
        prepare_input["auto_import_required_models"] = json!(auto_import);
    }

    let owner_id = caller.owner_id;
    let owner_for_prepare = owner_id.clone();
    let prepared = match change_local_node(
        state.clone(),
        move |state, bundle, storage_key, runtime_origin| {
            run_local_admin_sync(
                &state.paths,
                bundle,
                runtime_origin,
                LocalAdminCommand::PrepareSoloAgentClone,
                Some(&owner_for_prepare),
                None,
                Some(&prepare_input),
                Some(storage_key),
            )
        },
    )
    .await
    {
        Ok(res) => res,
        Err(err_resp) => return err_resp,
    };
    if !prepared.ok {
        return prepared.into_response();
    }

    let team_node_id = prepared.body["team_node_id"]
        .as_str()
        .unwrap_or("")
        .to_string();
    let target_agent_id = prepared.body["target_agent_id"]
        .as_str()
        .unwrap_or("")
        .to_string();
    if team_node_id.is_empty() || target_agent_id.is_empty() {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "本机节点准备导入助手时缺少节点或目标助手标识",
        );
    }
    let prepared_display_name = prepared.body["display_name"]
        .as_str()
        .unwrap_or(&target_agent_id)
        .to_string();
    let prepared_scope = prepared.body["collaboration_scope"]
        .as_str()
        .unwrap_or("team")
        .to_string();
    let prepared_workspace_root = prepared
        .body
        .get("workspace_root")
        .cloned()
        .unwrap_or(Value::Null);
    let imported_providers = prepared
        .body
        .get("imported_providers")
        .cloned()
        .unwrap_or_else(|| json!([]));
    let imported_models = prepared
        .body
        .get("imported_models")
        .cloned()
        .unwrap_or_else(|| json!([]));
    let memory_copied = prepared.body["memory_copied"].as_bool() == Some(true);
    let create_payload = prepared
        .body
        .get("create_payload")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let update_base_payload = prepared
        .body
        .get("update_base_payload")
        .cloned()
        .unwrap_or(Value::Null);
    let custom_knowledge = prepared
        .body
        .get("custom_knowledge")
        .cloned()
        .unwrap_or(Value::Null);

    if let Err(e)=lan::check(&state,&storage_key,&im_origin).await {
        return json_error(StatusCode::SERVICE_UNAVAILABLE,e);
    }
    let create_resp = match desktop_http::CREATE_NODE_AGENT
        .with_id(&state.im_api_client(&storage_key), &im_origin, &team_node_id, &create_payload)
        .bearer_auth(&access_token)
        .send()
        .await
    {
        Ok(resp) => resp,
        Err(err) => {
            cleanup_failed_solo_agent_clone(
                state.clone(),
                owner_id.clone(),
                target_agent_id.clone(),
            )
            .await;
            return json_error(
                StatusCode::SERVICE_UNAVAILABLE,
                format!("无法连接团队服务器创建助手：{}", err),
            );
        }
    };

    if !create_resp.status().is_success() {
        let status = StatusCode::from_u16(create_resp.status().as_u16())
            .unwrap_or(StatusCode::BAD_GATEWAY);
        let raw_bytes = create_resp.bytes().await.unwrap_or_default();
        cleanup_failed_solo_agent_clone(
            state.clone(),
            owner_id.clone(),
            target_agent_id.clone(),
        )
        .await;
        if let Ok(parsed_err) = serde_json::from_slice::<Value>(&raw_bytes) {
            if desktop_http::valid_http_error(&parsed_err) {
                return (status, Json(parsed_err)).into_response();
            }
            if let Some(detail) = parsed_err["detail"]
                .as_str()
                .or_else(|| parsed_err["message"].as_str())
            {
                return json_error(status, detail);
            }
        }
        let text = String::from_utf8_lossy(&raw_bytes).trim().to_string();
        return json_error(
            status,
            if text.is_empty() {
                "团队服务器拒绝创建该助手".to_string()
            } else {
                text
            },
        );
    }

    let created_json: Value = create_resp.json().await.unwrap_or_else(|_| json!({}));
    let profile_version = created_json
        .get("profile_version")
        .cloned()
        .unwrap_or_else(|| json!(1));
    let final_display_name = created_json["display_name"]
        .as_str()
        .unwrap_or(&prepared_display_name)
        .to_string();
    let final_scope = created_json["collaboration_scope"]
        .as_str()
        .filter(|s| matches!(*s, "team" | "project" | "owner_only"))
        .unwrap_or(&prepared_scope)
        .to_string();
    let final_workspace_root = match created_json.get("workspace_root") {
        Some(v) if v.is_string() || v.is_null() => v.clone(),
        _ => prepared_workspace_root,
    };

    let heartbeat_synced = if let Some(mut patch_obj) = update_base_payload.as_object().cloned() {
        patch_obj.insert("profile_version".to_string(), profile_version);
        if let Err(e)=lan::check(&state,&storage_key,&im_origin).await {
            return json_error(StatusCode::SERVICE_UNAVAILABLE,e);
        }
        patch_cloned_agent_config(
            &state.im_api_client(&storage_key),
            &im_origin,
            &target_agent_id,
            &Value::Object(patch_obj),
            &access_token,
        )
        .await
    } else {
        false
    };

    if !custom_knowledge.is_null() {
        let target_for_finalize = target_agent_id.clone();
        let owner_for_finalize = owner_id.clone();
        if let Err(err_resp) = change_local_node(
            state.clone(),
            move |state, bundle, storage_key, runtime_origin| {
                run_local_admin_sync(
                    &state.paths,
                    bundle,
                    runtime_origin,
                    LocalAdminCommand::FinalizeSoloAgentClone,
                    Some(&owner_for_finalize),
                    None,
                    Some(&json!({
                        "target_agent_id": target_for_finalize,
                        "custom_knowledge": custom_knowledge,
                    })),
                    Some(storage_key),
                )
            },
        )
        .await
        {
            append_host_log(
                Some(&state.paths),
                "WARN",
                &format!(
                    "FinalizeSoloAgentClone returned non-fatal warning (status {})",
                    err_resp.status()
                ),
            );
        }
    }

    Json(json!({
        "ok": true,
        "agent_id": target_agent_id,
        "display_name": final_display_name,
        "collaboration_scope": final_scope,
        "workspace_root": final_workspace_root,
        "imported_providers": imported_providers,
        "imported_models": imported_models,
        "memory_copied": memory_copied,
        "heartbeat_synced": heartbeat_synced,
    }))
    .into_response()
}

pub(super) async fn patch_cloned_agent_config(
    client: &reqwest::Client,
    im_origin: &str,
    agent_id: &str,
    patch: &Value,
    access_token: &str,
) -> bool {
    match desktop_http::CONFIGURE_AGENT
        .with_id(client, im_origin, agent_id, patch)
        .bearer_auth(access_token)
        .send()
        .await
    {
        Ok(resp) => resp.status().is_success(),
        Err(_) => false,
    }
}
