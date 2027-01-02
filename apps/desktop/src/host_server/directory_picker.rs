//! Loopback handler for `POST /desktop/v1/workspace/pick-directory`.
//!
//! Authenticates via the local Desktop session (zero remote IM round-trips), enforces
//! `context_epoch` before and after the OS modal dialog, and holds a dialog-scoped
//! single-flight guard so concurrent clicks never spawn overlapping system panels.

use super::identity::authenticate_local_session_caller;
use super::*;
use crate::directory_picker::{resolve_initial_directory, PickerGuard};
use crate::local_node::normalize_windows_verbatim_path;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct PickDirectoryBody {
    context_epoch: u64,
    #[serde(default)]
    initial_path: Option<String>,
    #[serde(default)]
    title: Option<String>,
}

fn picker_error(status: StatusCode, code: &str, detail: impl Into<String>) -> Response {
    (status, Json(json!({ "code": code, "detail": detail.into() }))).into_response()
}

fn verify_session_unchanged(
    state: &HostSharedState,
    expected_epoch: u64,
    expected_storage_key: &str,
    expected_im_origin: &str,
    expected_user_id: &str,
) -> bool {
    // Preserve global lock order (`host_config` -> `sessions`).
    let config = state.host_config.read().unwrap();
    let sessions = state.sessions.read().unwrap();
    config.context_epoch == expected_epoch
        && config.storage_key() == expected_storage_key
        && config.runtime_im_origin() == expected_im_origin
        && sessions
            .by_origin
            .get(expected_storage_key)
            .is_some_and(|entry| entry.user_id.trim() == expected_user_id)
}

pub(super) async fn handle_workspace_pick_directory(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<PickDirectoryBody>,
) -> Response {
    let (storage_key, im_origin, epoch, caller) =
        match authenticate_local_session_caller(&state, &headers).await {
            Ok(identity) => identity,
            Err(err) => return err,
        };

    if body.context_epoch != epoch {
        return picker_error(
            StatusCode::CONFLICT,
            "desktop_session_changed",
            "桌面会话上下文已变更，请重试",
        );
    }

    let Some(guard) = PickerGuard::try_acquire(&state.directory_picker_active) else {
        return picker_error(
            StatusCode::CONFLICT,
            "directory_picker_busy",
            "目录选择窗口已打开，请先完成或取消当前选择",
        );
    };

    let initial_dir = resolve_initial_directory(body.initial_path.as_deref());
    let rx = state
        .ui_bridge
        .pick_directory(initial_dir, body.title.clone(), guard);

    let outcome = match rx.await {
        Ok(Ok(selected)) => selected,
        Ok(Err(err)) => {
            append_host_log(
                Some(&state.paths),
                "WARN",
                &format!("workspace/pick-directory unavailable: {err}"),
            );
            return picker_error(
                StatusCode::SERVICE_UNAVAILABLE,
                "directory_picker_unavailable",
                "无法打开系统目录选择窗口，请手动输入路径",
            );
        }
        Err(_) => {
            return picker_error(
                StatusCode::SERVICE_UNAVAILABLE,
                "directory_picker_unavailable",
                "系统目录选择窗口意外中断，请手动输入路径",
            );
        }
    };

    if !verify_session_unchanged(&state, epoch, &storage_key, &im_origin, &caller.user_id) {
        return picker_error(
            StatusCode::CONFLICT,
            "desktop_session_changed",
            "桌面会话上下文已变更，已忽略目录选择结果",
        );
    }

    match outcome {
        Some(path) => {
            let normalized = normalize_windows_verbatim_path(path);
            let path_str = normalized.to_string_lossy().into_owned();
            if path_str.trim().is_empty() {
                return Json(json!({ "ok": true, "cancelled": true, "path": Value::Null }))
                    .into_response();
            }
            Json(json!({ "ok": true, "cancelled": false, "path": path_str })).into_response()
        }
        None => {
            Json(json!({ "ok": true, "cancelled": true, "path": Value::Null })).into_response()
        }
    }
}
