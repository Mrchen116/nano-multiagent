use super::*;
use crate::config::DesktopCliOptions;
use crate::notifications::NoopUiBridge;
use std::process::Stdio;
use tokio::process::Command;

fn fixture(mode: &str) -> Command {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut cmd = Command::new("node");
    cmd.current_dir(manifest.join("../.."))
        .args(["--import", "tsx"])
        .arg(manifest.join("tests/local-wire-fixture.mjs"))
        .arg(mode)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true);
    cmd
}

#[tokio::test]
#[ignore = "CI runs this against the Node and Web packages built from the same tree"]
async fn desktop_node_cli_pipe_and_web_boot_roundtrip() {
    let root = tempfile::tempdir().unwrap();
    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(root.path().join("desktop")),
        ..Default::default()
    })
    .unwrap();
    let origin = "http://127.0.0.1:1";
    let bundle = resolve_active_bundle(&paths, origin, Some(&repo)).unwrap();
    let inspect = run_local_admin_sync(
        &paths,
        &bundle,
        origin,
        LocalAdminCommand::Supervise,
        Some("owner"),
        None,
        None,
        None,
    )
    .unwrap();
    assert!(inspect.ok);
    assert_eq!(inspect.body["ownership"], "unbound");
    let denied = run_local_admin_sync(
        &paths,
        &bundle,
        origin,
        LocalAdminCommand::ResolveWorkspace,
        Some("owner"),
        None,
        Some(&json!({"agent_id":"a","target_path":".","mode":"reveal"})),
        None,
    )
    .unwrap();
    assert!(!denied.ok);
    assert_eq!(denied.status, 404);
    assert_eq!(denied.body["code"], "not_bound");

    let mut child = fixture("bridge").arg(root.path()).spawn().unwrap();
    let mut output = BufReader::new(child.stdout.take().unwrap()).lines();
    let address = tokio::time::timeout(Duration::from_secs(20), output.next_line())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let ping = ping_local_bridge(&address).await.unwrap();
    assert_eq!(ping["node_id"], "fixture-node");
    assert_eq!(ping["active_tasks"], 3);
    let (reader, mut writer) = connect_local_bridge_ipc(&address).await.unwrap();
    let mut frames = BufReader::new(reader).lines();
    async fn frame(lines: &mut tokio::io::Lines<BufReader<BoxedIpcRead>>) -> Value {
        let line = tokio::time::timeout(Duration::from_secs(3), lines.next_line())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        serde_json::from_str(&line).unwrap()
    }
    write_local_bridge(&mut writer, LocalBridgeMethod::Prepare,
        json!({"id":"prep","observerId":"observer","agentId":"a","sessionId":"root","ownerId":"fixture-owner","nodeEpoch":7})).await.unwrap();
    let ready = frame(&mut frames).await;
    assert!(LocalBridgeReply::Ready.valid(&ready));
    assert_eq!(ready["version"], "fixture-version");
    write_local_bridge(
        &mut writer,
        LocalBridgeMethod::AttachmentSources,
        json!({"id":"sources","observerId":"observer","params":{}}),
    )
    .await
    .unwrap();
    let sources = frame(&mut frames).await;
    assert!(LocalBridgeReply::Sources.valid(&sources));
    assert_eq!(sources["sources"][0]["path"], "result.png");
    write_local_bridge(&mut writer, LocalBridgeMethod::Request,
        json!({"observerId":"observer","request":{"type":"call","requestId":"r","method":"session/page"}})).await.unwrap();
    let result = frame(&mut frames).await;
    assert!(LocalBridgeReply::Result.valid(&result));
    assert_eq!(result["requestId"], "r");

    writer.write_all(b"{\"method\":\"local.trajectory.request\",\"id\":\"bad\",\"observerId\":\"observer\",\"request\":{\"type\":\"call\"}}\n").await.unwrap();
    let invalid = frame(&mut frames).await;
    assert!(LocalBridgeReply::Failure.valid(&invalid));
    assert_eq!(invalid["code"], "invalid_params");
    writer
        .write_all(b"{\"method\":\"local.unregistered\",\"id\":\"unknown\"}\n")
        .await
        .unwrap();
    assert_eq!(frame(&mut frames).await["code"], "unknown_method");
    write_local_bridge(
        &mut writer,
        LocalBridgeMethod::Close,
        json!({"id":"close","observerId":"observer"}),
    )
    .await
    .unwrap();
    assert!(LocalBridgeReply::Closed.valid(&frame(&mut frames).await));
    drop(writer);
    drop(child.stdin.take());
    assert!(tokio::time::timeout(Duration::from_secs(10), child.wait())
        .await
        .unwrap()
        .unwrap()
        .success());

    let web_repo = root.path().join("ui");
    let dist = web_repo.join("src/IM/frontend/dist");
    fs::create_dir_all(&dist).unwrap();
    fs::write(
        dist.join("index.html"),
        "<html><head></head><body>fixture</body></html>",
    )
    .unwrap();
    let host = start_host_server(
        paths,
        Some(origin),
        Some(web_repo),
        Arc::new(NoopUiBridge::default()),
    )
    .await
    .unwrap();
    let html = reqwest::Client::new()
        .get(format!("http://127.0.0.1:{}/chat", host.port))
        .header(
            "cookie",
            format!("__crewden_desktop_cap={}", host.state.cap_token),
        )
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    let mut child = fixture("read-boot").spawn().unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(html.as_bytes())
        .await
        .unwrap();
    let out = tokio::time::timeout(Duration::from_secs(20), child.wait_with_output())
        .await
        .unwrap()
        .unwrap();
    assert!(out.status.success());
    let boot: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(boot["imOrigin"], origin);
    assert_eq!(boot["platform"], current_desktop_platform_id());
    assert!(boot["contextEpoch"].as_u64().unwrap() >= 1);

    // Exercise the production Web API, with the same origin and TTL checks as ordinary user requests.
    let im = axum::Router::new()
        .route(desktop_http::IM_ME.path, get(|| async { Json(json!({"id":"owner"})) }))
        .fallback(|| async { StatusCode::BAD_GATEWAY });
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let im_origin = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, im).await.unwrap(); });
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(root.path().join("http")),
        ..Default::default()
    }).unwrap();
    let host = start_host_server(paths, Some(&im_origin), Some(repo), Arc::new(NoopUiBridge::default())).await.unwrap();
    let mut child = fixture("host-http").spawn().unwrap();
    let input = json!({
        "url": format!("http://127.0.0.1:{}/", host.port),
        "cookie": format!("__crewden_desktop_cap={}", host.state.cap_token),
        "configPath": host.state.paths.connection_config_path(&im_origin).unwrap(),
    }).to_string();
    child.stdin.take().unwrap().write_all(input.as_bytes()).await.unwrap();
    let status = tokio::time::timeout(Duration::from_secs(60), child.wait()).await.unwrap().unwrap();
    assert!(status.success());

    let invalid = Json(json!({"phase":"idle"})).into_response();
    let response = checked_json_response(invalid, desktop_http::valid_updater_reply).await;
    assert_eq!(response.status(), StatusCode::INTERNAL_SERVER_ERROR);
}

#[tokio::test]
async fn desktop_error_envelope_is_checked_before_delivery() {
    for (body, expected) in [
        (json!({"detail": "busy"}), StatusCode::CONFLICT),
        (json!({"renamed_error_key": "busy"}), StatusCode::INTERNAL_SERVER_ERROR),
    ] {
        let response = (StatusCode::CONFLICT, Json(body)).into_response();
        let checked = checked_json_response(response, desktop_http::valid_updater_reply).await;
        assert_eq!(checked.status(), expected);
    }
}
