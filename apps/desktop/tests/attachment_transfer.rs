use crewden_desktop::config::{DesktopCliOptions, DesktopPaths};
use crewden_desktop::host_server::{start_host_server, RunningHostServer};
use crewden_desktop::notifications::NoopUiBridge;
use reqwest::{Method, RequestBuilder, StatusCode};
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};
use tempfile::TempDir;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::time::timeout;

const ATTACHMENT: &str = "/im/v1/conversations/c1/attachments/file1";
const LOGIN: &str = "/im/v1/auth/login";
const WAIT: Duration = Duration::from_secs(5);

struct Fixture {
    _root: TempDir,
    upstream: TcpListener,
    host: RunningHostServer,
}

impl Fixture {
    async fn start() -> Self {
        let upstream = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let root = tempfile::tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(root.path().to_owned()),
            ..Default::default()
        })
        .unwrap();
        let origin = format!("http://{}", upstream.local_addr().unwrap());
        let host = start_host_server(
            paths,
            Some(&origin),
            None,
            Arc::new(NoopUiBridge::default()),
        )
        .await
        .unwrap();
        Self {
            _root: root,
            upstream,
            host,
        }
    }

    fn request(&self, method: Method, path: &str) -> RequestBuilder {
        reqwest::Client::new()
            .request(method, format!("http://127.0.0.1:{}{path}", self.host.port))
            .header(
                "cookie",
                format!("__crewden_desktop_cap={}", self.host.state.cap_token),
            )
            .bearer_auth("test-member")
            .timeout(WAIT)
    }

    // A raw upstream socket lets the fixture stop after valid headers and part of a chunked body.
    async fn accept(&self, method: &str, path: &str) -> TcpStream {
        loop {
            let (mut socket, _) = timeout(WAIT, self.upstream.accept())
                .await
                .expect("proxy must contact IM")
                .unwrap();
            let mut reader = BufReader::new(&mut socket);
            let mut request_line = String::new();
            reader.read_line(&mut request_line).await.unwrap();
            let mut headers = String::new();
            let mut line = String::new();
            loop {
                line.clear();
                assert!(reader.read_line(&mut line).await.unwrap() > 0);
                if line == "\r\n" {
                    break;
                }
                headers.push_str(&line.to_ascii_lowercase());
            }
            // A signed-in host also refreshes in the background. Keep the session without syncing a badge.
            if request_line == "POST /im/v1/auth/refresh HTTP/1.1\r\n" {
                socket.write_all(b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await.unwrap();
                continue;
            }
            assert_eq!(request_line, format!("{method} {path} HTTP/1.1\r\n"));
            if path != LOGIN {
                assert!(headers.contains("authorization: bearer test-member\r\n"));
            }
            return socket;
        }
    }

    async fn login(&self) {
        let request = tokio::spawn(
            self.request(Method::POST, LOGIN)
                .json(&json!({ "username": "member", "password": "fixture" }))
                .send(),
        );
        let mut socket = self.accept("POST", LOGIN).await;
        let session = json!({
            "access_token": "test-member",
            "refresh_token": "test-refresh",
            "user": {
                "id": "member", "owner_id": "member", "username": "member",
                "display_name": "Member", "locale": "en", "default_entry_node_id": null,
                "owned_node_ids": [], "created_at": "2026-11-25T00:00:00Z",
                "membership_status": "active", "team_role": "member", "is_company_admin": false
            }
        })
        .to_string();
        let reply = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{session}",
            session.len()
        );
        socket.write_all(reply.as_bytes()).await.unwrap();
        let response = request.await.unwrap().unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.json::<Value>().await.unwrap()["access_token"],
            "test-member"
        );
    }
}

#[tokio::test]
async fn complete_download_preserves_file_and_metadata() {
    let fixture = Fixture::start().await;
    let download = tokio::spawn(fixture.request(Method::GET, ATTACHMENT).send());
    let mut socket = fixture.accept("GET", ATTACHMENT).await;
    socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename=test.bin\r\nContent-Length: 4\r\n\r\n\0\x01\x80\xff").await.unwrap();
    let response = download.await.unwrap().unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.headers()["content-type"],
        "application/octet-stream"
    );
    assert_eq!(
        response.headers()["content-disposition"],
        "attachment; filename=test.bin"
    );
    assert_eq!(response.content_length(), Some(4));
    assert_eq!(&response.bytes().await.unwrap()[..], b"\0\x01\x80\xff");
}

#[tokio::test]
async fn interrupted_chunked_download_fails() {
    let fixture = Fixture::start().await;
    let download = tokio::spawn(fixture.request(Method::GET, ATTACHMENT).send());
    let mut socket = fixture.accept("GET", ATTACHMENT).await;
    socket
        .write_all(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4\r\npart\r\n")
        .await
        .unwrap();
    let mut response = download.await.unwrap().unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(&response.chunk().await.unwrap().unwrap()[..], b"part");
    socket.shutdown().await.unwrap();
    assert!(
        response.bytes().await.is_err(),
        "incomplete attachment returned a complete body"
    );
}

#[tokio::test]
async fn slow_preview_can_cancel_before_upstream_finishes() {
    let fixture = Fixture::start().await;
    let download = tokio::spawn(fixture.request(Method::GET, ATTACHMENT).send());
    let mut socket = fixture.accept("GET", ATTACHMENT).await;
    const PREFIX: usize = 512 * 1024 + 1;
    socket
        .write_all(
            format!("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n{PREFIX:x}\r\n")
                .as_bytes(),
        )
        .await
        .unwrap();
    socket.write_all(&vec![b'a'; PREFIX]).await.unwrap();
    socket.write_all(b"\r\n").await.unwrap();

    let mut response = download
        .await
        .unwrap()
        .expect("preview must receive headers before EOF");
    let mut received = 0;
    while received < PREFIX {
        received += response.chunk().await.unwrap().unwrap().len();
    }
    drop(response);
    let mut byte = [0];
    let read = timeout(WAIT, socket.read(&mut byte))
        .await
        .expect("cancel must reach IM");
    match read {
        Ok(n) => assert_eq!(n, 0),
        Err(e) => assert_eq!(e.kind(), std::io::ErrorKind::ConnectionReset),
    }
}

#[tokio::test]
async fn conversation_write_updates_badge_only_after_complete_response() {
    let fixture = Fixture::start().await;
    fixture.login().await;
    let path = "/im/v1/conversations/c1";
    for (body, missing, expected) in [
        (r#"{"id":"c1","unread_count":3}"#, 0, StatusCode::OK),
        (
            r#"{"id":"c1","unread_count":9}"#,
            1,
            StatusCode::BAD_GATEWAY,
        ),
    ] {
        let request = tokio::spawn(fixture.request(Method::PATCH, path).send());
        let mut socket = fixture.accept("PATCH", path).await;
        let declared = body.len() + missing;
        socket
            .write_all(
                format!("HTTP/1.1 200 OK\r\nContent-Length: {declared}\r\n\r\n{body}").as_bytes(),
            )
            .await
            .unwrap();
        socket.shutdown().await.unwrap();
        let response = request.await.unwrap().unwrap();
        assert_eq!(response.status(), expected);
        if expected == StatusCode::OK {
            assert_eq!(response.text().await.unwrap(), body);
        }
        assert_eq!(fixture.host.state.notification_center.unread(), 3);
    }
}

const SAVE: &str = "/desktop/v1/attachment/save";
const CANCEL: &str = "/desktop/v1/attachment/cancel";
const ACTION: &str = "/desktop/v1/attachment/action";

impl Fixture {
    fn save(&self, id: &str) -> RequestBuilder {
        self.request(Method::POST, SAVE).json(&json!({
            "context_epoch": self.host.state.host_config.read().unwrap().context_epoch,
            "request_id": id, "path": ATTACHMENT, "file_name": "sample 你好.pdf"
        }))
    }
}

#[tokio::test]
async fn desktop_save_requires_a_session_and_current_epoch() {
    let fixture = Fixture::start().await;
    let response = fixture.save("before-login").send().await.unwrap();
    assert_eq!(response.status(), StatusCode::CONFLICT);
    fixture.login().await;
    let stale = fixture.save("before-switch");
    fixture
        .host
        .state
        .host_config
        .write()
        .unwrap()
        .context_epoch += 1;
    let response = stale.send().await.unwrap();
    assert_eq!(response.status(), StatusCode::CONFLICT);
}

impl Fixture {
    async fn profile(&self, user: &str) {
        let mut socket = self.accept("GET", "/im/v1/auth/me").await;
        let body = json!({"id":user,"owner_id":"member"}).to_string();
        socket.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).as_bytes()).await.unwrap();
    }

    async fn cancel(&self, id: &str) {
        let epoch = self.host.state.host_config.read().unwrap().context_epoch;
        let response = self
            .request(Method::POST, CANCEL)
            .json(&json!({"context_epoch":epoch,"request_id":id}))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
    }
}

#[tokio::test]
async fn different_user_with_same_owner_cannot_download() {
    let fixture = Fixture::start().await;
    fixture.login().await;
    let save = tokio::spawn(fixture.save("delegated").send());
    fixture.profile("another").await;
    let response = save.await.unwrap().unwrap();
    assert_eq!(response.status(), StatusCode::CONFLICT);
    assert_eq!(
        response.json::<Value>().await.unwrap()["code"],
        "desktop_session_changed"
    );
}

#[tokio::test]
async fn switching_during_profile_verification_does_not_forward_credentials() {
    let fixture = Fixture::start().await;
    fixture.login().await;
    let save = tokio::spawn(fixture.save("switch").send());
    let _socket = fixture.accept("GET", "/im/v1/auth/me").await;
    let other = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    {
        let mut config = fixture.host.state.host_config.write().unwrap();
        config.context_epoch += 1;
        config.im_origin = format!("http://{}", other.local_addr().unwrap());
        fixture
            .host
            .state
            .session_epoch_tx
            .send(config.context_epoch)
            .unwrap();
    }
    assert_eq!(save.await.unwrap().unwrap().status(), StatusCode::CONFLICT);
    assert!(timeout(Duration::from_millis(50), other.accept())
        .await
        .is_err());
}

#[tokio::test]
async fn desktop_download_commit_cancellation_cleanup_and_receipts() {
    let fixture = Fixture::start().await;
    fixture.login().await;
    let dir = tempfile::tempdir().unwrap();
    std::env::set_var("CREWDEN_TEST_DOWNLOAD_DIR", dir.path());
    let epoch = fixture.host.state.host_config.read().unwrap().context_epoch;
    let status = || {
        fixture
            .request(Method::POST, "/desktop/v1/attachment/status")
            .json(&json!({"context_epoch":epoch,"paths":[ATTACHMENT]}))
    };
    let save = tokio::spawn(fixture.save("interrupted").send());
    fixture.profile("member").await;
    let mut socket = fixture.accept("GET", ATTACHMENT).await;
    socket
        .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 8\r\n\r\n1234")
        .await
        .unwrap();
    drop(socket);
    assert_eq!(
        save.await.unwrap().unwrap().json::<Value>().await.unwrap()["code"],
        "download_interrupted"
    );

    for (id, data, code) in [
        (
            "partial",
            "206 Partial Content\r\nContent-Length: 1\r\n\r\na",
            "download_interrupted",
        ),
        (
            "aborted",
            "200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n",
            "download_interrupted",
        ),
        (
            "redirect",
            "302 Found\r\nLocation: /im/v1/auth/me\r\nContent-Length: 0\r\n\r\n",
            "download_network",
        ),
        (
            "forbidden",
            "403 Forbidden\r\nContent-Length: 0\r\n\r\n",
            "download_denied",
        ),
    ] {
        let save = tokio::spawn(fixture.save(id).send());
        let mut socket = fixture.accept("GET", ATTACHMENT).await;
        socket
            .write_all(format!("HTTP/1.1 {data}").as_bytes())
            .await
            .unwrap();
        drop(socket);
        assert_eq!(
            save.await.unwrap().unwrap().json::<Value>().await.unwrap()["code"],
            code
        );
    }
    fixture.cancel("early").await;
    assert_eq!(
        fixture
            .save("early")
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap()["code"],
        "download_cancelled"
    );

    let save = tokio::spawn(fixture.save("cancel").send());
    let mut socket = fixture.accept("GET", ATTACHMENT).await;
    socket
        .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 8\r\n\r\n1234")
        .await
        .unwrap();
    timeout(WAIT, async {
        while dir.path().read_dir().unwrap().next().is_none() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    timeout(WAIT, async {
        loop {
            let snapshot = status()
                .send()
                .await
                .unwrap()
                .json::<Value>()
                .await
                .unwrap();
            if snapshot["items"][0]["received"] == 4 {
                assert_eq!(snapshot["items"][0]["total"], 8);
                break;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    fixture.cancel("cancel").await;
    assert_eq!(
        save.await.unwrap().unwrap().json::<Value>().await.unwrap()["code"],
        "download_cancelled"
    );
    assert_eq!(dir.path().read_dir().unwrap().count(), 0);

    let existing = dir.path().join("sample 你好.pdf");
    std::fs::write(&existing, b"old").unwrap();
    let complete = b"HTTP/1.1 200 OK\r\nContent-Length: 4\r\nConnection: close\r\n\r\n1234";
    std::env::set_var("CREWDEN_TEST_DOWNLOAD_DIR", &existing);
    let save = tokio::spawn(fixture.save("bad-dir").send());
    fixture
        .accept("GET", ATTACHMENT)
        .await
        .write_all(complete)
        .await
        .unwrap();
    assert_eq!(
        save.await.unwrap().unwrap().json::<Value>().await.unwrap()["code"],
        "download_write"
    );
    std::env::set_var("CREWDEN_TEST_DOWNLOAD_DIR", dir.path());
    let action = |saved: &Value| {
        fixture.request(Method::POST, ACTION).json(&json!({
            "context_epoch":epoch,"download_id":saved["download_id"],"action":"open"
        }))
    };
    let save = tokio::spawn(fixture.save("ok").send());
    fixture
        .accept("GET", ATTACHMENT)
        .await
        .write_all(complete)
        .await
        .unwrap();
    let reply = save.await.unwrap().unwrap().json::<Value>().await.unwrap();
    let actual = dir.path().join("sample 你好 (1).pdf");
    assert_eq!(reply["path"], actual.to_str().unwrap(), "{reply:?}");
    assert_eq!(reply["file_name"], "sample 你好 (1).pdf");
    #[cfg(any(windows, target_os = "macos"))]
    assert_eq!(reply["can_open"], true);
    let snapshot = status()
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(snapshot["items"][0]["file"], reply, "{snapshot:?}");
    let preview = |path: &str, id: &Value, kind: &str| {
        fixture
            .request(Method::POST, "/desktop/v1/attachment/preview")
            .json(&json!({
                "context_epoch":epoch, "path":path, "download_id":id, "kind":kind
            }))
    };
    let id = &reply["download_id"];
    for kind in ["text", "excel"] {
        let local = preview(ATTACHMENT, id, kind).send().await.unwrap();
        assert_eq!(local.status(), StatusCode::OK);
        assert_eq!(local.bytes().await.unwrap().as_ref(), b"1234");
    }
    assert!(
        !preview("/im/v1/conversations/c2/attachments/file1", id, "text")
            .send()
            .await
            .unwrap()
            .status()
            .is_success()
    );
    assert!(!preview(ATTACHMENT, &json!("wrong"), "text")
        .send()
        .await
        .unwrap()
        .status()
        .is_success());
    fixture.cancel("ok").await;
    assert_eq!(std::fs::read(&existing).unwrap(), b"old");
    assert_eq!(std::fs::read(&actual).unwrap(), b"1234");
    std::fs::rename(&actual, dir.path().join("moved.pdf")).unwrap();
    let missing = status()
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert!(missing["items"][0].get("file").is_none());
    std::fs::write(&actual, b"1234").unwrap();
    assert!(!preview(ATTACHMENT, id, "text")
        .send()
        .await
        .unwrap()
        .status()
        .is_success());
    assert_eq!(
        action(&reply)
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap()["code"],
        "download_changed"
    );

    let save = tokio::spawn(
        fixture
            .request(Method::POST, SAVE)
            .json(&json!({
                "context_epoch":epoch,"request_id":"unsafe","path":ATTACHMENT,"file_name":"run.cmd"
            }))
            .send(),
    );
    fixture
        .accept("GET", ATTACHMENT)
        .await
        .write_all(complete)
        .await
        .unwrap();
    let saved = save.await.unwrap().unwrap().json::<Value>().await.unwrap();
    assert_eq!(saved["can_open"], false);
    assert_eq!(
        action(&saved)
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap()["code"],
        "download_open_blocked"
    );
    let index = fixture._root.path().join("desktop/downloads");
    std::fs::rename(&index, index.with_extension("bak")).unwrap();
    std::fs::write(&index, b"not a directory").unwrap();
    let save = tokio::spawn(fixture.save("index-failure").send());
    fixture
        .accept("GET", ATTACHMENT)
        .await
        .write_all(complete)
        .await
        .unwrap();
    let result = save.await.unwrap().unwrap().json::<Value>().await.unwrap();
    assert_eq!(result["remembered"], false);
    assert_eq!(
        std::fs::read(result["path"].as_str().unwrap()).unwrap(),
        b"1234"
    );
    let recovered = status()
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(recovered["items"][0]["file"], result);
    std::env::remove_var("CREWDEN_TEST_DOWNLOAD_DIR");
}

#[tokio::test]
async fn cancel_does_not_need_a_second_roundtrip_to_a_stalled_im() {
    let fixture = Fixture::start().await;
    fixture.login().await;
    let save = tokio::spawn(fixture.save("stalled").send());
    let _stalled = fixture.accept("GET", "/im/v1/auth/me").await;
    timeout(Duration::from_secs(2), fixture.cancel("stalled"))
        .await
        .unwrap();
    assert_eq!(
        save.await.unwrap().unwrap().json::<Value>().await.unwrap()["code"],
        "download_cancelled"
    );
}
