use super::*;

#[tokio::test]
async fn read_history_proxy_preserves_explicit_author_opt_in() {
    let port = spawn_fake_im(Arc::new(Mutex::new(false)), Arc::new(Mutex::new(false))).await;
    let origin = format!("http://127.0.0.1:{port}");
    let tmp = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_owned()), ..Default::default()
    }).unwrap();
    let host = start_host_server(paths, Some(&origin), None, Arc::new(NoopUiBridge::default())).await.unwrap();
    let url = format!("http://127.0.0.1:{}/im/v1/conversations/room/read-history/reconcile", host.port);
    let client = reqwest::Client::new();
    let request = || client.post(&url)
        .header("cookie", format!("{CAP_COOKIE_NAME}={}", host.state.cap_token))
        .json(&json!({"message_ids":["1"]}));
    assert!(!request().send().await.unwrap().json::<bool>().await.unwrap());
    assert!(request().header("x-crewden-history-author", "1").send().await.unwrap().json::<bool>().await.unwrap());
}

#[tokio::test]
async fn read_history_loopback_fences_cleared_and_directly_replaced_principals() {
    let tmp = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_owned()), ..Default::default()
    }).unwrap();
    let origin = "http://127.0.0.1:1";
    let host = start_host_server(paths, Some(origin), None, Arc::new(NoopUiBridge::default())).await.unwrap();
    let base = format!("http://127.0.0.1:{}/desktop/v1/read-history", host.port);
    let cookie = format!("{CAP_COOKIE_NAME}={}", host.state.cap_token);
    let client = reqwest::Client::new();
    let post = |operation: &str, body: Value| {
        client.post(format!("{base}/{operation}")).header("cookie", &cookie).json(&body)
    };
    let state = || client.get(format!("{base}/state")).header("cookie", &cookie);
    let login = |user: &str| json!({
        "user":{"id":user,"username":user,"owner_id":user,"display_name":user,"locale":"en",
            "default_entry_node_id":null,"owned_node_ids":[],"created_at":"now","membership_status":"active","team_role":"member","is_company_admin":false},
        "access_token":"unused","refresh_token":user
    });
    let write = |generation: &Value| json!({"action":"read","generation":generation,"conversation_id":"room","title":"Room",
        "role":"member","revision":0,"messages":[{"id":"2","root_id":"1","text":"actual reply","author":"a","created_at":"now","position":2}]});
    persist_auth_session_from_im(&host.state,origin,&login("a"),None).unwrap();
    let a: Value = state().send().await.unwrap().json().await.unwrap();
    let saved = post("write",write(&a["generation"])).send().await.unwrap();
    assert_eq!(saved.status(),StatusCode::OK);
    assert!(saved.json::<Value>().await.unwrap()["bytes"].as_u64().unwrap() > 0);
    let old_read = json!({"generation":a["generation"],"conversation_id":"room","root_id":"1"});
    let reply = post("read",old_read.clone()).send().await.unwrap();
    assert_eq!(reply.headers()["cache-control"],"no-store");
    assert_eq!(reply.json::<Value>().await.unwrap()["messages"][0]["text"],"actual reply");
    assert_eq!(state().header("origin","https://foreign.example").send().await.unwrap().status(),StatusCode::FORBIDDEN);

    let socket_url = format!("ws://127.0.0.1:{}/desktop/ws/read-history",host.port);
    assert!(tokio_tungstenite::connect_async(&socket_url).await.is_err());
    let mut request = socket_url.into_client_request().unwrap();
    request.headers_mut().insert("cookie",cookie.parse().unwrap());
    let (mut reader,_) = tokio_tungstenite::connect_async(request).await.unwrap();
    reader.send(TungsteniteMsg::Text(json!({"action":"read","seq":1,"generation":a["generation"],
        "conversation_id":"room","root_id":"1"}).to_string().into())).await.unwrap();
    let first:Value=serde_json::from_str(reader.next().await.unwrap().unwrap().to_text().unwrap()).unwrap();
    assert_eq!(first["result"]["messages"][0]["text"],"actual reply");

    let cleared: Value = post("write",json!({"action":"clear","generation":a["generation"]})).send().await.unwrap().json().await.unwrap();
    assert_eq!(cleared["bytes"],0);
    assert_ne!(a["generation"],cleared["generation"]);
    assert_eq!(post("write",write(&a["generation"])).send().await.unwrap().status(),StatusCode::CONFLICT);
    assert_eq!(post("write",write(&cleared["generation"])).send().await.unwrap().status(),StatusCode::OK);

    // Losing access to history must not reject an otherwise successful online sign-in.
    let cache_dir = host.state.paths.desktop_home.join("read-history");
    let parked = tmp.path().join("unavailable-cache");
    fs::rename(&cache_dir, &parked).unwrap();
    fs::write(&cache_dir, b"not a directory").unwrap();
    persist_auth_session_from_im(&host.state,origin,&login("b"),None).unwrap();
    let quarantined:Value=state().send().await.unwrap().json().await.unwrap();
    assert_eq!(quarantined["conversations"],json!([]));
    assert_eq!(quarantined["usage_known"],true);
    assert!(quarantined["bytes"].as_u64().unwrap() > 0);
    fs::remove_file(&cache_dir).unwrap();
    fs::rename(&parked, &cache_dir).unwrap();
    let b:Value=state().send().await.unwrap().json().await.unwrap();
    assert_ne!(cleared["generation"],b["generation"]);
    assert_eq!(b["bytes"],0);
    assert_eq!(b["user_id"],"b");
    reader.send(TungsteniteMsg::Text(json!({"action":"state","seq":2}).to_string().into())).await.unwrap();
    let denied:Value=serde_json::from_str(reader.next().await.unwrap().unwrap().to_text().unwrap()).unwrap();
    assert_eq!(denied["status"],409);
    assert!(denied["result"].is_null());
    assert_eq!(post("write",write(&cleared["generation"])).send().await.unwrap().status(),StatusCode::CONFLICT);
    assert_eq!(post("read",old_read).send().await.unwrap().status(),StatusCode::CONFLICT);
    clear_auth_session_for_origin(&host.state, origin, None);
    assert_eq!(state().send().await.unwrap().status(),StatusCode::UNAUTHORIZED);
    persist_auth_session_from_im(&host.state,origin,&login("a"),None).unwrap();
    assert_eq!(state().send().await.unwrap().json::<Value>().await.unwrap()["conversations"],json!([]));
}

#[tokio::test]
async fn offline_read_history_requires_desktop_capability_and_identity() {
    let tmp = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_owned()), ..Default::default()
    }).unwrap();
    let host = start_host_server(paths, Some("http://127.0.0.1:1"), None, Arc::new(NoopUiBridge::default())).await.unwrap();
    let url = format!("http://127.0.0.1:{}/desktop/v1/read-history/state", host.port);
    let client = reqwest::Client::new();
    assert_eq!(client.get(&url).send().await.unwrap().status(), StatusCode::FORBIDDEN);
    let result = client.get(&url).header("cookie", format!("{CAP_COOKIE_NAME}={}", host.state.cap_token)).send().await.unwrap();
    assert_eq!(result.status(), StatusCode::UNAUTHORIZED);
}
