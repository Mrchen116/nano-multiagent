use super::*;

#[tokio::test]
async fn slow_personal_agent_creation_receives_its_response_while_polling_keeps_the_client_limit(
) {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let app = Router::new().route(
        "/im/v1/personal-agent",
        any(|| async {
            tokio::time::sleep(Duration::from_millis(100)).await;
            "ready"
        }),
    );
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(25))
        .build()
        .unwrap();
    let uri = "/im/v1/personal-agent".parse().unwrap();
    let poll = im_proxy_request(&client, &origin, &Method::GET, &uri)
        .send()
        .await
        .unwrap_err();
    assert!(poll.is_timeout());
    let created = im_proxy_request(&client, &origin, &Method::POST, &uri)
        .send()
        .await
        .unwrap();
    assert_eq!(created.text().await.unwrap(), "ready");
    server.abort();
}

#[test]
fn generated_requests_set_their_own_deadlines() {
    use desktop_http::*;
    let client = reqwest::Client::new();
    let origin = "http://127.0.0.1";
    let check = |request: reqwest::RequestBuilder, seconds| {
        let req = request.build().unwrap();
        assert_eq!(req.timeout().copied(), Some(Duration::from_secs(seconds)), "{}", req.url());
    };
    check(CREATE_NODE_AGENT.with_id(&client, origin, "pc", &json!({})), 410);
    check(CONFIGURE_AGENT.with_id(&client, origin, "agent", &json!({})), 15);
    check(AUTH_LOGIN.encoded(&client, origin, bytes::Bytes::new()), 15);
    check(AUTH_REFRESH.request(&client, origin, &json!({})), 8);
    check(AUTH_LOGOUT.request(&client, origin, &json!({})), 3);
    check(USAGE_INGEST.request(&client, origin, &json!({})), 4);
    check(HEALTH.request(&client, origin), 2);
    check(LAN_IDENTITY.request(&client, origin), 5);
    check(IM_ME.request(&client, origin), 8);
    check(NODES.request(&client, origin), 10);
    check(CANCEL_NODE_UPDATE.with_id(&client, origin, "pc", &CancelNodeUpdate {
        operation_id: "op".into(),
    }), 15);
}

#[test]
fn only_im_routes_that_wait_for_inspection_override_the_proxy_timeout() {
    let client = reqwest::Client::new();
    let timeout = |method: Method, path: &str| {
        let uri = path.parse::<Uri>().unwrap();
        let request = im_proxy_request(&client, "http://10.0.0.1:8011", &method, &uri)
            .build()
            .unwrap();
        request.timeout().copied()
    };
    let rpc = WINDOWS_INSPECTION_RPC_SECS;
    let ack = WINDOWS_CONFIG_ACK_SECS;
    for (method, path, upstream_secs) in [
        (Method::POST, "/im/v1/personal-agent", rpc + 3 * ack),
        (Method::POST, "/im/v1/nodes/pc/agents", rpc + 3 * ack),
        (Method::GET, "/im/v1/nodes/pc/capabilities", rpc),
        (Method::GET, "/im/v1/agents/bot/capabilities", rpc),
        (Method::GET, "/im/v1/agents/bot/settings?view=live", rpc),
        (Method::GET, "/im/v1/agents/bot/settings", rpc),
        (Method::POST, "/im/v1/agents/bot/prompt-preview", rpc),
        (Method::POST, "/im/v1/nodes/pc/prompt-preview", rpc),
        (Method::GET, "/im/v1/conversations/chat%20id/commands", rpc),
    ] {
        assert_eq!(
            timeout(method.clone(), path),
            Some(Duration::from_secs(upstream_secs + IM_RESPONSE_MARGIN_SECS)),
            "{method} {path}",
        );
    }
    for (method, path) in [
        (Method::GET, "/im/v1/personal-agent"),
        (Method::PATCH, "/im/v1/personal-agent"),
        (Method::POST, "/im/v1/personal-agent/policy"),
        (Method::POST, "/im/v1/personal-agent/"),
        (Method::GET, "/im/v1/agents/bot/settings?view=%73aved"),
        (Method::GET, "/im/v1/agents/bot/settings?section=models"),
        (Method::GET, "/im/v1/agents/bot/settings?view=saved&view=live"),
        (Method::GET, "/im/v1/agents/bot/settings/sections/skills"),
        (Method::GET, "/im/v1/nodes//capabilities"),
        (Method::POST, "/im/v1/nodes/pc/capabilities"),
        (Method::GET, "/im/v1/nodes/pc/capabilities-extra"),
        (Method::GET, "/im/v1/agents/bot/prompt-preview"),
        (Method::GET, "/im/v1/nodes/pc/setup"),
        (Method::POST, "/im/v1/conversations/chat/messages"),
        (Method::GET, "/im/v1/auth/me"),
    ] {
        assert_eq!(timeout(method.clone(), path), None, "{method} {path}");
    }
}

#[tokio::test]
async fn mounted_http_contract_dispatches_every_method_and_path() {
    use axum::extract::MatchedPath;
    use axum::middleware::{from_fn, Next};

    let tmp = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_owned()), ..Default::default()
    }).unwrap();
    let host = start_host_server(paths, Some("http://127.0.0.1:1"), None, Arc::new(NoopUiBridge::default())).await.unwrap();
    let app = build_router(host.state.clone()).layer(from_fn(|request: Request, next: Next| async move {
        let matched = request.extensions().get::<MatchedPath>()
            .map(|p| p.as_str().to_owned()).unwrap_or_else(|| "<fallback>".into());
        let mut response = next.run(request).await;
        response.headers_mut().insert("x-matched-route", HeaderValue::from_str(&matched).unwrap());
        response
    }));
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let client = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).build().unwrap();
    for &(method, path) in desktop_http::OPERATIONS {
        let methods: &[&str] = match method {
            "GET" if !path.contains("/ws/") => &["GET", "HEAD"],
            "ANY" => &["GET", "POST", "PATCH"],
            _ => &[method],
        };
        for m in methods {
            let target = if path == "<fallback>" { "/chat/contract-probe".into() } else { path.replace("*path", "contract-probe") };
            let res = client.request(Method::from_bytes(m.as_bytes()).unwrap(), format!("http://{address}{target}"))
                .send().await.unwrap();
            assert_eq!(res.headers()["x-matched-route"], path, "{m} {target}");
            assert_ne!(res.status(), StatusCode::METHOD_NOT_ALLOWED, "{m} {target}");
        }
    }
    for path in [
        "/desktop/bootstrap",
        "/desktop/bootstrap?nonc=x",
        "/desktop/bootstrap?nonce=x&nonce=y",
        "/desktop/v1/context?debug=1",
        "/desktop/v1/local-node/inspect?log_qurey=x",
    ] {
        let response = client.get(format!("http://{address}{path}")).send().await.unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST, "{path}");
    }
    server.abort();
}

#[test]
fn upstream_node_operation_encodes_one_id_and_its_json_body() {
    let request = desktop_http::NODE_UPDATE.with_id(
        &reqwest::Client::new(), "http://127.0.0.1", "node/a%2Fb", &desktop_http::BeginNodeUpdate {request_id:"test".into(),version:"1.0.0".into(),sha256:"a".repeat(64)}
    ).build().unwrap();
    assert_eq!(request.method(), Method::POST);
    assert_eq!(request.url().path(), "/im/v1/nodes/node%2Fa%252Fb/update");
    assert_eq!(request.headers()["content-type"], "application/json");
    let payload: Value = serde_json::from_slice(request.body().unwrap().as_bytes().unwrap()).unwrap();
    assert_eq!(payload, json!({"request_id":"test","version":"1.0.0","sha256":"a".repeat(64)}));
    for broken in [json!({"state":"waiting","cancel_requested":false}),json!({"id":"op","cancel_requested":false}),json!({"id":"op","state":"unknown","cancel_requested":false})] {
        assert!(serde_json::from_value::<desktop_http::UpdateProgress>(broken).is_err());
    }
    let reply:desktop_http::UpdateProgress = serde_json::from_value(json!({"id":"op","state":"waiting","cancel_requested":false})).unwrap();
    assert_eq!(reply.state.as_str(),"waiting");
}
