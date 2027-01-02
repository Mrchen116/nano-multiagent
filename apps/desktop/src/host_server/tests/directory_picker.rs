use super::*;
use std::fs;
use std::sync::Mutex as StdMutex;
use tokio::sync::{oneshot, Notify};

async fn setup_picker_host() -> (tempfile::TempDir, RunningHostServer, Arc<NoopUiBridge>, String, String, u64) {
    let tmp = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_path_buf()),
        ..Default::default()
    })
    .unwrap();
    let ui = Arc::new(NoopUiBridge::default());
    let host = start_host_server_full(
        paths,
        Some("https://im.example.test"),
        None,
        None,
        None,
        ui.clone(),
    )
    .await
    .unwrap();
    let host_origin = format!("http://127.0.0.1:{}", host.port);
    let cap_cookie = format!("{CAP_COOKIE_NAME}={}", host.state.cap_token);
    let epoch = {
        let cfg = host.state.host_config.read().unwrap();
        let sk = cfg.storage_key();
        let epoch = cfg.context_epoch;
        let mut sess = host.state.sessions.write().unwrap();
        sess.by_origin.insert(
            sk,
            crate::config::StoredSessionEntry {
                user_id: "user-1".into(),
                owner_id: "owner-1".into(),
                username: "alice".into(),
                refresh_token: "rt-1".into(),
                updated_at: now_secs(),
                cached_user: None,
            },
        );
        epoch
    };
    (tmp, host, ui, host_origin, cap_cookie, epoch)
}

#[tokio::test]
async fn directory_picker_enforces_auth_epoch_and_returns_selected_or_cancelled() {
    let (tmp, host, ui, host_origin, cap_cookie, epoch) = setup_picker_host().await;
    let client = reqwest::Client::new();
    let project_dir = tmp.path().join("workspace-root");
    fs::create_dir_all(&project_dir).unwrap();
    let observed_initial: Arc<StdMutex<Option<PathBuf>>> = Arc::new(StdMutex::new(None));
    let observed_clone = Arc::clone(&observed_initial);
    let selected_path = project_dir.clone();

    // 1. Missing capability cookie is rejected with 403.
    let no_cookie = desktop_http::WORKSPACE_PICK_DIRECTORY
        .request(&client, &host_origin, &json!({ "context_epoch": epoch }))
        .send()
        .await
        .unwrap();
    assert_eq!(no_cookie.status(), StatusCode::FORBIDDEN);

    // 2. Stale context_epoch is rejected with 409 desktop_session_changed + detail.
    let stale_res = desktop_http::WORKSPACE_PICK_DIRECTORY
        .request(&client, &host_origin, &json!({ "context_epoch": epoch + 99 }))
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(stale_res.status(), StatusCode::CONFLICT);
    let stale_body: Value = stale_res.json().await.unwrap();
    assert_eq!(stale_body["code"], json!("desktop_session_changed"));
    assert!(stale_body["detail"].as_str().is_some_and(|s| !s.is_empty()));

    // 3. Successful selection resolves initial_path to nearest existing ancestor and returns path.
    let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let calls_clone = Arc::clone(&calls);
    *ui.directory_picker_hook.lock().unwrap() = Some(Box::new(move |initial_dir, _title, guard| {
        let n = calls_clone.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        *observed_clone.lock().unwrap() = initial_dir;
        let (tx, rx) = oneshot::channel();
        let chosen = selected_path.clone();
        tokio::spawn(async move {
            let _guard = guard;
            if n == 0 {
                let _ = tx.send(Ok(Some(chosen)));
            } else {
                let _ = tx.send(Ok(None));
            }
        });
        rx
    }));

    let nonexistent_child = project_dir.join("new-agent-subdir");
    let ok_res = desktop_http::WORKSPACE_PICK_DIRECTORY
        .request(
            &client,
            &host_origin,
            &json!({
                "context_epoch": epoch,
                "initial_path": nonexistent_child.to_string_lossy(),
                "title": "选择工作区目录"
            }),
        )
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(ok_res.status(), StatusCode::OK);
    let ok_body: Value = ok_res.json().await.unwrap();
    assert_eq!(ok_body["ok"], json!(true));
    assert_eq!(ok_body["cancelled"], json!(false));
    assert_eq!(ok_body["path"], json!(project_dir.to_string_lossy()));
    assert_eq!(*observed_initial.lock().unwrap(), Some(project_dir.clone()));
    assert!(!nonexistent_child.exists());

    // 4. Cancelled selection returns 200 { ok: true, cancelled: true, path: null }.
    let cancel_res = desktop_http::WORKSPACE_PICK_DIRECTORY
        .request(&client, &host_origin, &json!({ "context_epoch": epoch }))
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(cancel_res.status(), StatusCode::OK);
    let cancel_body: Value = cancel_res.json().await.unwrap();
    assert_eq!(
        cancel_body,
        json!({ "ok": true, "cancelled": true, "path": Value::Null })
    );

    // 5. Missing local session without Bearer returns 401.
    host.state.sessions.write().unwrap().by_origin.clear();
    let unauthed = desktop_http::WORKSPACE_PICK_DIRECTORY
        .request(&client, &host_origin, &json!({ "context_epoch": epoch }))
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(unauthed.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn directory_picker_enforces_dialog_scoped_single_flight_and_post_dialog_epoch_check() {
    let (tmp, host, ui, host_origin, cap_cookie, epoch) = setup_picker_host().await;
    let client = reqwest::Client::new();
    let picked = tmp.path().to_path_buf();

    let opened = Arc::new(Notify::new());
    let release = Arc::new(Notify::new());
    let opened_cb = Arc::clone(&opened);
    let release_cb = Arc::clone(&release);
    let picked_cb = picked.clone();

    *ui.directory_picker_hook.lock().unwrap() = Some(Box::new(move |_initial_dir, _title, guard| {
        let (tx, rx) = oneshot::channel();
        let opened_inner = Arc::clone(&opened_cb);
        let release_inner = Arc::clone(&release_cb);
        let chosen = picked_cb.clone();
        tokio::spawn(async move {
            let _guard = guard;
            opened_inner.notify_one();
            release_inner.notified().await;
            let _ = tx.send(Ok(Some(chosen)));
        });
        rx
    }));

    // Start first request and abort its HTTP client future while the native dialog is still open.
    let first_task = {
        let c = client.clone();
        let origin = host_origin.clone();
        let cookie = cap_cookie.clone();
        tokio::spawn(async move {
            let _ = desktop_http::WORKSPACE_PICK_DIRECTORY
                .request(&c, &origin, &json!({ "context_epoch": epoch }))
                .header("Cookie", &cookie)
                .send()
                .await;
        })
    };
    opened.notified().await;
    first_task.abort();
    let _ = first_task.await;
    tokio::time::sleep(Duration::from_millis(50)).await;

    // Even after the HTTP request was aborted, the OS dialog guard must remain locked -> 409 busy.
    let busy_res = desktop_http::WORKSPACE_PICK_DIRECTORY
        .request(&client, &host_origin, &json!({ "context_epoch": epoch }))
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(busy_res.status(), StatusCode::CONFLICT);
    let busy_body: Value = busy_res.json().await.unwrap();
    assert_eq!(busy_body["code"], json!("directory_picker_busy"));
    assert!(busy_body["detail"].as_str().is_some_and(|s| !s.is_empty()));

    // Release the OS dialog so the guard drops cleanly.
    release.notify_one();
    tokio::time::sleep(Duration::from_millis(50)).await;

    // Next request: bump context_epoch while dialog is open -> 409 desktop_session_changed.
    let opened2 = Arc::new(Notify::new());
    let release2 = Arc::new(Notify::new());
    let opened2_cb = Arc::clone(&opened2);
    let release2_cb = Arc::clone(&release2);
    *ui.directory_picker_hook.lock().unwrap() = Some(Box::new(move |_initial_dir, _title, guard| {
        let (tx, rx) = oneshot::channel();
        let o = Arc::clone(&opened2_cb);
        let r = Arc::clone(&release2_cb);
        let chosen = picked.clone();
        tokio::spawn(async move {
            let _guard = guard;
            o.notify_one();
            r.notified().await;
            let _ = tx.send(Ok(Some(chosen)));
        });
        rx
    }));

    let req2 = {
        let c = client.clone();
        let origin = host_origin.clone();
        let cookie = cap_cookie.clone();
        tokio::spawn(async move {
            desktop_http::WORKSPACE_PICK_DIRECTORY
                .request(&c, &origin, &json!({ "context_epoch": epoch }))
                .header("Cookie", &cookie)
                .send()
                .await
                .unwrap()
        })
    };
    opened2.notified().await;
    host.state.host_config.write().unwrap().context_epoch = epoch + 1;
    release2.notify_one();

    let res2 = req2.await.unwrap();
    assert_eq!(res2.status(), StatusCode::CONFLICT);
    let body2: Value = res2.json().await.unwrap();
    assert_eq!(body2["code"], json!("desktop_session_changed"));
    assert!(body2["detail"].as_str().is_some_and(|s| !s.is_empty()));

    // Unavailable UI bridge returns 503 with valid { code, detail } envelope (never rewritten to 500).
    *ui.directory_picker_hook.lock().unwrap() = None;
    let unavail = desktop_http::WORKSPACE_PICK_DIRECTORY
        .request(&client, &host_origin, &json!({ "context_epoch": epoch + 1 }))
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(unavail.status(), StatusCode::SERVICE_UNAVAILABLE);
    let unavail_body: Value = unavail.json().await.unwrap();
    assert_eq!(unavail_body["code"], json!("directory_picker_unavailable"));
    assert!(unavail_body["detail"].as_str().is_some_and(|s| !s.is_empty()));
}
