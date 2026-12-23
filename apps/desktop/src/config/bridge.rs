use super::{sha256_hex, strip_windows_verbatim_prefix};
use std::fs;
use std::path::{Path, PathBuf};

/// Platform-parameterized local IPC endpoint resolver verified against `src/IM/shared/local-ipc-endpoint-test-cases.json`.
pub fn local_node_bridge_endpoint_for_platform(
    config_str: &str,
    is_windows: bool,
    tmpdir: &str,
) -> String {
    if is_windows {
        let digest = &sha256_hex(config_str.to_lowercase().as_bytes())[..24];
        return format!(r"\\.\pipe\crewden-desktop-node-{}", digest);
    }
    let digest = &sha256_hex(config_str.as_bytes())[..20];
    let parent = config_str
        .rsplit_once('/')
        .map(|(dir, _)| if dir.is_empty() { "/" } else { dir })
        .unwrap_or("/tmp");
    let candidate = if parent == "/" {
        "/.desktop-node.sock".to_string()
    } else {
        format!("{}/.desktop-node.sock", parent)
    };
    if candidate.as_bytes().len() <= 96 {
        return candidate;
    }
    format!(
        "{}/crewden-node-{}.sock",
        tmpdir.trim_end_matches('/'),
        digest
    )
}

fn canonicalize_config_path_for_bridge(config_path: &Path) -> PathBuf {
    if let Ok(canonical) = fs::canonicalize(config_path) {
        return canonical;
    }
    if let (Some(parent), Some(file_name)) = (config_path.parent(), config_path.file_name()) {
        if let Ok(canonical_parent) = fs::canonicalize(parent) {
            return canonical_parent.join(file_name);
        }
    }
    config_path.to_path_buf()
}

/// Exact counterpart to `localNodeBridgeEndpoint` in `apps/node/src/platform-io.ts`.
pub fn local_node_bridge_endpoint(config_path: &Path) -> String {
    let resolved = canonicalize_config_path_for_bridge(config_path);
    let raw = resolved.to_string_lossy();
    let config_str = if cfg!(target_os = "windows") {
        strip_windows_verbatim_prefix(&raw)
    } else {
        raw.into_owned()
    };
    let tmp = std::env::var("TMPDIR").unwrap_or_else(|_| "/tmp".to_string());
    local_node_bridge_endpoint_for_platform(&config_str, cfg!(target_os = "windows"), &tmp)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    #[test]
    fn matches_shared_local_ipc_endpoint_golden_vectors() {
        #[derive(Deserialize)]
        struct VectorFile {
            cases: Vec<VectorCase>,
        }
        #[derive(Deserialize)]
        struct VectorCase {
            id: String,
            platform: String,
            config_path: String,
            tmpdir: String,
            expected_endpoint: String,
        }
        let raw = include_str!("../../../../src/IM/shared/local-ipc-endpoint-test-cases.json");
        let parsed: VectorFile = serde_json::from_str(raw).expect("valid ipc vector json");
        assert!(parsed.cases.len() >= 6);
        for case in parsed.cases {
            let actual = local_node_bridge_endpoint_for_platform(
                &case.config_path,
                case.platform == "win32",
                &case.tmpdir,
            );
            assert_eq!(actual, case.expected_endpoint, "case {}", case.id);
        }
    }

    #[test]
    fn strip_windows_verbatim_prefix_and_bridge_endpoint_canonicalize_symlinks() {
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\C:\Users\Alice\AppData\Local\Crewden\config.yaml"),
            r"C:\Users\Alice\AppData\Local\Crewden\config.yaml"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\unc\FileServer\Share\Crewden\config.yaml"),
            r"\\FileServer\Share\Crewden\config.yaml"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(r"C:\Users\Alice\config.yaml"),
            r"C:\Users\Alice\config.yaml"
        );
        // Non-ASCII / CJK paths where byte index 8 lands inside a multi-byte UTF-8 code point
        // (`\\?\D:\` is 7 bytes; `D:\` + two 3-byte chars spans bytes 6..9) must never panic.
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\D:\软件\Crewden\config.yaml"),
            r"D:\软件\Crewden\config.yaml"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(r"D:\测试目录\config.yaml"),
            r"D:\测试目录\config.yaml"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\UNC\文件服\共享\Crewden\config.yaml"),
            r"\\文件服\共享\Crewden\config.yaml"
        );
        assert_eq!(
            local_node_bridge_endpoint_for_platform(
                &strip_windows_verbatim_prefix(r"\\?\C:\Users\RUNNER~1\conn\config.yaml"),
                true,
                r"C:\Temp",
            ),
            local_node_bridge_endpoint_for_platform(
                r"c:\users\runner~1\conn\config.yaml",
                true,
                r"C:\Temp",
            )
        );

        #[cfg(unix)]
        {
            let dir = tempfile::tempdir().unwrap();
            let real_dir = dir.path().join("real-connection");
            fs::create_dir_all(&real_dir).unwrap();
            let link_dir = dir.path().join("linked-connection");
            std::os::unix::fs::symlink(&real_dir, &link_dir).unwrap();

            // Before config.yaml exists on disk, parent directory canonicalization still aligns both paths.
            let pre_create_real = local_node_bridge_endpoint(&real_dir.join("config.yaml"));
            let pre_create_link = local_node_bridge_endpoint(&link_dir.join("config.yaml"));
            assert_eq!(pre_create_real, pre_create_link);

            // Once config.yaml exists, full file canonicalization produces the exact same endpoint.
            let real_cfg = real_dir.join("config.yaml");
            fs::write(&real_cfg, "node: {}\n").unwrap();
            let post_create_link = local_node_bridge_endpoint(&link_dir.join("config.yaml"));
            assert_eq!(post_create_link, pre_create_real);
        }
    }
}
