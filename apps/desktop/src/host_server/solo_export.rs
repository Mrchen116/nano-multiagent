use super::startup::require_seed_ready;
use super::*;
use std::sync::atomic::{AtomicBool, Ordering};

struct SoloExportGuard {
    active: Arc<AtomicBool>,
}

impl SoloExportGuard {
    fn try_acquire(active: &Arc<AtomicBool>) -> Option<Self> {
        active
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| Self {
                active: Arc::clone(active),
            })
    }
}

impl Drop for SoloExportGuard {
    fn drop(&mut self) {
        self.active.store(false, Ordering::Release);
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct SoloDockerExportBody {
    admin_username: String,
    admin_password: String,
    public_url: String,
}

pub(super) async fn handle_solo_docker_export(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<SoloDockerExportBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    if let Err(err) = require_seed_ready(&state) {
        return err;
    }
    let db_path = state.paths.solo_im_db_path();
    if !db_path.is_file() {
        return json_error(StatusCode::NOT_FOUND, "尚未初始化本机团队数据");
    }
    let admin_username = body.admin_username.trim().to_string();
    let public_url = body.public_url.trim().to_string();
    let admin_password = body.admin_password;
    if admin_username.is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "请填写管理员用户名");
    }
    if admin_password.chars().count() < 8 {
        return json_error(StatusCode::BAD_REQUEST, "管理员登录密码长度至少为 8 位");
    }
    if public_url.is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "请填写服务器访问地址");
    }
    let Some(export_guard) = SoloExportGuard::try_acquire(&state.solo_export_active) else {
        return json_error_code(
            StatusCode::CONFLICT,
            "solo_export_in_progress",
            "已有 Docker 迁移包正在导出，请等待当前导出完成后再试",
        );
    };

    let paths = state.paths.clone();
    let dev_root = state.dev_repo_root.clone();
    let outcome = tokio::task::spawn_blocking(move || -> Result<Response, Response> {
        // Hold the single-flight guard inside the blocking task so client disconnects
        // never release it while `export-migration` is still snapshotting SQLite.
        let _export_guard = export_guard;
        let bundle = resolve_active_bundle(&paths, SOLO_STORAGE_KEY, dev_root.as_deref())
            .map_err(|e| json_error(StatusCode::INTERNAL_SERVER_ERROR, e))?;
        let im_entry = bundle.version_root.join("apps/im-server/lib/main.js");
        if !im_entry.is_file() {
            return Err(json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("当前运行包缺少迁移包导出组件（{}）", im_entry.display()),
            ));
        }
        let exports_dir = paths.exports_dir();
        fs::create_dir_all(&exports_dir).map_err(|e| {
            json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("无法创建迁移包导出目录：{}", e),
            )
        })?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&exports_dir, fs::Permissions::from_mode(0o700));
        }

        let mut cmd = std::process::Command::new(&bundle.node_bin);
        configure_hidden_command(&mut cmd);
        cmd.arg(&im_entry)
            .arg("export-migration")
            .arg("--source-db")
            .arg(&db_path)
            .arg("--output-dir")
            .arg(&exports_dir)
            .env("CREWDEN_DESKTOP_HOME", &paths.desktop_home)
            .env("NANO_INSTALL_ROOT", &paths.nano_install_root)
            .env_remove("IM_SOLO_MODE")
            .env_remove("IM_SOLO_BOOTSTRAP_SECRET")
            .env_remove("IM_SOLO_WATCH_STDIN_EOF")
            .env_remove("IM_SOLO_ALLOW_LAN")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());

        let mut child = cmd.spawn().map_err(|e| {
            json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("无法启动迁移包导出进程：{}", e),
            )
        })?;
        if let Some(mut stdin) = child.stdin.take() {
            let stdin_payload = json!({
                "admin_username": &admin_username,
                "admin_password": &admin_password,
                "public_url": &public_url,
            });
            if serde_json::to_writer(&mut stdin, &stdin_payload).is_err() {
                drop(stdin);
                let _ = child.kill();
                let _ = child.wait();
                return Err(json_error(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "无法向迁移包导出进程写入配置",
                ));
            }
        }
        let output = child.wait_with_output().map_err(|e| {
            json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("等待迁移包导出完成失败：{}", e),
            )
        })?;
        let stdout_str = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let stderr_str = String::from_utf8_lossy(&output.stderr).trim().to_string();

        if let Some(last_line) = stdout_str
            .lines()
            .rev()
            .find(|l| l.trim_start().starts_with('{'))
        {
            if let Ok(parsed) = serde_json::from_str::<Value>(last_line) {
                if parsed["ok"].as_bool() == Some(true) && output.status.success() {
                    let data = parsed
                        .get("data")
                        .filter(|v| v.is_object())
                        .unwrap_or(&parsed);
                    let mut reply = json!({
                        "ok": true,
                        "archive_path": data["archive_path"],
                        "file_name": data["file_name"],
                        "size_bytes": data["size_bytes"],
                        "admin_username": data["admin_username"].as_str().unwrap_or(&admin_username),
                        "public_url": data["public_url"].as_str().unwrap_or(&public_url),
                    });
                    if let Some(notice) = data["security_notice"]
                        .as_str()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        reply["security_notice"] = json!(notice);
                    }
                    if desktop_http::valid_solo_docker_export_reply(&reply) {
                        return Ok(Json(reply).into_response());
                    }
                    return Err(json_error(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "迁移包导出返回结果格式无效",
                    ));
                }
                if parsed["ok"].as_bool() == Some(false) {
                    let status = parsed["status"]
                        .as_u64()
                        .and_then(|s| u16::try_from(s).ok())
                        .and_then(|s| StatusCode::from_u16(s).ok())
                        .unwrap_or(StatusCode::BAD_REQUEST);
                    let detail = parsed["message"]
                        .as_str()
                        .or_else(|| parsed["detail"].as_str())
                        .unwrap_or("导出 Docker 迁移包失败")
                        .to_string();
                    if let Some(code) = parsed["error_code"]
                        .as_str()
                        .or_else(|| parsed["code"].as_str())
                    {
                        return Err((
                            status,
                            Json(json!({ "code": code, "detail": detail })),
                        )
                            .into_response());
                    }
                    return Err(json_error(status, detail));
                }
            }
        }

        let detail = if !stderr_str.is_empty() {
            stderr_str.lines().last().unwrap_or("导出失败").to_string()
        } else {
            format!("迁移包导出进程异常退出（{}）", output.status)
        };
        Err(json_error(StatusCode::INTERNAL_SERVER_ERROR, detail))
    })
    .await;

    match outcome {
        Ok(Ok(resp)) => resp,
        Ok(Err(err_resp)) => err_resp,
        Err(join_err) => json_error(StatusCode::INTERNAL_SERVER_ERROR, join_err.to_string()),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct SoloDockerExportRevealBody {
    file_name: String,
}

fn is_safe_export_archive_filename(file_name: &str) -> bool {
    if file_name.len() <= ".tar.gz".len() || !file_name.ends_with(".tar.gz") {
        return false;
    }
    if file_name.contains('/')
        || file_name.contains('\\')
        || file_name.contains("..")
        || file_name.contains(':')
        || file_name.contains('\0')
    {
        return false;
    }
    let mut comps = Path::new(file_name).components();
    matches!(comps.next(), Some(Component::Normal(_))) && comps.next().is_none()
}

pub(super) async fn handle_solo_docker_export_reveal(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<SoloDockerExportRevealBody>,
) -> Response {
    if let Err(err) = verify_capability_guard(&state, &headers) {
        return err;
    }
    if !is_safe_export_archive_filename(&body.file_name) {
        return json_error(StatusCode::BAD_REQUEST, "无效的迁移包文件名");
    }
    let exports_dir = state.paths.exports_dir();
    let target = exports_dir.join(&body.file_name);
    let is_regular_file = fs::symlink_metadata(&target)
        .map(|meta| meta.file_type().is_file() && !meta.file_type().is_symlink())
        .unwrap_or(false);
    if !is_regular_file {
        return json_error(
            StatusCode::NOT_FOUND,
            "未找到该迁移包文件，可能已被移动或删除",
        );
    }
    let target = crate::local_node::normalize_windows_verbatim_path(target);
    match open_or_reveal_workspace_path(&state.paths, &target, true) {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(err) => json_error(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}
