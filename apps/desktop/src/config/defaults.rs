use super::{classify_im_origin, normalize_im_origin, DesktopPaths, ImOriginSecurity, OFFICIAL_IM_ORIGIN};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DesktopDefaultsFile {
    #[serde(default)]
    pub default_im_origin: Option<String>,
    #[serde(default)]
    pub trusted_release_base_url: Option<String>,
    #[serde(default)]
    pub allow_private_http_release_base: Option<bool>,
    #[serde(default)]
    pub usage_receiver_url: Option<String>,
    #[serde(default)]
    pub usage_channel: Option<String>,
    #[serde(default)]
    pub usage_write_token: Option<String>,
    #[serde(default)]
    pub usage_allow_private_http: Option<bool>,
}

/// Resolve only explicit statistics metadata; malformed configuration disables reporting.
/// This does not grant consent and never derives a receiver from a connected workspace.
pub fn resolve_usage_distribution(paths: &DesktopPaths, seed_dir: Option<&Path>) -> Option<(String, String, bool, String)> {
    let mut candidates = vec![paths.desktop_defaults_path()];
    if let Some(dir) = seed_dir { candidates.push(dir.join("desktop-defaults.json")); }
    for path in candidates {
        let Ok(raw) = fs::read_to_string(path) else { continue };
        let Ok(defaults) = serde_json::from_str::<DesktopDefaultsFile>(&raw) else { return None };
        let Some(receiver) = defaults.usage_receiver_url else { continue };
        let url = url::Url::parse(receiver.trim()).ok()?;
        if url.path() != crate::host_server::desktop_http::USAGE_INGEST.path { return None; }
        if !url.username().is_empty() || url.password().is_some() || url.query().is_some() || url.fragment().is_some() { return None; }
        let (_, security) = classify_im_origin(url.origin().ascii_serialization().as_str()).ok()?;
        let private_http = matches!(security, ImOriginSecurity::LoopbackHttp | ImOriginSecurity::PrivateHttp);
        if security != ImOriginSecurity::Https && !(private_http && defaults.usage_allow_private_http == Some(true)) { return None; }
        let channel = defaults.usage_channel.unwrap_or_else(|| "official".to_string());
        if channel.is_empty() || channel.len() > 80 || !channel.bytes().all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c)) { return None; }
        let token = defaults.usage_write_token.unwrap_or_default();
        if token.len() > 512 || token.chars().any(char::is_control) { return None; }
        return Some((url.to_string(), channel, private_http, token));
    }
    None
}

/// Resolve an explicitly preset IM origin from `<desktop_home>/desktop-defaults.json`,
/// bundled `seed-archives/desktop-defaults.json`, or `CREWDEN_DEFAULT_IM_ORIGIN` (returning `None` for generic official installs).
pub fn resolve_preset_default_im_origin(paths: &DesktopPaths, seed_dir: Option<&Path>) -> Option<String> {
    let mut candidate_paths = vec![paths.desktop_defaults_path()];
    if let Some(dir) = seed_dir {
        candidate_paths.push(dir.join("desktop-defaults.json"));
    }
    for p in candidate_paths {
        if let Ok(raw) = fs::read_to_string(&p) {
            if let Ok(defaults) = serde_json::from_str::<DesktopDefaultsFile>(&raw) {
                if let Some(ref origin) = defaults.default_im_origin {
                    if let Ok(normalized) = normalize_im_origin(origin) {
                        return Some(normalized);
                    }
                }
            }
        }
    }
    std::env::var("CREWDEN_DEFAULT_IM_ORIGIN")
        .ok()
        .and_then(|v| normalize_im_origin(&v).ok())
}

/// Resolve the default IM origin from `<desktop_home>/desktop-defaults.json`,
/// bundled `seed-archives/desktop-defaults.json`, `CREWDEN_DEFAULT_IM_ORIGIN`, or the official IM.
pub fn resolve_default_im_origin(paths: &DesktopPaths, seed_dir: Option<&Path>) -> String {
    resolve_preset_default_im_origin(paths, seed_dir)
        .unwrap_or_else(|| OFFICIAL_IM_ORIGIN.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::DesktopCliOptions;

    #[test]
    fn usage_distribution_is_explicit_and_rejects_unsafe_receivers() {
        let root = tempfile::tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(root.path().to_owned()),
            ..Default::default()
        }).unwrap();
        assert!(resolve_usage_distribution(&paths,None).is_none());
        fs::write(paths.desktop_defaults_path(), r#"{"default_im_origin":"https://im.example.com"}"#).unwrap();
        assert!(resolve_usage_distribution(&paths,None).is_none());
        fs::write(paths.desktop_defaults_path(), r#"{"usage_receiver_url":"http://10.0.0.2:8011/im/v1/usage/ingest","usage_channel":"internal"}"#).unwrap();
        assert!(resolve_usage_distribution(&paths,None).is_none());
        fs::write(paths.desktop_defaults_path(), r#"{"usage_receiver_url":"http://10.0.0.2:8011/im/v1/usage/ingest","usage_channel":"internal","usage_allow_private_http":true}"#).unwrap();
        assert_eq!(resolve_usage_distribution(&paths,None),Some(("http://10.0.0.2:8011/im/v1/usage/ingest".into(),"internal".into(),true,String::new())));
        for receiver in ["https://example.com/other", "http://public.example.com/ingest", "https://secret@example.com/ingest", "https://example.com/ingest?token=x"] {
            fs::write(paths.desktop_defaults_path(), serde_json::json!({"usage_receiver_url":receiver,"usage_allow_private_http":true}).to_string()).unwrap();
            assert!(resolve_usage_distribution(&paths,None).is_none());
        }
    }
}
