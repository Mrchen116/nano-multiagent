use super::*;

#[tokio::test]
async fn late_attachment_authorization_cannot_cross_a_connection_change() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let started = Arc::new(tokio::sync::Notify::new());
    let release = Arc::new(tokio::sync::Notify::new());
    let responder = {
        let started = started.clone();
        let release = release.clone();
        move || async move {
            started.notify_one();
            release.notified().await;
            Json(json!({"allowed":true}))
        }
    };
    let server = Router::new().route("/im/v1/agents/:id/trajectory/authorize-attachment", post(responder));
    let task = tokio::spawn(async move { axum::serve(listener, server).await.unwrap() });
    let tmp = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root:Some(tmp.path().to_owned()), ..Default::default()
    }).unwrap();
    let host = start_host_server(paths,Some(&origin),None,Arc::new(NoopUiBridge::default())).await.unwrap();
    let ticket = LocalTrajectoryTicket {
        storage_key:origin.clone(), im_origin:origin,
        epoch:host.state.host_config.read().unwrap().context_epoch,
        agent_id:"agent".into(), session_id:"test".into(), owner_id:"owner".into(),
        node_epoch:1, access_token:"fixture".into(), bridge_endpoint:String::new(),
        expires_at:Instant::now()+Duration::from_secs(10),
    };
    let sources=json!([]);
    let (allowed,_) = tokio::join!(authorize_chat_attachment(&host.state,&ticket,&sources),async {
        tokio::time::timeout(Duration::from_secs(4),started.notified()).await.unwrap();
        apply_server_switch(&host.state,"http://127.0.0.1:1").unwrap();
        release.notify_one();
    });
    assert!(!allowed);
    task.abort();
}

#[tokio::test]
async fn concurrent_desktop_readers_share_a_refresh_but_later_reads_revalidate() {
    let port = spawn_fake_im(Arc::new(Mutex::new(false)), Arc::new(Mutex::new(false))).await;
    let origin = format!("http://127.0.0.1:{port}");
    let tmp = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_owned()), ..Default::default()
    }).unwrap();
    let host = start_host_server(paths, Some(&origin), None, Arc::new(NoopUiBridge::default())).await.unwrap();
    host.state.sessions.write().unwrap().by_origin.insert(origin.clone(), StoredSessionEntry {
        user_id:"u-1".into(), owner_id:"u-1".into(), username:"xiaolin".into(),
        refresh_token:"ref-1".into(), updated_at:0, cached_user:None,
    });
    let (notification, window) = tokio::join!(
        refresh_stored_session_serialized(&host.state, &origin),
        refresh_stored_session_serialized(&host.state, &origin)
    );
    assert_eq!(notification.unwrap(), window.unwrap());
    assert_eq!(host.state.sessions.read().unwrap().by_origin[&origin].refresh_token, "ref-2");
    refresh_stored_session_serialized(&host.state, &origin).await.unwrap();
    assert_eq!(host.state.sessions.read().unwrap().by_origin[&origin].refresh_token, "ref-3");
}

#[tokio::test]
async fn previous_service_revocation_does_not_cancel_the_new_windows_refresh() {
    let started = Arc::new(tokio::sync::Notify::new());
    let release = Arc::new(tokio::sync::Notify::new());
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let origin_a = format!("http://{}", listener.local_addr().unwrap());
    let endpoint = Router::new().route("/im/v1/auth/refresh", post({
        let started = started.clone();
        let release = release.clone();
        move || async move {
            started.notify_one();
            release.notified().await;
            StatusCode::UNAUTHORIZED
        }
    }));
    tokio::spawn(async move { axum::serve(listener, endpoint).await.unwrap(); });
    let port = spawn_fake_im(Arc::new(Mutex::new(false)), Arc::new(Mutex::new(false))).await;
    let origin_b = format!("http://127.0.0.1:{port}");
    let tmp = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root:Some(tmp.path().to_owned()), ..Default::default()
    }).unwrap();
    let host = start_host_server(paths, Some(&origin_a), None, Arc::new(NoopUiBridge::default())).await.unwrap();
    for origin in [&origin_a, &origin_b] {
        host.state.sessions.write().unwrap().by_origin.insert(origin.clone(), StoredSessionEntry {
            user_id:"u-1".into(), owner_id:"u-1".into(), username:"xiaolin".into(),
            refresh_token:"ref-1".into(), updated_at:0, cached_user:None,
        });
    }
    let old_caller = tokio::spawn({
        let state = host.state.clone();
        let origin = origin_a.clone();
        async move { refresh_stored_session_serialized(&state, &origin).await }
    });
    started.notified().await;
    // Switching windows can drop the caller while IM is still processing its request.
    old_caller.abort();
    {
        let mut config = host.state.host_config.write().unwrap();
        config.im_origin = origin_b.clone();
        config.context_epoch += 1;
    }
    let active = refresh_stored_session_serialized(&host.state, &origin_b);
    tokio::pin!(active);
    assert!(futures_util::poll!(&mut active).is_pending());
    release.notify_one();
    assert!(active.await.is_ok());
    let sessions = host.state.sessions.read().unwrap();
    assert!(!sessions.by_origin.contains_key(&origin_a));
    assert_eq!(sessions.by_origin[&origin_b].refresh_token, "ref-2");
}
