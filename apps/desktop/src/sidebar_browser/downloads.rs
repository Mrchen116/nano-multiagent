//! Download filename sanitization (including Windows reserved device names) and state machine
//! helpers for Desktop sidebar browser downloads.

use super::{SidebarBrowserManager, TrackedDownload, SIDEBAR_WEBVIEW_PREFIX};
use crate::local_node::open_or_reveal_workspace_path;
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::Manager;

/// Outcome of attempting to cancel a native browser download on the UI main thread.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DownloadCancelOutcome {
    /// Native cancel was initiated on an active in-progress download.
    CancelInitiated,
    /// Download had already completed before cancel reached the native engine.
    AlreadyCompleted,
    /// Download was no longer active in the native engine.
    NotActive,
}

/// Returns `true` when a download status is terminal and must not be overwritten.
pub fn is_terminal_download_status(status: &str) -> bool {
    matches!(status, "completed" | "cancelled" | "failed")
}

/// Returns `true` if `segment` (after trimming trailing spaces/dots) matches a Windows
/// reserved DOS device name (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`).
pub fn is_windows_reserved_device_name(segment: &str) -> bool {
    let trimmed = segment.trim_end_matches(|c: char| c == ' ' || c == '.');
    if trimmed.is_empty() {
        return false;
    }
    let upper = trimmed.to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

/// Sanitize a suggested filename and generate a unique non-overwriting destination inside OS Downloads.
pub fn unique_downloads_destination(suggested: &str) -> Result<(String, PathBuf), String> {
    let base_dir = dirs::download_dir()
        .or_else(|| dirs::home_dir().map(|h| h.join("Downloads")))
        .ok_or_else(|| "无法确定系统下载目录".to_string())?;
    fs::create_dir_all(&base_dir).map_err(|e| format!("无法准备系统下载目录: {e}"))?;
    unique_path_in_dir(&base_dir, suggested)
}

/// Sanitize `suggested` against path traversal, illegal filesystem characters, trailing
/// spaces/dots, and Windows reserved device names, then choose a non-colliding path in `base_dir`.
pub fn unique_path_in_dir(base_dir: &Path, suggested: &str) -> Result<(String, PathBuf), String> {
    // Split on both POSIX and Windows separators so Windows paths are stripped to their leaf on all OSes.
    let raw_leaf = suggested
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("download")
        .trim();
    let sanitized: String = raw_leaf
        .chars()
        .map(|c| {
            if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect();
    let sanitized = sanitized.trim_matches(|c: char| c == '.' || c.is_whitespace());
    let mut clean_name = if sanitized.is_empty() {
        "download".to_string()
    } else {
        sanitized.to_string()
    };

    // Windows treats any filename whose first dot-separated segment is a DOS device name
    // (e.g. `CON`, `nul.txt`, `COM1 .tar.gz`) as a special device rather than a regular file.
    let first_segment = clean_name.split('.').next().unwrap_or("");
    if is_windows_reserved_device_name(first_segment) {
        clean_name = format!("_{clean_name}");
    }

    let candidate = base_dir.join(&clean_name);
    if !candidate.exists() {
        return Ok((clean_name, candidate));
    }

    let path_obj = Path::new(&clean_name);
    let raw_stem = path_obj
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("download");
    let stem = raw_stem.trim_end_matches(|c: char| c == ' ' || c == '.');
    let stem = if stem.is_empty() { "download" } else { stem };
    let ext = path_obj
        .extension()
        .and_then(|s| s.to_str())
        .map(|e| e.trim_end_matches(|c: char| c == ' ' || c == '.'));
    for n in 1..=9999 {
        let numbered = match ext {
            Some(e) if !e.is_empty() => format!("{stem} ({n}).{e}"),
            _ => format!("{stem} ({n})"),
        };
        let next = base_dir.join(&numbered);
        if !next.exists() {
            return Ok((numbered, next));
        }
    }
    Err("下载目录存在过多同名文件".into())
}

impl SidebarBrowserManager {
    pub fn register_download(&self, dl: TrackedDownload) {
        let payload = json!({
            "type": "download_updated",
            "download_id": dl.download_id,
            "tab_id": dl.tab_id,
            "file_name": dl.file_name,
            "status": dl.status,
            "received_bytes": dl.received_bytes,
            "total_bytes": dl.total_bytes,
        });
        self.inner
            .lock()
            .unwrap()
            .downloads
            .insert(dl.download_id.clone(), dl);
        self.emit_event(payload);
    }

    pub fn update_download_progress(
        &self,
        download_id: &str,
        status: &str,
        received_bytes: u64,
        total_bytes: Option<u64>,
        error: Option<&str>,
    ) {
        let payload = {
            let mut guard = self.inner.lock().unwrap();
            let Some(dl) = guard.downloads.get_mut(download_id) else {
                return;
            };
            if is_terminal_download_status(&dl.status) {
                return;
            }
            if dl.status == "cancelling" && status == "downloading" {
                return;
            }
            dl.status = status.to_string();
            dl.received_bytes = received_bytes;
            if total_bytes.is_some() {
                dl.total_bytes = total_bytes;
            }
            json!({
                "type": "download_updated",
                "download_id": dl.download_id,
                "tab_id": dl.tab_id,
                "file_name": dl.file_name,
                "status": dl.status,
                "received_bytes": dl.received_bytes,
                "total_bytes": dl.total_bytes,
                "error": error,
            })
        };
        self.emit_event(payload);
    }

    /// Finalize a cancelled download AFTER the native engine has confirmed cancellation and
    /// released its file handle, removing any partial artifact without risking completed files.
    pub fn finalize_download_cancelled(&self, download_id: &str, received_bytes: Option<u64>) {
        let (dest_path, payload) = {
            let mut guard = self.inner.lock().unwrap();
            let Some(dl) = guard.downloads.get_mut(download_id) else {
                return;
            };
            if is_terminal_download_status(&dl.status) {
                return;
            }
            dl.status = "cancelled".to_string();
            if let Some(rec) = received_bytes {
                dl.received_bytes = rec;
            }
            let payload = json!({
                "type": "download_updated",
                "download_id": dl.download_id,
                "tab_id": dl.tab_id,
                "file_name": dl.file_name,
                "status": dl.status,
                "received_bytes": dl.received_bytes,
                "total_bytes": dl.total_bytes,
                "error": Value::Null,
            });
            (dl.dest_path.clone(), payload)
        };
        let _ = fs::remove_file(&dest_path);
        self.emit_event(payload);
    }

    pub fn handle_download_action(
        self: &Arc<Self>,
        download_id: &str,
        action: &str,
        storage_key: &str,
        user_id: &str,
    ) -> Result<(), (u16, &'static str, String)> {
        let dl = {
            let guard = self.inner.lock().unwrap();
            guard
                .downloads
                .get(download_id)
                .filter(|d| d.storage_key == storage_key && d.user_id == user_id)
                .cloned()
        }
        .ok_or_else(|| (404, "download_missing", "未找到对应下载记录".to_string()))?;

        match action {
            "reveal" => {
                if !dl.dest_path.exists() {
                    return Err((404, "download_missing", "已下载文件已被移动或删除".into()));
                }
                open_or_reveal_workspace_path(&self.paths, &dl.dest_path, true)
                    .map_err(|e| (500, "desktop_launch_failed", e))
            }
            "cancel" => {
                let app = {
                    let mut guard = self.inner.lock().unwrap();
                    let Some(entry) = guard
                        .downloads
                        .get_mut(download_id)
                        .filter(|d| d.storage_key == storage_key && d.user_id == user_id)
                    else {
                        return Err((404, "download_missing", "未找到对应下载记录".to_string()));
                    };
                    match entry.status.as_str() {
                        "cancelled" | "cancelling" => return Ok(()),
                        "completed" | "failed" => {
                            return Err((
                                409,
                                "download_already_finished",
                                "下载已结束，无法取消".into(),
                            ));
                        }
                        _ => {
                            entry.status = "cancelling".to_string();
                        }
                    }
                    guard.app.clone()
                };
                let Some(app_ref) = app else {
                    self.finalize_download_cancelled(download_id, None);
                    return Ok(());
                };
                #[cfg(target_os = "macos")]
                let outcome = super::macos::cancel_download(&app_ref, self.clone(), download_id);
                #[cfg(target_os = "windows")]
                let outcome = super::windows::cancel_download(&app_ref, self.clone(), download_id);
                #[cfg(not(any(target_os = "macos", target_os = "windows")))]
                let outcome = {
                    let _ = app_ref;
                    self.finalize_download_cancelled(download_id, None);
                    Ok(DownloadCancelOutcome::CancelInitiated)
                };
                match outcome {
                    Ok(DownloadCancelOutcome::CancelInitiated) => Ok(()),
                    Ok(DownloadCancelOutcome::AlreadyCompleted) => {
                        let snapshot = self
                            .inner
                            .lock()
                            .unwrap()
                            .downloads
                            .get(download_id)
                            .map(|d| (d.received_bytes, d.total_bytes));
                        if let Some((rec, total)) = snapshot {
                            self.update_download_progress(
                                download_id,
                                "completed",
                                rec,
                                total.or(Some(rec)),
                                None,
                            );
                        }
                        Err((409, "download_already_finished", "下载已完成，无法取消".into()))
                    }
                    Ok(DownloadCancelOutcome::NotActive) => {
                        let current_status = self
                            .inner
                            .lock()
                            .unwrap()
                            .downloads
                            .get(download_id)
                            .map(|d| d.status.clone());
                        if matches!(current_status.as_deref(), Some("completed" | "failed")) {
                            return Err((
                                409,
                                "download_already_finished",
                                "下载已结束，无法取消".into(),
                            ));
                        }
                        Ok(())
                    }
                    Err(e) => {
                        let mut guard = self.inner.lock().unwrap();
                        if let Some(entry) = guard.downloads.get_mut(download_id) {
                            if entry.status == "cancelling" {
                                entry.status = "downloading".to_string();
                            }
                        }
                        Err((500, "download_cancel_failed", e))
                    }
                }
            }
            "retry" => {
                let app = self.inner.lock().unwrap().app.clone();
                let label = format!("{SIDEBAR_WEBVIEW_PREFIX}{}", dl.tab_id);
                let Some(app) = app else {
                    return Err((409, "download_retry_unavailable", "窗口不可用".into()));
                };
                if app.get_webview(&label).is_none() {
                    return Err((
                        409,
                        "download_retry_unavailable",
                        "原网页标签已关闭，请在浏览器中重新下载".into(),
                    ));
                }
                #[cfg(target_os = "macos")]
                super::macos::retry_download(&app, &label, &dl.source_url)
                    .map_err(|e| (500, "download_retry_failed", e))?;
                #[cfg(target_os = "windows")]
                super::windows::retry_download(&app, &label, &dl.source_url)
                    .map_err(|e| (500, "download_retry_failed", e))?;
                Ok(())
            }
            _ => Err((400, "download_invalid", "不支持的下载操作".into())),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn unique_path_in_dir_prefixes_windows_reserved_device_names_and_trims_trailing_chars() {
        let dir = TempDir::new().unwrap();
        for (raw, expected) in [
            ("CON", "_CON"),
            ("nul.txt", "_nul.txt"),
            ("COM1.tar.gz", "_COM1.tar.gz"),
            ("LPT9 .pdf", "_LPT9 .pdf"),
            ("aux.", "_aux"),
            (r"C:\Temp\PRN.log", "_PRN.log"),
            ("report.pdf   ", "report.pdf"),
            ("...report.pdf...", "report.pdf"),
        ] {
            let (name, path) = unique_path_in_dir(dir.path(), raw).unwrap();
            assert_eq!(name, expected, "raw={raw:?}");
            assert_eq!(path, dir.path().join(expected));
        }
    }

    #[test]
    fn unique_path_in_dir_numbers_duplicates_cleanly_for_reserved_and_spaced_stems() {
        let dir = TempDir::new().unwrap();
        let (n1, p1) = unique_path_in_dir(dir.path(), "CON.txt").unwrap();
        assert_eq!(n1, "_CON.txt");
        fs::write(&p1, b"first").unwrap();

        let (n2, p2) = unique_path_in_dir(dir.path(), "CON.txt").unwrap();
        assert_eq!(n2, "_CON (1).txt");
        assert_eq!(p2, dir.path().join("_CON (1).txt"));

        let (s1, sp1) = unique_path_in_dir(dir.path(), "draft .txt").unwrap();
        fs::write(&sp1, b"first").unwrap();
        assert_eq!(s1, "draft .txt");
        let (s2, _) = unique_path_in_dir(dir.path(), "draft .txt").unwrap();
        assert_eq!(s2, "draft (1).txt");
    }

    #[test]
    fn terminal_download_status_classification_matches_contract() {
        assert!(is_terminal_download_status("completed"));
        assert!(is_terminal_download_status("cancelled"));
        assert!(is_terminal_download_status("failed"));
        assert!(!is_terminal_download_status("downloading"));
        assert!(!is_terminal_download_status("cancelling"));
    }
}
