use super::{
    UpdaterMode, VerifiedDesktopManifest, VerifiedPlatformInstaller, CURRENT_DATA_EPOCH,
    CURRENT_DESKTOP_SHELL_PROTOCOL, CURRENT_UPDATER_PROTOCOL, GITHUB_RELEASE_PREFIX,
};
use crate::config::{classify_im_origin, DesktopDefaultsFile, DesktopPaths, ImOriginSecurity};
use serde_json::Value;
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

fn normalize_release_base_url(raw: &str, allow_private_http: bool) -> Option<String> {
    let parsed = Url::parse(raw.trim()).ok()?;
    if !parsed.username().is_empty() || parsed.password().is_some() || parsed.query().is_some() || parsed.fragment().is_some() {
        return None;
    }
    let port_suffix = parsed.port().map(|p| format!(":{}", p)).unwrap_or_default();
    let origin_candidate = format!("{}://{}{}", parsed.scheme(), parsed.host_str()?, port_suffix);
    let (norm_origin, security) = classify_im_origin(&origin_candidate).ok()?;
    let allowed = matches!(security, ImOriginSecurity::Https | ImOriginSecurity::LoopbackHttp)
        || (allow_private_http && security == ImOriginSecurity::PrivateHttp);
    if !allowed {
        return None;
    }
    let clean_path = parsed.path().trim_end_matches('/');
    Some(format!("{}{}/", norm_origin, clean_path))
}

#[derive(Debug, Clone, Default)]
pub struct TrustedReleaseConfig {
    pub trusted_bases: Vec<String>,
    pub allow_private_http: bool,
}

pub fn load_trusted_release_config(paths: &DesktopPaths, active_version_root: Option<&Path>) -> TrustedReleaseConfig {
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

    if let Ok(loopback) = std::env::var("NANO_LOOPBACK_RELEASE_ORIGIN") {
        let trimmed = loopback.trim();
        if !trimmed.is_empty() {
            trusted_bases.push(trimmed.to_string());
        }
    }

    TrustedReleaseConfig {
        trusted_bases,
        allow_private_http,
    }
}

/// Parse and verify a Desktop release manifest identically to `@nano/product-contracts` `parseReleaseManifest`.
pub fn parse_desktop_release_manifest(
    input: &Value,
    expected_desktop_platform: &str,
    trusted: &TrustedReleaseConfig,
) -> Option<VerifiedDesktopManifest> {
    let obj = input.as_object()?;
    let version = obj.get("version")?.as_str()?;
    let sha256 = obj.get("sha256")?.as_str()?;
    if !is_hex_len(sha256, 64) {
        return None;
    }
    let source_commit = obj.get("source_commit")?.as_str()?;
    if !is_hex_len(source_commit, 40) {
        return None;
    }
    let tag = if is_hex_len(version, 40) {
        if source_commit != version {
            return None;
        }
        format!("node-{}", version)
    } else if parse_strict_semver(version).is_some() {
        format!("v{}", version)
    } else {
        return None;
    };

    if obj.get("node_major")?.as_u64() != Some(24) || obj.get("pnpm_version")?.as_str() != Some("11.7.0") {
        return None;
    }
    let updater_protocol = obj.get("updater_protocol")?.as_u64().filter(|&n| n >= 1)?;
    let data_epoch = obj.get("data_epoch")?.as_u64().filter(|&n| n >= 1)?;
    let shell_protocol = obj.get("shell_protocol")?.as_u64().filter(|&n| n >= 1)?;
    let size = obj.get("size")?.as_u64().filter(|&n| n >= 1)?;

    let release_notes = match obj.get("release_notes") {
        None | Some(Value::Null) => None,
        Some(v) => {
            let s = v.as_str()?;
            if s.encode_utf16().count() > 2000 {
                return None;
            }
            Some(s.to_string())
        }
    };

    let (expected_pkg, expected_installer) = match expected_desktop_platform {
        "desktop-darwin-arm64" => ("desktop-darwin-arm64.json", "Crewden-Desktop-arm64.dmg"),
        "desktop-win32-x64" => ("desktop-win32-x64.json", "Crewden-Desktop-Setup-x64.exe"),
        _ => return None,
    };

    let package = obj.get("package")?.as_str()?;
    let platform = obj.get("platform")?.as_str()?;
    if package != expected_pkg || platform != expected_desktop_platform {
        return None;
    }

    let macos_distribution = match obj.get("macos_distribution") {
        None | Some(Value::Null) => None,
        Some(v) => {
            if expected_desktop_platform != "desktop-darwin-arm64" {
                return None;
            }
            let s = v.as_str()?;
            if !matches!(s, "unsigned-test" | "unnotarized" | "developer-id-notarized") {
                return None;
            }
            Some(s.to_string())
        }
    };

    let mut base = format!("{}{}/", GITHUB_RELEASE_PREFIX, tag);
    let mut normalized_release_base_url = None;
    if let Some(raw_base_val) = obj.get("release_base_url") {
        if !raw_base_val.is_null() {
            let raw_base = raw_base_val.as_str()?;
            let candidate = normalize_release_base_url(raw_base, trusted.allow_private_http)?;
            let matched = trusted
                .trusted_bases
                .iter()
                .filter_map(|item| normalize_release_base_url(item, trusted.allow_private_http))
                .any(|t| candidate == t || candidate == format!("{}{}/", t, tag));
            if !matched {
                return None;
            }
            base = candidate.clone();
            normalized_release_base_url = Some(candidate);
        }
    }

    let download_url = obj.get("download_url")?.as_str()?;
    if download_url != format!("{}{}", base, expected_pkg) {
        return None;
    }

    let inst_obj = obj.get("installer")?.as_object()?;
    let inst_url = inst_obj.get("download_url")?.as_str()?;
    let inst_sha = inst_obj.get("sha256")?.as_str()?;
    let inst_size = inst_obj.get("size")?.as_u64().filter(|&n| n >= 1)?;
    if inst_url != format!("{}{}", base, expected_installer) || !is_hex_len(inst_sha, 64) {
        return None;
    }

    Some(VerifiedDesktopManifest {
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
