use super::{normalize_im_origin, StoredSessionsFile, OFFICIAL_IM_ORIGIN};
use serde::{Deserialize, Serialize};
use url::Url;

pub const SOLO_STORAGE_KEY: &str = "solo://local";
pub const DEFAULT_SOLO_IM_PORT: u16 = 18011;
pub const DEFAULT_SOLO_WORKSPACE_LABEL: &str = "本机团队";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceMode {
    #[default]
    Remote,
    Solo,
}

pub type DesktopWorkspaceMode = WorkspaceMode;

/// Machine-local Desktop OS notification popup policy.
///
/// Controls whether eligible background events submit native OS banners/toasts.
/// Unread counts, Windows tray red dot / taskbar highlight, and macOS Dock badge /
/// menu bar red dot remain active regardless of popup mode.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum DesktopNotificationPopupMode {
    #[default]
    All,
    Important,
    None,
}

impl DesktopNotificationPopupMode {
    /// Return the canonical wire representation (`all`, `important`, or `none`).
    pub fn as_str(self) -> &'static str {
        match self {
            Self::All => "all",
            Self::Important => "important",
            Self::None => "none",
        }
    }

    /// Parse a canonical wire mode string strictly without silently defaulting unknown values.
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "all" => Some(Self::All),
            "important" => Some(Self::Important),
            "none" => Some(Self::None),
            _ => None,
        }
    }

    /// Return whether OS popups are currently paused (`none`).
    pub fn is_paused(self) -> bool {
        matches!(self, Self::None)
    }

    /// Normalize a persisted last-active mode so unpausing can never restore `none`.
    pub fn normalize_last_active(self) -> Self {
        match self {
            Self::None => Self::All,
            other => other,
        }
    }

    /// Return whether an eligible Desktop notification `kind` may submit an OS banner/toast.
    ///
    /// Unknown kinds fail quiet under `Important` so future routine events never surprise users.
    pub fn allows_os_popup(self, kind: &str) -> bool {
        match self {
            Self::All => true,
            Self::Important => matches!(kind, "mention" | "chat_permission"),
            Self::None => false,
        }
    }
}

impl WorkspaceMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Solo => "solo",
            Self::Remote => "remote",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct SavedWorkspaceEntry {
    pub storage_key: String,
    pub mode: DesktopWorkspaceMode,
    pub im_origin: String,
    pub label: String,
    pub keep_alive_in_background: bool,
    pub last_used_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lan_im_id: Option<String>,
}

fn default_solo_im_port() -> u16 {
    DEFAULT_SOLO_IM_PORT
}

fn default_display_zoom_percent() -> u16 {
    crate::display_zoom::DEFAULT_DISPLAY_ZOOM_PERCENT
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PendingServerSwitch {
    pub target_origin: String,
    pub is_cleartext_http: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pairing_code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pairing_kind: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PersistedHostConfig {
    pub persisted_port: u16,
    pub im_origin: String,
    pub context_epoch: u64,
    #[serde(default)]
    pub workspace_mode: WorkspaceMode,
    #[serde(default = "default_solo_im_port")]
    pub solo_im_port: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_remote_im_origin: Option<String>,
    #[serde(default)]
    pub solo_lan_enabled: bool,
    #[serde(default)]
    pub solo_tailscale_enabled: bool,
    #[serde(default)]
    pub workspaces_initialized: bool,
    #[serde(default)]
    pub saved_workspaces: Vec<SavedWorkspaceEntry>,
    #[serde(default = "default_display_zoom_percent")]
    pub display_zoom_percent: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_locale: Option<String>,
    #[serde(default)]
    pub notification_popup_mode: DesktopNotificationPopupMode,
    #[serde(default)]
    pub last_active_notification_popup_mode: DesktopNotificationPopupMode,
}

pub(crate) fn is_lan_uuid(id: &str) -> bool {
    uuid::Uuid::parse_str(id)
        .ok()
        .is_some_and(|parsed| parsed.get_version_num() == 4 && parsed.to_string() == id)
}

pub(crate) fn lan_id(key: &str) -> Option<&str> {
    let id = key.strip_prefix("lan://")?;
    is_lan_uuid(id).then_some(id)
}

impl PersistedHostConfig {
    /// Return the verified LAN IM UUID for `key`, whether encoded in `lan://<id>` or backfilled on a legacy workspace entry.
    pub(crate) fn lan_id_for_key<'a>(&'a self, key: &'a str) -> Option<&'a str> {
        if let Some(id) = lan_id(key) {
            return Some(id);
        }
        self.saved_workspaces
            .iter()
            .find(|w| w.storage_key == key)
            .and_then(|w| w.lan_im_id.as_deref())
            .filter(|id| is_lan_uuid(id))
    }

    /// Check whether any saved workspace (optionally excluding `exclude_key`) already owns `id`.
    pub(crate) fn has_lan_id(&self, id: &str, exclude_key: Option<&str>) -> bool {
        self.saved_workspaces.iter().any(|w| {
            exclude_key.is_none_or(|ex| w.storage_key != ex)
                && (lan_id(&w.storage_key) == Some(id) || w.lan_im_id.as_deref() == Some(id))
        })
    }

    pub(crate) fn origin_for_key(&self, key: &str) -> String {
        self.saved_workspaces.iter().find(|w| w.storage_key == key)
            .map(|w| w.im_origin.clone()).unwrap_or_else(|| key.to_string())
    }

    pub fn is_solo(&self) -> bool {
        self.workspace_mode == WorkspaceMode::Solo
    }

    pub fn storage_key(&self) -> String {
        if self.is_solo() {
            SOLO_STORAGE_KEY.to_string()
        } else {
            self.saved_workspaces
                .iter()
                .find(|w| {
                    w.mode == WorkspaceMode::Remote
                        && w.im_origin == self.im_origin
                        && (lan_id(&w.storage_key).is_some()
                            || w.lan_im_id.as_deref().is_some_and(is_lan_uuid))
                })
                .map(|w| w.storage_key.clone())
                .unwrap_or_else(|| self.im_origin.clone())
        }
    }

    /// Always return `http://127.0.0.1:<solo_im_port>`, completely decoupled from foreground `workspace_mode`.
    pub fn solo_runtime_im_origin(&self) -> String {
        let port = if self.solo_im_port > 0 {
            self.solo_im_port
        } else {
            DEFAULT_SOLO_IM_PORT
        };
        format!("http://127.0.0.1:{}", port)
    }

    pub fn runtime_im_origin(&self) -> String {
        if self.is_solo() {
            self.solo_runtime_im_origin()
        } else {
            self.im_origin.clone()
        }
    }

    pub fn default_remote_label(origin: &str) -> String {
        if let Ok(parsed) = Url::parse(origin) {
            if let Some(host) = parsed.host_str() {
                return match parsed.port() {
                    Some(port) => format!("{}:{}", host, port),
                    None => host.to_string(),
                };
            }
        }
        origin.to_string()
    }

    /// Keep `solo://local`'s `im_origin` in `saved_workspaces` synchronized with `solo_im_port`.
    pub fn sync_solo_workspace_origin(&mut self) -> bool {
        let solo_origin = self.solo_runtime_im_origin();
        let mut changed = false;
        for entry in &mut self.saved_workspaces {
            if entry.storage_key == SOLO_STORAGE_KEY && entry.im_origin != solo_origin {
                entry.im_origin = solo_origin.clone();
                changed = true;
            }
        }
        changed
    }

    /// Insert or update a saved workspace entry while preserving its cached name and `keep_alive_in_background`.
    pub fn upsert_workspace(
        &mut self,
        storage_key: &str,
        mode: DesktopWorkspaceMode,
        im_origin: &str,
        default_label: Option<&str>,
        last_used_at: u64,
    ) {
        if let Some(existing) = self
            .saved_workspaces
            .iter_mut()
            .find(|w| w.storage_key == storage_key)
        {
            existing.mode = mode;
            existing.im_origin = im_origin.to_string();
            if last_used_at > existing.last_used_at {
                existing.last_used_at = last_used_at;
            }
            return;
        }
        let label = default_label
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| {
                if mode == WorkspaceMode::Solo {
                    DEFAULT_SOLO_WORKSPACE_LABEL.to_string()
                } else {
                    Self::default_remote_label(im_origin)
                }
            });
        let entry = SavedWorkspaceEntry {
            storage_key: storage_key.to_string(),
            mode,
            im_origin: im_origin.to_string(),
            label,
            keep_alive_in_background: true,
            last_used_at,
            lan_im_id: None,
        };
        if mode == WorkspaceMode::Solo {
            self.saved_workspaces.insert(0, entry);
        } else {
            self.saved_workspaces.push(entry);
        }
    }

    /// Perform one-time migration backfill ONLY when `!self.workspaces_initialized`.
    /// Once `workspaces_initialized == true`, removed remote workspaces are never re-added on restart.
    pub fn ensure_workspaces_initialized(
        &mut self,
        solo_available: bool,
        solo_has_data: bool,
        sessions: &StoredSessionsFile,
        now_epoch: u64,
    ) -> bool {
        if self.workspaces_initialized {
            let mut changed = self.sync_solo_workspace_origin();
            if (self.is_solo() || solo_available || solo_has_data)
                && !self
                    .saved_workspaces
                    .iter()
                    .any(|w| w.storage_key == SOLO_STORAGE_KEY)
            {
                let solo_origin = self.solo_runtime_im_origin();
                let ts = if self.is_solo() {
                    now_epoch
                } else {
                    sessions
                        .by_origin
                        .get(SOLO_STORAGE_KEY)
                        .map(|s| s.updated_at)
                        .unwrap_or(1)
                };
                self.upsert_workspace(
                    SOLO_STORAGE_KEY,
                    WorkspaceMode::Solo,
                    &solo_origin,
                    Some(DEFAULT_SOLO_WORKSPACE_LABEL),
                    ts,
                );
                changed = true;
            }
            return changed;
        }

        let now = now_epoch.max(10);
        if self.is_solo()
            || solo_available
            || solo_has_data
            || sessions.by_origin.contains_key(SOLO_STORAGE_KEY)
        {
            let solo_origin = self.solo_runtime_im_origin();
            let ts = if self.is_solo() {
                now
            } else {
                sessions
                    .by_origin
                    .get(SOLO_STORAGE_KEY)
                    .map(|s| s.updated_at)
                    .unwrap_or(now.saturating_sub(1))
            };
            self.upsert_workspace(
                SOLO_STORAGE_KEY,
                WorkspaceMode::Solo,
                &solo_origin,
                Some(DEFAULT_SOLO_WORKSPACE_LABEL),
                ts,
            );
        }

        if !self.is_solo() {
            if let Ok(norm) = normalize_im_origin(&self.im_origin) {
                self.upsert_workspace(&norm, WorkspaceMode::Remote, &norm, None, now);
            }
        }

        if let Some(last_rem) = self.last_remote_im_origin.clone() {
            if let Ok(norm) = normalize_im_origin(&last_rem) {
                let ts = sessions
                    .by_origin
                    .get(&norm)
                    .map(|s| s.updated_at)
                    .unwrap_or(now.saturating_sub(2));
                self.upsert_workspace(&norm, WorkspaceMode::Remote, &norm, None, ts);
            }
        }

        let mut session_remotes: Vec<(String, u64)> = sessions
            .by_origin
            .iter()
            .filter(|(k, _)| k.as_str() != SOLO_STORAGE_KEY)
            .filter_map(|(k, v)| normalize_im_origin(k).ok().map(|norm| (norm, v.updated_at)))
            .collect();
        session_remotes.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        for (norm, updated_at) in session_remotes {
            self.upsert_workspace(&norm, WorkspaceMode::Remote, &norm, None, updated_at.max(1));
        }

        self.workspaces_initialized = true;
        true
    }

    pub fn update_workspace(
        &mut self,
        storage_key: &str,
        keep_alive_in_background: Option<bool>,
    ) -> Result<SavedWorkspaceEntry, (u16, String)> {
        let key = if lan_id(storage_key).is_some() { storage_key.to_string() } else if storage_key == SOLO_STORAGE_KEY {
            SOLO_STORAGE_KEY.to_string()
        } else {
            normalize_im_origin(storage_key).map_err(|msg| (400, msg))?
        };
        if !self.saved_workspaces.iter().any(|w| w.storage_key == key) {
            if key == SOLO_STORAGE_KEY {
                let solo_origin = self.solo_runtime_im_origin();
                self.upsert_workspace(
                    SOLO_STORAGE_KEY,
                    WorkspaceMode::Solo,
                    &solo_origin,
                    Some(DEFAULT_SOLO_WORKSPACE_LABEL),
                    1,
                );
            } else if self.storage_key() == key {
                self.upsert_workspace(&key, WorkspaceMode::Remote, &key, None, 1);
            } else {
                return Err((404, "未找到该团队".to_string()));
            }
        }
        let entry = self
            .saved_workspaces
            .iter_mut()
            .find(|w| w.storage_key == key)
            .ok_or_else(|| (404, "未找到该团队".to_string()))?;
        if let Some(keep_alive) = keep_alive_in_background {
            entry.keep_alive_in_background = keep_alive;
        }
        Ok(entry.clone())
    }

    pub fn remove_remote_workspace(&mut self, storage_key: &str) -> Result<(), (u16, String)> {
        if storage_key.trim() == SOLO_STORAGE_KEY {
            return Err((400, "本机团队为内置团队，不支持移除".to_string()));
        }
        let key = normalize_im_origin(storage_key)
            .unwrap_or_else(|_| storage_key.trim().to_string());
        if self.storage_key() == key || self.storage_key() == storage_key.trim() {
            return Err((409, "当前正在使用该空间，请先切换到其他空间后再移除".to_string()));
        }
        let prev_len = self.saved_workspaces.len();
        self.saved_workspaces
            .retain(|w| w.storage_key != key && w.storage_key != storage_key.trim());
        if self.saved_workspaces.len() == prev_len {
            return Err((404, "未找到该团队".to_string()));
        }
        if !self.is_solo() {
            self.last_remote_im_origin = Some(self.im_origin.clone());
        } else {
            self.last_remote_im_origin = self
                .saved_workspaces
                .iter()
                .filter(|w| w.mode == WorkspaceMode::Remote)
                .max_by_key(|w| w.last_used_at)
                .map(|w| w.im_origin.clone());
        }
        Ok(())
    }

    pub fn workspace_keep_alive(&self, storage_key: &str) -> bool {
        self.saved_workspaces
            .iter()
            .find(|w| w.storage_key == storage_key)
            .map(|w| w.keep_alive_in_background)
            .unwrap_or(true)
    }

    pub fn should_keep_solo_running(&self, solo_db_exists: bool) -> bool {
        self.is_solo()
            || (solo_db_exists
                && self
                    .saved_workspaces
                    .iter()
                    .any(|w| w.storage_key == SOLO_STORAGE_KEY && w.keep_alive_in_background))
    }
}

impl Default for PersistedHostConfig {
    fn default() -> Self {
        let preset = std::env::var("CREWDEN_DEFAULT_IM_ORIGIN")
            .ok()
            .and_then(|v| normalize_im_origin(&v).ok());
        let default_origin = preset
            .clone()
            .unwrap_or_else(|| OFFICIAL_IM_ORIGIN.to_string());
        Self {
            persisted_port: 0,
            im_origin: default_origin,
            context_epoch: 1,
            workspace_mode: WorkspaceMode::Remote,
            solo_im_port: DEFAULT_SOLO_IM_PORT,
            last_remote_im_origin: preset,
            solo_lan_enabled: false,
            solo_tailscale_enabled: false,
            workspaces_initialized: false,
            saved_workspaces: Vec::new(),
            display_zoom_percent: default_display_zoom_percent(),
            display_locale: None,
            notification_popup_mode: DesktopNotificationPopupMode::All,
            last_active_notification_popup_mode: DesktopNotificationPopupMode::All,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::StoredSessionEntry;

    #[test]
    fn workspaces_migration_backfills_once_and_never_resurrects_removed_remotes() {
        let mut sessions = StoredSessionsFile::default();
        sessions.by_origin.insert(
            "https://team-a.example.com".to_string(),
            StoredSessionEntry {
                user_id: "u-a".into(),
                owner_id: "u-a".into(),
                username: "alice".into(),
                refresh_token: "ref-a".into(),
                updated_at: 100,
                cached_user: None,
            },
        );
        sessions.by_origin.insert(
            "https://team-b.example.com".to_string(),
            StoredSessionEntry {
                user_id: "u-b".into(),
                owner_id: "u-b".into(),
                username: "bob".into(),
                refresh_token: "ref-b".into(),
                updated_at: 200,
                cached_user: None,
            },
        );

        let mut cfg = PersistedHostConfig {
            persisted_port: 19000,
            im_origin: "http://127.0.0.1:18019".into(),
            context_epoch: 1,
            workspace_mode: WorkspaceMode::Solo,
            solo_im_port: 18019,
            last_remote_im_origin: Some("https://team-b.example.com".into()),
            solo_lan_enabled: false,
            solo_tailscale_enabled: false,
            workspaces_initialized: false,
            saved_workspaces: Vec::new(),
            display_zoom_percent: 100,
            display_locale: None,
            notification_popup_mode: DesktopNotificationPopupMode::All,
            last_active_notification_popup_mode: DesktopNotificationPopupMode::All,
        };

        assert!(cfg.ensure_workspaces_initialized(true, true, &sessions, 300));
        assert!(cfg.workspaces_initialized);
        assert_eq!(cfg.saved_workspaces.len(), 3);
        assert_eq!(cfg.saved_workspaces[0].storage_key, SOLO_STORAGE_KEY);
        assert_eq!(cfg.saved_workspaces[0].label, "本机团队");
        assert!(cfg.saved_workspaces.iter().all(|w| w.keep_alive_in_background));

        // Cannot remove built-in Solo workspace or currently active foreground workspace.
        assert_eq!(
            cfg.remove_remote_workspace(SOLO_STORAGE_KEY).unwrap_err().0,
            400
        );

        // Removing team-b updates last_remote_im_origin to most recent remaining remote (team-a).
        cfg.remove_remote_workspace("https://team-b.example.com").unwrap();
        assert_eq!(
            cfg.last_remote_im_origin.as_deref(),
            Some("https://team-a.example.com")
        );

        // Even if sessions still contained team-b on a hypothetical crash before session flush,
        // restarting with `workspaces_initialized == true` MUST NEVER resurrect team-b!
        assert!(!cfg.ensure_workspaces_initialized(true, true, &sessions, 400));
        assert!(
            !cfg.saved_workspaces
                .iter()
                .any(|w| w.storage_key == "https://team-b.example.com")
        );

        // Removing the last remaining remote workspace clears `last_remote_im_origin` to None.
        cfg.remove_remote_workspace("https://team-a.example.com").unwrap();
        assert_eq!(cfg.last_remote_im_origin, None);

        // Switch foreground to Remote -> `solo_runtime_im_origin()` stays decoupled from foreground `im_origin`!
        cfg.workspace_mode = WorkspaceMode::Remote;
        cfg.im_origin = "https://team-c.example.com".into();
        cfg.upsert_workspace(
            "https://team-c.example.com",
            WorkspaceMode::Remote,
            "https://team-c.example.com",
            None,
            500,
        );
        assert_eq!(cfg.solo_runtime_im_origin(), "http://127.0.0.1:18019");
        assert_eq!(cfg.runtime_im_origin(), "https://team-c.example.com");
        assert_eq!(
            cfg.remove_remote_workspace("https://team-c.example.com")
                .unwrap_err()
                .0,
            409
        );
        assert!(cfg.should_keep_solo_running(true));
        assert!(!cfg.should_keep_solo_running(false));
        cfg.update_workspace(SOLO_STORAGE_KEY, Some(false)).unwrap();
        assert!(!cfg.should_keep_solo_running(true));
    }
}
