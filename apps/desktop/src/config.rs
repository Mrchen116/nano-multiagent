use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::PathBuf;

mod bridge;
mod defaults;
mod diagnostics;
mod origin;
mod paths;
mod storage;
mod workspace;

pub use bridge::{local_node_bridge_endpoint, local_node_bridge_endpoint_for_platform};
pub use defaults::{
    resolve_default_im_origin, resolve_preset_default_im_origin, resolve_usage_distribution,
    DesktopDefaultsFile,
};
pub use diagnostics::{
    append_host_log, show_fatal_startup_dialog, show_fatal_startup_dialog_async,
};
pub(crate) use diagnostics::{
    read_file_tail_utf8, rotate_log_if_needed, show_error_dialog, MAX_LOG_BYTES,
};
pub(crate) use origin::parse_notification_link;
pub use origin::{
    classify_deep_link_connect, classify_deep_link_oauth, classify_im_origin,
    is_valid_desktop_oauth_nonce, normalize_im_origin, parse_deep_link_origin,
    sanitize_oauth_return_to, DeepLinkConnectOutcome, DeepLinkOAuthOutcome, ImOriginSecurity,
    OFFICIAL_IM_ORIGIN,
};
pub use paths::{home_dir, DesktopPaths};
pub(crate) use paths::{prev_log_path, strip_windows_verbatim_prefix};
pub use storage::{
    append_private_jsonl, cleanup_stale_temp_files, write_private_json, InstanceLock,
};
pub(crate) use workspace::{is_lan_uuid, lan_id};
pub use workspace::{
    DesktopNotificationPopupMode, DesktopWorkspaceMode, PendingServerSwitch, PersistedHostConfig,
    SavedWorkspaceEntry, WorkspaceMode, DEFAULT_SOLO_IM_PORT, DEFAULT_SOLO_WORKSPACE_LABEL,
    SOLO_STORAGE_KEY,
};

#[derive(Debug, Clone, Default)]
pub struct DesktopCliOptions {
    pub isolated_root: Option<PathBuf>,
    pub background: bool,
    pub stop: bool,
    pub headless_host: bool,
    pub prepare_seed: bool,
    pub im_origin: Option<String>,
    pub deep_link_url: Option<String>,
    pub seed_archives_dir: Option<PathBuf>,
    pub dev_repo_root: Option<PathBuf>,
}

impl DesktopCliOptions {
    /// Return true for non-interactive CLI invocations that must never block on a modal OS dialog.
    pub fn is_unattended(&self) -> bool {
        self.prepare_seed || self.stop || self.headless_host
    }

    /// Inspect raw CLI arguments for unattended flags even when argument parsing fails.
    pub fn has_unattended_flag<S: AsRef<str>>(args: &[S]) -> bool {
        args.iter().skip(1).any(|arg| {
            matches!(
                arg.as_ref(),
                "--prepare-seed" | "--stop" | "--headless-host"
            )
        })
    }

    pub fn parse_from<I, S>(args: I) -> Result<Self, String>
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        let mut opts = DesktopCliOptions::default();
        let vec: Vec<String> = args.into_iter().map(Into::into).collect();
        let mut idx = 1;
        while idx < vec.len() {
            let arg = &vec[idx];
            match arg.as_str() {
                "--isolated-root" => {
                    idx += 1;
                    let val = vec
                        .get(idx)
                        .ok_or_else(|| "--isolated-root requires a directory path".to_string())?;
                    opts.isolated_root = Some(PathBuf::from(val));
                }
                "--background" => {
                    opts.background = true;
                }
                "--stop" => {
                    opts.stop = true;
                }
                "--prepare-seed" => opts.prepare_seed = true,
                "--headless-host" => {
                    opts.headless_host = true;
                }
                "--im-origin" => {
                    idx += 1;
                    let val = vec
                        .get(idx)
                        .ok_or_else(|| "--im-origin requires an HTTP(S) URL".to_string())?;
                    opts.im_origin = Some(normalize_im_origin(val)?);
                }
                "--seed-archives-dir" => {
                    idx += 1;
                    let val = vec
                        .get(idx)
                        .ok_or_else(|| "--seed-archives-dir requires a path".to_string())?;
                    opts.seed_archives_dir = Some(PathBuf::from(val));
                }
                "--dev-repo-root" => {
                    idx += 1;
                    let val = vec
                        .get(idx)
                        .ok_or_else(|| "--dev-repo-root requires a path".to_string())?;
                    opts.dev_repo_root = Some(PathBuf::from(val));
                }
                other
                    if other
                        .get(..18)
                        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("crewden-desktop://")) =>
                {
                    opts.deep_link_url = Some(other.to_string());
                }
                _ => {}
            }
            idx += 1;
        }
        Ok(opts)
    }
}

pub fn current_desktop_platform_id() -> &'static str {
    if cfg!(target_os = "windows") {
        "win32-x64"
    } else {
        "darwin-arm64"
    }
}

pub fn random_hex_token(bytes_len: usize) -> String {
    let mut buf = vec![0u8; bytes_len];
    rand::thread_rng().fill_bytes(&mut buf);
    hex_encode(&buf)
}

pub fn hex_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push_str(&format!("{:02x}", b));
    }
    out
}

pub fn sha256_hex(input: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input);
    hex_encode(&hasher.finalize())
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HostRuntimeStateFile {
    pub pid: u32,
    pub port: u16,
    pub ready: bool,
    #[serde(default = "default_true")]
    pub host_ready: bool,
    #[serde(default = "default_true")]
    pub seed_ready: bool,
    pub im_origin: String,
    pub reload_token: String,
    pub boot_nonce: String,
    #[serde(default)]
    pub workspace_mode: WorkspaceMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub solo_startup_state: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub solo_startup_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredSessionEntry {
    pub user_id: String,
    pub owner_id: String,
    pub username: String,
    pub refresh_token: String,
    pub updated_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cached_user: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct StoredSessionsFile {
    pub by_origin: HashMap<String, StoredSessionEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdaterPrefsFile {
    #[serde(default = "default_true")]
    pub auto_update: bool,
}

impl Default for UpdaterPrefsFile {
    fn default() -> Self {
        Self { auto_update: true }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DesktopUiOriginPointer {
    pub version: String,
    pub sha256: String,
    pub version_root: String,
    pub updated_at_epoch: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DesktopUiActiveFile {
    #[serde(default)]
    pub origins: HashMap<String, DesktopUiOriginPointer>,
    #[serde(default)]
    pub previous_ui: HashMap<String, DesktopUiOriginPointer>,
    #[serde(default)]
    pub just_updated: HashMap<String, String>,
    #[serde(default)]
    pub rollback_blocked: HashMap<String, String>,
    #[serde(default)]
    pub deferred_auto: HashMap<String, String>,
}
