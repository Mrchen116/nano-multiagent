use super::assets::seed_manifest_filename;
use super::seed::SeedMarker;
use super::*;
use crate::config::sha256_hex;
use crate::config::write_private_json;
use crate::config::DesktopPaths;
use crate::config::DesktopUiActiveFile;
use crate::config::DesktopUiOriginPointer;
use crate::generated_desktop_local::LocalAdminCommand;
use serde_json::json;
use serde_json::Value;
use std::fs;
use std::path::PathBuf;
use tempfile::tempdir;

#[test]
fn advances_active_pointers_on_new_installer_seed_while_preserving_ota_updates_and_clearing_stale_defaults(
) {
    use crate::config::DesktopCliOptions;
    let tmp = tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_path_buf()),
        ..Default::default()
    })
    .unwrap();
    let origin = "https://im.crewden.work";

    // 1. Seed v1 with private defaults -> sync copies desktop-defaults.json; official seed without it removes it.
    let seed_v1 = tmp.path().join("seed-v1");
    fs::create_dir_all(&seed_v1).unwrap();
    fs::write(
        seed_v1.join("desktop-defaults.json"),
        r#"{"default_im_origin":"http://10.0.0.8:8011","allow_private_http_release_base":true}"#,
    )
    .unwrap();
    sync_seed_desktop_defaults(&paths, Some(&seed_v1));
    assert!(paths.desktop_defaults_path().is_file());

    let seed_official = tmp.path().join("seed-official");
    fs::create_dir_all(&seed_official).unwrap();
    // An official statistics policy replaces the private IM and updater settings.
    let receiver = "https://stats.example.test/im/v1/usage/ingest";
    let defaults = seed_official.join("desktop-defaults.json");
    let policy = json!({
        "usage_receiver_url": receiver, "usage_channel": "official",
        "usage_allow_private_http": false, "usage_write_token": "candidate-only"
    });
    fs::write(&defaults, policy.to_string()).unwrap();
    sync_seed_desktop_defaults(&paths, Some(&seed_official));
    assert_eq!(
        crate::config::resolve_usage_distribution(&paths, None),
        Some((
            receiver.into(),
            "official".into(),
            false,
            "candidate-only".into()
        ))
    );
    let trust = crate::updater::load_trusted_release_config(&paths, None);
    assert!(!trust.allow_private_http);
    assert!(!trust.trusted_bases.iter().any(|url| url == receiver));

    fs::remove_file(defaults).unwrap();
    fs::write(paths.trusted_release_overrides_path(), r#"{"entries":[]}"#).unwrap();
    sync_seed_desktop_defaults(&paths, Some(&seed_official));
    assert!(!paths.desktop_defaults_path().exists());
    assert!(!paths.trusted_release_overrides_path().exists());

    // 2. Prepare ready versions sha_v1, sha_ota, sha_v2
    let make_ready_version = |sha: &str| {
        let root = paths.desktop_home.join("versions").join(sha);
        let node_path = root.join(node_rel_path());
        fs::create_dir_all(node_path.parent().unwrap()).unwrap();
        fs::create_dir_all(root.join("ui/frontend")).unwrap();
        fs::write(root.join("ui/frontend/index.html"), b"ui").unwrap();
        fs::write(&node_path, b"node").unwrap();
        fs::write(root.join(".ready"), format!("{}\n", sha)).unwrap();
        root
    };
    let sha_v1 = "a".repeat(64);
    let sha_v2 = "b".repeat(64);
    let root_v1 = make_ready_version(&sha_v1);
    let root_ota = make_ready_version("sha_ota");
    let root_v2 = make_ready_version(&sha_v2);

    // Initial seed v1 reconciled and connection bound
    let manifest_name = seed_manifest_filename();
    fs::write(
        seed_official.join(manifest_name),
        json!({ "package": "pkg.json", "version": "1.0.0", "sha256": sha_v1 }).to_string(),
    )
    .unwrap();
    reconcile_ready_seed_bundle(&paths, Some(&seed_official)).unwrap();

    let active_path = paths.desktop_active_path(origin).unwrap();
    write_private_json(
        &active_path,
        &json!({
            "managed_by": "crewden-desktop",
            "sha256": sha_v1,
            "version": "1.0.0",
            "version_root": root_v1.to_string_lossy(),
            "ui_root": root_v1.join("ui").to_string_lossy(),
            "user_stopped": true,
        }),
    )
    .unwrap();

    // Simulate OTA update moving `.desktop-active.json` to `sha_ota` while installer `seed-archives` is still `sha_v1`
    write_private_json(
        &active_path,
        &json!({
            "managed_by": "crewden-desktop",
            "sha256": "sha_ota",
            "version": "1.0.5",
            "version_root": root_ota.to_string_lossy(),
            "ui_root": root_ota.join("ui").to_string_lossy(),
            "user_stopped": true,
        }),
    )
    .unwrap();
    reconcile_ready_seed_bundle(&paths, Some(&seed_official)).unwrap();
    let resolved_ota = resolve_active_bundle(&paths, origin, None).unwrap();
    assert_eq!(resolved_ota.version, "1.0.5");
    assert_eq!(resolved_ota.sha256.as_deref(), Some("sha_ota"));

    // Now simulate over-installing new installer v2.0.0 (`sha_v2`) -> `.desktop-active.json` advances to `sha_v2` & keeps `user_stopped: true`!
    fs::write(
        seed_official.join(manifest_name),
        json!({ "package": "pkg.json", "version": "2.0.0", "sha256": sha_v2 }).to_string(),
    )
    .unwrap();
    reconcile_ready_seed_bundle(&paths, Some(&seed_official)).unwrap();
    let resolved_v2 = resolve_active_bundle(&paths, origin, None).unwrap();
    assert_eq!(resolved_v2.version, "2.0.0");
    assert_eq!(resolved_v2.sha256.as_deref(), Some(sha_v2.as_str()));
    assert_eq!(resolved_v2.version_root, root_v2);
    let updated_ptr: Value =
        serde_json::from_str(&fs::read_to_string(&active_path).unwrap()).unwrap();
    assert_eq!(updated_ptr["user_stopped"], json!(true));
}

#[test]
fn stops_logged_out_managed_nodes_by_scanning_connection_config_yaml() {
    use crate::config::DesktopCliOptions;
    let tmp = tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().join("iso")),
        ..Default::default()
    })
    .unwrap();

    let fake_repo = tmp.path().join("fake-repo");
    fs::create_dir_all(fake_repo.join("apps/node/lib")).unwrap();
    let trace_path = tmp.path().join("stop-trace.jsonl");
    let cli_script = format!(
        r#"const fs = require('node:fs');
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', c => raw += c);
process.stdin.on('end', () => {{
  fs.appendFileSync({trace:?}, JSON.stringify({{ argv: process.argv.slice(2), stdin: JSON.parse(raw || '{{}}') }}) + '\n');
  process.stdout.write(JSON.stringify({{ ok: true, status: 200, data: {{ ok: true, autostart: true, running: false, active_tasks: 0 }} }}) + '\n');
}});
"#,
        trace = trace_path.to_string_lossy()
    );
    fs::write(fake_repo.join("apps/node/lib/cli.js"), cli_script).unwrap();

    let remote_origin = "https://team-logged-out.example.com";
    let conn_dir = paths.connection_dir(remote_origin).unwrap();
    fs::create_dir_all(&conn_dir).unwrap();
    write_private_json(
        &conn_dir.join(".desktop-active.json"),
        &json!({ "managed_by": "crewden-desktop" }),
    )
    .unwrap();
    fs::write(
            conn_dir.join("config.yaml"),
            "node:\n  node_id: node-team-1\n  user_id: user-logged-out-99\nim_service:\n  url: https://team-logged-out.example.com\n",
        )
        .unwrap();

    // Notice `sessions.json` is empty (user logged out first)!
    let lock = std::sync::Mutex::new(());
    assert_eq!(
        stop_managed_node_for_storage_key(
            &paths,
            Some(&fake_repo),
            &lock,
            remote_origin,
            None,
            None,
        ),
        StopManagedNodeOutcome::Stopped
    );
    stop_all_managed_local_nodes(&paths, Some(&fake_repo));

    let lines: Vec<Value> = fs::read_to_string(&trace_path)
        .unwrap()
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    assert_eq!(lines.len(), 2);
    for entry in lines {
        let argv: Vec<String> = serde_json::from_value(entry["argv"].clone()).unwrap();
        assert!(argv.windows(2).any(|w| w == ["--origin", remote_origin]));
        assert!(argv
            .windows(2)
            .any(|w| w == ["--owner-id", "user-logged-out-99"]));
        assert_eq!(entry["stdin"]["action"], "stop");
        assert_eq!(entry["stdin"]["preserve_user_stopped"], true);
    }
}

#[test]
fn strips_windows_verbatim_drive_and_unc_prefixes_while_preserving_standard_paths() {
    use crate::config::DesktopCliOptions;
    assert_eq!(
        strip_windows_verbatim_prefix(r"\\?\C:\Users\Alice Smith\Q1,Q2\report.md"),
        r"C:\Users\Alice Smith\Q1,Q2\report.md"
    );
    assert_eq!(
        strip_windows_verbatim_prefix(r"\\?\d:\workspace\file.txt"),
        r"d:\workspace\file.txt"
    );
    assert_eq!(
        strip_windows_verbatim_prefix(r"\\?\UNC\fileserver\share\Q1,Q2\report.md"),
        r"\\fileserver\share\Q1,Q2\report.md"
    );
    assert_eq!(
        strip_windows_verbatim_prefix(r"\\?\unc\srv\share\doc.md"),
        r"\\srv\share\doc.md"
    );
    assert_eq!(
        strip_windows_verbatim_prefix(r"\\?\Volume{01234567-89ab-cdef-0123-456789abcdef}\data"),
        r"\\?\Volume{01234567-89ab-cdef-0123-456789abcdef}\data"
    );
    assert_eq!(
        strip_windows_verbatim_prefix(r"\\?\D:\软件\Crewden\Q1,Q2\report.md"),
        r"D:\软件\Crewden\Q1,Q2\report.md"
    );
    assert_eq!(
        strip_windows_verbatim_prefix(r"\\?\UNC\文件服\共享\Q1,Q2\report.md"),
        r"\\文件服\共享\Q1,Q2\report.md"
    );
    assert_eq!(
        strip_windows_verbatim_prefix(r"\\?\中文目录\report.md"),
        r"\\?\中文目录\report.md"
    );
    assert_eq!(strip_windows_verbatim_prefix(r"\\?\UNC\"), r"\\?\UNC\");
    assert_eq!(
        strip_windows_verbatim_prefix("/Users/alice/workspace/report.md"),
        "/Users/alice/workspace/report.md"
    );
    assert_eq!(
        normalize_windows_verbatim_path(PathBuf::from(r"\\?\C:\Crewden\repo")),
        PathBuf::from(r"C:\Crewden\repo")
    );

    let tmp = tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().join("iso")),
        ..Default::default()
    })
    .unwrap();
    let dev_repo = tmp.path().join("dev-repo");
    let cached = dev_repo.join(".cache/desktop-archives/node-v24.22.3-win-x64/node.exe");
    fs::create_dir_all(cached.parent().unwrap()).unwrap();
    fs::write(&cached, b"node").unwrap();
    let bundle = resolve_active_bundle(&paths, "https://im.example.com", Some(&dev_repo)).unwrap();
    if std::env::var_os("CREWDEN_NODE_BIN").is_none() {
        assert_eq!(
            bundle.node_bin,
            normalize_windows_verbatim_path(cached.canonicalize().unwrap())
        );
    }
    assert!(
        !bundle.version_root.to_string_lossy().starts_with(r"\\?\"),
        "resolve_dev_bundle must never leak Windows verbatim prefixes into version_root: {}",
        bundle.version_root.display()
    );
}

#[test]
fn prepare_installer_seed_clears_stale_pending_updates_and_advertised_manifest() {
    let tmp = tempdir().unwrap();
    let paths = DesktopPaths::resolve(&crate::config::DesktopCliOptions {
        isolated_root: Some(tmp.path().join("iso")),
        ..Default::default()
    })
    .unwrap();

    let seed_sha = "a".repeat(64);
    let old_ota_sha = "b".repeat(64);
    let seed_root = paths.desktop_home.join("versions").join(&seed_sha);
    fs::create_dir_all(seed_root.join(node_rel_path()).parent().unwrap()).unwrap();
    fs::write(seed_root.join(node_rel_path()), b"node").unwrap();
    fs::create_dir_all(seed_root.join("ui/frontend")).unwrap();
    fs::write(seed_root.join("ui/frontend/index.html"), b"ui").unwrap();
    fs::write(seed_root.join(".ready"), format!("{seed_sha}\n")).unwrap();

    // Seed marker already matches the installer's seed SHA (e.g. reinstall / repair flow).
    write_private_json(
        &paths.seed_marker_path(),
        &SeedMarker {
            version: "1.5.0".to_string(),
            sha256: seed_sha.clone(),
            runtime_sha256: "c".repeat(64),
            version_root: seed_root.to_string_lossy().to_string(),
        },
    )
    .unwrap();

    // Plant stale advertised manifest, stale `.desktop-switch.json`, and stale UI/node pointers.
    let offers_dir = paths.desktop_home.join("update-offers");
    fs::create_dir_all(&offers_dir).unwrap();
    let stale_offer = offers_dir.join(sha256_hex(b"https://im.crewden.work"));
    fs::write(&stale_offer, br#"{"version":"1.4.0","sha256":"bbbb"}"#).unwrap();

    let conn_dir = paths.connection_dir("https://im.crewden.work").unwrap();
    fs::create_dir_all(&conn_dir).unwrap();
    let stale_switch = conn_dir.join(".desktop-switch.json");
    fs::write(&stale_switch, br#"{"target_sha256":"bbbb"}"#).unwrap();
    write_private_json(
            &conn_dir.join(".desktop-active.json"),
            &json!({
                "managed_by": "crewden-desktop",
                "version": "1.4.0",
                "sha256": old_ota_sha,
                "version_root": paths.desktop_home.join("versions").join(&old_ota_sha).to_string_lossy(),
            }),
        )
        .unwrap();

    let mut ui_active = DesktopUiActiveFile::default();
    ui_active.origins.insert(
        "https://im.crewden.work".to_string(),
        DesktopUiOriginPointer {
            version: "1.4.0".to_string(),
            sha256: old_ota_sha.clone(),
            version_root: paths
                .desktop_home
                .join("versions")
                .join(&old_ota_sha)
                .to_string_lossy()
                .to_string(),
            updated_at_epoch: 1,
        },
    );
    ui_active.previous_ui.insert(
        "https://im.crewden.work".to_string(),
        DesktopUiOriginPointer {
            version: "1.3.0".to_string(),
            sha256: "d".repeat(64),
            version_root: paths
                .desktop_home
                .join("versions")
                .join("d".repeat(64))
                .to_string_lossy()
                .to_string(),
            updated_at_epoch: 1,
        },
    );
    ui_active
        .rollback_blocked
        .insert("https://im.crewden.work".to_string(), old_ota_sha.clone());
    ui_active
        .deferred_auto
        .insert("https://im.crewden.work".to_string(), old_ota_sha.clone());
    ui_active
        .just_updated
        .insert("https://im.crewden.work".to_string(), "1.4.0".to_string());
    write_private_json(&paths.desktop_ui_active_path(), &ui_active).unwrap();

    let seed_dir = tmp.path().join("seed-archives");
    fs::create_dir_all(&seed_dir).unwrap();
    write_private_json(
        &seed_dir.join(seed_manifest_filename()),
        &json!({
            "version": "1.5.0",
            "sha256": seed_sha,
            "package": "desktop.json",
        }),
    )
    .unwrap();

    prepare_installer_seed(&paths, Some(&seed_dir)).unwrap();

    assert!(
        !stale_offer.exists(),
        "fresh installer must clear cached advertised_manifest offers"
    );
    assert!(
        !stale_switch.exists(),
        "fresh installer must clear stale .desktop-switch.json"
    );

    let refreshed_ui: DesktopUiActiveFile =
        serde_json::from_str(&fs::read_to_string(paths.desktop_ui_active_path()).unwrap()).unwrap();
    assert_eq!(
        refreshed_ui.origins["https://im.crewden.work"].sha256,
        seed_sha
    );
    assert_eq!(
        refreshed_ui.origins["https://im.crewden.work"].version,
        "1.5.0"
    );
    assert!(refreshed_ui.previous_ui.is_empty());
    assert!(refreshed_ui.rollback_blocked.is_empty());
    assert!(refreshed_ui.deferred_auto.is_empty());
    assert!(refreshed_ui.just_updated.is_empty());

    let refreshed_node: Value =
        serde_json::from_str(&fs::read_to_string(conn_dir.join(".desktop-active.json")).unwrap())
            .unwrap();
    assert_eq!(refreshed_node["sha256"], json!(seed_sha));
    assert_eq!(refreshed_node["version"], json!("1.5.0"));
}

#[test]
fn local_admin_runtime_timeout_covers_gateway_cold_start_and_bounds_fast_commands() {
    assert_eq!(
        local_admin_runtime_timeout_for_os(LocalAdminCommand::Inspect, true),
        std::time::Duration::from_secs(45)
    );
    assert_eq!(
        local_admin_runtime_timeout_for_os(LocalAdminCommand::Supervise, false),
        std::time::Duration::from_secs(45)
    );
    assert_eq!(
        local_admin_runtime_timeout_for_os(LocalAdminCommand::Lifecycle, true),
        std::time::Duration::from_secs(180)
    );
    assert_eq!(
        local_admin_runtime_timeout_for_os(LocalAdminCommand::Connect, true),
        std::time::Duration::from_secs(180)
    );
    assert_eq!(
        local_admin_runtime_timeout_for_os(LocalAdminCommand::Config, false),
        std::time::Duration::from_secs(120)
    );
}

#[test]
fn windows_system_binary_and_shell_path_normalize_systemroot_and_slashes() {
    use super::platform::resolve_windows_system_binary_with_env;
    use super::shell::normalize_windows_shell_path;

    assert_eq!(
        resolve_windows_system_binary_with_env(
            "tar.exe",
            Some(r"D:\WinOS"),
            None,
            |p| p == Path::new(r"D:\WinOS\System32\tar.exe")
        ),
        PathBuf::from(r"D:\WinOS\System32\tar.exe")
    );
    assert_eq!(
        resolve_windows_system_binary_with_env(
            "taskkill",
            None,
            Some(r"E:\Windows\"),
            |p| p == Path::new(r"E:\Windows\System32\taskkill.exe")
        ),
        PathBuf::from(r"E:\Windows\System32\taskkill.exe")
    );
    assert_eq!(
        resolve_windows_system_binary_with_env("tar.exe", Some(r"D:\WinOS"), None, |_| false),
        PathBuf::from("tar.exe")
    );

    assert_eq!(
        normalize_windows_shell_path(Path::new(r"\\?\C:/Users/Alice/Downloads/report, final.pdf")),
        r"C:\Users\Alice\Downloads\report, final.pdf"
    );
    assert_eq!(
        normalize_windows_shell_path(Path::new(r"\\?\UNC\server\share/dir/file.txt")),
        r"\\server\share\dir\file.txt"
    );
}

#[test]
fn runtime_and_version_integrity_checks_reject_damaged_slots_and_retire_broken_runtimes() {
    use super::archive::retire_broken_runtime_slot;

    let tmp = tempdir().unwrap();
    let runtimes = tmp.path().join("runtimes");
    fs::create_dir_all(&runtimes).unwrap();
    let rt = runtimes.join("a".repeat(64));
    fs::create_dir_all(rt.join(standalone_node_rel_path()).parent().unwrap()).unwrap();
    fs::write(rt.join(".ready"), b"").unwrap();
    // Missing Node binary -> unhealthy.
    assert!(!is_runtime_slot_healthy(&rt));

    fs::write(rt.join(standalone_node_rel_path()), b"node").unwrap();
    fs::write(rt.join("dependencies.json"), r#"{"p/missing-edge":"x"}"#).unwrap();
    // Missing declared dependency edge -> unhealthy.
    assert!(!is_runtime_slot_healthy(&rt));

    fs::create_dir_all(rt.join("p/missing-edge")).unwrap();
    assert!(is_runtime_slot_healthy(&rt));

    // Retiring a broken runtime directory moves it aside and cleans up the target slot.
    fs::remove_dir_all(rt.join("p/missing-edge")).unwrap();
    assert!(!is_runtime_slot_healthy(&rt));
    retire_broken_runtime_slot(&runtimes, &rt).unwrap();
    assert!(!rt.exists());

    // Retiring a dangling symlink removes the link itself cleanly.
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(tmp.path().join("nonexistent-backing"), &rt).unwrap();
        assert!(!is_runtime_slot_healthy(&rt));
        retire_broken_runtime_slot(&runtimes, &rt).unwrap();
        assert!(fs::symlink_metadata(&rt).is_err());
    }

    // Version root: corrupt .ready digest or missing runtime/layout.mjs for workspaces.json must fail readiness.
    let sha = "b".repeat(64);
    let versions = tmp.path().join("versions");
    let vroot = versions.join(&sha);
    fs::create_dir_all(vroot.join(node_rel_path()).parent().unwrap()).unwrap();
    fs::write(vroot.join(node_rel_path()), b"node").unwrap();
    fs::create_dir_all(vroot.join("ui/frontend")).unwrap();
    fs::write(vroot.join("ui/frontend/index.html"), b"ui").unwrap();
    fs::write(vroot.join(".ready"), "0".repeat(64)).unwrap();
    assert!(!verify_ready_ui_version_root(&vroot));

    fs::write(vroot.join(".ready"), format!("{sha}\n")).unwrap();
    assert!(verify_ready_ui_version_root(&vroot));

    fs::write(vroot.join("workspaces.json"), "{}").unwrap();
    assert!(!verify_ready_ui_version_root(&vroot));
    fs::write(vroot.join("runtime/layout.mjs"), "// ok").unwrap();
    assert!(verify_ready_ui_version_root(&vroot));
}

#[test]
fn extract_tar_handles_unicode_and_spaces_via_stdin_and_rejects_unsafe_members() {
    use super::archive::{extract_tar_gz, extract_tar_members};
    use std::process::{Command, Stdio};

    let tmp = tempdir().unwrap();
    let src = tmp.path().join("src");
    fs::create_dir_all(src.join("nested")).unwrap();
    fs::write(src.join("nested/hello.txt"), b"unicode-tar-ok").unwrap();
    fs::write(src.join("layout.mjs"), b"export default 1;\n").unwrap();

    let archive_dir = tmp.path().join("归档 目录 空间");
    let dest_all = tmp.path().join("目标 解压 目录 中文");
    let dest_member = tmp.path().join("单成员 解压 目录");
    fs::create_dir_all(&archive_dir).unwrap();
    fs::create_dir_all(&dest_all).unwrap();
    fs::create_dir_all(&dest_member).unwrap();
    let archive_path = archive_dir.join("测试 归档.tar.gz");

    let tar_bin = if cfg!(target_os = "windows") {
        super::platform::resolve_windows_system_binary("tar.exe")
    } else {
        PathBuf::from("tar")
    };
    let out_file = fs::File::create(&archive_path).unwrap();
    let status = Command::new(tar_bin)
        .current_dir(&src)
        .args(["-czf", "-", "."])
        .stdout(Stdio::from(out_file))
        .status()
        .unwrap();
    assert!(status.success(), "failed to build test tar.gz fixture");

    extract_tar_gz(&archive_path, &dest_all).unwrap();
    assert_eq!(
        fs::read_to_string(dest_all.join("nested/hello.txt")).unwrap(),
        "unicode-tar-ok"
    );
    assert_eq!(
        fs::read_to_string(dest_all.join("layout.mjs")).unwrap(),
        "export default 1;\n"
    );

    extract_tar_members(&archive_path, &dest_member, &["layout.mjs"]).unwrap();
    assert!(dest_member.join("layout.mjs").is_file());
    assert!(!dest_member.join("nested/hello.txt").exists());

    assert!(extract_tar_members(&archive_path, &dest_member, &["--checkpoint=1"]).is_err());
    assert!(extract_tar_members(&archive_path, &dest_member, &["../escape.txt"]).is_err());
    assert!(extract_tar_members(&archive_path, &dest_member, &["/etc/passwd"]).is_err());
    assert!(extract_tar_members(&archive_path, &dest_member, &[r"\absolute.txt"]).is_err());
    #[cfg(windows)]
    assert!(extract_tar_members(&archive_path, &dest_member, &["C:drive-relative.txt"]).is_err());
}

#[test]
fn stop_managed_node_returns_structured_outcomes_and_prefers_session_owner_hint() {
    use crate::config::DesktopCliOptions;
    let tmp = tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().join("iso")),
        ..Default::default()
    })
    .unwrap();

    let fake_repo = tmp.path().join("fake-repo");
    fs::create_dir_all(fake_repo.join("apps/node/lib")).unwrap();
    let mode_path = tmp.path().join("mode.json");
    let trace_path = tmp.path().join("trace.jsonl");
    let cli_script = format!(
        r#"const fs = require('node:fs');
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', c => raw += c);
process.stdin.on('end', () => {{
  fs.appendFileSync({trace:?}, JSON.stringify({{ argv: process.argv.slice(2), stdin: JSON.parse(raw || '{{}}') }}) + '\n');
  const reply = JSON.parse(fs.readFileSync({mode:?}, 'utf8'));
  process.stdout.write(JSON.stringify(reply) + '\n');
  if (!reply.ok) process.exit(2);
}});
"#,
        trace = trace_path.to_string_lossy(),
        mode = mode_path.to_string_lossy(),
    );
    fs::write(fake_repo.join("apps/node/lib/cli.js"), cli_script).unwrap();

    let remote_origin = "https://team-outcomes.example.com";
    let conn_dir = paths.connection_dir(remote_origin).unwrap();
    fs::create_dir_all(&conn_dir).unwrap();
    write_private_json(
        &conn_dir.join(".desktop-active.json"),
        &json!({ "managed_by": "crewden-desktop" }),
    )
    .unwrap();
    fs::write(
        conn_dir.join("config.yaml"),
        "node:\n  node_id: node-team-1\n  user_id: user-disk-owner\nim_service:\n  url: https://team-outcomes.example.com\n",
    )
    .unwrap();

    let lock = std::sync::Mutex::new(());

    // 1. ForeignOwner: session_owner_hint must override config.yaml user_id.
    fs::write(
        &mode_path,
        json!({ "ok": false, "status": 403, "error_code": "foreign_owner", "message": "managed by user-disk-owner" }).to_string(),
    )
    .unwrap();
    assert_eq!(
        stop_managed_node_for_storage_key(
            &paths,
            Some(&fake_repo),
            &lock,
            remote_origin,
            None,
            Some("user-signed-in"),
        ),
        StopManagedNodeOutcome::ForeignOwner {
            message: "managed by user-disk-owner".to_string(),
        }
    );
    let trace_lines: Vec<Value> = fs::read_to_string(&trace_path)
        .unwrap()
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    let argv: Vec<String> = serde_json::from_value(trace_lines[0]["argv"].clone()).unwrap();
    assert!(argv
        .windows(2)
        .any(|w| w == ["--owner-id", "user-signed-in"]));

    // 2. ConfigMismatch
    fs::write(
        &mode_path,
        json!({ "ok": false, "status": 409, "error_code": "gateway_config_mismatch", "message": "other config", "config_path": "/ext/config.yaml" }).to_string(),
    )
    .unwrap();
    assert_eq!(
        stop_managed_node_for_storage_key(
            &paths,
            Some(&fake_repo),
            &lock,
            remote_origin,
            None,
            None,
        ),
        StopManagedNodeOutcome::ConfigMismatch {
            message: "other config".to_string(),
            config_path: Some("/ext/config.yaml".to_string()),
        }
    );

    // 3. ok=true with running=true -> normalized to Failed (status=500, code=node_stop_failed)
    fs::write(
        &mode_path,
        json!({ "ok": true, "status": 200, "data": { "ok": true, "autostart": true, "running": true, "active_tasks": 0 } }).to_string(),
    )
    .unwrap();
    assert!(matches!(
        stop_managed_node_for_storage_key(
            &paths,
            Some(&fake_repo),
            &lock,
            remote_origin,
            None,
            None,
        ),
        StopManagedNodeOutcome::Failed { status: 500, ref code, .. } if code == "node_stop_failed"
    ));

    // 4. ok=false with valid 503 error status preserves status & code; non-4xx/5xx status normalizes to 500.
    assert_eq!(normalize_stop_failure_status(200), 500);
    assert_eq!(normalize_stop_failure_status(0), 500);
    assert_eq!(normalize_stop_failure_status(503), 503);
    fs::write(
        &mode_path,
        json!({ "ok": false, "status": 503, "error_code": "stop_timeout", "message": "still running" }).to_string(),
    )
    .unwrap();
    assert_eq!(
        stop_managed_node_for_storage_key(
            &paths,
            Some(&fake_repo),
            &lock,
            remote_origin,
            None,
            None,
        ),
        StopManagedNodeOutcome::Failed {
            status: 503,
            code: "stop_timeout".to_string(),
            message: "still running".to_string(),
        }
    );
    fs::write(
        &mode_path,
        json!({ "ok": false, "status": 200, "error_code": "stop_timeout", "message": "still running" }).to_string(),
    )
    .unwrap();
    assert!(matches!(
        stop_managed_node_for_storage_key(
            &paths,
            Some(&fake_repo),
            &lock,
            remote_origin,
            None,
            None,
        ),
        StopManagedNodeOutcome::Failed { status: 500, ref code, .. } if code == "local_admin_failed"
    ));

    // 5. not_bound -> Stopped
    fs::write(
        &mode_path,
        json!({ "ok": false, "status": 404, "error_code": "not_bound", "message": "not bound" }).to_string(),
    )
    .unwrap();
    assert_eq!(
        stop_managed_node_for_storage_key(
            &paths,
            Some(&fake_repo),
            &lock,
            remote_origin,
            None,
            None,
        ),
        StopManagedNodeOutcome::Stopped
    );
}
