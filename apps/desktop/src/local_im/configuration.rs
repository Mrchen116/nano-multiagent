use crate::config::{random_hex_token, DesktopPaths};
use serde_json::{json, Value};
use std::fs;
use std::path::Path;

fn unquote_yaml_scalar(raw: &str) -> String {
    let v = raw.trim();
    if v.starts_with('\'') && v.len() >= 2 {
        let bytes = v.as_bytes();
        let mut idx = 1;
        let mut out = String::new();
        while idx < bytes.len() {
            if bytes[idx] == b'\'' {
                if idx + 1 < bytes.len() && bytes[idx + 1] == b'\'' {
                    out.push('\'');
                    idx += 2;
                    continue;
                }
                break;
            }
            if let Some(ch) = v[idx..].chars().next() {
                out.push(ch);
                idx += ch.len_utf8();
            } else {
                break;
            }
        }
        return out;
    }
    if v.starts_with('"') {
        if let Ok(parsed) = serde_json::from_str::<String>(v) {
            return parsed;
        }
    }
    let without_comment = match v.find(" #") {
        Some(pos) => &v[..pos],
        None => v,
    };
    without_comment.trim().to_string()
}

/// Read `im_service.url` from a `js-yaml` or JSON `config.yaml`.
pub fn read_im_service_url_from_config(raw: &str) -> Option<String> {
    let trimmed_all = raw.trim();
    if trimmed_all.is_empty() {
        return None;
    }
    if let Ok(val) = serde_json::from_str::<Value>(trimmed_all) {
        return val["im_service"]["url"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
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
            if let Some(rest) = trimmed.strip_prefix("im_service:") {
                let rest_trim = rest.trim();
                if rest_trim.is_empty() || rest_trim.starts_with('#') {
                    in_im_block = true;
                    child_indent = None;
                    continue;
                }
                if let Ok(inline_val) = serde_json::from_str::<Value>(rest_trim) {
                    if let Some(u) = inline_val["url"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
                        return Some(u.to_string());
                    }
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
        if let Some(raw_val) = trimmed.strip_prefix("url:") {
            let parsed = unquote_yaml_scalar(raw_val);
            if !parsed.is_empty() && parsed != "~" && parsed != "null" {
                return Some(parsed);
            }
        }
    }
    None
}

/// Read `node.node_id` from a `js-yaml` or JSON `config.yaml`.
pub fn read_node_id_from_config(raw: &str) -> Option<String> {
    let trimmed_all = raw.trim();
    if trimmed_all.is_empty() {
        return None;
    }
    if let Ok(val) = serde_json::from_str::<Value>(trimmed_all) {
        return val["node"]["node_id"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
    }

    let mut in_node_block = false;
    let mut child_indent: Option<usize> = None;
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed == "---" || trimmed == "..." {
            continue;
        }
        let indent = line.len() - line.trim_start_matches(' ').len();
        if indent == 0 {
            if let Some(rest) = trimmed.strip_prefix("node:") {
                let rest_trim = rest.trim();
                if rest_trim.is_empty() || rest_trim.starts_with('#') {
                    in_node_block = true;
                    child_indent = None;
                    continue;
                }
                if let Ok(inline_val) = serde_json::from_str::<Value>(rest_trim) {
                    if let Some(n) = inline_val["node_id"]
                        .as_str()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        return Some(n.to_string());
                    }
                }
            }
            in_node_block = false;
            child_indent = None;
            continue;
        }
        if !in_node_block {
            continue;
        }
        let expected = *child_indent.get_or_insert(indent);
        if indent != expected {
            continue;
        }
        if let Some(raw_val) = trimmed.strip_prefix("node_id:") {
            let parsed = unquote_yaml_scalar(raw_val);
            if !parsed.is_empty() && parsed != "~" && parsed != "null" {
                return Some(parsed);
            }
        }
    }
    None
}

/// Read `node.node_id` from `<nano_install_root>/connections/solo-local/config.yaml` when present.
pub fn read_primary_solo_host_node_id(paths: &DesktopPaths) -> Option<String> {
    let cfg_path = paths.solo_connection_dir().join("config.yaml");
    let raw = fs::read_to_string(cfg_path).ok()?;
    read_node_id_from_config(&raw)
}

pub(super) fn write_private_bytes(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Create directory {}: {e}", parent.display()))?;
    }
    let tmp = path.with_extension(format!("tmp-{}-{}", std::process::id(), random_hex_token(4)));
    if let Err(e) = fs::write(&tmp, bytes) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Write {}: {e}", tmp.display()));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    if let Err(e) = crate::file_io::rename_with_retry(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Rename {} to {}: {e}", tmp.display(), path.display()));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

/// Atomically synchronize `im_service.url` inside `connections/solo-local/config.yaml` when the loopback Solo IM port changes,
/// preserving `im_service.token` and every other configuration field verbatim.
pub fn sync_solo_connection_config_origin(
    config_path: &Path,
    runtime_origin: &str,
) -> Result<bool, String> {
    if !config_path.is_file() {
        return Ok(false);
    }
    let raw = fs::read_to_string(config_path)
        .map_err(|e| format!("Read {}: {e}", config_path.display()))?;
    let trimmed_all = raw.trim();
    if trimmed_all.is_empty() {
        return Ok(false);
    }

    if let Ok(mut json_val) = serde_json::from_str::<Value>(trimmed_all) {
        if json_val["im_service"]["url"].as_str() == Some(runtime_origin) {
            return Ok(false);
        }
        if let Some(im_obj) = json_val
            .get_mut("im_service")
            .and_then(|v| v.as_object_mut())
        {
            im_obj.insert("url".to_string(), json!(runtime_origin));
            let mut out = serde_json::to_vec_pretty(&json_val).map_err(|e| e.to_string())?;
            out.push(b'\n');
            write_private_bytes(config_path, &out)?;
            return Ok(true);
        }
        return Ok(false);
    }

    let line_ending = if raw.contains("\r\n") { "\r\n" } else { "\n" };
    let trailing_newline = raw.ends_with('\n');
    let mut in_im_block = false;
    let mut child_indent: Option<usize> = None;
    let mut changed = false;
    let mut updated_lines: Vec<String> = Vec::new();

    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed == "---" || trimmed == "..." {
            updated_lines.push(line.to_string());
            continue;
        }
        let indent = line.len() - line.trim_start_matches(' ').len();
        if indent == 0 {
            if let Some(rest) = trimmed.strip_prefix("im_service:") {
                let rest_trim = rest.trim();
                if rest_trim.is_empty() || rest_trim.starts_with('#') {
                    in_im_block = true;
                    child_indent = None;
                    updated_lines.push(line.to_string());
                    continue;
                }
            }
            in_im_block = false;
            child_indent = None;
            updated_lines.push(line.to_string());
            continue;
        }
        if in_im_block {
            let expected = *child_indent.get_or_insert(indent);
            if indent == expected {
                if let Some(raw_val) = trimmed.strip_prefix("url:") {
                    let current = unquote_yaml_scalar(raw_val);
                    if current != runtime_origin {
                        let prefix = &line[..indent];
                        updated_lines.push(format!("{prefix}url: {runtime_origin}"));
                        changed = true;
                        continue;
                    }
                }
            }
        }
        updated_lines.push(line.to_string());
    }

    if !changed {
        return Ok(false);
    }
    let mut next_content = updated_lines.join(line_ending);
    if trailing_newline {
        next_content.push_str(line_ending);
    }
    write_private_bytes(config_path, next_content.as_bytes())?;
    Ok(true)
}
