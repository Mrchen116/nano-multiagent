mod activation;
mod cancel_reload_reconcile;
mod gc_locks;
mod operation_reconcile;
mod polling;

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
    // Keep an unfinished connection open through teardown. The fixture must
    // release it itself, even if the peer never completes its HTTP headers.
    let mut pending = tokio::net::TcpStream::connect(origin.strip_prefix("http://").unwrap()).await.unwrap();
    tokio::io::AsyncWriteExt::write_all(&mut pending, b"GET / HTTP/1.1\r\nHost: localhost\r\n").await.unwrap();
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
        if cfg!(target_os = "windows") { 17 } else { 16 }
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

#[test]
fn migrates_same_origin_private_release_bases_in_chains_and_separates_untrusted_vs_invalid_manifests() {
    use super::release::{
        load_trusted_release_config, migrate_same_origin_trusted_release_base,
        parse_desktop_release_manifest_detailed, ManifestVerifyError,
    };

    let tmp = tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_path_buf()),
        ..Default::default()
    })
    .unwrap();

    let make_manifest = |base_url: Option<&str>, download_override: Option<&str>| {
        let base = base_url.unwrap_or("https://github.com/Mrchen116/nano-multiagent/releases/download/v1.6.0/");
        json!({
            "version": "1.6.0",
            "source_commit": "a".repeat(40),
            "sha256": "b".repeat(64),
            "node_major": 24,
            "pnpm_version": "11.7.0",
            "updater_protocol": CURRENT_UPDATER_PROTOCOL,
            "data_epoch": CURRENT_DATA_EPOCH,
            "shell_protocol": CURRENT_DESKTOP_SHELL_PROTOCOL,
            "size": 1024,
            "package": "desktop-darwin-arm64.json",
            "platform": "desktop-darwin-arm64",
            "release_base_url": base_url,
            "download_url": download_override.unwrap_or(&format!("{base}desktop-darwin-arm64.json")),
            "installer": {
                "download_url": format!("{base}Crewden-Desktop-arm64.dmg"),
                "sha256": "c".repeat(64),
                "size": 2048
            }
        })
    };

    // 1. Official install (no private defaults): never migrates, and valid private manifest -> UntrustedReleaseSource.
    assert!(!migrate_same_origin_trusted_release_base(
        &paths,
        None,
        "http://192.168.1.10:8000",
        "http://192.168.1.20:8000",
        "team-1",
    )
    .unwrap());
    let official_trust = load_trusted_release_config(&paths, None);
    assert_eq!(
        parse_desktop_release_manifest_detailed(
            &make_manifest(Some("http://192.168.1.20:8000/downloads/"), None),
            "desktop-darwin-arm64",
            &official_trust,
        )
        .unwrap_err(),
        ManifestVerifyError::UntrustedReleaseSource
    );
    // Corrupt manifest even from an untrusted source -> InvalidManifest (Step 2 precedes Step 3).
    assert_eq!(
        parse_desktop_release_manifest_detailed(
            &make_manifest(
                Some("http://192.168.1.20:8000/downloads/"),
                Some("http://192.168.1.20:8000/wrong.json"),
            ),
            "desktop-darwin-arm64",
            &official_trust,
        )
        .unwrap_err(),
        ManifestVerifyError::InvalidManifest
    );
    // Public plain HTTP release_base_url -> InvalidManifest (Step 1 rejects insecure public HTTP).
    assert_eq!(
        parse_desktop_release_manifest_detailed(
            &make_manifest(Some("http://example.com/downloads/"), None),
            "desktop-darwin-arm64",
            &official_trust,
        )
        .unwrap_err(),
        ManifestVerifyError::InvalidManifest
    );

    // 2. Private install with same-origin release base: IP1 -> IP2 -> IP3 chain works and preserves hops.
    fs::write(
        paths.desktop_defaults_path(),
        serde_json::to_vec(&json!({
            "default_im_origin": "http://192.168.1.10:8000",
            "trusted_release_base_url": "http://192.168.1.10:8000/downloads",
            "allow_private_http_release_base": true
        }))
        .unwrap(),
    )
    .unwrap();
    // Unrelated origin does NOT migrate independent release server.
    assert!(!migrate_same_origin_trusted_release_base(
        &paths,
        None,
        "http://192.168.1.99:8000",
        "http://192.168.1.88:8000",
        "team-other",
    )
    .unwrap());

    assert!(migrate_same_origin_trusted_release_base(
        &paths,
        None,
        "http://192.168.1.10:8000",
        "http://192.168.1.20:8000",
        "team-1",
    )
    .unwrap());
    assert!(migrate_same_origin_trusted_release_base(
        &paths,
        None,
        "http://192.168.1.20:8000",
        "http://192.168.1.30:8000",
        "team-1",
    )
    .unwrap());

    let migrated_trust = load_trusted_release_config(&paths, None);
    for expected_base in [
        "http://192.168.1.10:8000/downloads/",
        "http://192.168.1.20:8000/downloads/",
        "http://192.168.1.30:8000/downloads/",
    ] {
        assert!(
            parse_desktop_release_manifest_detailed(
                &make_manifest(Some(expected_base), None),
                "desktop-darwin-arm64",
                &migrated_trust,
            )
            .is_ok(),
            "expected {expected_base} to be trusted"
        );
    }
    // Unmigrated private IP still reports UntrustedReleaseSource.
    assert_eq!(
        parse_desktop_release_manifest_detailed(
            &make_manifest(Some("http://192.168.1.40:8000/downloads/"), None),
            "desktop-darwin-arm64",
            &migrated_trust,
        )
        .unwrap_err(),
        ManifestVerifyError::UntrustedReleaseSource
    );
}
