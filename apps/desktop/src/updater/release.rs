use super::{
    now_secs, UpdaterMode, VerifiedDesktopManifest, VerifiedPlatformInstaller, CURRENT_DATA_EPOCH,
    CURRENT_DESKTOP_SHELL_PROTOCOL, CURRENT_UPDATER_PROTOCOL, GITHUB_RELEASE_PREFIX,
};
use crate::config::{
    classify_im_origin, write_private_json, DesktopDefaultsFile, DesktopPaths, ImOriginSecurity,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;
use std::fs;
use std::path::Path;
use url::Url;

pub(super) fn is_hex_len(s: &str, expected: usize) -> bool {
    s.len() == expected && s.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

pub fn parse_strict_semver(v: &str) -> Option<(u64, u64, u64)> {
    let parts: Vec<&str> = v.split('.').collect();
    if parts.len() != 3 {
        return None;
    }
    let parse_seg = |seg: &str| -> Option<u64> {
        if seg.is_empty() || (seg.len() > 1 && seg.starts_with('0')) || !seg.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        seg.parse::<u64>().ok()
    };
    Some((parse_seg(parts[0])?, parse_seg(parts[1])?, parse_seg(parts[2])?))
}

fn parse_release_base_parts(raw: &str) -> Option<(String, String, ImOriginSecurity)> {
    let parsed = Url::parse(raw.trim()).ok()?;
    if !parsed.username().is_empty() || parsed.password().is_some() || parsed.query().is_some() || parsed.fragment().is_some() {
        return None;
    }
    let port_suffix = parsed.port().map(|p| format!(":{}", p)).unwrap_or_default();
    let origin_candidate = format!("{}://{}{}", parsed.scheme(), parsed.host_str()?, port_suffix);
    let (norm_origin, security) = classify_im_origin(&origin_candidate).ok()?;
    if security == ImOriginSecurity::RejectedPublicHttp {
        return None;
    }
    let clean_path = parsed.path().trim_end_matches('/').to_string();
    Some((norm_origin, clean_path, security))
}

fn normalize_release_base_url(raw: &str, allow_private_http: bool) -> Option<String> {
    let (norm_origin, clean_path, security) = parse_release_base_parts(raw)?;
    let allowed = matches!(security, ImOriginSecurity::Https | ImOriginSecurity::LoopbackHttp)
        || (allow_private_http && security == ImOriginSecurity::PrivateHttp);
    if !allowed {
        return None;
    }
    Some(format!("{}{}/", norm_origin, clean_path))
}

#[derive(Debug, Clone, Default)]
pub struct TrustedReleaseConfig {
    pub trusted_bases: Vec<String>,
    pub allow_private_http: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
struct TrustedReleaseOverrideEntry {
    from_base_url: String,
    to_base_url: String,
    lan_im_id: String,
    updated_at: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct TrustedReleaseOverridesFile {
    #[serde(default)]
    entries: Vec<TrustedReleaseOverrideEntry>,
}

fn read_trusted_release_overrides(paths: &DesktopPaths) -> TrustedReleaseOverridesFile {
    fs::read_to_string(paths.trusted_release_overrides_path())
        .ok()
        .and_then(|raw| serde_json::from_str::<TrustedReleaseOverridesFile>(&raw).ok())
        .unwrap_or_default()
}

fn load_base_and_override_trusted_config(
    paths: &DesktopPaths,
    active_version_root: Option<&Path>,
) -> TrustedReleaseConfig {
    let mut trusted_bases = Vec::new();
    let mut allow_private_http = false;

    if let Some(root) = active_version_root {
        if let Ok(raw) = fs::read_to_string(root.join(".nano-release.json")) {
            if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                if val["allow_private_http_release_base"].as_bool() == Some(true) {
                    allow_private_http = true;
                }
                if let Some(u) = val["trusted_release_base_url"].as_str().or_else(|| val["release_base_url"].as_str()) {
                    trusted_bases.push(u.to_string());
                }
            }
        }
    }

    if let Ok(raw) = fs::read_to_string(paths.desktop_defaults_path()) {
        if let Ok(defaults) = serde_json::from_str::<DesktopDefaultsFile>(&raw) {
            if defaults.allow_private_http_release_base == Some(true) {
                allow_private_http = true;
            }
            if let Some(u) = defaults.trusted_release_base_url {
                trusted_bases.push(u);
            }
        }
    }

    // Only expand chained same-path private migrations when the base install itself
    // opts into private HTTP releases and already anchors at least one trusted base.
    if allow_private_http && !trusted_bases.is_empty() {
        let overrides = read_trusted_release_overrides(paths);
        if !overrides.entries.is_empty() {
            let mut reachable: HashSet<String> = trusted_bases
                .iter()
                .filter_map(|base| normalize_release_base_url(base, true))
                .collect();
            let mut changed = true;
            while changed {
                changed = false;
                for entry in &overrides.entries {
                    let Some((from_origin, from_path, _)) = parse_release_base_parts(&entry.from_base_url) else {
                        continue;
                    };
                    let Some((to_origin, to_path, to_security)) = parse_release_base_parts(&entry.to_base_url) else {
                        continue;
                    };
                    if !matches!(to_security, ImOriginSecurity::PrivateHttp | ImOriginSecurity::LoopbackHttp)
                        || from_path != to_path
                    {
                        continue;
                    }
                    let from_norm = format!("{}{}/", from_origin, from_path);
                    let to_norm = format!("{}{}/", to_origin, to_path);
                    if reachable.contains(&from_norm) && reachable.insert(to_norm.clone()) {
                        trusted_bases.push(to_norm);
                        changed = true;
                    }
                }
            }
        }
    }

    TrustedReleaseConfig {
        trusted_bases,
        allow_private_http,
    }
}

pub fn load_trusted_release_config(paths: &DesktopPaths, active_version_root: Option<&Path>) -> TrustedReleaseConfig {
    let mut cfg = load_base_and_override_trusted_config(paths, active_version_root);

    if let Ok(loopback) = std::env::var("NANO_LOOPBACK_RELEASE_ORIGIN") {
        let trimmed = loopback.trim();
        if !trimmed.is_empty() {
            cfg.trusted_bases.push(trimmed.to_string());
        }
    }

    cfg
}

/// Persist a same-origin private release base migration after a verified LAN relocation.
///
/// Only migrates bases whose normalized origin matches `old_origin` when the base installation
/// already enables private HTTP releases. Official installs and independent release hosts are untouched.
pub fn migrate_same_origin_trusted_release_base(
    paths: &DesktopPaths,
    active_version_root: Option<&Path>,
    old_origin: &str,
    new_origin: &str,
    lan_im_id: &str,
) -> Result<bool, String> {
    let cfg = load_base_and_override_trusted_config(paths, active_version_root);
    if !cfg.allow_private_http || cfg.trusted_bases.is_empty() {
        return Ok(false);
    }
    let Ok((old_norm, _)) = classify_im_origin(old_origin) else {
        return Ok(false);
    };
    let Ok((new_norm, new_security)) = classify_im_origin(new_origin) else {
        return Ok(false);
    };
    if !matches!(new_security, ImOriginSecurity::PrivateHttp | ImOriginSecurity::LoopbackHttp)
        || old_norm == new_norm
    {
        return Ok(false);
    }

    let mut hops: Vec<(String, String)> = Vec::new();
    let mut seen: HashSet<(String, String)> = HashSet::new();
    for base in &cfg.trusted_bases {
        let Some((base_origin, clean_path, _)) = parse_release_base_parts(base) else {
            continue;
        };
        if base_origin != old_norm {
            continue;
        }
        let from_base_url = format!("{}{}/", base_origin, clean_path);
        let to_base_url = format!("{}{}/", new_norm, clean_path);
        if seen.insert((from_base_url.clone(), to_base_url.clone())) {
            hops.push((from_base_url, to_base_url));
        }
    }
    if hops.is_empty() {
        return Ok(false);
    }

    let mut file = read_trusted_release_overrides(paths);
    let ts = now_secs();
    for (from_base_url, to_base_url) in hops {
        if let Some(existing) = file
            .entries
            .iter_mut()
            .find(|e| e.from_base_url == from_base_url && e.to_base_url == to_base_url)
        {
            existing.lan_im_id = lan_im_id.to_string();
            existing.updated_at = ts;
        } else {
            file.entries.push(TrustedReleaseOverrideEntry {
                from_base_url,
                to_base_url,
                lan_im_id: lan_im_id.to_string(),
                updated_at: ts,
            });
        }
    }
    write_private_json(&paths.trusted_release_overrides_path(), &file)?;
    Ok(true)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ManifestVerifyError {
    UntrustedReleaseSource,
    InvalidManifest,
}

/// Parse and verify a Desktop release manifest while distinguishing an untrusted release source from an invalid manifest.
pub fn parse_desktop_release_manifest_detailed(
    input: &Value,
    expected_desktop_platform: &str,
    trusted: &TrustedReleaseConfig,
) -> Result<VerifiedDesktopManifest, ManifestVerifyError> {
    let obj = input.as_object().ok_or(ManifestVerifyError::InvalidManifest)?;

    // Step 1: Syntax and basic security pre-parse of optional `release_base_url` (rejects malformed URLs,
    // userinfo/query/fragment, and public plain HTTP as `InvalidManifest` without prematurely rejecting private HTTP).
    let parsed_release_base = match obj.get("release_base_url") {
        None | Some(Value::Null) => None,
        Some(raw_base_val) => {
            let raw_base = raw_base_val.as_str().ok_or(ManifestVerifyError::InvalidManifest)?;
            let (norm_origin, clean_path, security) =
                parse_release_base_parts(raw_base).ok_or(ManifestVerifyError::InvalidManifest)?;
            Some((format!("{}{}/", norm_origin, clean_path), security))
        }
    };

    // Step 2: Full manifest field and URL integrity validation before trust policy checks.
    let version = obj.get("version").and_then(Value::as_str).ok_or(ManifestVerifyError::InvalidManifest)?;
    let sha256 = obj.get("sha256").and_then(Value::as_str).ok_or(ManifestVerifyError::InvalidManifest)?;
    if !is_hex_len(sha256, 64) {
        return Err(ManifestVerifyError::InvalidManifest);
    }
    let source_commit = obj.get("source_commit").and_then(Value::as_str).ok_or(ManifestVerifyError::InvalidManifest)?;
    if !is_hex_len(source_commit, 40) {
        return Err(ManifestVerifyError::InvalidManifest);
    }
    let tag = if is_hex_len(version, 40) {
        if source_commit != version {
            return Err(ManifestVerifyError::InvalidManifest);
        }
        format!("node-{}", version)
    } else if parse_strict_semver(version).is_some() {
        format!("v{}", version)
    } else {
        return Err(ManifestVerifyError::InvalidManifest);
    };

    if obj.get("node_major").and_then(Value::as_u64) != Some(24)
        || obj.get("pnpm_version").and_then(Value::as_str) != Some("11.7.0")
    {
        return Err(ManifestVerifyError::InvalidManifest);
    }
    let updater_protocol = obj
        .get("updater_protocol")
        .and_then(Value::as_u64)
        .filter(|&n| n >= 1)
        .ok_or(ManifestVerifyError::InvalidManifest)?;
    let data_epoch = obj
        .get("data_epoch")
        .and_then(Value::as_u64)
        .filter(|&n| n >= 1)
        .ok_or(ManifestVerifyError::InvalidManifest)?;
    let shell_protocol = obj
        .get("shell_protocol")
        .and_then(Value::as_u64)
        .filter(|&n| n >= 1)
        .ok_or(ManifestVerifyError::InvalidManifest)?;
    let size = obj
        .get("size")
        .and_then(Value::as_u64)
        .filter(|&n| n >= 1)
        .ok_or(ManifestVerifyError::InvalidManifest)?;

    let release_notes = match obj.get("release_notes") {
        None | Some(Value::Null) => None,
        Some(v) => {
            let s = v.as_str().ok_or(ManifestVerifyError::InvalidManifest)?;
            if s.encode_utf16().count() > 2000 {
                return Err(ManifestVerifyError::InvalidManifest);
            }
            Some(s.to_string())
        }
    };

    let (expected_pkg, expected_installer) = match expected_desktop_platform {
        "desktop-darwin-arm64" => ("desktop-darwin-arm64.json", "Crewden-Desktop-arm64.dmg"),
        "desktop-win32-x64" => ("desktop-win32-x64.json", "Crewden-Desktop-Setup-x64.exe"),
        _ => return Err(ManifestVerifyError::InvalidManifest),
    };

    let package = obj.get("package").and_then(Value::as_str).ok_or(ManifestVerifyError::InvalidManifest)?;
    let platform = obj.get("platform").and_then(Value::as_str).ok_or(ManifestVerifyError::InvalidManifest)?;
    if package != expected_pkg || platform != expected_desktop_platform {
        return Err(ManifestVerifyError::InvalidManifest);
    }

    let macos_distribution = match obj.get("macos_distribution") {
        None | Some(Value::Null) => None,
        Some(v) => {
            if expected_desktop_platform != "desktop-darwin-arm64" {
                return Err(ManifestVerifyError::InvalidManifest);
            }
            let s = v.as_str().ok_or(ManifestVerifyError::InvalidManifest)?;
            if !matches!(s, "unsigned-test" | "unnotarized" | "developer-id-notarized") {
                return Err(ManifestVerifyError::InvalidManifest);
            }
            Some(s.to_string())
        }
    };

    let base = parsed_release_base
        .as_ref()
        .map(|(candidate, _)| candidate.clone())
        .unwrap_or_else(|| format!("{}{}/", GITHUB_RELEASE_PREFIX, tag));

    let download_url = obj.get("download_url").and_then(Value::as_str).ok_or(ManifestVerifyError::InvalidManifest)?;
    if download_url != format!("{}{}", base, expected_pkg) {
        return Err(ManifestVerifyError::InvalidManifest);
    }

    let inst_obj = obj.get("installer").and_then(Value::as_object).ok_or(ManifestVerifyError::InvalidManifest)?;
    let inst_url = inst_obj.get("download_url").and_then(Value::as_str).ok_or(ManifestVerifyError::InvalidManifest)?;
    let inst_sha = inst_obj.get("sha256").and_then(Value::as_str).ok_or(ManifestVerifyError::InvalidManifest)?;
    let inst_size = inst_obj
        .get("size")
        .and_then(Value::as_u64)
        .filter(|&n| n >= 1)
        .ok_or(ManifestVerifyError::InvalidManifest)?;
    if inst_url != format!("{}{}", base, expected_installer) || !is_hex_len(inst_sha, 64) {
        return Err(ManifestVerifyError::InvalidManifest);
    }

    // Step 3: Release source trust policy and whitelist check.
    let mut normalized_release_base_url = None;
    if let Some((candidate, security)) = parsed_release_base {
        if security == ImOriginSecurity::PrivateHttp && !trusted.allow_private_http {
            return Err(ManifestVerifyError::UntrustedReleaseSource);
        }
        let matched = trusted
            .trusted_bases
            .iter()
            .filter_map(|item| normalize_release_base_url(item, trusted.allow_private_http))
            .any(|t| candidate == t || candidate == format!("{}{}/", t, tag));
        if !matched {
            return Err(ManifestVerifyError::UntrustedReleaseSource);
        }
        normalized_release_base_url = Some(candidate);
    }

    Ok(VerifiedDesktopManifest {
        version: version.to_string(),
        source_commit: source_commit.to_string(),
        sha256: sha256.to_string(),
        download_url: download_url.to_string(),
        release_base_url: normalized_release_base_url,
        package: package.to_string(),
        platform: platform.to_string(),
        size,
        updater_protocol,
        data_epoch,
        shell_protocol,
        macos_distribution,
        release_notes,
        installer: VerifiedPlatformInstaller {
            download_url: inst_url.to_string(),
            sha256: inst_sha.to_string(),
            size: inst_size,
            filename: expected_installer.to_string(),
        },
    })
}

/// Parse and verify a Desktop release manifest identically to `@nano/product-contracts` `parseReleaseManifest`.
pub fn parse_desktop_release_manifest(
    input: &Value,
    expected_desktop_platform: &str,
    trusted: &TrustedReleaseConfig,
) -> Option<VerifiedDesktopManifest> {
    parse_desktop_release_manifest_detailed(input, expected_desktop_platform, trusted).ok()
}

/// Classify whether a verified target manifest is already current, eligible for `hot_bundle`, or requires `installer`.
pub fn classify_target_release(
    current_version: &str,
    current_sha256: Option<&str>,
    target: &VerifiedDesktopManifest,
) -> Option<UpdaterMode> {
    if target.shell_protocol < CURRENT_DESKTOP_SHELL_PROTOCOL
        || target.updater_protocol < CURRENT_UPDATER_PROTOCOL
        || target.data_epoch < CURRENT_DATA_EPOCH
    {
        return None;
    }
    if let (Some(cur_sem), Some(tgt_sem)) = (parse_strict_semver(current_version), parse_strict_semver(&target.version)) {
        if tgt_sem < cur_sem {
            return None;
        }
    }
    if current_sha256 == Some(target.sha256.as_str())
        && current_version == target.version
        && target.shell_protocol == CURRENT_DESKTOP_SHELL_PROTOCOL
        && target.updater_protocol == CURRENT_UPDATER_PROTOCOL
        && target.data_epoch == CURRENT_DATA_EPOCH
    {
        return None;
    }
    if target.shell_protocol == CURRENT_DESKTOP_SHELL_PROTOCOL
        && target.updater_protocol == CURRENT_UPDATER_PROTOCOL
        && target.data_epoch == CURRENT_DATA_EPOCH
    {
        Some(UpdaterMode::HotBundle)
    } else {
        Some(UpdaterMode::Installer)
    }
}
