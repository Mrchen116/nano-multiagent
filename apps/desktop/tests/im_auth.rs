use crewden_desktop::config::{DesktopCliOptions, DesktopPaths};
use crewden_desktop::host_server::start_host_server;
use crewden_desktop::notifications::NoopUiBridge;
use serde_json::{json, Value};
use std::path::Path;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

#[tokio::test]
#[ignore = "CI runs this with the IM server built from the same checkout"]
async fn real_im_register_login_refresh_and_logout() {
    let tmp = tempfile::tempdir().unwrap();
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/identity-im-fixture.mjs");
    let mut im = Command::new("node")
        .arg(fixture)
        .arg(tmp.path())
        // Authentication and clean shutdown must not depend on GitHub release discovery.
        .env("IM_OFFICIAL_RELEASE_FALLBACK", "0")
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut output = BufReader::new(im.stdout.take().unwrap()).lines();
    let origin = tokio::time::timeout(Duration::from_secs(20), output.next_line())
        .await
        .expect("IM startup timed out")
        .unwrap()
        .expect("IM exited before listening");
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().join("desktop")),
        ..Default::default()
    })
    .unwrap();
    let host = start_host_server(
        paths,
        Some(&origin),
        None,
        Arc::new(NoopUiBridge::default()),
    )
    .await
    .unwrap();
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    let bootstrap = client.get(&host.bootstrap_url).send().await.unwrap();
    let cookie = bootstrap.headers()["set-cookie"]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap();
    let endpoint = |op: &str| format!("http://127.0.0.1:{}/im/v1/auth/{op}", host.port);
    let post = |op: &str, body: Value| {
        client
            .post(endpoint(op))
            .header("cookie", cookie)
            .json(&body)
    };
    let setup = client.post(format!("{origin}/im/v1/auth/setup"))
        .json(&json!({"username":"owner","password":"owner-pass-123","display_name":"Owner"}))
        .send().await.unwrap();
    assert_eq!(setup.status(), 201);
    let owner: Value = setup.json().await.unwrap();
    let invite = client.post(format!("{origin}/im/v1/company/invites"))
        .bearer_auth(owner["access_token"].as_str().unwrap()).json(&json!({}))
        .send().await.unwrap();
    assert!(invite.status().is_success());
    let invite: Value = invite.json().await.unwrap();
    let credentials = json!({"username":"desktop-contract","password":"contract-pass-123","display_name":"Desktop contract"});
    let mut registration = credentials.clone();
    registration["invite_code"] = invite["code"].clone();
    let registered = post("register", registration).send().await.unwrap();
    assert_eq!(registered.status(), 201);
    let registered: Value = registered.json().await.unwrap();
    assert!(registered["access_token"]
        .as_str()
        .is_some_and(|s| !s.is_empty()));
    assert!(registered.get("refresh_token").is_none());
    let login = post("login", credentials).send().await.unwrap();
    assert_eq!(login.status(), 200);
    let login: Value = login.json().await.unwrap();
    assert_eq!(registered["user"]["id"], login["user"]["id"]);
    assert!(login.get("refresh_token").is_none());
    let stored = || {
        host.state
            .sessions
            .read()
            .unwrap()
            .by_origin
            .get(&origin)
            .map(|s| s.refresh_token.clone())
    };
    let initial = stored().unwrap();
    let refreshed = post("refresh", json!({})).send().await.unwrap();
    assert_eq!(refreshed.status(), 200);
    let refreshed: Value = refreshed.json().await.unwrap();
    assert!(refreshed.get("refresh_token").is_none());
    assert_eq!(refreshed["user"]["id"], registered["user"]["id"]);
    let refreshed_stored = stored().unwrap();
    assert!(!refreshed_stored.is_empty());
    // Stable revocable device refresh credential remains idempotent if a response was dropped.
    let idempotent_replay = client
        .post(format!("{origin}/im/v1/auth/refresh"))
        .json(&json!({"refresh_token": initial}))
        .send()
        .await
        .unwrap();
    assert_eq!(idempotent_replay.status(), 200);
    assert_eq!(
        post("logout", json!({})).send().await.unwrap().status(),
        200
    );
    assert!(stored().is_none());
    for revoked in [&initial, &refreshed_stored] {
        let replay = client
            .post(format!("{origin}/im/v1/auth/refresh"))
            .json(&json!({"refresh_token": revoked}))
            .send()
            .await
            .unwrap();
        assert_eq!(replay.status(), 401);
    }
    drop(im.stdin.take());
    assert!(tokio::time::timeout(Duration::from_secs(10), im.wait())
        .await
        .unwrap()
        .unwrap()
        .success());
}
