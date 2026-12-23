use super::html_preview::{
    WORKSPACE_HTML_PREVIEW_MAX_BYTES, WORKSPACE_HTML_TICKET_TTL_SECS,
    WORKSPACE_HTML_TICKET_MAX_ENTRIES,
};
use super::identity::authenticate_local_session_caller;
use super::*;

#[derive(Deserialize)]
pub(super) struct WorkspaceOpenBody {
    agent_id: String,
    path: String,
    action: String,
}

pub(super) async fn handle_workspace_open(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<WorkspaceOpenBody>,
) -> Response {
    let (storage_key, im_origin, epoch, caller) =
        match authenticate_local_session_caller(&state, &headers).await {
            Ok(v) => v,
            Err(err) => return err,
        };

    let mode = if body.action == "open" { "open" } else { "reveal" };
    let reveal = mode == "reveal";
    let paths = state.paths.clone();
    let dev_root = state.dev_repo_root.clone();
    let owner_id = caller.owner_id;
    let agent_id = body.agent_id;
    let target_path = body.path;

    let res = tokio::task::spawn_blocking(move || {
        let bundle = resolve_active_bundle(&paths, &storage_key, dev_root.as_deref())?;
        let resolved = run_local_admin_sync(
            &paths,
            &bundle,
            &im_origin,
            LocalAdminCommand::ResolveWorkspace,
            Some(&owner_id),
            None,
            Some(&json!({
                "agent_id": agent_id,
                "target_path": target_path,
                "mode": mode,
            })),
            Some(&storage_key),
        )?;
        if !resolved.ok {
            return Ok::<_, String>(resolved);
        }
        let mut resolved = resolved;
        let normalized_target = {
            let raw_target = resolved.body["resolved_path"]
                .as_str()
                .ok_or_else(|| "Missing resolved_path".to_string())?;
            crate::local_node::strip_windows_verbatim_prefix(raw_target)
        };
        if let Some(obj) = resolved.body.as_object_mut() {
            obj.insert("resolved_path".to_string(), json!(normalized_target));
            if let Some(raw_root) = obj.get("workspace_root").and_then(Value::as_str) {
                let normalized_root = crate::local_node::strip_windows_verbatim_prefix(raw_root);
                obj.insert("workspace_root".to_string(), json!(normalized_root));
            }
        }
        // Keep the authorized workspace current through the local side effect.
        let cfg = state.host_config.read().unwrap();
        if cfg.context_epoch != epoch { return Err("团队连接已变更".to_string()); }
        open_or_reveal_workspace_path(&paths, Path::new(&normalized_target), reveal)?;
        Ok::<_, String>(resolved)
    })
    .await;

    match res {
        Ok(Ok(out)) => {
            let status = StatusCode::from_u16(out.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
            (status, Json(out.body)).into_response()
        }
        Ok(Err(err)) => json_error(StatusCode::INTERNAL_SERVER_ERROR, err),
        Err(err) => json_error(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()),
    }
}

const WORKSPACE_FILE_READ_DEFAULT_MAX_BYTES: usize = 512 * 1024;
const WORKSPACE_FILE_READ_HARD_MAX_BYTES: usize = 25 * 1024 * 1024;

const DESKTOP_BLOCKED_OPEN_EXTS: &[&str] = &[
    ".app", ".exe", ".bat", ".cmd", ".ps1", ".sh", ".command", ".msi", ".vbs", ".com", ".scr",
];

fn is_blocked_desktop_open_path_rs(path: &Path) -> bool {
    let lower = path.to_string_lossy().to_lowercase();
    let segments: Vec<&str> = lower
        .split(['/', '\\'])
        .filter(|s| !s.is_empty())
        .collect();
    if segments.iter().any(|s| s.ends_with(".app")) {
        return true;
    }
    let leaf = segments.last().copied().unwrap_or("");
    DESKTOP_BLOCKED_OPEN_EXTS.iter().any(|ext| leaf.ends_with(ext))
}

fn infer_workspace_mime_type(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "md" | "markdown" | "mdx" => "text/markdown; charset=utf-8",
        "html" | "htm" => "text/html; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        "pdf" => "application/pdf",
        "csv" => "text/csv; charset=utf-8",
        "tsv" => "text/tab-separated-values; charset=utf-8",
        "json" | "jsonl" | "ndjson" => "application/json; charset=utf-8",
        "yaml" | "yml" => "text/yaml; charset=utf-8",
        "xml" => "application/xml; charset=utf-8",
        "toml" => "application/toml; charset=utf-8",
        "css" | "scss" | "less" => "text/css; charset=utf-8",
        "js" | "mjs" | "cjs" | "jsx" => "text/javascript; charset=utf-8",
        "ts" | "tsx" => "text/plain; charset=utf-8",
        "diff" | "patch" => "text/x-diff; charset=utf-8",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "m4a" => "audio/mp4",
        "flac" => "audio/flac",
        "aac" => "audio/aac",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "ogv" => "video/ogg",
        "txt" | "log" | "py" | "rs" | "go" | "java" | "kt" | "swift" | "c" | "cc" | "cpp"
        | "h" | "hpp" | "cs" | "rb" | "php" | "lua" | "r" | "sql" | "sh" | "bash" | "zsh"
        | "fish" | "ini" | "env" | "conf" | "cfg" | "properties" | "graphql" | "gql"
        | "proto" | "dockerfile" | "makefile" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn is_workspace_html_file(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .as_deref(),
        Some("html" | "htm")
    )
}

fn metadata_mtime_ms(meta: &fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .and_then(|d| i64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

struct AuthorizedWorkspaceTarget {
    storage_key: String,
    epoch: u64,
    canonical_path: PathBuf,
    workspace_root: PathBuf,
    is_directory: bool,
}

async fn authorize_and_resolve_workspace_read(
    state: &Arc<HostSharedState>,
    headers: &HeaderMap,
    agent_id: &str,
    target_path: &str,
) -> Result<AuthorizedWorkspaceTarget, Response> {
    let (storage_key, im_origin, epoch, caller) =
        authenticate_local_session_caller(state, headers).await?;

    let paths = state.paths.clone();
    let dev_root = state.dev_repo_root.clone();
    let owner_id = caller.owner_id;
    let agent_owned = agent_id.to_string();
    let path_owned = target_path.to_string();
    let storage_owned = storage_key.clone();
    let state_bg = state.clone();

    let resolved = tokio::task::spawn_blocking(move || {
        let bundle = resolve_active_bundle(&paths, &storage_owned, dev_root.as_deref())?;
        let out = run_local_admin_sync(
            &paths,
            &bundle,
            &im_origin,
            LocalAdminCommand::ResolveWorkspace,
            Some(&owner_id),
            None,
            Some(&json!({
                "agent_id": agent_owned,
                "target_path": path_owned,
                "mode": "read",
            })),
            Some(&storage_owned),
        )?;
        if !out.ok {
            return Ok::<_, String>(Err(out));
        }
        let cfg = state_bg.host_config.read().unwrap();
        if cfg.context_epoch != epoch {
            return Err("团队连接已变更".to_string());
        }
        let target_str = out.body["resolved_path"]
            .as_str()
            .ok_or_else(|| "Missing resolved_path".to_string())?;
        let root_str = out.body["workspace_root"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| "Missing workspace_root".to_string())?;
        let canonical_path = fs::canonicalize(Path::new(target_str))
            .map_err(|_| "Target file no longer exists on this computer".to_string())?;
        let canonical_root = fs::canonicalize(Path::new(root_str))
            .map_err(|_| "Local workspace directory does not exist".to_string())?;
        if !canonical_path.starts_with(&canonical_root) {
            return Ok(Err(LocalAdminResult {
                ok: false,
                status: 403,
                body: json!({
                    "ok": false,
                    "error_code": "outside_workspace",
                    "detail": "Target path is outside the Agent workspace",
                }),
            }));
        }
        let meta = fs::metadata(&canonical_path)
            .map_err(|_| "Target file no longer exists on this computer".to_string())?;
        let canonical_path = crate::local_node::normalize_windows_verbatim_path(canonical_path);
        let canonical_root = crate::local_node::normalize_windows_verbatim_path(canonical_root);
        Ok(Ok((canonical_path, canonical_root, meta.is_dir())))
    })
    .await
    .map_err(|e| json_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .map_err(|e| json_error(StatusCode::INTERNAL_SERVER_ERROR, e))?;

    match resolved {
        Ok((canonical_path, workspace_root, is_directory)) => Ok(AuthorizedWorkspaceTarget {
            storage_key,
            epoch,
            canonical_path,
            workspace_root,
            is_directory,
        }),
        Err(admin_err) => {
            let status = StatusCode::from_u16(admin_err.status).unwrap_or(StatusCode::BAD_REQUEST);
            Err((status, Json(admin_err.body)).into_response())
        }
    }
}

#[derive(Deserialize)]
pub(super) struct WorkspaceFileMetaBody {
    agent_id: String,
    path: String,
}

pub(super) async fn handle_workspace_file_meta(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<WorkspaceFileMetaBody>,
) -> Response {
    let target = match authorize_and_resolve_workspace_read(&state, &headers, &body.agent_id, &body.path).await {
        Ok(v) => v,
        Err(err) => return err,
    };
    let meta_path = target.canonical_path.clone();
    let Ok(Ok(meta)) = tokio::task::spawn_blocking(move || fs::metadata(&meta_path)).await else {
        return json_error(StatusCode::NOT_FOUND, "Target file no longer exists on this computer");
    };
    let is_directory = meta.is_dir();
    let byte_size = if is_directory { 0i64 } else { i64::try_from(meta.len()).unwrap_or(i64::MAX) };
    let mtime_ms = metadata_mtime_ms(&meta);
    let file_name = target
        .canonical_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file")
        .to_string();
    let relative_path = target
        .canonical_path
        .strip_prefix(&target.workspace_root)
        .ok()
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| file_name.clone());
    let mime_type = if is_directory {
        "inode/directory"
    } else {
        infer_workspace_mime_type(&target.canonical_path)
    };
    let blocked_external_open = !is_directory && is_blocked_desktop_open_path_rs(&target.canonical_path);

    let mut html_preview_url: Option<String> = None;
    if !is_directory
        && meta.is_file()
        && is_workspace_html_file(&target.canonical_path)
        && meta.len() <= WORKSPACE_HTML_PREVIEW_MAX_BYTES
    {
        let token = random_hex_token(24);
        let now = Instant::now();
        let cfg = state.host_config.read().unwrap();
        if cfg.context_epoch != target.epoch {
            return json_error(StatusCode::CONFLICT, "团队连接已变更");
        }
        let mut tickets = state.workspace_html_tickets.lock().unwrap();
        tickets.retain(|_, v| v.expires_at > now);
        while tickets.len() >= WORKSPACE_HTML_TICKET_MAX_ENTRIES {
            if let Some(oldest_key) = tickets
                .iter()
                .min_by_key(|(_, v)| v.expires_at)
                .map(|(k, _)| k.clone())
            {
                tickets.remove(&oldest_key);
            } else {
                break;
            }
        }
        tickets.insert(
            token.clone(),
            LocalWorkspaceHtmlTicket {
                storage_key: target.storage_key,
                epoch: target.epoch,
                canonical_path: target.canonical_path.clone(),
                workspace_root: target.workspace_root.clone(),
                expires_at: now + Duration::from_secs(WORKSPACE_HTML_TICKET_TTL_SECS),
            },
        );
        html_preview_url = Some(format!(
            "/desktop/v1/workspace/html-preview?preview_token={token}"
        ));
    }

    let mut payload = json!({
        "ok": true,
        "file_name": file_name,
        "relative_path": relative_path,
        "resolved_path": crate::local_node::strip_windows_verbatim_prefix(
            &target.canonical_path.to_string_lossy()
        ),
        "is_directory": is_directory,
        "byte_size": byte_size,
        "mtime_ms": mtime_ms,
        "mime_type": mime_type,
        "blocked_external_open": blocked_external_open,
    });
    if let Some(url) = html_preview_url {
        payload["html_preview_url"] = json!(url);
    }
    Json(payload).into_response()
}

#[derive(Deserialize)]
pub(super) struct WorkspaceFileReadBody {
    agent_id: String,
    path: String,
    max_bytes: Option<usize>,
}

pub(super) async fn handle_workspace_file_read(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<WorkspaceFileReadBody>,
) -> Response {
    let target = match authorize_and_resolve_workspace_read(&state, &headers, &body.agent_id, &body.path).await {
        Ok(v) => v,
        Err(err) => return err,
    };
    if target.is_directory {
        return json_error(StatusCode::BAD_REQUEST, "Target path is a directory");
    }
    let limit = body
        .max_bytes
        .unwrap_or(WORKSPACE_FILE_READ_DEFAULT_MAX_BYTES)
        .clamp(1, WORKSPACE_FILE_READ_HARD_MAX_BYTES);
    let canonical_path = target.canonical_path.clone();
    let workspace_root = target.workspace_root.clone();

    let read_res = tokio::task::spawn_blocking(move || -> Result<(Vec<u8>, u64, i64, bool, &'static str), (StatusCode, String)> {
        let verified_target = fs::canonicalize(&canonical_path)
            .map_err(|_| (StatusCode::NOT_FOUND, "Target file no longer exists on this computer".to_string()))?;
        let verified_root = fs::canonicalize(&workspace_root)
            .map_err(|_| (StatusCode::NOT_FOUND, "Local workspace directory does not exist".to_string()))?;
        if !verified_target.starts_with(&verified_root) {
            return Err((StatusCode::FORBIDDEN, "Target path is outside the Agent workspace".to_string()));
        }
        let meta = fs::metadata(&verified_target)
            .map_err(|_| (StatusCode::NOT_FOUND, "Target file no longer exists on this computer".to_string()))?;
        if !meta.is_file() {
            return Err((StatusCode::BAD_REQUEST, "Target path is not a regular file".to_string()));
        }
        let total_bytes = meta.len();
        let mtime_ms = metadata_mtime_ms(&meta);
        let mime_type = infer_workspace_mime_type(&verified_target);
        let file = fs::File::open(&verified_target)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Failed to read file: {e}")))?;
        let mut buf = Vec::with_capacity((total_bytes as usize).min(limit + 1));
        use std::io::Read as _;
        file.take((limit + 1) as u64)
            .read_to_end(&mut buf)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Failed to read file: {e}")))?;
        let truncated = buf.len() > limit;
        if truncated {
            buf.truncate(limit);
        }
        Ok((buf, total_bytes, mtime_ms, truncated, mime_type))
    })
    .await;

    match read_res {
        Ok(Ok((bytes, total_bytes, mtime_ms, truncated, mime_type))) => Response::builder()
            .status(StatusCode::OK)
            .header("content-type", mime_type)
            .header("cache-control", "no-store")
            .header("x-content-type-options", "nosniff")
            .header("x-crewden-total-bytes", total_bytes.to_string())
            .header("x-crewden-mtime-ms", mtime_ms.to_string())
            .header("x-crewden-truncated", if truncated { "true" } else { "false" })
            .body(Body::from(bytes))
            .unwrap(),
        Ok(Err((status, detail))) => json_error(status, detail),
        Err(err) => json_error(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()),
    }
}
