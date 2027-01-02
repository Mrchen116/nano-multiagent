use super::*;

#[tokio::test]
async fn serves_no_store_on_frontend_static_assets_and_differentiates_seed_error_guidance() {
    let tmp = tempfile::tempdir().unwrap();
    let fake_repo = tmp.path().join("repo");
    fs::create_dir_all(fake_repo.join("src/IM/frontend/dist/assets")).unwrap();
    fs::create_dir_all(fake_repo.join("packages/dsh-trajectory-viewer/dist")).unwrap();
    fs::create_dir_all(fake_repo.join("apps/node/lib")).unwrap();
    fs::write(
        fake_repo.join("src/IM/frontend/dist/index.html"),
        "<!doctype html><html><head></head><body>app-v1</body></html>",
    )
    .unwrap();
    fs::write(
        fake_repo.join("src/IM/frontend/dist/assets/account-entry.js"),
        "window.__ACCOUNT_ENTRY__ = 'v1';",
    )
    .unwrap();
    fs::write(
        fake_repo.join("packages/dsh-trajectory-viewer/dist/index.html"),
        "<!doctype html><html><body>traj</body></html>",
    )
    .unwrap();
    fs::write(fake_repo.join("apps/node/lib/cli.js"), "").unwrap();

    let cli = DesktopCliOptions {
        isolated_root: Some(tmp.path().join("iso")),
        dev_repo_root: Some(fake_repo.clone()),
        ..Default::default()
    };
    let paths = DesktopPaths::resolve(&cli).unwrap();

    // Populate simulated Windows EBWebView caches AND user state BEFORE first host startup (upgrade from pre-819).
    let eb_default = paths.webview_data_dir.join("EBWebView/Default");
    fs::create_dir_all(eb_default.join("Cache/Cache_Data")).unwrap();
    fs::create_dir_all(eb_default.join("Code Cache/js")).unwrap();
    fs::create_dir_all(eb_default.join("GPUCache")).unwrap();
    fs::create_dir_all(eb_default.join("Network")).unwrap();
    fs::create_dir_all(eb_default.join("Local Storage/leveldb")).unwrap();
    fs::create_dir_all(eb_default.join("IndexedDB/http_127.0.0.1.indexeddb.leveldb")).unwrap();
    fs::write(eb_default.join("Cache/Cache_Data/f_0001"), b"stale-chunk").unwrap();
    fs::write(eb_default.join("Code Cache/js/old_bytecode"), b"stale-v8").unwrap();
    fs::write(eb_default.join("GPUCache/data_0"), b"stale-gpu").unwrap();
    fs::write(eb_default.join("Cookies"), b"cookie-db").unwrap();
    fs::write(eb_default.join("Network/Cookies"), b"net-cookie-db").unwrap();
    fs::write(eb_default.join("Local Storage/leveldb/0001.ldb"), b"draft-state").unwrap();
    fs::write(
        eb_default.join("IndexedDB/http_127.0.0.1.indexeddb.leveldb/CURRENT"),
        b"idb-state",
    )
    .unwrap();

    let ui = Arc::new(NoopUiBridge::default());
    let host = start_host_server(paths.clone(), Some("https://im.crewden.work"), Some(fake_repo.clone()), ui)
        .await
        .unwrap();

    // Upgrade without marker purges Cache / Code Cache / GPUCache while keeping Cookies, Local Storage & IndexedDB!
    assert!(!eb_default.join("Cache").exists());
    assert!(!eb_default.join("Code Cache").exists());
    assert!(!eb_default.join("GPUCache").exists());
    assert_eq!(fs::read(eb_default.join("Cookies")).unwrap(), b"cookie-db");
    assert_eq!(
        fs::read(eb_default.join("Network/Cookies")).unwrap(),
        b"net-cookie-db"
    );
    assert_eq!(
        fs::read(eb_default.join("Local Storage/leveldb/0001.ldb")).unwrap(),
        b"draft-state"
    );
    assert_eq!(
        fs::read(eb_default.join("IndexedDB/http_127.0.0.1.indexeddb.leveldb/CURRENT"))
            .unwrap(),
        b"idb-state"
    );

    // Same UI bundle fingerprint does NOT redundantly wipe newly created cache directories;
    // modifying `ui/frontend/index.html` in-place DOES purge HTTP/code caches again while preserving user storage!
    fs::create_dir_all(eb_default.join("Cache")).unwrap();
    fs::write(eb_default.join("Cache/fresh"), b"v1").unwrap();
    assert!(!reconcile_webview_ui_cache(
        &paths,
        "https://im.crewden.work",
        Some(&fake_repo),
        None
    ));
    assert!(eb_default.join("Cache/fresh").is_file());

    fs::write(
        fake_repo.join("src/IM/frontend/dist/index.html"),
        "<!doctype html><html><head></head><body>app-v2-replaced</body></html>",
    )
    .unwrap();
    assert!(reconcile_webview_ui_cache(
        &paths,
        "https://im.crewden.work",
        Some(&fake_repo),
        None
    ));
    assert!(!eb_default.join("Cache").exists());
    assert_eq!(
        fs::read(eb_default.join("Local Storage/leveldb/0001.ldb")).unwrap(),
        b"draft-state"
    );

    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    let boot_res = client.get(&host.bootstrap_url).send().await.unwrap();
    let cap_pair = boot_res.headers()["set-cookie"]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string();

    let asset_res = client
        .get(format!("http://127.0.0.1:{}/assets/account-entry.js", host.port))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(asset_res.status(), reqwest::StatusCode::OK);
    assert_eq!(
        asset_res
            .headers()
            .get("cache-control")
            .and_then(|v| v.to_str().ok()),
        Some("no-store"),
        "Loopback frontend static assets must set Cache-Control: no-store to prevent WebView2 heuristic caching across port reuse"
    );

    // Disk-space error on seed preparation page must NOT mislead users toward antivirus checks.
    *host.state.seed_status.write().unwrap() = SeedPreparationState::Failed(
        "磁盘可用空间不足：初始化运行环境需要约 1.6 GB，当前仅剩 1.1 GB，请清理磁盘空间后重试。".to_string(),
    );
    let disk_html = client
        .get(format!("http://127.0.0.1:{}/chat", host.port))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(disk_html.contains(r#""officialImOrigin":"https://im.nanoim.win""#));
    assert!(!disk_html.contains("防病毒"), "Disk-full error page must not blame antivirus: {disk_html}");

    // Permission error (os error 5) must NOT blame disk space.
    *host.state.seed_status.write().unwrap() = SeedPreparationState::Failed(
        "Create runtime directory C:\\test: Access is denied. (os error 5)".to_string(),
    );
    let acl_html = client
        .get(format!("http://127.0.0.1:{}/chat", host.port))
        .header("Cookie", &cap_pair)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(!acl_html.contains("磁盘空间"), "Permission-denied error page must not blame disk space: {acl_html}");
}

#[tokio::test]
async fn boot_script_injects_cached_user_on_session_and_degrades_cleanly_on_corrupt_data() {
    let tmp = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_owned()),
        ..Default::default()
    })
    .unwrap();
    let ui = Arc::new(NoopUiBridge::default());
    // Hold background refresh unavailable so this test observes the /auth/me cache update.
    let im_port = spawn_fake_im(Arc::new(Mutex::new(true)), Arc::new(Mutex::new(false))).await;
    let origin_string = format!("http://127.0.0.1:{im_port}");
    let origin = origin_string.as_str();
    let host = start_host_server(paths.clone(), Some(origin), None, ui).await.unwrap();
    let cfg = host.state.host_config.read().unwrap().clone();

    let extract_boot = |html: &str| -> Value {
        let prefix = format!("window.{}=", generated_desktop_local::DESKTOP_BOOT_GLOBAL);
        let start = html.find(&prefix).expect("boot global missing") + prefix.len();
        let rest = &html[start..];
        let end = rest.find(";document.documentElement").expect("boot terminator missing");
        serde_json::from_str(&rest[..end]).expect("boot payload should be valid json")
    };

    // 1. No stored session -> hasStoredSession: false, cachedUser: null
    let empty_html = inject_desktop_boot_script("<html><head></head></html>", &host.state, &cfg, Some("archive-digest"), Some("1.2.3"));
    let empty_boot = extract_boot(&empty_html);
    assert_eq!(empty_boot["appVersion"], "1.2.3");
    assert_eq!(empty_boot["bundleSha"], "archive-digest");
    assert_eq!(empty_boot["hasStoredSession"], json!(false));
    assert_eq!(empty_boot["cachedUser"], Value::Null);

    // 2. Persisting a valid session stores cached_user without any token fields and injects it.
    let upstream = json!({
        "user": {
            "id": "u-1",
            "username": "alice",
            "owner_id": "owner-1",
            "display_name": "Alice",
            "locale": "zh",
            "default_entry_node_id": null,
            "owned_node_ids": [],
            "created_at": "2026-12-01T00:00:00Z",
            "membership_status": "active", "team_role": "member",
            "team": {"name":"Original Crew","active_member_count":1,"invite_enabled":false,
                "public_application_enabled":false,"pending_request_count":0},
            "is_company_admin": false,
            "access_token": "must-not-leak",
            "refresh_token": "must-not-leak-rt"
        },
        "access_token": "at-secret",
        "refresh_token": "rt-secret"
    });
    persist_auth_session_from_im(&host.state, origin, &upstream, None).unwrap();
    let stored_on_disk: StoredSessionsFile =
        serde_json::from_str(&fs::read_to_string(paths.sessions_path()).unwrap()).unwrap();
    let stored_entry = stored_on_disk.by_origin.get(origin).expect("session persisted");
    let persisted_user = stored_entry.cached_user.as_ref().expect("cached_user persisted");
    assert_eq!(persisted_user["id"], json!("u-1"));
    assert!(persisted_user.get("access_token").is_none());
    assert!(persisted_user.get("refresh_token").is_none());

    let authed_html = inject_desktop_boot_script("<html><head></head></html>", &host.state, &cfg, None, None);
    let authed_boot = extract_boot(&authed_html);
    assert_eq!(authed_boot["hasStoredSession"], json!(true));
    assert_eq!(authed_boot["cachedUser"]["id"], json!("u-1"));
    assert_eq!(authed_boot["cachedUser"]["display_name"], json!("Alice"));
    assert_eq!(
        authed_boot["shellProtocol"],
        json!(crate::updater::CURRENT_DESKTOP_SHELL_PROTOCOL)
    );
    assert_eq!(authed_boot["capabilities"]["imageViewer"], json!(true));
    assert_eq!(authed_boot["capabilities"]["directoryPicker"], json!(true));

    let snapshot = build_workspaces_snapshot(&host.state).await;
    assert_eq!(snapshot["items"].as_array().unwrap().iter().find(|w| w["storage_key"] == origin).unwrap()["team_name"], "Original Crew");
    let host_origin = format!("http://127.0.0.1:{}", host.port);
    let refreshed = reqwest::Client::new()
        .get(format!("{host_origin}/im/v1/auth/me"))
        .header("Origin", &host_origin)
        .header("Cookie", format!("{}={}", CAP_COOKIE_NAME, host.state.cap_token))
        .header("Authorization", "Bearer acc-1")
        .send().await.unwrap();
    assert!(refreshed.status().is_success());
    let returned: Value = refreshed.json().await.unwrap();
    assert_eq!(returned["team"]["name"], "Renamed Crew", "{returned}");
    let snapshot = build_workspaces_snapshot(&host.state).await;
    assert_eq!(snapshot["items"].as_array().unwrap().iter().find(|w| w["storage_key"] == origin).unwrap()["team_name"], "Renamed Crew");
    let saved: StoredSessionsFile = serde_json::from_str(&fs::read_to_string(paths.sessions_path()).unwrap()).unwrap();
    assert_eq!(saved.by_origin[origin].cached_user.as_ref().unwrap()["team"]["name"], "Renamed Crew");

    // 3. Legacy sessions.json without cached_user deserializes cleanly and injects cachedUser: null.
    let legacy_json = json!({
        "by_origin": {
            origin: {
                "user_id": "u-1",
                "owner_id": "owner-1",
                "username": "alice",
                "refresh_token": "rt-legacy",
                "updated_at": 100
            }
        }
    });
    let legacy_file: StoredSessionsFile = serde_json::from_value(legacy_json).unwrap();
    assert!(legacy_file.by_origin.get(origin).unwrap().cached_user.is_none());
    *host.state.sessions.write().unwrap() = legacy_file;
    let legacy_html = inject_desktop_boot_script("<html><head></head></html>", &host.state, &cfg, None, None);
    let legacy_boot = extract_boot(&legacy_html);
    assert_eq!(legacy_boot["hasStoredSession"], json!(true));
    assert_eq!(legacy_boot["cachedUser"], Value::Null);

    // 4. Corrupt cached_user on disk degrades cachedUser to null without panicking.
    host.state
        .sessions
        .write()
        .unwrap()
        .by_origin
        .get_mut(origin)
        .unwrap()
        .cached_user = Some(json!({ "id": 12345, "broken": true }));
    let corrupt_html = inject_desktop_boot_script("<html><head></head></html>", &host.state, &cfg, None, None);
    let corrupt_boot = extract_boot(&corrupt_html);
    assert_eq!(corrupt_boot["hasStoredSession"], json!(true));
    assert_eq!(corrupt_boot["cachedUser"], Value::Null);

    // 5. Clearing the session removes cached_user and injects hasStoredSession: false.
    clear_auth_session_for_origin(&host.state, origin, None);
    let cleared_html = inject_desktop_boot_script("<html><head></head></html>", &host.state, &cfg, None, None);
    let cleared_boot = extract_boot(&cleared_html);
    assert_eq!(cleared_boot["hasStoredSession"], json!(false));
    assert_eq!(cleared_boot["cachedUser"], Value::Null);
}
