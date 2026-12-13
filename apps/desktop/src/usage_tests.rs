use super::*;
use crate::config::DesktopCliOptions;
use crate::notifications::NoopUiBridge;

fn isolated(root: &Path, receiver: &str) -> DesktopPaths {
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(root.to_owned()),
        ..Default::default()
    })
    .unwrap();
    let defaults = json!({
        "usage_receiver_url":receiver, "usage_allow_private_http":true,
        "usage_write_token":"write-only", "usage_channel":"internal"
    });
    write_private_json(&paths.desktop_defaults_path(), &defaults).unwrap();
    paths
}

async fn body(req: reqwest::RequestBuilder) -> Value {
    req.send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap()
}

#[tokio::test]
async fn consent_and_authenticated_snapshot_over_loopback() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let receiver = format!("{origin}{}", desktop_http::USAGE_INGEST.path);
    let (tx, mut rx) = tokio::sync::mpsc::channel(2);
    let app = Router::new()
        .route(desktop_http::IM_ME.path, get(|headers: HeaderMap| async move {
        assert_eq!(headers["authorization"],"Bearer user-token");
        Json(json!({"id":"private-person","owner_id":"private-owner","membership_status":"active"}))
    }))
        .route(desktop_http::USAGE_INGEST.path, post(move |headers: HeaderMap, Json(report): Json<Value>| async move {
        assert_eq!(headers["authorization"],"Bearer write-only");
        assert!(!headers.contains_key("cookie"));
        tx.send(report).await.unwrap();
        tokio::time::sleep(Duration::from_secs(20)).await;
        StatusCode::SERVICE_UNAVAILABLE
    }));
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let tmp = tempfile::tempdir().unwrap();
    let paths = isolated(tmp.path(), &receiver);
    let host = start_host_server(
        paths.clone(),
        Some(&origin),
        None,
        Arc::new(NoopUiBridge::default()),
    )
    .await
    .unwrap();
    let state = &host.state;
    let base = format!("http://127.0.0.1:{}", host.port);
    let cookie = format!("{CAP_COOKIE_NAME}={}", state.cap_token);
    let client = reqwest::Client::new();
    let epoch = state.host_config.read().unwrap().context_epoch;
    let get = || desktop_http::USAGE_PREFERENCE.request(&client, &base);
    let choose = |enabled: bool, epoch: u64| {
        desktop_http::SET_USAGE_PREFERENCE
            .request(
                &client,
                &base,
                &json!({"enabled":enabled,"context_epoch":epoch,"receiver":receiver}),
            )
            .header("cookie", &cookie)
    };
    let activity = |kind: &str| {
        desktop_http::USAGE_EVENT
            .request(&client, &base, &json!({"kind":kind,"context_epoch":epoch}))
            .header("cookie", &cookie)
            .bearer_auth("user-token")
    };
    let reload = || {
        Usage::load(
            &paths,
            None,
            &state.host_config.read().unwrap(),
            &state.sessions.read().unwrap(),
            None,
        )
    };
    assert_eq!(get().send().await.unwrap().status(), StatusCode::FORBIDDEN);
    assert_eq!(
        body(get().header("cookie", &cookie)).await,
        json!({"available":true,"decision":"undecided","receiver":receiver,"suspended":false})
    );
    assert_eq!(
        choose(true, epoch + 1).send().await.unwrap().status(),
        StatusCode::CONFLICT
    );
    assert_eq!(body(activity("entered")).await["ok"], false);
    assert!(!state.usage.path.exists());
    assert_eq!(body(choose(false, epoch)).await["decision"], "declined");
    assert!(reload()
        .inner
        .lock()
        .unwrap()
        .decision
        .as_ref()
        .unwrap()
        .grant
        .is_none());
    assert_eq!(body(activity("active")).await["ok"], false);
    assert!(!fs::read_to_string(&state.usage.path)
        .unwrap()
        .contains("\"id\""));
    assert_eq!(body(choose(true, epoch)).await["decision"], "accepted");
    assert_eq!(body(activity("entered")).await["ok"], false);
    let login = json!({"user":{"id":"private-person","username":"private-name","owner_id":"private-owner","display_name":"private","locale":"en",
        "default_entry_node_id":null,"owned_node_ids":[],"created_at":"now","membership_status":"active","team_role":"member","is_company_admin":false},
        "access_token":"user-token","refresh_token":"private-refresh"});
    persist_auth_session_from_im(state, &origin, &login, None).unwrap();
    for kind in [
        "entered",
        "active",
        "model_ready",
        "assistant_ready",
        "feedback_problem",
        "feedback_helpful",
    ] {
        assert_eq!(body(activity(kind)).await["ok"], true);
    }
    let report = tokio::time::timeout(Duration::from_secs(4), rx.recv())
        .await
        .unwrap()
        .unwrap();
    println!("loopback report: {report}");
    assert_eq!(report["schema_version"], 2);
    let row = &report["records"][0];
    assert_eq!(row["current"], 1);
    assert_eq!(row["active_7d"], 1);
    assert_eq!(row["active_minutes"], 1);
    assert_eq!(row["feedback_problem"], 1);
    assert_eq!(row["feedback_helpful"], 1);
    assert_eq!(row["model_ready"], 1);
    assert_eq!(row["assistant_ready"], 1);
    for forbidden in [
        "private",
        "127.0.0.1",
        "user-token",
        "write-only",
        "teams",
        "minutes\":[",
    ] {
        assert!(!report.to_string().contains(forbidden));
    }
    let id = reload().inner.lock().unwrap().grant().unwrap().id;
    assert_eq!(row["id"], id.to_string());
    clear_auth_session_for_origin(state, &origin, None);
    {
        let mut inner = state.usage.inner.lock().unwrap();
        let day = inner.grant().unwrap().days.last_key_value().unwrap().1;
        assert_eq!((day.current, day.cumulative), (0, 1));
    }
    let epoch = state.host_config.read().unwrap().context_epoch;
    let start = Instant::now();
    assert_eq!(body(choose(false, epoch)).await["decision"], "declined");
    println!("withdraw during stalled ingest: {:?}", start.elapsed());
    assert!(start.elapsed() < Duration::from_secs(1));
    assert!(state.usage.inner.lock().unwrap().sender.is_none());
    assert_eq!(body(choose(true, epoch)).await["decision"], "accepted");
    assert_ne!(reload().inner.lock().unwrap().grant().unwrap().id, id);
    isolated(tmp.path(), "https://other.example.com/im/v1/usage/ingest");
    assert!(reload().inner.lock().unwrap().decision.is_none());
    assert!(!state.usage.path.exists());
}

#[test]
fn bounded_daily_snapshots_only_count_distinct_teams() {
    let mut grant = Grant {
        id: Uuid::new_v4(),
        teams: BTreeMap::new(),
        foreground: None,
        days: BTreeMap::new(),
    };
    let now = "2026-01-01T13:00:00Z"
        .parse::<chrono::DateTime<Utc>>()
        .unwrap();
    grant.record(SOLO_STORAGE_KEY, Kind::Entered, now);
    grant.record(SOLO_STORAGE_KEY, Kind::Active, now);
    grant.record("team", Kind::Active, now);
    grant.record("team", Kind::Active, now);
    let row = &grant.records("internal", "source")[0];
    assert_eq!(row["current"], 2);
    assert_eq!(row["cumulative"], 2);
    assert_eq!(row["active_7d"], 2);
    assert_eq!(row["uses_local"], true);
    assert_eq!(row["active_minutes"], 1);
    assert_eq!(row["switches"], 1);
    for day in 1..30 {
        grant.record("team", Kind::Entered, now + chrono::Duration::days(day));
    }
    assert_eq!(grant.days.len(), 14);
    let row = grant.records("internal", "source").pop().unwrap();
    assert_eq!(row["active_7d"], 1);
    assert_eq!(row["switches"], 0);
    assert_eq!(row["active_minutes"], 0);
}

// A real stdin pipe exercises keep-alive delivery while the foreground is remote.
#[cfg(unix)]
#[tokio::test]
async fn failed_withdrawal_suspends_running_and_restarted_children() {
    use std::{
        os::unix::fs::PermissionsExt,
        process::{Command, Stdio},
    };
    let tmp = tempfile::tempdir().unwrap();
    let receiver = "http://127.0.0.1:1/im/v1/usage/ingest";
    let paths = isolated(tmp.path(), receiver);
    let host = start_host_server(
        paths.clone(),
        Some("https://team.invalid"),
        None,
        Arc::new(NoopUiBridge::default()),
    )
    .await
    .unwrap();
    let state = &host.state;
    let base = format!("http://127.0.0.1:{}", host.port);
    let client = reqwest::Client::new();
    let choose = |enabled: bool| {
        let epoch = state.host_config.read().unwrap().context_epoch;
        let choice = json!({"enabled":enabled,"context_epoch":epoch,"receiver":receiver});
        desktop_http::SET_USAGE_PREFERENCE
            .request(&client, &base, &choice)
            .header("cookie", format!("{CAP_COOKIE_NAME}={}", state.cap_token))
    };
    let attach = || {
        let mut child = Command::new("cat")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        *state.solo_im.lock().unwrap() = Some(ManagedSoloImProcess {
            stdin_guard: child.stdin.take(),
            pid: child.id(),
            child,
            port: 1,
            lan_enabled: false,
            runtime_origin: String::new(),
            bootstrap_secret: String::new(),
            version_root: tmp.path().to_owned(),
        });
        state.usage.sync_solo(state);
    };
    let finish = || {
        let mut child = state.solo_im.lock().unwrap().take().unwrap();
        drop(child.stdin_guard.take());
        String::from_utf8(child.child.wait_with_output().unwrap().stdout).unwrap()
    };
    attach();
    assert_eq!(body(choose(true)).await["decision"], "accepted");
    let id = state.usage.inner.lock().unwrap().grant().unwrap().id;
    let previous = fs::read(&state.usage.path).unwrap();
    fs::set_permissions(&paths.desktop_home, fs::Permissions::from_mode(0o500)).unwrap();
    let view = body(choose(false)).await;
    fs::set_permissions(&paths.desktop_home, fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(view["suspended"], true);
    assert_eq!(view["decision"], "accepted");
    assert_eq!(fs::read(&state.usage.path).unwrap(), previous);
    let lines = finish();
    println!("stdin before and during failed withdrawal: {lines:?}");
    assert_eq!(lines, format!("usage:off\nusage:{id}\nusage:off\n"));
    attach();
    let lines = finish();
    println!("stdin after restarting child: {lines:?}");
    assert_eq!(lines, "usage:off\n");
    let view = body(choose(false)).await;
    assert_eq!(view["decision"], "declined");
    assert_eq!(view["suspended"], false);
    assert!(!fs::read_to_string(state.usage.path.clone())
        .unwrap()
        .contains(&id.to_string()));
}
