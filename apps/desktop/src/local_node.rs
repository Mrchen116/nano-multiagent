mod archive;
mod assets;
mod bundle;
pub mod desktop_driver;
mod installer;
mod platform;
mod publication;
mod seed;
pub(crate) mod stop_receipts;
mod shell;
mod storage;
mod webview_cache;

use crate::config::{append_host_log, sha256_hex, DesktopPaths, StoredSessionsFile};
use crate::generated_desktop_local::LocalAdminCommand;
#[cfg(all(windows, test))]
pub(crate) use archive::publish_seed_runtime;
pub(crate) use archive::{
    extract_tar_gz, is_runtime_slot_healthy, run_bundle_layout, RuntimeArchive,
};
pub(crate) use assets::file_sha256;
pub use assets::{default_seed_archives_dir, has_pending_seed_bundle, sync_seed_desktop_defaults};
use bundle::resolve_bundle_for_connection_dir;
pub use bundle::{resolve_active_bundle, resolve_active_ui_bundle, ActiveBundlePaths};
pub(crate) use installer::{launch_platform_installer, verify_downloaded_installer};
#[cfg(windows)]
pub(crate) use platform::resolve_windows_system_binary;
pub(crate) use platform::{
    configure_hidden_command, node_rel_path, normalize_windows_verbatim_path,
    standalone_node_rel_path, strip_windows_verbatim_prefix,
};
pub use publication::{verify_ready_ui_version_root, verify_ready_version_bundle_deep};
pub(crate) use publication::{
    clear_stale_pending_update_state, lock_versions, publication_expired, publish_seed_directory,
    publish_version, reclaim_expired_publication_lock, PublicationLock,
    PUBLICATION_LEASE_STALE_SECS,
};
pub(crate) use seed::prepare_installer_seed;
pub use desktop_driver::{
    ensure_bundled_cua_driver_extracted, open_macos_desktop_permissions,
    record_active_seed_archives_dir,
};
pub use seed::{ensure_seed_bundle_installed, reconcile_ready_seed_bundle};
use serde_json::{json, Value};
#[cfg(target_os = "windows")]
pub(crate) use shell::{open_or_reveal_windows_path, shell_execute_windows_sta};
pub use shell::{
    open_external_scheme_url, open_external_url, open_external_url_redacted,
    open_or_reveal_workspace_path,
};
use std::fs;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};
// Keep the crate entry points used by seed tests even in non-test builds.
#[cfg_attr(not(test), allow(unused_imports))]
pub(crate) use {seed::ensure_seed_bundle_installed_with_available_bytes, storage::classify_seed_error_for_os};
pub use storage::{
    classify_seed_error, query_available_disk_bytes, seed_error_guidance, SeedErrorKind,
};
pub use webview_cache::{purge_webview_http_caches, reconcile_webview_ui_cache};

/// Extract upstream IM origin (`im_service.url` or `im.server_url`) from a `js-yaml` or JSON `config.yaml`.
pub(crate) fn read_origin_from_node_config(raw: &str) -> Option<String> {
    if let Some(url) = crate::local_im::read_im_service_url_from_config(raw) {
        return Some(url);
    }
    let trimmed_all = raw.trim();
    if trimmed_all.is_empty() {
        return None;
    }
    if let Ok(val) = serde_json::from_str::<Value>(trimmed_all) {
        if let Some(url) = val["im"]["server_url"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Some(url.to_string());
        }
    }
    let mut in_im_block = false;
    let mut child_indent: Option<usize> = None;
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed == "---" || trimmed == "..." {
            continue;
        }
        let indent = line.len() - line.trim_start_matches(' ').len();
        if indent == 0 {
            if let Some(rest) = trimmed.strip_prefix("im:") {
                let rest_trim = rest.trim();
                if rest_trim.is_empty() || rest_trim.starts_with('#') {
                    in_im_block = true;
                    child_indent = None;
                    continue;
                }
            }
            in_im_block = false;
            child_indent = None;
            continue;
        }
        if !in_im_block {
            continue;
        }
        let expected = *child_indent.get_or_insert(indent);
        if indent != expected {
            continue;
        }
        if let Some(raw_val) = trimmed.strip_prefix("server_url:") {
            let cleaned = raw_val
                .trim()
                .trim_matches('\'')
                .trim_matches('"')
                .trim();
            if !cleaned.is_empty() && cleaned != "~" && cleaned != "null" {
                return Some(cleaned.to_string());
            }
        }
    }
    None
}

/// Structured outcome of stopping a Desktop-managed local node for one workspace storage key.
#[must_use]
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StopManagedNodeOutcome {
    /// No Desktop-managed node pointer exists, the node is unbound, or it stopped cleanly.
    Stopped,
    /// The on-disk local node belongs to a different account (`403 foreign_owner`).
    ForeignOwner { message: String },
    /// A separate gateway process owns a conflicting config (`409 gateway_config_mismatch`).
    ConfigMismatch {
        message: String,
        config_path: Option<String>,
    },
    /// Stopping a self-managed node failed (process still running, OS error, timeout, or bad reply).
    Failed {
        status: u16,
        code: String,
        message: String,
    },
}

impl StopManagedNodeOutcome {
    pub fn is_stopped(&self) -> bool {
        matches!(self, Self::Stopped)
    }

    pub fn log_if_not_stopped(&self, paths: &DesktopPaths, context: &str, storage_key: &str) {
        match self {
            Self::Stopped => {}
            Self::ForeignOwner { message } => {
                let _ = append_host_log(
                    Some(paths),
                    "WARN",
                    &format!(
                        "{context}: skipped stopping foreign_owner node for {storage_key}: {message}"
                    ),
                );
            }
            Self::ConfigMismatch {
                message,
                config_path,
            } => {
                let _ = append_host_log(
                    Some(paths),
                    "WARN",
                    &format!(
                        "{context}: skipped stopping gateway_config_mismatch node for {storage_key} ({:?}): {message}",
                        config_path
                    ),
                );
            }
            Self::Failed {
                status,
                code,
                message,
            } => {
                let _ = append_host_log(
                    Some(paths),
                    "WARN",
                    &format!(
                        "{context}: failed to stop managed node for {storage_key} (status={status}, code={code}): {message}"
                    ),
                );
            }
        }
    }
}

fn normalize_stop_failure_status(status: u16) -> u16 {
    if (400..=599).contains(&status) {
        status
    } else {
        500
    }
}

/// Stop a managed local node for `storage_key` under its per-workspace lifecycle lock,
/// preferring the signed-in session owner and falling back to `connections/<slug>/config.yaml` when logged out.
pub fn stop_managed_node_for_storage_key(
    paths: &DesktopPaths,
    dev_repo_root: Option<&Path>,
    lock: &std::sync::Mutex<()>,
    storage_key: &str,
    runtime_origin_hint: Option<&str>,
    session_owner_hint: Option<&str>,
) -> StopManagedNodeOutcome {
    let _guard = lock.lock().unwrap();
    let Ok(conn_dir) = paths.connection_dir(storage_key) else {
        return StopManagedNodeOutcome::Failed {
            status: 500,
            code: "node_stop_failed".to_string(),
            message: format!("Failed to resolve connection directory for {storage_key}"),
        };
    };
    let active_path = conn_dir.join(".desktop-active.json");
    if !active_path.is_file() {
        return StopManagedNodeOutcome::Stopped;
    }
    let cfg_raw = fs::read_to_string(conn_dir.join("config.yaml")).unwrap_or_default();
    // Prefer the signed-in session owner so cross-account removal/toggle triggers `foreign_owner`
    // protection; fall back to `config.yaml` only when the workspace is signed out.
    let owner_id = session_owner_hint
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| crate::updater::parse_node_owner_id_from_config(&cfg_raw));
    let runtime_origin = if storage_key == crate::config::SOLO_STORAGE_KEY {
        runtime_origin_hint
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| read_origin_from_node_config(&cfg_raw))
            .unwrap_or_else(|| {
                format!("http://127.0.0.1:{}", crate::config::DEFAULT_SOLO_IM_PORT)
            })
    } else {
        runtime_origin_hint
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| read_origin_from_node_config(&cfg_raw))
            .unwrap_or_else(|| storage_key.to_string())
    };
    let bundle = match resolve_bundle_for_connection_dir(
        paths,
        &conn_dir,
        Some(storage_key),
        dev_repo_root,
    ) {
        Ok(b) => b,
        Err(err) => {
            return StopManagedNodeOutcome::Failed {
                status: 500,
                code: "node_stop_failed".to_string(),
                message: err,
            };
        }
    };
    match run_local_admin_sync(
        paths,
        &bundle,
        &runtime_origin,
        LocalAdminCommand::Lifecycle,
        owner_id.as_deref(),
        None,
        Some(&json!({ "action": "stop", "preserve_user_stopped": true })),
        Some(storage_key),
    ) {
        Ok(res) if res.ok => {
            if res.body["running"].as_bool() == Some(true) {
                StopManagedNodeOutcome::Failed {
                    status: 500,
                    code: "node_stop_failed".to_string(),
                    message: "Local node is still running after stop completed".to_string(),
                }
            } else {
                StopManagedNodeOutcome::Stopped
            }
        }
        Ok(res) => {
            let code = res.body["code"]
                .as_str()
                .unwrap_or("node_stop_failed")
                .to_string();
            let message = res.body["detail"]
                .as_str()
                .unwrap_or("Failed to stop local node")
                .to_string();
            match code.as_str() {
                "not_bound" => StopManagedNodeOutcome::Stopped,
                "foreign_owner" => StopManagedNodeOutcome::ForeignOwner { message },
                "gateway_config_mismatch" => StopManagedNodeOutcome::ConfigMismatch {
                    message,
                    config_path: res.body["config_path"].as_str().map(str::to_string),
                },
                _ => StopManagedNodeOutcome::Failed {
                    status: normalize_stop_failure_status(res.status),
                    code,
                    message,
                },
            }
        }
        Err(err) => StopManagedNodeOutcome::Failed {
            status: 500,
            code: "local_admin_failed".to_string(),
            message: err,
        },
    }
}

/// Gracefully stop all managed local node processes across all connections (including logged-out workspaces) without setting `user_stopped`.
pub fn stop_all_managed_local_nodes(paths: &DesktopPaths, dev_repo_root: Option<&Path>) {
    let sessions = fs::read_to_string(paths.sessions_path())
        .ok()
        .and_then(|raw| serde_json::from_str::<StoredSessionsFile>(&raw).ok())
        .unwrap_or_default();
    let host_cfg = fs::read_to_string(paths.host_config_path())
        .ok()
        .and_then(|raw| serde_json::from_str::<crate::config::PersistedHostConfig>(&raw).ok());

    let mut slug_to_origin: std::collections::HashMap<String, String> =
        std::collections::HashMap::new();
    for key in sessions.by_origin.keys() {
        if key != crate::config::SOLO_STORAGE_KEY {
            if let Ok(norm) = crate::config::normalize_im_origin(key) {
                let slug = sha256_hex(norm.as_bytes())[..16].to_string();
                slug_to_origin.insert(slug, norm);
            }
        }
    }
    if let Some(ref cfg) = host_cfg {
        for ws in &cfg.saved_workspaces {
            if ws.storage_key != crate::config::SOLO_STORAGE_KEY {
                if let Ok(norm) = crate::config::normalize_im_origin(&ws.im_origin) {
                    let slug = sha256_hex(norm.as_bytes())[..16].to_string();
                    slug_to_origin.entry(slug).or_insert(norm);
                }
            }
        }
        if !cfg.is_solo() {
            if let Ok(norm) = crate::config::normalize_im_origin(&cfg.im_origin) {
                let slug = sha256_hex(norm.as_bytes())[..16].to_string();
                slug_to_origin.entry(slug).or_insert(norm);
            }
        }
        if let Some(ref last_rem) = cfg.last_remote_im_origin {
            if let Ok(norm) = crate::config::normalize_im_origin(last_rem) {
                let slug = sha256_hex(norm.as_bytes())[..16].to_string();
                slug_to_origin.entry(slug).or_insert(norm);
            }
        }
    }

    let mut workers = Vec::new();
    if let Ok(entries) = paths.connection_entries() {
        for entry in entries.flatten() {
            let conn_dir = entry.path();
            if !conn_dir.is_dir() || !conn_dir.join(".desktop-active.json").is_file() {
                continue;
            }
            let managed = fs::read(conn_dir.join(".desktop-active.json")).ok()
                .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok())
                .is_some_and(|v| v["managed_by"] == "crewden-desktop");
            if !managed { continue; }
            let slug = entry.file_name().to_string_lossy().to_string();
            let cfg_raw = fs::read_to_string(conn_dir.join("config.yaml")).unwrap_or_default();
            let (storage_key, runtime_origin) = if slug == "solo-local" {
                let solo_origin = read_origin_from_node_config(&cfg_raw)
                    .or_else(|| host_cfg.as_ref().map(|c| c.solo_runtime_im_origin()))
                    .unwrap_or_else(|| {
                        format!("http://127.0.0.1:{}", crate::config::DEFAULT_SOLO_IM_PORT)
                    });
                (
                    Some(crate::config::SOLO_STORAGE_KEY.to_string()),
                    Some(solo_origin),
                )
            } else if let Some(ws) = host_cfg.as_ref().and_then(|cfg| cfg.saved_workspaces.iter().find(|ws| {
                (crate::config::lan_id(&ws.storage_key).is_some()
                    || ws.lan_im_id.as_deref().is_some_and(crate::config::is_lan_uuid))
                    && sha256_hex(ws.storage_key.as_bytes())[..16] == slug
            })) {
                (Some(ws.storage_key.clone()), Some(ws.im_origin.clone()))
            } else {
                let origin = read_origin_from_node_config(&cfg_raw)
                    .or_else(|| slug_to_origin.get(&slug).cloned());
                (origin.clone(), origin)
            };
            let Some(runtime_origin) = runtime_origin else {
                continue;
            };
            let owner_id = crate::updater::parse_node_owner_id_from_config(&cfg_raw).or_else(|| {
                storage_key
                    .as_ref()
                    .and_then(|k| sessions.by_origin.get(k))
                    .map(|s| s.owner_id.clone())
            });
            if let Ok(bundle) = resolve_bundle_for_connection_dir(
                paths,
                &conn_dir,
                storage_key.as_deref(),
                dev_repo_root,
            ) {
                let paths = paths.clone();
                workers.push(std::thread::spawn(move || {
                    let result = run_local_admin_sync(
                        &paths,
                        &bundle,
                        &runtime_origin,
                        LocalAdminCommand::Lifecycle,
                        owner_id.as_deref(),
                        None,
                        Some(&json!({ "action": "stop", "preserve_user_stopped": true })),
                        storage_key.as_deref(),
                    );
                    if !matches!(result, Ok(ref value) if value.ok) {
                        append_host_log(Some(&paths), "WARN", &format!("quit node {slug} stop failed"));
                    }
                }));
            }
        }
    }
    for worker in workers { let _ = worker.join(); }
}

#[derive(Debug)]
pub struct LocalAdminResult {
    pub status: u16,
    pub ok: bool,
    pub body: Value,
}

/// Optional diagnostic scopes for `local-admin inspect` and direct `local.inspect` IPC.
/// `None` preserves full default backward-compatible behavior.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LocalInspectOptions {
    pub include_logs: Option<bool>,
    pub include_browser: Option<bool>,
    pub probe_chrome: Option<bool>,
    pub include_workers: Option<bool>,
}

fn local_admin_runtime_timeout_for_os(subcommand: LocalAdminCommand, is_windows: bool) -> std::time::Duration {
    match subcommand {
        // Connect (up to 45s bindDevice + Gateway cold start), Lifecycle (120s Win / 60s macOS
        // cold start + 15s shutdown grace), and Config (restart + rollback on failure) need a
        // budget exceeding Node's own lifecycle timeout while still bounding wedged subprocesses.
        LocalAdminCommand::Connect | LocalAdminCommand::Lifecycle | LocalAdminCommand::Config => {
            if is_windows {
                std::time::Duration::from_secs(180)
            } else {
                std::time::Duration::from_secs(120)
            }
        }
        // Custom ACP dry-run probe and save-with-probe use a 40s local bridge budget to cover 30s ACP handshakes.
        LocalAdminCommand::AcpWorkerProbe | LocalAdminCommand::AcpWorkerUpsert => {
            std::time::Duration::from_secs(55)
        }
        _ => std::time::Duration::from_secs(45),
    }
}

/// Invoke `apps/node/lib/cli.js local-admin <subcommand>` using the active managed Node binary.
pub fn run_local_admin_sync(
    paths: &DesktopPaths,
    bundle: &ActiveBundlePaths,
    im_origin: &str,
    subcommand: LocalAdminCommand,
    owner_id: Option<&str>,
    log_query: Option<&str>,
    stdin_payload: Option<&Value>,
    storage_key: Option<&str>,
) -> Result<LocalAdminResult, String> {
    let action = stdin_payload.and_then(|v| v["action"].as_str());
    let config_path = paths.connection_config_path(storage_key.unwrap_or(im_origin)).ok();
    if let Some(path) = &config_path {
        stop_receipts::before_command(path, subcommand, action);
    }
    let result = run_local_admin_with_inspect_options_sync(
        paths,
        bundle,
        im_origin,
        subcommand,
        owner_id,
        log_query,
        LocalInspectOptions::default(),
        stdin_payload,
        storage_key,
    )?;
    if let Some(path) = &config_path {
        if subcommand == LocalAdminCommand::Lifecycle && action == Some("stop") {
            stop_receipts::after_stop(path, &result);
        }
    }
    Ok(result)
}

/// Invoke `apps/node/lib/cli.js local-admin inspect` with optional scoped diagnostic flags.
pub fn run_local_admin_inspect_sync(
    paths: &DesktopPaths,
    bundle: &ActiveBundlePaths,
    im_origin: &str,
    owner_id: Option<&str>,
    log_query: Option<&str>,
    inspect_options: LocalInspectOptions,
    storage_key: Option<&str>,
) -> Result<LocalAdminResult, String> {
    run_local_admin_with_inspect_options_sync(
        paths,
        bundle,
        im_origin,
        LocalAdminCommand::Inspect,
        owner_id,
        log_query,
        inspect_options,
        None,
        storage_key,
    )
}

fn run_local_admin_with_inspect_options_sync(
    paths: &DesktopPaths,
    bundle: &ActiveBundlePaths,
    im_origin: &str,
    subcommand: LocalAdminCommand,
    owner_id: Option<&str>,
    log_query: Option<&str>,
    inspect_options: LocalInspectOptions,
    stdin_payload: Option<&Value>,
    storage_key: Option<&str>,
) -> Result<LocalAdminResult, String> {
    let mut cmd = Command::new(&bundle.node_bin);
    configure_hidden_command(&mut cmd);
    cmd.arg(&bundle.cli_js).arg("local-admin");
    cmd.args(subcommand.argv());
    let empty = json!({});
    let input = stdin_payload.unwrap_or(&empty);
    if !subcommand.valid_input(input) {
        return Err(format!("Invalid local-admin {subcommand:?} request"));
    }
    cmd.arg("--origin").arg(im_origin);
    cmd.env_remove("CREWDEN_LAN_IM_ID");
    let resolved_lan_id = storage_key.and_then(|sk| {
        if let Some(id) = crate::config::lan_id(sk) {
            return Some(id.to_string());
        }
        if sk == crate::config::SOLO_STORAGE_KEY {
            return None;
        }
        fs::read_to_string(paths.host_config_path())
            .ok()
            .and_then(|raw| serde_json::from_str::<crate::config::PersistedHostConfig>(&raw).ok())
            .and_then(|cfg| cfg.lan_id_for_key(sk).map(str::to_string))
    });
    if let Some(id) = resolved_lan_id.as_deref() {
        cmd.arg("--config").arg(paths.connection_config_path(storage_key.unwrap())?);
        cmd.env("CREWDEN_LAN_IM_ID", id);
    } else if storage_key == Some(crate::config::SOLO_STORAGE_KEY) {
        cmd.arg("--config")
            .arg(paths.solo_connection_dir().join("config.yaml"));
    } else if let Some(sk) = storage_key.filter(|sk| *sk != im_origin) {
        cmd.arg("--config").arg(paths.connection_config_path(sk)?);
    } else if let Ok(config) = paths.connection_config_path(im_origin) {
        if !config.starts_with(&paths.nano_install_root) {
            cmd.arg("--config").arg(config);
        }
    }
    if let Some(owner) = owner_id {
        if !owner.is_empty() {
            cmd.arg("--owner-id").arg(owner);
        }
    }
    if let Some(q) = log_query {
        if !q.trim().is_empty() {
            cmd.arg("--log-query").arg(q);
        }
    }
    if matches!(subcommand, LocalAdminCommand::Inspect) {
        if inspect_options.include_logs == Some(false) {
            cmd.arg("--no-logs");
        }
        if inspect_options.include_browser == Some(false) {
            cmd.arg("--no-browser");
        }
        if inspect_options.probe_chrome == Some(false) {
            cmd.arg("--no-chrome-probe");
        }
        if inspect_options.include_workers == Some(false) {
            cmd.arg("--no-workers");
        }
    }
    cmd.env("CREWDEN_DESKTOP_HOME", &paths.desktop_home)
        .env("CREWDEN_DESKTOP_HELPERS_DIR", paths.desktop_home.join("helpers"))
        .env("NANO_INSTALL_ROOT", &paths.nano_install_root)
        .env("CREWDEN_DESKTOP_MANAGED", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(seed_dir) = desktop_driver::resolved_seed_archives_dir(None) {
        cmd.env("CREWDEN_DESKTOP_SEED_ARCHIVES_DIR", seed_dir);
    }
    // Strip inherited parent-shell proxy variables and attach the active Desktop broker descriptor.
    for key in [
        "HTTP_PROXY",
        "http_proxy",
        "HTTPS_PROXY",
        "https_proxy",
        "ALL_PROXY",
        "all_proxy",
        "NO_PROXY",
        "no_proxy",
        "NODE_USE_ENV_PROXY",
        "CREWDEN_DESKTOP_PROXY_BROKER_URL",
        "CREWDEN_DESKTOP_PROXY_GENERATION",
    ] {
        cmd.env_remove(key);
    }
    if let Ok(raw) = fs::read_to_string(crate::network_proxy::runtime_broker_descriptor_path(paths)) {
        if let Ok(desc) =
            serde_json::from_str::<crate::network_proxy::RuntimeBrokerDescriptor>(&raw)
        {
            if desc.pid == std::process::id() && desc.port > 0 && !desc.token.is_empty() {
                let broker_url = format!("http://crewden:{}@127.0.0.1:{}", desc.token, desc.port);
                let lan_host = resolved_lan_id
                    .as_deref()
                    .and_then(|_| url::Url::parse(im_origin).ok())
                    .and_then(|u| u.host_str().map(str::to_string));
                let no_proxy = match lan_host.as_deref().filter(|h| !h.is_empty()) {
                    Some(h) => format!("{},{h}", crate::network_proxy::MINIMAL_LOOPBACK_NO_PROXY),
                    None => crate::network_proxy::MINIMAL_LOOPBACK_NO_PROXY.to_string(),
                };
                cmd.env("CREWDEN_DESKTOP_PROXY_BROKER_URL", &broker_url)
                    .env("CREWDEN_DESKTOP_PROXY_GENERATION", &desc.generation)
                    .env("NODE_USE_ENV_PROXY", "1")
                    .env("HTTP_PROXY", &broker_url)
                    .env("http_proxy", &broker_url)
                    .env("HTTPS_PROXY", &broker_url)
                    .env("https_proxy", &broker_url)
                    .env("ALL_PROXY", &broker_url)
                    .env("all_proxy", &broker_url)
                    .env("NO_PROXY", &no_proxy)
                    .env("no_proxy", &no_proxy);
            }
        }
    }
    if let Some(ref test_auto) = paths.test_autostart_dir {
        cmd.env("NANO_TEST_AUTOSTART_DIR", test_auto);
    } else {
        cmd.env_remove("NANO_TEST_AUTOSTART_DIR");
    }
    if let Ok(loopback_http) = std::env::var("NANO_ALLOW_LOOPBACK_UPDATE_HTTP") {
        cmd.env("NANO_ALLOW_LOOPBACK_UPDATE_HTTP", loopback_http);
    }
    if let Ok(loopback_origin) = std::env::var("NANO_LOOPBACK_RELEASE_ORIGIN") {
        cmd.env("NANO_LOOPBACK_RELEASE_ORIGIN", loopback_origin);
    }

    cmd.env("CREWDEN_DESKTOP_EXIT_FILE", crate::quit::marker(paths));
    cmd.env_remove("CREWDEN_DESKTOP_EXIT_DEADLINE_MS");
    let quit = crate::quit::started();
    if let Some(start) = quit {
        if subcommand != LocalAdminCommand::Lifecycle || input["action"] != "stop"
            || input["preserve_user_stopped"] != true {
            return Err("Desktop is quitting".into());
        }
        let left = std::time::Duration::from_secs(7).saturating_sub(start.elapsed());
        if left.is_zero() { return Err("Desktop stop deadline expired".into()); }
        let end = (SystemTime::now() + left).duration_since(UNIX_EPOCH).unwrap_or_default();
        cmd.env("CREWDEN_DESKTOP_EXIT_DEADLINE_MS", end.as_millis().to_string());
    }
    let runtime_timeout = local_admin_runtime_timeout_for_os(subcommand, cfg!(windows));
    let output = crate::quit::run(&mut cmd, input, quit.is_some(), runtime_timeout)
        .map_err(|e| format!("Failed waiting for local-admin: {}", e))?;
    let stdout_str = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr_str = String::from_utf8_lossy(&output.stderr).trim().to_string();

    if let Some(last_line) = stdout_str.lines().rev().find(|l| l.trim_start().starts_with('{')) {
        if let Ok(parsed) = serde_json::from_str::<Value>(last_line) {
            let ok = parsed["ok"] == true;
            let valid = if ok {
                output.status.success() && crate::generated_desktop_local::valid_admin_success(&parsed)
                    && subcommand.valid_output(&parsed["data"])
            } else {
                output.status.code() == Some(2) && crate::generated_desktop_local::valid_admin_failure(&parsed)
            };
            if !valid { return Err(format!("Invalid local-admin {subcommand:?} response")); }
            let status = parsed["status"].as_u64().unwrap() as u16;
            if ok {
                let mut body = parsed["data"].clone();
                if matches!(subcommand, LocalAdminCommand::Inspect | LocalAdminCommand::Supervise) && matches!(body["ownership"].as_str(), Some("managed_online" | "managed_stopped")) {
                    let task = body.as_object_mut().and_then(|obj| obj.remove("scheduled_at_login"));
                    let enabled = task.as_ref().and_then(Value::as_bool) == Some(true)
                        || (body["autostart"] == true && crate::autostart::get_desktop_login_autostart(paths));
                    body["autostart"] = json!(enabled);
                }
                return Ok(LocalAdminResult { status, ok: true, body });
            }
            let message = parsed["message"]
                .as_str()
                .unwrap_or("Local node operation failed")
                .to_string();
            let code = parsed["error_code"].as_str().unwrap_or("local_admin_error");
            let mut body = json!({
                "code": code,
                "detail": message,
            });
            if let Some(config_path) = parsed["config_path"].as_str().filter(|s| !s.is_empty()) {
                body["config_path"] = json!(config_path);
            }
            return Ok(LocalAdminResult {
                status,
                ok: false,
                body,
            });
        }
    }

    Err(if !stderr_str.is_empty() {
        stderr_str
    } else {
        format!("local-admin exited with status {}", output.status)
    })
}


#[cfg(test)]
mod inspect_tests;
#[cfg(test)]
mod installer_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod seed_tests;
