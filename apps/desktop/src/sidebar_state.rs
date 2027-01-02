//! Desktop right-sidebar persistence, URL/port security guards, partition rotation, and event tickets.

use crate::config::{sha256_hex, write_private_json, DesktopPaths};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::net::IpAddr;
use std::path::PathBuf;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::broadcast;
use url::Url;
use uuid::Uuid;

pub const MAX_RECENT_URLS: usize = 30;
pub const SIDEBAR_TICKET_TTL: Duration = Duration::from_secs(20);

const SENSITIVE_QUERY_KEYS: &[&str] = &[
    "token",
    "access_token",
    "id_token",
    "refresh_token",
    "code",
    "auth",
    "key",
    "api_key",
    "apikey",
    "secret",
    "password",
    "passwd",
    "pwd",
    "session",
    "session_id",
    "sid",
    "jwt",
    "sig",
    "signature",
    "credential",
    "x-amz-signature",
    "x-amz-credential",
];

const BLOCKED_DANGEROUS_SCHEMES: &[&str] = &[
    "file",
    "javascript",
    "data",
    "blob",
    "vbscript",
    "about",
    "chrome",
    "edge",
    "tauri",
    "asset",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SidebarLinkOpenMode {
    Sidebar,
    External,
}

impl Default for SidebarLinkOpenMode {
    fn default() -> Self {
        Self::Sidebar
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SidebarSearchEngine {
    Google,
    Bing,
    Duckduckgo,
    Baidu,
}

impl Default for SidebarSearchEngine {
    fn default() -> Self {
        Self::Google
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct SidebarPreferences {
    #[serde(default)]
    pub link_open_mode: SidebarLinkOpenMode,
    #[serde(default)]
    pub search_engine: SidebarSearchEngine,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SidebarPersistedTab {
    pub tab_id: String,
    pub url: String,
    pub title: String,
    pub favicon_url: Option<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SidebarConversationTabs {
    pub conversation_id: String,
    pub tabs: Vec<SidebarPersistedTab>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SidebarRecentEntry {
    pub url: String,
    pub title: String,
    pub host: String,
    pub favicon_url: Option<String>,
    pub last_visited_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SidebarAudioItem {
    pub tab_id: String,
    pub conversation_id: String,
    pub is_playing: bool,
    pub is_muted: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SidebarAccountStateFile {
    #[serde(default)]
    pub conversations: Vec<SidebarConversationTabs>,
    #[serde(default)]
    pub recent_urls: Vec<SidebarRecentEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SidebarPartitionEntry {
    pub storage_key: String,
    pub user_id: String,
    pub partition_uuid: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SidebarPartitionsFile {
    #[serde(default)]
    pub entries: HashMap<String, SidebarPartitionEntry>,
    #[serde(default)]
    pub pending_cleanup_uuids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SidebarUrlDecision {
    Allow(Url),
    ExternalScheme { scheme: String, raw: String },
    BlockedInternalPort(u16),
    RejectedScheme(String),
    InvalidUrl(String),
}

#[derive(Debug, Clone)]
pub struct SidebarEventsTicket {
    pub storage_key: String,
    pub user_id: String,
    pub epoch: u64,
    pub expires_at: Instant,
}

#[derive(Debug, Clone)]
pub struct SidebarTerminalTicket {
    pub session_id: String,
    pub storage_key: String,
    pub user_id: String,
    pub epoch: u64,
    pub expires_at: Instant,
}

pub fn now_unix_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Deterministic privacy-safe filename key for a `(storage_key, user_id)` pair.
pub fn account_scope_hash(storage_key: &str, user_id: &str) -> String {
    sha256_hex(format!("{storage_key}\0{user_id}").as_bytes())
}

/// Return true if a URL should be excluded from persisted "Recent" entries for privacy.
pub fn is_privacy_filtered_url(raw: &str) -> bool {
    let Ok(parsed) = Url::parse(raw.trim()) else {
        return true;
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return true;
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return true;
    }
    for (key, _) in parsed.query_pairs() {
        let lower = key.to_ascii_lowercase();
        if SENSITIVE_QUERY_KEYS.iter().any(|blocked| *blocked == lower) {
            return true;
        }
    }
    if let Some(fragment) = parsed.fragment() {
        for pair in fragment.split('&') {
            if let Some((k, _)) = pair.split_once('=') {
                let lower = k.trim().to_ascii_lowercase();
                if SENSITIVE_QUERY_KEYS.iter().any(|blocked| *blocked == lower) {
                    return true;
                }
            }
        }
    }
    false
}

/// Check whether a parsed URL host resolves to a local loopback interface.
pub fn is_loopback_host(url: &Url) -> bool {
    let Some(host) = url.host_str() else {
        return false;
    };
    let lower = host.trim_matches(|c| c == '[' || c == ']').to_ascii_lowercase();
    if lower == "localhost" || lower.ends_with(".localhost") {
        return true;
    }
    if let Ok(ip) = lower.parse::<IpAddr>() {
        return ip.is_loopback() || ip.is_unspecified();
    }
    false
}

/// Validate a URL for sidebar browser navigation, allowing ordinary localhost while blocking internal host/Solo ports and unsafe schemes.
pub fn validate_sidebar_url(
    raw: &str,
    bootstrap_port: u16,
    blocked_solo_ports: &[u16],
) -> SidebarUrlDecision {
    let trimmed = raw.trim();
    let Ok(parsed) = Url::parse(trimmed) else {
        return SidebarUrlDecision::InvalidUrl("无效的网址格式".into());
    };
    let scheme = parsed.scheme().to_ascii_lowercase();
    if matches!(scheme.as_str(), "http" | "https") {
        if is_loopback_host(&parsed) {
            let port = parsed.port_or_known_default().unwrap_or(0);
            if port == bootstrap_port || blocked_solo_ports.contains(&port) {
                return SidebarUrlDecision::BlockedInternalPort(port);
            }
        }
        return SidebarUrlDecision::Allow(parsed);
    }
    if BLOCKED_DANGEROUS_SCHEMES.contains(&scheme.as_str()) {
        return SidebarUrlDecision::RejectedScheme(scheme);
    }
    // External desktop application schemes (e.g. mailto:, tel:, slack:, vscode:) are surfaced via a top prompt banner.
    if scheme
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
    {
        return SidebarUrlDecision::ExternalScheme {
            scheme,
            raw: trimmed.to_string(),
        };
    }
    SidebarUrlDecision::RejectedScheme(scheme)
}

pub struct SidebarStore {
    desktop_home: PathBuf,
    preferences: SidebarPreferences,
    partitions: SidebarPartitionsFile,
    events_tx: broadcast::Sender<Value>,
}

impl SidebarStore {
    pub fn load(paths: &DesktopPaths) -> Self {
        let desktop_home = paths.desktop_home.clone();
        let preferences = load_json::<SidebarPreferences>(&prefs_path(&desktop_home)).unwrap_or_default();
        let mut partitions =
            load_json::<SidebarPartitionsFile>(&partitions_path(&desktop_home)).unwrap_or_default();
        sweep_orphan_profile_dirs(&desktop_home, &mut partitions);
        let _ = write_private_json(&partitions_path(&desktop_home), &partitions);
        let (events_tx, _) = broadcast::channel(256);
        Self {
            desktop_home,
            preferences,
            partitions,
            events_tx,
        }
    }

    pub fn subscribe_events(&self) -> broadcast::Receiver<Value> {
        self.events_tx.subscribe()
    }

    pub fn emit_event(&self, payload: Value) {
        let _ = self.events_tx.send(payload);
    }

    pub fn preferences(&self) -> SidebarPreferences {
        self.preferences.clone()
    }

    pub fn update_preferences(
        &mut self,
        link_open_mode: Option<SidebarLinkOpenMode>,
        search_engine: Option<SidebarSearchEngine>,
    ) -> Result<SidebarPreferences, String> {
        if let Some(mode) = link_open_mode {
            self.preferences.link_open_mode = mode;
        }
        if let Some(engine) = search_engine {
            self.preferences.search_engine = engine;
        }
        write_private_json(&prefs_path(&self.desktop_home), &self.preferences)?;
        Ok(self.preferences.clone())
    }

    /// Return or allocate the persistent isolated storage partition UUID for `(storage_key, user_id)`.
    pub fn ensure_partition_uuid(&mut self, storage_key: &str, user_id: &str) -> Result<Uuid, String> {
        let hash = account_scope_hash(storage_key, user_id);
        if let Some(entry) = self.partitions.entries.get(&hash) {
            if let Ok(parsed) = Uuid::parse_str(&entry.partition_uuid) {
                return Ok(parsed);
            }
        }
        let next = Uuid::new_v4();
        self.partitions.entries.insert(
            hash,
            SidebarPartitionEntry {
                storage_key: storage_key.to_string(),
                user_id: user_id.to_string(),
                partition_uuid: next.to_string(),
            },
        );
        write_private_json(&partitions_path(&self.desktop_home), &self.partitions)?;
        Ok(next)
    }

    pub fn profile_dir_for_uuid(&self, uuid: Uuid) -> PathBuf {
        profiles_root(&self.desktop_home).join(uuid.to_string())
    }

    pub fn load_account_state(&self, storage_key: &str, user_id: &str) -> SidebarAccountStateFile {
        let path = account_state_path(&self.desktop_home, storage_key, user_id);
        load_json(&path).unwrap_or_default()
    }

    pub fn save_account_state(
        &self,
        storage_key: &str,
        user_id: &str,
        state: &SidebarAccountStateFile,
    ) -> Result<(), String> {
        let path = account_state_path(&self.desktop_home, storage_key, user_id);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        write_private_json(&path, state)
    }

    /// Upsert a successfully loaded browser tab into persisted lazy-restore state and optionally record into privacy-filtered Recent list.
    pub fn record_loaded_tab(
        &self,
        storage_key: &str,
        user_id: &str,
        conversation_id: &str,
        tab_id: &str,
        url: &str,
        title: &str,
        favicon_url: Option<String>,
        http_status: Option<u16>,
    ) -> Result<(), String> {
        let Ok(parsed) = Url::parse(url) else {
            return Ok(());
        };
        if !matches!(parsed.scheme(), "http" | "https") {
            return Ok(());
        }
        if http_status.is_some_and(|code| code >= 400) {
            return Ok(());
        }
        let now = now_unix_secs();
        let mut state = self.load_account_state(storage_key, user_id);

        // Upsert lazy-restore tab entry.
        let clean_title = if title.trim().is_empty() {
            parsed.host_str().unwrap_or(url).to_string()
        } else {
            title.trim().to_string()
        };
        let entry = SidebarPersistedTab {
            tab_id: tab_id.to_string(),
            url: url.to_string(),
            title: clean_title.clone(),
            favicon_url: favicon_url.clone(),
            updated_at: now,
        };
        if let Some(conv) = state
            .conversations
            .iter_mut()
            .find(|c| c.conversation_id == conversation_id)
        {
            if let Some(existing) = conv.tabs.iter_mut().find(|t| t.tab_id == tab_id) {
                *existing = entry;
            } else {
                conv.tabs.push(entry);
            }
        } else {
            state.conversations.push(SidebarConversationTabs {
                conversation_id: conversation_id.to_string(),
                tabs: vec![entry],
            });
        }

        // Record into Recent only if URL passes privacy filter.
        if !is_privacy_filtered_url(url) {
            let host = parsed
                .port()
                .map(|p| format!("{}:{p}", parsed.host_str().unwrap_or("")))
                .unwrap_or_else(|| parsed.host_str().unwrap_or("").to_string());
            state.recent_urls.retain(|r| r.url != url);
            state.recent_urls.insert(
                0,
                SidebarRecentEntry {
                    url: url.to_string(),
                    title: clean_title,
                    host,
                    favicon_url,
                    last_visited_at: now,
                },
            );
            state.recent_urls.truncate(MAX_RECENT_URLS);
        }

        self.save_account_state(storage_key, user_id, &state)
    }

    pub fn remove_persisted_tab(
        &self,
        storage_key: &str,
        user_id: &str,
        tab_id: &str,
    ) -> Result<(), String> {
        let mut state = self.load_account_state(storage_key, user_id);
        let mut changed = false;
        for conv in &mut state.conversations {
            let before = conv.tabs.len();
            conv.tabs.retain(|t| t.tab_id != tab_id);
            if conv.tabs.len() != before {
                changed = true;
            }
        }
        state.conversations.retain(|c| !c.tabs.is_empty());
        if changed {
            self.save_account_state(storage_key, user_id, &state)?;
        }
        Ok(())
    }

    pub fn remove_conversation_tabs(
        &self,
        storage_key: &str,
        user_id: &str,
        conversation_id: &str,
    ) -> Result<(), String> {
        let mut state = self.load_account_state(storage_key, user_id);
        let before = state.conversations.len();
        state
            .conversations
            .retain(|c| c.conversation_id != conversation_id);
        if state.conversations.len() != before {
            self.save_account_state(storage_key, user_id, &state)?;
        }
        Ok(())
    }

    pub fn delete_recent_url(
        &self,
        storage_key: &str,
        user_id: &str,
        url: &str,
    ) -> Result<(), String> {
        let mut state = self.load_account_state(storage_key, user_id);
        let before = state.recent_urls.len();
        state.recent_urls.retain(|r| r.url != url);
        if state.recent_urls.len() != before {
            self.save_account_state(storage_key, user_id, &state)?;
        }
        Ok(())
    }

    /// Wipe persisted tabs & recent URLs and record retired partition UUID(s) in `pending_cleanup_uuids`
    /// without deleting profile directories yet (allows closing live WebView2 instances first).
    pub fn retire_identity(&mut self, storage_key: &str, user_id: &str) -> Vec<Uuid> {
        let hash = account_scope_hash(storage_key, user_id);
        let state_file = account_state_path(&self.desktop_home, storage_key, user_id);
        let _ = fs::remove_file(state_file);

        let mut retired = Vec::new();
        if let Some(old) = self.partitions.entries.remove(&hash) {
            if let Ok(uuid) = Uuid::parse_str(&old.partition_uuid) {
                retired.push(uuid);
            }
            if !self
                .partitions
                .pending_cleanup_uuids
                .contains(&old.partition_uuid)
            {
                self.partitions.pending_cleanup_uuids.push(old.partition_uuid);
            }
        }
        let _ = write_private_json(&partitions_path(&self.desktop_home), &self.partitions);
        retired
    }

    /// Retire ALL accounts belonging to a removed team/origin without deleting profile directories yet.
    pub fn retire_origin(&mut self, storage_key: &str) -> Vec<Uuid> {
        let matching: Vec<(String, String)> = self
            .partitions
            .entries
            .values()
            .filter(|e| e.storage_key == storage_key)
            .map(|e| (e.storage_key.clone(), e.user_id.clone()))
            .collect();
        let mut retired = Vec::new();
        for (sk, uid) in matching {
            retired.extend(self.retire_identity(&sk, &uid));
        }
        retired
    }

    /// Persist retired partition UUIDs so next cold startup sweeps any still-locked profile directories.
    pub fn record_pending_cleanup_uuids(&mut self, uuids: &[Uuid]) {
        let mut changed = false;
        for uuid in uuids {
            let s = uuid.to_string();
            if !self.partitions.pending_cleanup_uuids.contains(&s) {
                self.partitions.pending_cleanup_uuids.push(s);
                changed = true;
            }
        }
        if changed {
            let _ = write_private_json(&partitions_path(&self.desktop_home), &self.partitions);
        }
    }

    /// Remove any `pending_cleanup_uuids` whose profile directories no longer exist on disk.
    pub fn prune_cleaned_pending_uuids(&mut self) {
        let root = profiles_root(&self.desktop_home);
        let before = self.partitions.pending_cleanup_uuids.len();
        self.partitions
            .pending_cleanup_uuids
            .retain(|uuid| root.join(uuid).exists());
        if self.partitions.pending_cleanup_uuids.len() != before {
            let _ = write_private_json(&partitions_path(&self.desktop_home), &self.partitions);
        }
    }

    /// Wipe persisted tabs, recent URLs, and rotate out the browser storage partition for `(storage_key, user_id)`.
    /// Returns any retired partition UUIDs for platform-level data store removal.
    pub fn forget_identity(&mut self, storage_key: &str, user_id: &str) -> Vec<Uuid> {
        let retired = self.retire_identity(storage_key, user_id);
        sweep_orphan_profile_dirs(&self.desktop_home, &mut self.partitions);
        let _ = write_private_json(&partitions_path(&self.desktop_home), &self.partitions);
        retired
    }

    /// Wipe ALL accounts belonging to a removed team/origin (`handle_post_workspaces_manage(remove)`).
    pub fn forget_origin(&mut self, storage_key: &str) -> Vec<Uuid> {
        let matching: Vec<(String, String)> = self
            .partitions
            .entries
            .values()
            .filter(|e| e.storage_key == storage_key)
            .map(|e| (e.storage_key.clone(), e.user_id.clone()))
            .collect();
        let mut retired = Vec::new();
        for (sk, uid) in matching {
            retired.extend(self.forget_identity(&sk, &uid));
        }
        retired
    }
}

fn prefs_path(desktop_home: &std::path::Path) -> PathBuf {
    desktop_home.join("sidebar-preferences.json")
}

fn partitions_path(desktop_home: &std::path::Path) -> PathBuf {
    desktop_home.join("sidebar-partitions.json")
}

fn profiles_root(desktop_home: &std::path::Path) -> PathBuf {
    desktop_home.join("sidebar-browser-profiles")
}

fn account_state_path(desktop_home: &std::path::Path, storage_key: &str, user_id: &str) -> PathBuf {
    desktop_home
        .join("sidebar-state")
        .join(format!("{}.json", account_scope_hash(storage_key, user_id)))
}

fn load_json<T: for<'de> Deserialize<'de>>(path: &std::path::Path) -> Option<T> {
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

fn sweep_orphan_profile_dirs(desktop_home: &std::path::Path, partitions: &mut SidebarPartitionsFile) {
    let active: HashSet<&str> = partitions
        .entries
        .values()
        .map(|e| e.partition_uuid.as_str())
        .collect();
    let root = profiles_root(desktop_home);
    if let Ok(read_dir) = fs::read_dir(&root) {
        for entry in read_dir.flatten() {
            let name = entry.file_name();
            let Some(name_str) = name.to_str() else {
                continue;
            };
            if !active.contains(name_str) {
                let _ = fs::remove_dir_all(entry.path());
            }
        }
    }
    partitions.pending_cleanup_uuids.retain(|uuid| {
        let dir = root.join(uuid);
        if !dir.exists() {
            return false;
        }
        fs::remove_dir_all(&dir).is_err()
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn test_paths(dir: &TempDir) -> DesktopPaths {
        let cli = crate::config::DesktopCliOptions {
            isolated_root: Some(dir.path().to_path_buf()),
            ..Default::default()
        };
        DesktopPaths::resolve(&cli).unwrap()
    }

    #[test]
    fn url_validation_allows_ordinary_localhost_and_blocks_internal_ports_and_dangerous_schemes() {
        assert!(matches!(
            validate_sidebar_url("https://v2.tauri.app/develop/", 43123, &[59991]),
            SidebarUrlDecision::Allow(_)
        ));
        assert!(matches!(
            validate_sidebar_url("http://localhost:3000/app", 43123, &[59991]),
            SidebarUrlDecision::Allow(_)
        ));
        assert_eq!(
            validate_sidebar_url("http://127.0.0.1:43123/desktop/v1/context", 43123, &[59991]),
            SidebarUrlDecision::BlockedInternalPort(43123)
        );
        assert_eq!(
            validate_sidebar_url("http://localhost:59991/im/v1/sync", 43123, &[59991]),
            SidebarUrlDecision::BlockedInternalPort(59991)
        );
        assert_eq!(
            validate_sidebar_url("http://[::1]:43123/", 43123, &[59991]),
            SidebarUrlDecision::BlockedInternalPort(43123)
        );
        assert_eq!(
            validate_sidebar_url("file:///etc/hosts", 43123, &[59991]),
            SidebarUrlDecision::RejectedScheme("file".into())
        );
        assert_eq!(
            validate_sidebar_url("javascript:alert(1)", 43123, &[59991]),
            SidebarUrlDecision::RejectedScheme("javascript".into())
        );
        assert_eq!(
            validate_sidebar_url("mailto:hi@example.com", 43123, &[59991]),
            SidebarUrlDecision::ExternalScheme {
                scheme: "mailto".into(),
                raw: "mailto:hi@example.com".into()
            }
        );
    }

    #[test]
    fn privacy_filter_excludes_credential_queries_userinfo_and_http_errors() {
        assert!(!is_privacy_filtered_url("https://github.com/org/repo/pull/1"));
        assert!(!is_privacy_filtered_url("http://localhost:5173/dashboard?tab=1"));
        assert!(is_privacy_filtered_url("https://example.com/cb?access_token=secret123"));
        assert!(is_privacy_filtered_url("https://example.com/cb?Code=abc"));
        assert!(is_privacy_filtered_url("https://example.com/cb#id_token=xyz"));
        assert!(is_privacy_filtered_url("https://user:pass@example.com/app"));

        let tmp = TempDir::new().unwrap();
        let store = SidebarStore::load(&test_paths(&tmp));
        store
            .record_loaded_tab(
                "https://team.example",
                "u1",
                "c1",
                "t1",
                "https://example.com/docs",
                "Docs",
                None,
                Some(200),
            )
            .unwrap();
        store
            .record_loaded_tab(
                "https://team.example",
                "u1",
                "c1",
                "t2",
                "https://example.com/cb?token=secret",
                "Secret",
                None,
                Some(200),
            )
            .unwrap();
        store
            .record_loaded_tab(
                "https://team.example",
                "u1",
                "c1",
                "t3",
                "https://example.com/missing",
                "404",
                None,
                Some(404),
            )
            .unwrap();

        let state = store.load_account_state("https://team.example", "u1");
        assert_eq!(state.recent_urls.len(), 1);
        assert_eq!(state.recent_urls[0].url, "https://example.com/docs");
        assert_eq!(state.conversations[0].tabs.len(), 2); // 404 is not persisted for restore
    }

    #[test]
    fn partition_rotation_and_preferences_persist_across_reloads() {
        let tmp = TempDir::new().unwrap();
        let paths = test_paths(&tmp);
        let mut store = SidebarStore::load(&paths);
        let prefs = store
            .update_preferences(
                Some(SidebarLinkOpenMode::External),
                Some(SidebarSearchEngine::Duckduckgo),
            )
            .unwrap();
        assert_eq!(prefs.link_open_mode, SidebarLinkOpenMode::External);
        assert_eq!(prefs.search_engine, SidebarSearchEngine::Duckduckgo);

        let p1 = store.ensure_partition_uuid("https://team-a", "u1").unwrap();
        let dir1 = store.profile_dir_for_uuid(p1);
        fs::create_dir_all(&dir1).unwrap();
        fs::write(dir1.join("cookies.db"), b"secret").unwrap();

        let p2_team_b = store.ensure_partition_uuid("https://team-b", "u1").unwrap();
        assert_ne!(p1, p2_team_b);

        // Reload retains preferences and partition UUID.
        let mut reloaded = SidebarStore::load(&paths);
        assert_eq!(reloaded.preferences(), prefs);
        assert_eq!(
            reloaded.ensure_partition_uuid("https://team-a", "u1").unwrap(),
            p1
        );

        // Forgetting team-a identity rotates partition and deletes profile directory; team-b untouched.
        let retired = reloaded.forget_identity("https://team-a", "u1");
        assert_eq!(retired, vec![p1]);
        assert!(!dir1.exists());
        let p1_new = reloaded.ensure_partition_uuid("https://team-a", "u1").unwrap();
        assert_ne!(p1, p1_new);
        assert_eq!(
            reloaded.ensure_partition_uuid("https://team-b", "u1").unwrap(),
            p2_team_b
        );
    }
}
