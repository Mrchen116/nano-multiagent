use super::activation::{
    advertised_manifest_path, clear_startup_promotion_backup, finish_ui_boot,
    on_internal_reload_assets, parse_node_owner_id_from_config, remember_served_ui,
    rollback_startup_promotion_if_needed, try_promote_staged_update_on_startup,
};
use super::apply::apply_desktop_update;
use super::download::{download_verified_file, validate_https_redirect_hop};
use super::gc::{
    prune_stale_desktop_artifacts_on_startup, prune_stale_update_cache,
    record_direct_child_name_for_os,
};
#[cfg(target_os = "macos")]
use super::installer::manual_install_error;
use super::installer::{open_downloaded_installer, open_installer_with};
use super::online::{
    begin_node_update, obtain_im_access_token, request_node_cancellation,
    spawn_online_node_update_poller,
};
use super::release::{
    classify_target_release, parse_desktop_release_manifest, TrustedReleaseConfig,
};
use super::solo::execute_solo_hot_bundle_switch;
use super::{
    build_updater_snapshot, check_for_updates, dismiss_updater_notice, next_poller_interval,
    read_ui_active_file, read_updater_prefs, write_ui_active_file, write_updater_prefs,
    OriginUpdaterRuntime, UpdaterMode, VerifiedDesktopManifest, VerifiedPlatformInstaller,
    CURRENT_DATA_EPOCH, CURRENT_DESKTOP_SHELL_PROTOCOL, CURRENT_UPDATER_PROTOCOL,
    POLLER_INITIAL_INTERVAL, POLLER_MAX_INTERVAL,
};
use crate::config::{
    current_desktop_platform_id, write_private_json, DesktopPaths, DesktopUiActiveFile,
    DesktopUiOriginPointer, UpdaterPrefsFile,
};
use crate::host_server::desktop_http;
use crate::local_node::{resolve_active_bundle, resolve_active_ui_bundle};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::watch;
use url::Url;

use crate::config::DesktopCliOptions;
use tempfile::tempdir;

#[tokio::test]
#[ignore = "requires the matching built IM listener"]
async fn real_im_node_update_requests() {
    use axum::{routing::post, Json, Router};
    use std::process::Stdio;
    use tokio::io::{AsyncBufReadExt, BufReader};
    use tokio::net::TcpListener;

    let root = tempdir().unwrap();
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/identity-im-fixture.mjs");
    let mut child = tokio::process::Command::new("node")
        .arg(fixture).arg(root.path()).arg("node-update")
        .stdin(Stdio::piped()).stdout(Stdio::piped()).kill_on_drop(true).spawn().unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let line = tokio::time::timeout(Duration::from_secs(25), lines.next_line()).await.unwrap().unwrap().unwrap();
    let peer: Value = serde_json::from_str(&line).unwrap();
    let origin = peer["origin"].as_str().unwrap();
    let token = peer["token"].as_str().unwrap();
    let client = reqwest::Client::new();
    let start = desktop_http::BeginNodeUpdate {
        version:"1.2.3".into(), sha256:"b".repeat(64), request_id:"retry-request".into(),
    };
    let current = begin_node_update(&client, origin, "workstation", token, &start).await.unwrap();
    assert_eq!(current.id, "queued-operation");
    assert_eq!(current.state.as_str(), "waiting");
    assert!(!current.cancel_requested);
    let cancelled = request_node_cancellation(&client, origin, "workstation", token, &current.id).await.unwrap();
    assert_eq!(cancelled.id, current.id);
    assert!(cancelled.cancel_requested);
    drop(child.stdin.take());
    assert!(tokio::time::timeout(Duration::from_secs(10), child.wait()).await.unwrap().unwrap().success());

    let app = Router::new()
        .route("/im/v1/nodes/workstation/update", post(|| async { Json(json!({"id":"op", "cancel_requested":false})) }))
        .route("/im/v1/nodes/workstation/update/cancel", post(|| async { Json(json!({"id":"another-operation", "state":"waiting", "cancel_requested":true})) }));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap(); });
    let invalid = begin_node_update(&client, &origin, "workstation", "fixture", &start).await;
    assert!(matches!(invalid, Err(error) if error.starts_with("Invalid node update reply")));
    let wrong_id = request_node_cancellation(&client, &origin, "workstation", "fixture", "op").await;
    assert!(matches!(wrong_id, Err(error) if error.contains("another operation")));
    server.abort();
}

#[tokio::test]
async fn updater_actions_require_a_body_before_changing_state() {
    use crate::host_server::start_host_server;
    use crate::notifications::NoopUiBridge;
    let root = tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(root.path().to_owned()), ..Default::default()
    }).unwrap();
    let origin = "http://127.0.0.1:1";
    let host = start_host_server(paths, Some(origin), None, Arc::new(NoopUiBridge::default())).await.unwrap();
    let (tx, cancelled) = watch::channel(false);
    host.state.updater.by_origin.lock().unwrap().entry(origin.to_owned()).or_default().cancel_tx = Some(tx);
    let before = serde_json::to_value(build_updater_snapshot(&host.state)).unwrap();
    let client = reqwest::Client::new();
    let call = |op: &str| client.post(format!("http://127.0.0.1:{}/desktop/v1/updater/{op}", host.port))
        .header("cookie", format!("__crewden_desktop_cap={}", host.state.cap_token));
    for op in ["apply", "cancel", "open-installer"] {
        let missing = call(op).send().await.unwrap();
        assert_eq!(missing.status(), reqwest::StatusCode::UNSUPPORTED_MEDIA_TYPE, "{op}");
        let empty_json = call(op).header("content-type", "application/json").send().await.unwrap();
        assert_eq!(empty_json.status(), reqwest::StatusCode::BAD_REQUEST, "{op}");
        assert_eq!(serde_json::to_value(build_updater_snapshot(&host.state)).unwrap(), before);
        assert!(!*cancelled.borrow());
    }
    let installer = call("open-installer").json(&json!({})).send().await.unwrap();
    assert_eq!(installer.status(), reqwest::StatusCode::BAD_REQUEST);
    assert_eq!(installer.json::<Value>().await.unwrap()["detail"], "No target manifest");
    let valid = call("cancel").json(&json!({})).send().await.unwrap();
    assert!(valid.status().is_success());
    assert!(*cancelled.borrow());
    assert!(call("apply").json(&json!({})).send().await.unwrap().status().is_success());
}

fn sample_manifest(platform: &str, pkg: &str, inst_name: &str, shell_protocol: u64) -> Value {
    let tag = "v1.4.0";
    let base = format!("https://github.com/Mrchen116/nano-multiagent/releases/download/{}/", tag);
    json!({
        "version": "1.4.0",
        "source_commit": "a".repeat(40),
        "sha256": "b".repeat(64),
        "download_url": format!("{}{}", base, pkg),
        "node_major": 24,
        "pnpm_version": "11.7.0",
        "package": pkg,
        "platform": platform,
        "size": 512,
        "updater_protocol": 1,
        "data_epoch": 1,
        "shell_protocol": shell_protocol,
        "release_notes": "Faster startup and seamless updates",
        "installer": {
            "download_url": format!("{}{}", base, inst_name),
            "sha256": "c".repeat(64),
            "size": 102400
        }
    })
}

#[test]
fn validates_manifests_and_classifies_hot_bundle_vs_installer_across_platforms() {
    assert_eq!(
        CURRENT_DESKTOP_SHELL_PROTOCOL,
        if cfg!(target_os = "windows") { 7 } else { 6 }
    );
    let trusted = TrustedReleaseConfig::default();
    let mac_v1 = sample_manifest("desktop-darwin-arm64", "desktop-darwin-arm64.json", "Crewden-Desktop-arm64.dmg", CURRENT_DESKTOP_SHELL_PROTOCOL);
    let parsed_v1 = parse_desktop_release_manifest(&mac_v1, "desktop-darwin-arm64", &trusted).expect("valid v1");
    assert_eq!(
        classify_target_release("1.3.2", Some(&"0".repeat(64)), &parsed_v1),
        Some(UpdaterMode::HotBundle)
    );
    // Same release -> None (`up_to_date`), semver downgrade -> None
    assert_eq!(classify_target_release("1.4.0", Some(&"b".repeat(64)), &parsed_v1), None);
    assert_eq!(classify_target_release("1.5.0", Some(&"9".repeat(64)), &parsed_v1), None);

    // shell_protocol = 2 -> valid manifest classified as `Installer`!
    let win_v2 = sample_manifest("desktop-win32-x64", "desktop-win32-x64.json", "Crewden-Desktop-Setup-x64.exe", CURRENT_DESKTOP_SHELL_PROTOCOL + 1);
    let parsed_v2 = parse_desktop_release_manifest(&win_v2, "desktop-win32-x64", &trusted).expect("valid shell_protocol=2");
    assert_eq!(
        classify_target_release("1.3.2", Some(&"0".repeat(64)), &parsed_v2),
        Some(UpdaterMode::Installer)
    );

    // Private self-hosted base rejected unless explicitly trusted + allow_private_http
    let mut private_manifest = mac_v1.clone();
    let priv_base = "http://10.24.8.15:9000/releases/v1.4.0/";
    private_manifest["release_base_url"] = json!(priv_base);
    private_manifest["download_url"] = json!(format!("{}desktop-darwin-arm64.json", priv_base));
    private_manifest["installer"]["download_url"] = json!(format!("{}Crewden-Desktop-arm64.dmg", priv_base));
    assert!(parse_desktop_release_manifest(&private_manifest, "desktop-darwin-arm64", &trusted).is_none());
    let trusted_priv = TrustedReleaseConfig {
        trusted_bases: vec!["http://10.24.8.15:9000/releases".to_string()],
        allow_private_http: true,
    };
    assert!(parse_desktop_release_manifest(&private_manifest, "desktop-darwin-arm64", &trusted_priv).is_some());
}

#[test]
fn enforces_https_redirect_anti_downgrade_and_hop_limit() {
    let cdn = Url::parse("https://objects.githubusercontent.com/github-production-release-asset/file.dmg").unwrap();
    assert!(validate_https_redirect_hop(&cdn, 0).is_ok());
    assert!(validate_https_redirect_hop(&cdn, 9).is_ok());
    assert!(validate_https_redirect_hop(&cdn, 10).is_err());

    let downgrade = Url::parse("http://objects.githubusercontent.com/file.dmg").unwrap();
    assert!(validate_https_redirect_hop(&downgrade, 0).is_err());

    let creds = Url::parse("https://user:secret@objects.githubusercontent.com/file.dmg").unwrap();
    assert!(validate_https_redirect_hop(&creds, 0).is_err());
}

#[test]
fn persists_prefs_isolates_ui_pointers_and_prunes_unreferenced_cache() {
    let tmp = tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_path_buf()),
        ..Default::default()
    })
    .unwrap();

    assert!(read_updater_prefs(&paths).auto_update);
    write_updater_prefs(&paths, &UpdaterPrefsFile { auto_update: false }).unwrap();
    assert!(!read_updater_prefs(&paths).auto_update);

    let keep_sha = "1".repeat(64);
    let stale_sha = "2".repeat(64);
    let cache_dir = paths.desktop_home.join("cache");
    let inst_dir = cache_dir.join("installers");
    fs::create_dir_all(&inst_dir).unwrap();
    fs::write(cache_dir.join(format!("descriptor-{}.json", keep_sha)), b"{}").unwrap();
    fs::write(cache_dir.join(format!("descriptor-{}.json", stale_sha)), b"{}").unwrap();
    fs::write(inst_dir.join(format!("{}-Crewden.dmg", stale_sha)), b"old-dmg").unwrap();

    let mut ui_file = DesktopUiActiveFile::default();
    ui_file.origins.insert(
        "https://im.crewden.work".to_string(),
        DesktopUiOriginPointer {
            version: "1.4.0".to_string(),
            sha256: keep_sha.clone(),
            version_root: paths.desktop_home.join("versions").join(&keep_sha).to_string_lossy().to_string(),
            updated_at_epoch: 1,
        },
    );
    write_ui_active_file(&paths, &ui_file).unwrap();

    prune_stale_update_cache(&paths, &[]);
    assert!(cache_dir.join(format!("descriptor-{}.json", keep_sha)).is_file());
    assert!(!cache_dir.join(format!("descriptor-{}.json", stale_sha)).exists());
    assert!(!inst_dir.join(format!("{}-Crewden.dmg", stale_sha)).exists());
}

#[test]
fn preserves_route_and_query_when_appending_reload_cache_buster() {
    let busted = crate::tray::append_reload_cache_buster("/chat/conv-42?thread=msg-9&_desktop_reload=1");
    assert!(busted.starts_with("/chat/conv-42?thread=msg-9&_desktop_reload="));
    assert!(!busted.ends_with("&_desktop_reload=1"));
    assert!(crate::tray::append_reload_cache_buster("invalid").starts_with("/chat?_desktop_reload="));
}

#[tokio::test]
async fn executes_pure_chat_hot_switch_foreign_owner_isolation_installer_download_and_startup_rollback() {
    use crate::config::sha256_hex;
    use crate::host_server::start_host_server_full;
    use crate::notifications::NoopUiBridge;
    use axum::{routing::get, Router};
    use tokio::net::TcpListener;

    let tmp = tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_path_buf()),
        ..Default::default()
    })
    .unwrap();

    let make_ready_bundle = |sha: &str, ver: &str, commit: &str, release_base: &str| -> PathBuf {
        let root = paths.desktop_home.join("versions").join(sha);
        let node_path = root.join(crate::local_node::node_rel_path());
        fs::create_dir_all(node_path.parent().unwrap()).unwrap();
        fs::create_dir_all(root.join("ui/frontend")).unwrap();
        fs::create_dir_all(root.join("ui/trajectory")).unwrap();
        fs::write(&node_path, b"#!/bin/sh\necho '{\"ok\":true,\"status\":200,\"data\":{\"ownership\":\"foreign_owner\",\"node_name\":\"ForeignBox\"}}'\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&node_path, fs::Permissions::from_mode(0o755));
        }
        fs::write(root.join("ui/frontend/index.html"), format!("<html><body>v{}</body></html>", ver)).unwrap();
        fs::write(root.join("ui/trajectory/index.html"), "<html></html>").unwrap();
        let plat = format!("desktop-{}", current_desktop_platform_id());
        let pkg = format!("{}.json", plat);
        let inst_name = if plat == "desktop-win32-x64" {
            "Crewden-Desktop-Setup-x64.exe"
        } else {
            "Crewden-Desktop-arm64.dmg"
        };
        write_private_json(
            &root.join(".release-manifest.json"),
            &json!({
                "version": ver,
                "source_commit": commit,
                "sha256": sha,
                "download_url": format!("{}{}", release_base, pkg),
                "release_base_url": release_base,
                "node_major": 24,
                "pnpm_version": "11.7.0",
                "package": pkg,
                "platform": plat,
                "size": 256,
                "updater_protocol": 1,
                "data_epoch": 1,
                "shell_protocol": CURRENT_DESKTOP_SHELL_PROTOCOL,
                "installer": {
                    "download_url": format!("{}{}", release_base, inst_name),
                    "sha256": "d".repeat(64),
                    "size": 128
                }
            }),
        )
        .unwrap();
        fs::write(root.join(".ready"), format!("{}\n", sha)).unwrap();
        root
    };

    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let im_port = listener.local_addr().unwrap().port();
    let im_origin = format!("http://127.0.0.1:{}", im_port);
    let release_base = format!("{}/releases/", im_origin);

    // Configure trusted self-hosted loopback release base in desktop-defaults.json
    write_private_json(
        &paths.desktop_defaults_path(),
        &json!({
            "default_im_origin": im_origin,
            "trusted_release_base_url": release_base,
            "allow_private_http_release_base": true
        }),
    )
    .unwrap();

    let sha_v1 = "1".repeat(64);
    let sha_v2 = "2".repeat(64);
    let root_v1 = make_ready_bundle(&sha_v1, "1.3.2", &"a".repeat(40), &release_base);
    let _root_v2 = make_ready_bundle(&sha_v2, "1.4.0", &"b".repeat(40), &release_base);

    // Seed marker at v1.3.2
    write_private_json(
        &paths.seed_marker_path(),
        &json!({
            "version": "1.3.2",
            "sha256": sha_v1,
            "runtime_sha256": "r".repeat(64),
            "version_root": root_v1.to_string_lossy()
        }),
    )
    .unwrap();

    // Plant a foreign-owner `.desktop-active.json` to ensure pure-chat update NEVER touches it!
    let foreign_conn = paths.connection_dir(&im_origin).unwrap();
    fs::create_dir_all(&foreign_conn).unwrap();
    fs::write(
        foreign_conn.join("config.yaml"),
        r#"{"node":{"node_id":"foreign-1","user_id":"other-user"}}"#,
    )
    .unwrap();
    let foreign_active_path = foreign_conn.join(".desktop-active.json");
    write_private_json(
        &foreign_active_path,
        &json!({
            "managed_by": "crewden-desktop",
            "version": "1.3.2",
            "sha256": sha_v1,
            "version_root": root_v1.to_string_lossy()
        }),
    )
    .unwrap();

    let plat = format!("desktop-{}", current_desktop_platform_id());
    let pkg = format!("{}.json", plat);
    let inst_name = if plat == "desktop-win32-x64" {
        "Crewden-Desktop-Setup-x64.exe"
    } else {
        "Crewden-Desktop-arm64.dmg"
    };
    let fake_installer_bytes = b"verified-installer-binary-payload-v200".to_vec();
    let fake_installer_sha = sha256_hex(&fake_installer_bytes);

    let manifest_state = Arc::new(Mutex::new(json!({
        "version": "1.4.0",
        "source_commit": "b".repeat(40),
        "sha256": sha_v2,
        "download_url": format!("{}{}", release_base, pkg),
        "release_base_url": release_base,
        "node_major": 24,
        "pnpm_version": "11.7.0",
        "package": pkg,
        "platform": plat,
        "size": 256,
        "updater_protocol": 1,
        "data_epoch": 1,
        "shell_protocol": CURRENT_DESKTOP_SHELL_PROTOCOL,
        "release_notes": "Hot switch note",
        "installer": {
            "download_url": format!("{}{}", release_base, inst_name),
            "sha256": fake_installer_sha,
            "size": fake_installer_bytes.len()
        }
    })));

    let ms_clone = manifest_state.clone();
    let inst_bytes_clone = fake_installer_bytes.clone();
    let manifest_route = format!("/install/manifest.{}.json", plat);
    let inst_route = format!("/releases/{}", inst_name);
    let app = Router::new()
        .route(
            &manifest_route,
            get(move || {
                let val = ms_clone.lock().unwrap().clone();
                async move {
                    let body = match val {
                        Value::String(raw_body) => raw_body,
                        manifest => manifest.to_string(),
                    };
                    ([(axum::http::header::CONTENT_TYPE, "application/json")], body)
                }
            }),
        )
        .route(
            &inst_route,
            get(move || {
                let b = inst_bytes_clone.clone();
                async move { b }
            }),
        );
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let ui = Arc::new(NoopUiBridge::default());
    ui.attention.write().unwrap().window_visible = true;
    ui.attention.write().unwrap().visible_and_focused = false;
    ui.attention.write().unwrap().current_route = "/chat/conv-9".to_string();

    // Temporarily disable auto_update before server boot so startup promotion can be tested deterministically too
    write_updater_prefs(&paths, &UpdaterPrefsFile { auto_update: true }).unwrap();
    // Keep window_visible=true -> unfocused visible window MUST NOT auto-reload, only reach `ready_to_switch`!
    let mut server = start_host_server_full(
        paths.clone(),
        Some(&im_origin),
        None,
        None,
        None,
        ui.clone(),
    )
    .await
    .unwrap();
    // Reset startup promotion to v1.3.2 to exercise online `check_for_updates` -> `apply_desktop_update`
    write_ui_active_file(&paths, &DesktopUiActiveFile::default()).unwrap();
    clear_startup_promotion_backup(&server.state, &im_origin);

    try_promote_staged_update_on_startup(&server.state, &im_origin, None);
    assert_eq!(resolve_active_ui_bundle(&paths, &im_origin, None).unwrap().version, "1.3.2");
    let published = manifest_state.lock().unwrap().clone();
    let mut untrusted = published.clone();
    untrusted["version"] = json!("1.3.2");
    untrusted["sha256"] = json!(sha_v1);
    let mirror = format!("{im_origin}/mirror/");
    untrusted["release_base_url"] = json!(mirror);
    untrusted["download_url"] = json!(format!("{mirror}{pkg}"));
    untrusted["installer"]["download_url"] = json!(format!("{mirror}{inst_name}"));
    for rejected in [json!("{"), untrusted] {
        *manifest_state.lock().unwrap() = rejected;
        let failure = check_for_updates(server.state.clone(), true).await;
        assert_eq!(failure.phase, "failed");
        assert_eq!(failure.error_code.as_deref(), Some("manifest_verification_failed"));
        assert_eq!(failure.current_version, "1.3.2");
    }
    *manifest_state.lock().unwrap() = published;
    let snap1 = check_for_updates(server.state.clone(), true).await;
    assert_eq!(snap1.phase, "ready_to_switch");
    assert_eq!(snap1.current_version, "1.3.2");
    assert_eq!(snap1.target.as_ref().unwrap().version, "1.4.0");
    let gen_before = snap1.reload_generation;
    let hot_offer = fs::read(advertised_manifest_path(&paths, &im_origin)).unwrap();

    // Apply hot switch while foreign_owner node exists on disk -> switches UI to 1.4.0 WITHOUT touching foreign `.desktop-active.json`!
    let snap2 = apply_desktop_update(server.state.clone(), None).await.unwrap();
    assert_eq!(snap2.phase, "switching");
    finish_ui_boot(&server.state, &im_origin, &sha_v2, false);
    assert_eq!(resolve_active_ui_bundle(&paths, &im_origin, None).unwrap().version, "1.3.2");
    check_for_updates(server.state.clone(), true).await;
    apply_desktop_update(server.state.clone(), None).await.unwrap();
    finish_ui_boot(&server.state, &im_origin, &sha_v2, true);
    let snap2 = build_updater_snapshot(&server.state);
    assert_eq!(snap2.phase, "up_to_date");
    assert_eq!(snap2.current_version, "1.4.0");
    assert_eq!(snap2.just_updated_version.as_deref(), Some("1.4.0"));
    assert!(snap2.reload_generation > gen_before);
    let foreign_after: Value = serde_json::from_str(&fs::read_to_string(&foreign_active_path).unwrap()).unwrap();
    assert_eq!(foreign_after["version"], json!("1.3.2"), "Foreign node pointer must remain untouched");

    // Now publish shell_protocol=2 installer manifest -> seamless download, SHA-256 verify, and launch log!
    {
        let mut m = manifest_state.lock().unwrap();
        m["version"] = json!("2.0.0");
        m["sha256"] = json!("3".repeat(64));
        m["shell_protocol"] = json!(CURRENT_DESKTOP_SHELL_PROTOCOL + 1);
    }
    let snap3 = check_for_updates(server.state.clone(), true).await;
    assert_eq!(snap3.phase, "available");
    assert_eq!(snap3.mode, Some(UpdaterMode::Installer));

    let _ = apply_desktop_update(server.state.clone(), None).await.unwrap();
    for _ in 0..40 {
        if build_updater_snapshot(&server.state).phase == "installer_ready" {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    let snap4 = build_updater_snapshot(&server.state);
    assert_eq!(snap4.phase, "installer_ready");

    #[cfg(target_os = "macos")]
    {
        let dmg = paths.desktop_home.join("cache/installers").join(format!("{fake_installer_sha}-{inst_name}"));
        let marker = dmg.with_extension("manual-install");
        fs::write(&marker, []).unwrap();
        let restored = check_for_updates(server.state.clone(), true).await;
        assert_eq!(restored.phase, "installer_ready");
        assert_eq!(restored.error_code.as_deref(), Some("installer_launch_failed"));
        assert_eq!(manual_install_error(&dmg.with_file_name("different.dmg")), None);
        fs::remove_file(marker).unwrap();
        assert!(check_for_updates(server.state.clone(), true).await.error_code.is_none());
    }
    std::env::set_var("CREWDEN_SUPPRESS_OS_OPEN", "1");
    let client = reqwest::Client::new();
    let open_installer = || client.post(format!("http://127.0.0.1:{}/desktop/v1/updater/open-installer", server.port))
        .header("cookie", format!("__crewden_desktop_cap={}", server.state.cap_token));
    let before = fs::read(paths.open_actions_log_path()).unwrap_or_default();
    assert_eq!(open_installer().send().await.unwrap().status(), reqwest::StatusCode::UNSUPPORTED_MEDIA_TYPE);
    assert_eq!(fs::read(paths.open_actions_log_path()).unwrap_or_default(), before);
    let opened = open_installer().json(&json!({})).send().await.unwrap();
    assert!(opened.status().is_success());
    let actions_raw = fs::read_to_string(paths.open_actions_log_path()).unwrap();
    assert!(actions_raw.contains("launch_installer"));
    assert!(actions_raw.contains(&fake_installer_sha));

    // Simulate Setup acknowledging launch and returning 4 while the host is still alive.
    let installing = open_installer_with(server.state.clone(), |_| {
        std::process::Command::new("node")
            .args(["-e", "setTimeout(() => process.exit(4), 400)"])
            .spawn().map(Some).map_err(|e| e.to_string())
    }).await.unwrap();
    assert_eq!(installing.phase, "switching");
    assert!(open_downloaded_installer(server.state.clone()).await.is_err());
    tokio::time::timeout(Duration::from_secs(10), async {
        while build_updater_snapshot(&server.state).phase == "switching" {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    }).await.unwrap();
    let failed = build_updater_snapshot(&server.state);
    assert_eq!(failed.phase, "failed");
    assert_eq!(failed.error_code.as_deref(), Some("installer_launch_failed"));
    apply_desktop_update(server.state.clone(), None).await.unwrap();
    tokio::time::timeout(Duration::from_secs(10), async {
        while build_updater_snapshot(&server.state).phase != "installer_ready" {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    }).await.unwrap();

    // The file may disappear between verification and the user's install click.
    fs::remove_file(paths.desktop_home.join("cache/installers").join(format!("{fake_installer_sha}-{inst_name}"))).unwrap();
    assert!(open_downloaded_installer(server.state.clone()).await.is_err());
    let failure = build_updater_snapshot(&server.state);
    assert_eq!(failure.phase, "failed");
    assert_eq!(failure.error_code.as_deref(), Some("installer_launch_failed"));
    apply_desktop_update(server.state.clone(), None).await.unwrap();
    for _ in 0..40 {
        if build_updater_snapshot(&server.state).phase == "installer_ready" { break; }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert_eq!(build_updater_snapshot(&server.state).phase, "installer_ready");

    // Verify startup promotion rollback restores previous bundle and blocks re-promotion of broken sha
    write_ui_active_file(&paths, &DesktopUiActiveFile::default()).unwrap();
    fs::remove_dir_all(&foreign_conn).unwrap();
    fs::write(advertised_manifest_path(&paths, &im_origin), hot_offer).unwrap();
    try_promote_staged_update_on_startup(&server.state, &im_origin, None);
    assert_eq!(
        resolve_active_ui_bundle(&paths, &im_origin, None).unwrap().version,
        "1.4.0"
    );
    assert!(rollback_startup_promotion_if_needed(&server.state, &im_origin));
    assert_eq!(
        resolve_active_ui_bundle(&paths, &im_origin, None).unwrap().version,
        "1.3.2"
    );
    assert_eq!(
        build_updater_snapshot(&server.state).error_code.as_deref(),
        Some("switch_rolled_back")
    );

    // Verify real multi-line `js-yaml` `config.yaml` startup promotion, rollback, and `on_internal_reload_assets` sync!
    assert_eq!(
        parse_node_owner_id_from_config(
            "agents:\n  - agent_id: a1\n    user_id: wrong-nested\nnode:\n  node_id: computer-1234\n  user_id: owner-alice # comment\n  node_name: Studio-Mac\n"
        ),
        Some("owner-alice".to_string())
    );
    assert_eq!(
        parse_node_owner_id_from_config("node:\n  user_id: 'owner''s-id'\n"),
        Some("owner's-id".to_string())
    );
    assert_eq!(
        parse_node_owner_id_from_config("node:\n  user_id: \"owner-quoted\"\n"),
        Some("owner-quoted".to_string())
    );
    assert_eq!(
        parse_node_owner_id_from_config("node:\n  user_id: ''\n"),
        None
    );

    // Clear rollback_blocked and plant a real YAML `config.yaml` owned by `owner-alice`
    write_ui_active_file(&paths, &DesktopUiActiveFile::default()).unwrap();
    server.state.sessions.write().unwrap().by_origin.insert(
        im_origin.clone(),
        crate::config::StoredSessionEntry {
            refresh_token: "rt-1".to_string(),
            user_id: "owner-alice".to_string(),
            owner_id: "owner-alice".to_string(),
            username: "alice".to_string(),
            updated_at: 1,
            cached_user: None,
        },
    );
    let alice_conn = paths.connection_dir(&im_origin).unwrap();
    fs::create_dir_all(&alice_conn).unwrap();
    fs::write(
        alice_conn.join("config.yaml"),
        "node:\n  node_id: node-alice\n  user_id: owner-alice\n  node_name: Alice-Mac\nim_service:\n  url: http://127.0.0.1\n  token: tok\n",
    )
    .unwrap();
    let alice_active_path = alice_conn.join(".desktop-active.json");
    write_private_json(
        &alice_active_path,
        &json!({
            "managed_by": "crewden-desktop",
            "version": "1.3.2",
            "sha256": sha_v1,
            "version_root": root_v1.to_string_lossy()
        }),
    )
    .unwrap();

    try_promote_staged_update_on_startup(&server.state, &im_origin, Some("owner-alice"));
    assert_eq!(resolve_active_ui_bundle(&paths, &im_origin, None).unwrap().version, "1.4.0");
    assert_eq!(resolve_active_bundle(&paths, &im_origin, None).unwrap().version, "1.4.0");

    // Startup failure rolls back BOTH `desktop-ui-active.json` AND `.desktop-active.json`!
    assert!(rollback_startup_promotion_if_needed(&server.state, &im_origin));
    assert_eq!(resolve_active_ui_bundle(&paths, &im_origin, None).unwrap().version, "1.3.2");
    assert_eq!(resolve_active_bundle(&paths, &im_origin, None).unwrap().version, "1.3.2");

    // Remote upgrade via `.desktop-active.json` + `on_internal_reload_assets` advances UI to 1.4.0,
    // and subsequent worker rollback to 1.3.2 syncs UI back to 1.3.2 and clears `just_updated`!
    remember_served_ui(&paths, &im_origin, &resolve_active_ui_bundle(&paths, &im_origin, None).unwrap());
    let root_v2 = paths.desktop_home.join("versions").join(&sha_v2);
    write_private_json(
        &alice_active_path,
        &json!({
            "managed_by": "crewden-desktop",
            "version": "1.4.0",
            "sha256": sha_v2,
            "version_root": root_v2.to_string_lossy()
        }),
    )
    .unwrap();
    let generation = server.state.updater.reload_generation.load(Ordering::SeqCst);
    on_internal_reload_assets(&server.state, "https://previous.example");
    assert_eq!(server.state.updater.reload_generation.load(Ordering::SeqCst), generation);
    on_internal_reload_assets(&server.state, &im_origin);
    assert_eq!(resolve_active_ui_bundle(&paths, &im_origin, None).unwrap().version, "1.4.0");
    assert_eq!(build_updater_snapshot(&server.state).phase, "switching");
    finish_ui_boot(&server.state, &im_origin, &sha_v2, true);
    assert_eq!(build_updater_snapshot(&server.state).just_updated_version.as_deref(), Some("1.4.0"));

    write_private_json(
        &alice_active_path,
        &json!({
            "managed_by": "crewden-desktop",
            "version": "1.3.2",
            "sha256": sha_v1,
            "version_root": root_v1.to_string_lossy()
        }),
    )
    .unwrap();
    on_internal_reload_assets(&server.state, &im_origin);
    assert_eq!(resolve_active_ui_bundle(&paths, &im_origin, None).unwrap().version, "1.3.2");
    assert_eq!(build_updater_snapshot(&server.state).just_updated_version, None);

    // Verify `capsule` dismiss + `reopen_capsule` host-synced roundtrip
    {
        let mut map = server.state.updater.by_origin.lock().unwrap();
        let rt = map.entry(im_origin.clone()).or_default();
        rt.phase = "ready_to_switch".to_string();
        rt.mode = Some(UpdaterMode::HotBundle);
        let parsed_m = serde_json::from_value::<Value>(manifest_state.lock().unwrap().clone()).unwrap();
        let mut m140 = parsed_m;
        m140["version"] = json!("1.4.0");
        m140["sha256"] = json!(sha_v2);
        m140["shell_protocol"] = json!(CURRENT_DESKTOP_SHELL_PROTOCOL);
        rt.target = parse_desktop_release_manifest(
            &m140,
            &plat,
            &TrustedReleaseConfig {
                trusted_bases: vec![release_base.trim_end_matches('/').to_string()],
                allow_private_http: true,
            },
        );
    }
    let dismissed = dismiss_updater_notice(&server.state, "capsule");
    assert!(dismissed.capsule_dismissed);
    let reopened = dismiss_updater_notice(&server.state, "reopen_capsule");
    assert!(!reopened.capsule_dismissed);

    let _ = server.take_shutdown_receiver();
}

#[tokio::test]
async fn solo_hot_bundle_switch_rolls_back_dual_pointers_and_blocks_broken_bundle() {
    let tmp = tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_path_buf()),
        ..Default::default()
    })
    .unwrap();

    let make_ui_version = |sha: &str, version: &str| -> PathBuf {
        let root = paths.desktop_home.join("versions").join(sha);
        let node_path = root.join(crate::local_node::node_rel_path());
        fs::create_dir_all(node_path.parent().unwrap()).unwrap();
        fs::create_dir_all(root.join("ui/frontend")).unwrap();
        fs::write(&node_path, b"stub-node").unwrap();
        fs::write(
            root.join("ui/frontend/index.html"),
            format!("<!doctype html><html><head><title>{version}</title></head><body>{version}</body></html>"),
        )
        .unwrap();
        fs::write(root.join(".ready"), format!("{sha}\n")).unwrap();
        root
    };

    let sha_v1 = "11".repeat(32);
    let sha_v2_broken = "22".repeat(32);
    let root_v1 = make_ui_version(&sha_v1, "1.0.0");
    // Both v1 and v2_broken omit `apps/im-server/lib/main.js` here so `execute_solo_hot_bundle_switch`
    // deterministically triggers the rollback branch without spawning external Node processes,
    // and records `switch_rolled_back` + restores both `desktop-ui-active.json` and `solo-local/.desktop-active.json`!
    let _root_v2 = make_ui_version(&sha_v2_broken, "1.1.0");

    let mut server = crate::host_server::start_host_server_full(
        paths.clone(),
        Some("https://placeholder.example.com"),
        None,
        None,
        None,
        Arc::new(crate::NoopUiBridge::default()),
    )
    .await
    .unwrap();

    let epoch = {
        let mut cfg = server.state.host_config.write().unwrap();
        cfg.workspace_mode = crate::config::WorkspaceMode::Solo;
        cfg.solo_im_port = crate::config::DEFAULT_SOLO_IM_PORT;
        cfg.im_origin = format!("http://127.0.0.1:{}", crate::config::DEFAULT_SOLO_IM_PORT);
        cfg.context_epoch = 5;
        cfg.context_epoch
    };

    // Seed active pointers for `solo://local` at `v1`
    let mut ui_active = read_ui_active_file(&paths);
    ui_active.origins.insert(
        crate::config::SOLO_STORAGE_KEY.to_string(),
        DesktopUiOriginPointer {
            version: "1.0.0".to_string(),
            sha256: sha_v1.clone(),
            version_root: root_v1.to_string_lossy().to_string(),
            updated_at_epoch: 100,
        },
    );
    write_ui_active_file(&paths, &ui_active).unwrap();

    let solo_active_path = paths.desktop_active_path(crate::config::SOLO_STORAGE_KEY).unwrap();
    write_private_json(
        &solo_active_path,
        &json!({
            "managed_by": "crewden-desktop",
            "version": "1.0.0",
            "sha256": sha_v1,
            "version_root": root_v1.to_string_lossy(),
            "ui_root": root_v1.join("ui").to_string_lossy(),
            "user_stopped": true
        }),
    )
    .unwrap();

    let target = VerifiedDesktopManifest {
        version: "1.1.0".to_string(),
        source_commit: "aa".repeat(20),
        sha256: sha_v2_broken.clone(),
        download_url: "https://github.com/Mrchen116/nano-multiagent/releases/download/v1.1.0/pkg.json".to_string(),
        package: "pkg.json".to_string(),
        platform: format!("desktop-{}", current_desktop_platform_id()),
        size: 512,
        updater_protocol: CURRENT_UPDATER_PROTOCOL,
        data_epoch: CURRENT_DATA_EPOCH,
        shell_protocol: CURRENT_DESKTOP_SHELL_PROTOCOL,
        installer: VerifiedPlatformInstaller {
            download_url: "https://github.com/Mrchen116/nano-multiagent/releases/download/v1.1.0/Crewden.dmg".to_string(),
            filename: "Crewden.dmg".to_string(),
            sha256: "33".repeat(32),
            size: 1024,
        },
        release_notes: None,
        macos_distribution: None,
        release_base_url: None,
    };

    let snap = execute_solo_hot_bundle_switch(&server.state, epoch, &target)
        .await
        .unwrap();
    assert_eq!(snap.phase, "failed");
    assert_eq!(snap.error_code.as_deref(), Some("switch_rolled_back"));
    assert!(!server.state.is_solo_update_paused());

    // Verify both UI pointer and `connections/solo-local/.desktop-active.json` rolled back to v1 (1.0.0)!
    let after_ui = read_ui_active_file(&paths);
    assert_eq!(
        after_ui.origins[crate::config::SOLO_STORAGE_KEY].version,
        "1.0.0"
    );
    assert_eq!(
        after_ui.origins[crate::config::SOLO_STORAGE_KEY].sha256,
        sha_v1
    );
    assert_eq!(
        after_ui
            .rollback_blocked
            .get(crate::config::SOLO_STORAGE_KEY)
            .map(String::as_str),
        Some(sha_v2_broken.as_str())
    );

    let after_node: Value =
        serde_json::from_str(&fs::read_to_string(&solo_active_path).unwrap()).unwrap();
    assert_eq!(after_node["version"], json!("1.0.0"));
    assert_eq!(after_node["sha256"], json!(sha_v1));
    assert_eq!(after_node["user_stopped"], json!(true));

    // G1-F2 regression: if 30s WebView boot watchdog triggers rollback while a concurrent
    // Solo -> Remote switch holds `solo_transition_lock`, the queued rollback task must
    // re-check `is_solo()` after acquiring the lock and never touch Solo state or Remote notification session.
    let mut ui_watchdog = read_ui_active_file(&paths);
    ui_watchdog.previous_ui.insert(
        crate::config::SOLO_STORAGE_KEY.to_string(),
        DesktopUiOriginPointer {
            version: "1.0.0".to_string(),
            sha256: sha_v1.clone(),
            version_root: root_v1.to_string_lossy().to_string(),
            updated_at_epoch: 100,
        },
    );
    ui_watchdog.origins.insert(
        crate::config::SOLO_STORAGE_KEY.to_string(),
        DesktopUiOriginPointer {
            version: "1.1.0".to_string(),
            sha256: sha_v2_broken.clone(),
            version_root: _root_v2.to_string_lossy().to_string(),
            updated_at_epoch: 110,
        },
    );
    write_ui_active_file(&paths, &ui_watchdog).unwrap();

    let solo_lock_guard = server.state.solo_transition_lock.lock().await;
    finish_ui_boot(
        &server.state,
        crate::config::SOLO_STORAGE_KEY,
        &sha_v2_broken,
        false,
    );
    {
        let mut cfg = server.state.host_config.write().unwrap();
        cfg.workspace_mode = crate::config::WorkspaceMode::Remote;
        cfg.im_origin = "https://team.example.com".to_string();
        cfg.context_epoch += 1;
    }
    server.state.set_solo_ready();
    let remote_session = crate::notifications::ActiveDaemonSession {
        storage_key: "https://team.example.com".to_string(),
        im_origin: "https://team.example.com".to_string(),
        session: crate::config::StoredSessionEntry {
            user_id: "u_remote".to_string(),
            owner_id: "u_remote".to_string(),
            username: "team_admin".to_string(),
            refresh_token: "rt_remote".to_string(),
            updated_at: 200,
            cached_user: None,
        },
    };
    server.state.set_notification_session(Some(remote_session));
    drop(solo_lock_guard);
    // Acquire and drop `solo_transition_lock` once more to guarantee the spawned rollback task ran to completion.
    let _drain = server.state.solo_transition_lock.lock().await;
    drop(_drain);
    assert_eq!(
        server
            .state
            .session_tx
            .borrow()
            .as_ref()
            .map(|s| s.storage_key.as_str()),
        Some("https://team.example.com"),
    );
    assert!(matches!(
        *server.state.solo_status.read().unwrap(),
        crate::local_im::SoloStartupState::Ready
    ));

    let _ = server.take_shutdown_receiver();
}

#[tokio::test]
async fn download_verified_file_offloads_io_reuses_cache_and_cleans_part_on_cancel() {
    use crate::config::sha256_hex;
    use axum::{routing::get, Router};

    let payload = b"verified-hot-bundle-archive-bytes";
    let sha = sha256_hex(payload);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let app = Router::new().route("/bundle.tar.gz", get(|| async { payload.as_slice() }));
    let srv = tokio::spawn(async move { axum::serve(listener, app).await.unwrap(); });

    let tmp = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&crate::config::DesktopCliOptions {
        isolated_root: Some(tmp.path().join("iso")),
        ..Default::default()
    })
    .unwrap();
    let host = crate::host_server::start_host_server_full(
        paths,
        Some(&origin),
        None,
        None,
        None,
        Arc::new(crate::notifications::NoopUiBridge::default()),
    )
    .await
    .unwrap();
    let epoch = host.state.host_config.read().unwrap().context_epoch;
    let dest = tmp.path().join("cache/bundle.tar.gz");

    // 1. Mid-stream cancel removes `.part-*` cleanly before returning.
    let (tx_cancel, rx_cancel) = watch::channel(false);
    let url = format!("{origin}/bundle.tar.gz");
    let cancel_err = download_verified_file(
        &url,
        &dest,
        &sha,
        Some(payload.len() as u64),
        rx_cancel,
        &host.state,
        &origin,
        epoch,
        |_, _| {
            let _ = tx_cancel.send(true);
        },
    )
    .await
    .unwrap_err();
    assert_eq!(cancel_err.1, "cancelled");
    assert!(!dest.exists());
    let lingering_parts = fs::read_dir(dest.parent().unwrap())
        .unwrap()
        .flatten()
        .count();
    assert_eq!(lingering_parts, 0, "cancelled download must close and delete .part file before returning");

    // 2. Full download writes, verifies SHA-256, and promotes via rename_with_retry; repeat hits cache.
    let (_tx_ok, rx_ok) = watch::channel(false);
    let cached_first = download_verified_file(
        &url,
        &dest,
        &sha,
        Some(payload.len() as u64),
        rx_ok.clone(),
        &host.state,
        &origin,
        epoch,
        |_, _| {},
    )
    .await
    .unwrap();
    assert!(!cached_first);
    assert_eq!(fs::read(&dest).unwrap(), payload);

    let cached_second = download_verified_file(
        &url,
        &dest,
        &sha,
        Some(payload.len() as u64),
        rx_ok,
        &host.state,
        &origin,
        epoch,
        |_, _| {},
    )
    .await
    .unwrap();
    assert!(cached_second);
    srv.abort();
}

#[test]
fn startup_gc_retains_active_rollback_and_linked_backing_dirs_while_pruning_orphans() {
    let tmp = tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_path_buf()),
        ..Default::default()
    })
    .unwrap();

    let active_ver = "1".repeat(64);
    let rollback_ver = "2".repeat(64);
    let orphan_ver = "3".repeat(64);
    let active_rt = "4".repeat(64);
    let orphan_rt = "5".repeat(64);

    let versions_dir = paths.desktop_home.join("versions");
    let runtimes_dir = paths.desktop_home.join("runtimes");
    let cache_dir = paths.desktop_home.join("cache");
    let installers_dir = cache_dir.join("installers");
    fs::create_dir_all(&versions_dir).unwrap();
    fs::create_dir_all(&runtimes_dir).unwrap();
    fs::create_dir_all(&installers_dir).unwrap();

    // Backing runtime dir referenced via symlink/junction from `runtimes/<active_rt>`.
    let live_backing = runtimes_dir.join("seed-content-live");
    let orphan_seed_backing = runtimes_dir.join("seed-content-orphan");
    let orphan_ota_backing = runtimes_dir.join("ota-rt-orphan");
    let orphan_rt_dir = runtimes_dir.join(&orphan_rt);
    for d in [&live_backing, &orphan_seed_backing, &orphan_ota_backing, &orphan_rt_dir] {
        fs::create_dir_all(d).unwrap();
        fs::write(d.join(".ready"), b"").unwrap();
    }

    let active_rt_link = runtimes_dir.join(&active_rt);
    #[cfg(unix)]
    std::os::unix::fs::symlink(&live_backing, &active_rt_link).unwrap();
    #[cfg(not(unix))]
    fs::create_dir_all(&active_rt_link).unwrap();

    // Create active, rollback, orphan, and leftover staging dirs under `versions/`.
    for ver in [&active_ver, &rollback_ver, &orphan_ver] {
        let vdir = versions_dir.join(ver);
        fs::create_dir_all(&vdir).unwrap();
        fs::write(vdir.join(".ready"), format!("{ver}\n")).unwrap();
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(&active_rt_link, versions_dir.join(&active_ver).join("runtime")).unwrap();

    let stale_stage_dir = versions_dir.join(".ota-ver-stage-deadbeef");
    fs::create_dir_all(&stale_stage_dir).unwrap();
    fs::write(stale_stage_dir.join("partial"), b"x").unwrap();

    // Stale cache subdirectory and file (previously skipped by `if !path.is_file()`).
    let stale_cache_subdir = cache_dir.join("stale-extract-dir");
    fs::create_dir_all(&stale_cache_subdir).unwrap();
    fs::write(stale_cache_subdir.join("blob"), b"junk").unwrap();
    let stale_part = cache_dir.join("old.tar.gz.part-123");
    fs::write(&stale_part, b"partial").unwrap();
    let kept_desc = cache_dir.join(format!("descriptor-{active_ver}.json"));
    fs::write(
        &kept_desc,
        serde_json::to_vec(&json!({
            "runtime": { "sha256": active_rt },
            "app": { "sha256": active_ver }
        }))
        .unwrap(),
    )
    .unwrap();

    let mut ui_file = DesktopUiActiveFile::default();
    ui_file.origins.insert(
        "https://im.crewden.work".to_string(),
        DesktopUiOriginPointer {
            version: "1.4.0".to_string(),
            sha256: active_ver.clone(),
            version_root: versions_dir.join(&active_ver).to_string_lossy().to_string(),
            updated_at_epoch: 2,
        },
    );
    ui_file.previous_ui.insert(
        "https://im.crewden.work".to_string(),
        DesktopUiOriginPointer {
            version: "1.3.0".to_string(),
            sha256: rollback_ver.clone(),
            version_root: versions_dir.join(&rollback_ver).to_string_lossy().to_string(),
            updated_at_epoch: 1,
        },
    );
    write_ui_active_file(&paths, &ui_file).unwrap();

    // Runtime GC (`clean_stale_temps = false`) must NOT delete in-flight `seed-content-*` / `ota-rt-*`
    // or `.ota-*` staging dirs while a concurrent install may be extracting into them.
    prune_stale_update_cache(&paths, &[]);
    assert!(orphan_seed_backing.is_dir(), "runtime GC must preserve in-flight seed-content-* dir");
    assert!(orphan_ota_backing.is_dir(), "runtime GC must preserve in-flight ota-rt-* dir");
    assert!(stale_stage_dir.is_dir(), "runtime GC must preserve in-flight .ota-* stage dir");
    assert!(!versions_dir.join(&orphan_ver).exists(), "runtime GC still prunes unreferenced old versions");
    assert!(!orphan_rt_dir.exists(), "runtime GC still prunes unreferenced old runtime shas");
    assert!(!stale_cache_subdir.exists(), "runtime GC still prunes unreferenced cache subdirs");

    // Startup GC (`clean_stale_temps = true`) sweeps orphaned backing dirs, staging dirs, and .part-* files.
    prune_stale_desktop_artifacts_on_startup(&paths);

    // Retained: active version, rollback version, active runtime + linked backing dir, kept descriptor, installers dir.
    assert!(versions_dir.join(&active_ver).is_dir());
    assert!(versions_dir.join(&rollback_ver).is_dir());
    assert!(active_rt_link.exists());
    #[cfg(unix)]
    assert!(live_backing.is_dir(), "junction/symlink backing dir must be retained");
    assert!(kept_desc.is_file());
    assert!(installers_dir.is_dir());

    // Pruned: orphan version, staging dir, orphan runtimes & backings, stale cache subdir & part file.
    assert!(!versions_dir.join(&orphan_ver).exists());
    assert!(!stale_stage_dir.exists());
    assert!(!orphan_rt_dir.exists());
    assert!(!orphan_seed_backing.exists());
    assert!(!orphan_ota_backing.exists());
    assert!(!stale_cache_subdir.exists());
    assert!(!stale_part.exists());

    // Windows case-insensitive path matching retains intermediate runtime junctions despite drive/dir casing differences.
    let mut win_keep = HashSet::new();
    record_direct_child_name_for_os(
        Path::new(r"c:\users\alice\crewden\runtimes\44444444\bin\node.exe"),
        Path::new(r"C:\Users\Alice\Crewden\runtimes"),
        Path::new(r"C:\Users\Alice\Crewden\runtimes"),
        true,
        &mut win_keep,
    );
    assert!(win_keep.contains("44444444"));
}

#[tokio::test]
async fn manual_update_check_supersedes_stuck_checking_attempt() {
    use crate::host_server::start_host_server_full;
    use crate::notifications::NoopUiBridge;
    use axum::{routing::get, Router};
    use tokio::net::TcpListener;

    let tmp = tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_path_buf()),
        ..Default::default()
    })
    .unwrap();

    let sha_v1 = "a".repeat(64);
    let root_v1 = paths.desktop_home.join("versions").join(&sha_v1);
    let node_path = root_v1.join(crate::local_node::node_rel_path());
    fs::create_dir_all(node_path.parent().unwrap()).unwrap();
    fs::create_dir_all(root_v1.join("ui/frontend")).unwrap();
    fs::create_dir_all(root_v1.join("ui/trajectory")).unwrap();
    fs::write(&node_path, b"#!/bin/sh\necho '{}'\n").unwrap();
    fs::write(root_v1.join("ui/frontend/index.html"), "<html>v1</html>").unwrap();
    fs::write(root_v1.join("ui/trajectory/index.html"), "<html></html>").unwrap();
    fs::write(root_v1.join(".ready"), format!("{sha_v1}\n")).unwrap();
    write_private_json(
        &paths.seed_marker_path(),
        &json!({
            "version": "1.0.0",
            "sha256": sha_v1,
            "runtime_sha256": "b".repeat(64),
            "version_root": root_v1.to_string_lossy()
        }),
    )
    .unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let plat = format!("desktop-{}", current_desktop_platform_id());
    let route = format!("/install/manifest.{plat}.json");
    let calls = Arc::new(AtomicU64::new(0));
    let calls_srv = calls.clone();
    let slow_release = Arc::new(tokio::sync::Notify::new());
    let slow_release_srv = slow_release.clone();
    let app = Router::new().route(
        &route,
        get(move || {
            let n = calls_srv.fetch_add(1, Ordering::SeqCst);
            let notify = slow_release_srv.clone();
            async move {
                if n == 0 {
                    // First check hangs until manual retry completes, then returns 404 (unpublished).
                    notify.notified().await;
                    (axum::http::StatusCode::NOT_FOUND, "not published")
                } else {
                    // Second (manual) check returns 500 -> distinct failure state so we can verify gen-1 cannot clobber it.
                    (axum::http::StatusCode::INTERNAL_SERVER_ERROR, "manual probe failed")
                }
            }
        }),
    );
    let srv = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let host = start_host_server_full(
        paths.clone(),
        Some(&origin),
        None,
        None,
        None,
        Arc::new(NoopUiBridge::default()),
    )
    .await
    .unwrap();

    // Plant a sentinel offer file so we can prove superseded gen-1 (returning 404) does NOT delete it on disk.
    let offer_path = advertised_manifest_path(&paths, &origin);
    fs::create_dir_all(offer_path.parent().unwrap()).unwrap();
    fs::write(&offer_path, br#"{"sentinel":true}"#).unwrap();

    // Start a hung background check, wait briefly until it enters `checking`.
    let bg_state = host.state.clone();
    let bg_task = tokio::spawn(async move { check_for_updates(bg_state, false).await });
    for _ in 0..40 {
        if build_updater_snapshot(&host.state).phase == "checking" {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(build_updater_snapshot(&host.state).phase, "checking");

    // Manual retry MUST supersede the hung `checking` attempt and complete with gen-2's result.
    let manual_snap = check_for_updates(host.state.clone(), true).await;
    assert_eq!(manual_snap.phase, "failed");
    assert_eq!(manual_snap.error_code.as_deref(), Some("network_unreachable"));
    assert!(calls.load(Ordering::SeqCst) >= 2);

    // Now let the superseded gen-1 404 response finish: it must neither clobber phase nor delete offer_path!
    slow_release.notify_one();
    let _ = bg_task.await.unwrap();
    let after_snap = build_updater_snapshot(&host.state);
    assert_eq!(after_snap.phase, "failed");
    assert_eq!(after_snap.error_code.as_deref(), Some("network_unreachable"));
    assert!(offer_path.is_file(), "superseded check must not remove advertised_manifest on disk");

    srv.abort();
}

#[test]
fn poller_backoff_scales_when_unchanged_and_resets_on_change() {
    assert_eq!(next_poller_interval(POLLER_INITIAL_INTERVAL, false), Duration::from_secs(5));
    assert_eq!(next_poller_interval(Duration::from_secs(5), false), Duration::from_secs(7));
    assert_eq!(next_poller_interval(Duration::from_secs(9), false), POLLER_MAX_INTERVAL);
    assert_eq!(next_poller_interval(POLLER_MAX_INTERVAL, true), POLLER_INITIAL_INTERVAL);
}

#[tokio::test]
async fn hung_updater_im_calls_time_out_without_waiting_150s() {
    use crate::config::DesktopCliOptions;
    use crate::host_server::start_host_server_full;
    use crate::notifications::NoopUiBridge;
    use axum::response::IntoResponse;
    use axum::routing::{get, post};
    use axum::{Json, Router};
    use tokio::net::TcpListener;

    let me_hits = Arc::new(AtomicU64::new(0));
    let begin_hits = Arc::new(AtomicU64::new(0));
    let cancel_hits = Arc::new(AtomicU64::new(0));
    let nodes_hits = Arc::new(AtomicU64::new(0));

    let hang = |counter: Arc<AtomicU64>| {
        move || {
            let counter = counter.clone();
            async move {
                counter.fetch_add(1, Ordering::SeqCst);
                std::future::pending::<()>().await;
                axum::http::StatusCode::OK
            }
        }
    };

    let nodes_hits_srv = nodes_hits.clone();
    let app = Router::new()
        .route("/im/v1/auth/me", get(hang(me_hits.clone())))
        .route("/im/v1/auth/refresh", post(|| async {
            (axum::http::StatusCode::UNAUTHORIZED, Json(json!({"detail": "expired"})))
        }))
        .route("/im/v1/nodes/:node_id/update", post(hang(begin_hits.clone())))
        .route("/im/v1/nodes/:node_id/update/cancel", post(hang(cancel_hits.clone())))
        .route("/im/v1/nodes", get(move || {
            let counter = nodes_hits_srv.clone();
            async move {
                let n = counter.fetch_add(1, Ordering::SeqCst);
                if n == 0 {
                    std::future::pending::<()>().await;
                }
                (
                    axum::http::StatusCode::OK,
                    Json(json!([{
                        "node_id": "node-1",
                        "update": {
                            "operation": {
                                "id": "op-1",
                                "state": "cancelled",
                                "cancel_requested": false
                            }
                        }
                    }])),
                )
                    .into_response()
            }
        }));

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let srv = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let tmp = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_owned()),
        ..Default::default()
    })
    .unwrap();
    let host = start_host_server_full(
        paths,
        Some(&origin),
        None,
        None,
        None,
        Arc::new(NoopUiBridge::default()),
    )
    .await
    .unwrap();
    let (storage_key, context_epoch) = {
        let cfg = host.state.host_config.read().unwrap();
        (cfg.storage_key(), cfg.context_epoch)
    };
    host.state.updater.by_origin.lock().unwrap().insert(
        storage_key.clone(),
        OriginUpdaterRuntime {
            phase: "waiting_for_tasks".into(),
            node_id: Some("node-1".into()),
            node_operation_id: Some("op-1".into()),
            ..Default::default()
        },
    );
    let client = host.state.im_api_client(&storage_key);
    let begin_req = desktop_http::BeginNodeUpdate {
        request_id: "req-1".into(),
        version: "2.0.0".into(),
        sha256: "a".repeat(64),
    };
    let target = VerifiedDesktopManifest {
        version: "2.0.0".into(),
        source_commit: "b".repeat(40),
        sha256: "a".repeat(64),
        download_url: "https://example.invalid/app.tar.gz".into(),
        release_base_url: None,
        package: "crewden".into(),
        platform: format!("desktop-{}", current_desktop_platform_id()),
        macos_distribution: None,
        updater_protocol: 1,
        data_epoch: 1,
        shell_protocol: CURRENT_DESKTOP_SHELL_PROTOCOL,
        size: 1,
        release_notes: None,
        installer: VerifiedPlatformInstaller {
            download_url: "https://example.invalid/app.dmg".into(),
            sha256: "c".repeat(64),
            size: 1,
            filename: "app.dmg".into(),
        },
    };

    let assert_bounded = |label: &str, elapsed: Duration, expected: Duration| {
        assert!(
            elapsed >= expected.saturating_sub(Duration::from_millis(250)),
            "{label} returned too early: {elapsed:?} < {expected:?}"
        );
        assert!(
            elapsed < expected + Duration::from_secs(4),
            "{label} exceeded short timeout budget: {elapsed:?} vs {expected:?}"
        );
    };

    let poller_start = Instant::now();
    spawn_online_node_update_poller(
        host.state.clone(),
        storage_key.clone(),
        origin.clone(),
        context_epoch,
        "node-1".into(),
        "op-1".into(),
        target,
        "tok-upd".into(),
    );

    let (me, begin, cancel, recovered) = tokio::join!(
        async {
            let start = Instant::now();
            let out = obtain_im_access_token(&host.state, &storage_key, &origin, Some("tok-upd".into())).await;
            (start.elapsed(), out)
        },
        async {
            let start = Instant::now();
            let out = begin_node_update(&client, &origin, "node-1", "tok-upd", &begin_req).await;
            (start.elapsed(), out)
        },
        async {
            let start = Instant::now();
            let out = request_node_cancellation(&client, &origin, "node-1", "tok-upd", "op-1").await;
            (start.elapsed(), out)
        },
        async {
            let deadline = Instant::now() + POLLER_INITIAL_INTERVAL + Duration::from_secs(10) + Duration::from_secs(12);
            while Instant::now() < deadline {
                if build_updater_snapshot(&host.state).phase == "ready_to_switch" {
                    return Some(poller_start.elapsed());
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            None
        },
    );

    assert_eq!(me.1, None);
    assert_bounded("IM_ME", me.0, Duration::from_secs(8));
    assert!(begin.1.is_err());
    assert_bounded("NODE_UPDATE", begin.0, Duration::from_secs(15));
    assert!(cancel.1.is_err());
    assert_bounded("CANCEL_NODE_UPDATE", cancel.0, Duration::from_secs(15));
    let poller_elapsed = recovered.expect("poller must time out on hung NODES and recover on next poll");
    assert!(
        poller_elapsed >= POLLER_INITIAL_INTERVAL + Duration::from_secs(10) - Duration::from_millis(250),
        "poller finished too early: {poller_elapsed:?}"
    );
    assert!(
        poller_elapsed < POLLER_INITIAL_INTERVAL + Duration::from_secs(10) + Duration::from_secs(12),
        "poller took too long: {poller_elapsed:?}"
    );

    assert_eq!(me_hits.load(Ordering::SeqCst), 1);
    assert_eq!(begin_hits.load(Ordering::SeqCst), 1);
    assert_eq!(cancel_hits.load(Ordering::SeqCst), 1);
    assert_eq!(nodes_hits.load(Ordering::SeqCst), 2);

    srv.abort();
}
