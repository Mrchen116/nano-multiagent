use super::{lan_id, normalize_im_origin, sha256_hex, DesktopCliOptions, SOLO_STORAGE_KEY};
use std::fs;
use std::path::{Path, PathBuf};

#[cfg(windows)]
fn installed_data_root() -> Result<Option<PathBuf>, String> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    let result = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(r"Software\Crewden\Desktop")
        .and_then(|key| key.get_value::<std::ffi::OsString, _>("DataRoot"));
    match result {
        Ok(root) => Ok(Some(PathBuf::from(root))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Cannot read Crewden Desktop storage location: {e}")),
    }
}

#[derive(Debug, Clone)]
pub struct DesktopPaths {
    pub desktop_home: PathBuf,
    pub nano_install_root: PathBuf,
    legacy_connections: Option<PathBuf>,
    pub webview_data_dir: PathBuf,
    pub test_autostart_dir: Option<PathBuf>,
}

impl DesktopPaths {
    pub fn resolve(cli: &DesktopCliOptions) -> Result<Self, String> {
        if let Some(ref root) = cli.isolated_root {
            let abs = if root.is_absolute() {
                root.clone()
            } else {
                std::env::current_dir()
                    .map_err(|e| e.to_string())?
                    .join(root)
            };
            let desktop_home = abs.join("desktop");
            let nano_install_root = abs.join("nano");
            let webview_data_dir = abs.join("webview");
            let autostart_dir = abs.join("autostart");
            fs::create_dir_all(&desktop_home).map_err(|e| e.to_string())?;
            fs::create_dir_all(&nano_install_root).map_err(|e| e.to_string())?;
            fs::create_dir_all(&autostart_dir).map_err(|e| e.to_string())?;
            return Ok(Self {
                desktop_home,
                nano_install_root,
                webview_data_dir,
                legacy_connections: None,
                test_autostart_dir: Some(autostart_dir),
            });
        }

        let home = home_dir().ok_or_else(|| "Cannot determine user home directory".to_string())?;
        #[cfg(windows)]
        let data = installed_data_root()?;
        #[cfg(not(windows))]
        let data: Option<PathBuf> = None;
        let local_app_data = if cfg!(target_os = "windows") {
            Some(
                std::env::var("LOCALAPPDATA")
                    .map(PathBuf::from)
                    .unwrap_or_else(|_| home.join("AppData").join("Local")),
            )
        } else {
            None
        };
        let desktop_home = if let Ok(env_home) = std::env::var("CREWDEN_DESKTOP_HOME") {
            PathBuf::from(env_home)
        } else if let Some(ref root) = data {
            root.join("desktop")
        } else if let Some(ref lad) = local_app_data {
            lad.join("CrewdenDesktop")
        } else {
            home.join("Library")
                .join("Application Support")
                .join("CrewdenDesktop")
        };

        let webview_data_dir = if let Some(env_wv) = std::env::var("CREWDEN_WEBVIEW_DATA_DIR")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
        {
            PathBuf::from(env_wv)
        } else if let Some(ref root) = data {
            root.join("webview")
        } else if let Some(ref lad) = local_app_data {
            lad.join("work.crewden.desktop")
        } else {
            home.join("Library")
                .join("Caches")
                .join("work.crewden.desktop")
        };

        let default_nano = home.join(".nanoassistant");
        let (nano_install_root, legacy_connections) = match (std::env::var_os("NANO_INSTALL_ROOT"), data) {
            (Some(root), _) => (PathBuf::from(root), None),
            (None, Some(root)) => (root.join("nano"), Some(default_nano.join("connections"))),
            (None, None) => (default_nano, None),
        };

        let test_autostart_dir = std::env::var("NANO_TEST_AUTOSTART_DIR")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .map(PathBuf::from);

        fs::create_dir_all(&desktop_home).map_err(|e| e.to_string())?;
        if let Some(ref d) = test_autostart_dir {
            fs::create_dir_all(d).map_err(|e| e.to_string())?;
        }
        Ok(Self {
            desktop_home,
            nano_install_root,
            legacy_connections,
            webview_data_dir,
            test_autostart_dir,
        })
    }

    pub fn host_config_path(&self) -> PathBuf {
        self.desktop_home.join("host-config.json")
    }

    pub fn host_state_path(&self) -> PathBuf {
        self.desktop_home.join("host-state.json")
    }

    pub fn sessions_path(&self) -> PathBuf {
        self.desktop_home.join("sessions.json")
    }

    pub fn open_actions_log_path(&self) -> PathBuf {
        self.desktop_home.join("open-actions.jsonl")
    }

    pub fn notifications_log_path(&self) -> PathBuf {
        self.desktop_home.join("notifications.jsonl")
    }

    pub fn seed_marker_path(&self) -> PathBuf {
        self.desktop_home.join("seed-current.json")
    }

    pub fn desktop_defaults_path(&self) -> PathBuf {
        self.desktop_home.join("desktop-defaults.json")
    }

    pub fn trusted_release_overrides_path(&self) -> PathBuf {
        self.desktop_home.join("trusted-release-overrides.json")
    }

    pub fn instance_lock_path(&self) -> PathBuf {
        self.desktop_home.join("instance.lock")
    }

    pub fn host_log_path(&self) -> PathBuf {
        self.desktop_home.join("desktop-host.log")
    }

    pub fn updater_prefs_path(&self) -> PathBuf {
        self.desktop_home.join("updater-prefs.json")
    }

    pub fn desktop_ui_active_path(&self) -> PathBuf {
        self.desktop_home.join("desktop-ui-active.json")
    }

    pub fn webview_ui_cache_marker_path(&self) -> PathBuf {
        self.desktop_home.join("webview-ui-cache.json")
    }

    pub fn exports_dir(&self) -> PathBuf {
        self.desktop_home.join("exports")
    }

    pub fn is_isolated_autostart(&self) -> bool {
        self.test_autostart_dir.is_some()
    }

    pub fn solo_im_data_dir(&self) -> PathBuf {
        self.nano_install_root.join("solo-im")
    }

    pub fn solo_im_db_path(&self) -> PathBuf {
        self.solo_im_data_dir().join("im_service.sqlite3")
    }

    pub fn solo_im_uploads_dir(&self) -> PathBuf {
        self.solo_im_data_dir().join("uploads")
    }

    pub fn solo_im_pid_path(&self) -> PathBuf {
        self.solo_im_data_dir().join(".solo-im.pid")
    }

    pub fn solo_im_log_path(&self) -> PathBuf {
        self.solo_im_data_dir().join("im-server.log")
    }

    pub fn solo_connection_dir(&self) -> PathBuf {
        self.nano_install_root.join("connections").join("solo-local")
    }

    pub fn connection_dir_for_key(&self, storage_key: &str) -> Result<PathBuf, String> {
        self.connection_dir(storage_key)
    }

    pub fn connection_dir(&self, key_or_origin: &str) -> Result<PathBuf, String> {
        if key_or_origin == SOLO_STORAGE_KEY {
            return Ok(self.solo_connection_dir());
        }
        let normalized = if lan_id(key_or_origin).is_some() {
            key_or_origin.to_string()
        } else {
            normalize_im_origin(key_or_origin)?
        };
        let hash = &sha256_hex(normalized.as_bytes())[..16];
        let selected = self.nano_install_root.join("connections").join(&hash);
        if let Some(legacy) = &self.legacy_connections {
            let old = legacy.join(hash);
            if !selected.join("config.yaml").is_file() && old.join("config.yaml").is_file() {
                return Ok(old);
            }
        }
        Ok(selected)
    }

    /// Include taken-over remote nodes, never an unrelated installation's Solo or active pointers.
    pub(crate) fn connection_entries(&self) -> std::io::Result<impl Iterator<Item = std::io::Result<fs::DirEntry>>> {
        let current = self.nano_install_root.join("connections");
        let entries = match fs::read_dir(&current) {
            Ok(entries) => Some(entries),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(e),
        };
        let mut all: Vec<_> = entries.into_iter().flatten().collect();
        if let Some(legacy) = &self.legacy_connections {
            let versions = self.desktop_home.join("versions");
            for entry in fs::read_dir(legacy).into_iter().flatten().flatten() {
                let name = entry.file_name();
                if name == "solo-local" || current.join(&name).join("config.yaml").is_file() {
                    continue;
                }
                let Some(ptr) = fs::read(entry.path().join(".desktop-active.json")).ok()
                    .and_then(|raw| serde_json::from_slice::<serde_json::Value>(&raw).ok()) else { continue };
                if ptr["managed_by"] == "crewden-desktop" &&
                    ptr["version_root"].as_str().and_then(|v| Path::new(v).parent()) == Some(&versions) {
                    all.push(Ok(entry));
                }
            }
        }
        Ok(all.into_iter())
    }

    pub fn connection_config_path(&self, key_or_origin: &str) -> Result<PathBuf, String> {
        Ok(self.connection_dir(key_or_origin)?.join("config.yaml"))
    }

    pub fn desktop_active_path(&self, key_or_origin: &str) -> Result<PathBuf, String> {
        Ok(self.connection_dir(key_or_origin)?.join(".desktop-active.json"))
    }
}

/// Strip Windows extended-length verbatim path prefixes (`\\?\UNC\server\share\...` ->
/// `\\server\share\...`, `\\?\C:\...` -> `C:\...`) returned by `std::fs::canonicalize`
/// so path hashing matches Node.js `fs.promises.realpath`.
pub(crate) fn strip_windows_verbatim_prefix(raw: &str) -> String {
    if raw
        .as_bytes()
        .get(..8)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case(br"\\?\UNC\"))
    {
        return format!(r"\\{}", &raw[8..]);
    }
    if raw.starts_with(r"\\?\") && raw.as_bytes().get(5) == Some(&b':') {
        return raw[4..].to_string();
    }
    raw.to_string()
}

pub fn home_dir() -> Option<PathBuf> {
    if cfg!(target_os = "windows") {
        std::env::var("USERPROFILE").ok().map(PathBuf::from)
    } else {
        std::env::var("HOME").ok().map(PathBuf::from)
    }
}

pub(crate) fn prev_log_path(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(".prev");
    PathBuf::from(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn custom_storage_preserves_only_existing_remote_connections() {
        let tmp = tempfile::tempdir().unwrap();
        let mut paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(tmp.path().join("selected drive")), ..Default::default()
        }).unwrap();
        let legacy = tmp.path().join("old/connections");
        paths.legacy_connections = Some(legacy.clone());
        let team = "https://one.example.com";
        let new = paths.connection_dir(team).unwrap();
        let old = legacy.join(new.file_name().unwrap());
        fs::create_dir_all(&old).unwrap();
        fs::write(old.join("config.yaml"), "old team").unwrap();
        assert_eq!(paths.connection_dir(team).unwrap(), old);
        assert!(paths.connection_dir("https://two.example.com").unwrap().starts_with(&paths.nano_install_root));
        assert!(paths.solo_im_db_path().starts_with(&paths.nano_install_root));
        assert!(paths.solo_im_uploads_dir().starts_with(&paths.nano_install_root));
        let ptr = old.join(".desktop-active.json");
        for (root, count) in [(tmp.path().join("other"), 0), (paths.desktop_home.clone(), 1)] {
            fs::write(&ptr, serde_json::json!({"managed_by":"crewden-desktop","version_root":root.join("versions/release")}).to_string()).unwrap();
            assert_eq!(paths.connection_entries().unwrap().count(), count);
        }
        fs::create_dir_all(&new).unwrap();
        fs::write(new.join("config.yaml"), "new team").unwrap();
        assert_eq!(paths.connection_dir(team).unwrap(), new);
        assert_eq!(paths.connection_entries().unwrap().count(), 1);
    }
}
