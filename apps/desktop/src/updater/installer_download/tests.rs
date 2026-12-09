use super::*;
use crate::config::DesktopPaths;
use crate::config::{sha256_hex, DesktopCliOptions};
use crate::host_server::start_host_server_full;
use crate::notifications::NoopUiBridge;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;

const PACKAGE: &[u8] = b"first:second";

struct Reply {
    range: Option<&'static str>,
    status: u16,
    headers: &'static str,
    body: &'static [u8],
}

async fn source(replies: Vec<Reply>) -> (String, tokio::task::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let task = tokio::spawn(async move {
        for reply in replies {
            let (stream, _) = listener.accept().await.unwrap();
            let mut conn = BufReader::new(stream);
            let mut range = None;
            loop {
                let mut line = String::new();
                assert_ne!(conn.read_line(&mut line).await.unwrap(), 0);
                if line == "\r\n" {
                    break;
                }
                if let Some(value) = line.to_lowercase().strip_prefix("range:") {
                    range = Some(value.trim().to_owned());
                }
            }
            assert_eq!(range.as_deref(), reply.range);
            let headers = format!(
                "HTTP/1.1 {} Test\r\nConnection: close\r\n{}\r\n\r\n",
                reply.status, reply.headers
            );
            conn.write_all(headers.as_bytes()).await.unwrap();
            conn.write_all(reply.body).await.unwrap();
            conn.shutdown().await.unwrap();
        }
    });
    (url, task)
}

struct Fixture {
    _tmp: tempfile::TempDir,
    host: crate::host_server::RunningHostServer,
    origin: String,
    epoch: u64,
    installer: VerifiedPlatformInstaller,
    dest: std::path::PathBuf,
}

impl Fixture {
    async fn new(origin: String) -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(tmp.path().join("home")),
            ..Default::default()
        })
        .unwrap();
        let host = start_host_server_full(
            paths,
            Some(&origin),
            None,
            None,
            None,
            Arc::new(NoopUiBridge::default()),
        )
        .await
        .unwrap();
        let epoch = host.state.host_config.read().unwrap().context_epoch;
        let installer = VerifiedPlatformInstaller {
            download_url: format!("{origin}/installer.exe"),
            filename: "installer.exe".into(),
            size: PACKAGE.len() as u64,
            sha256: sha256_hex(PACKAGE),
        };
        let dest = tmp.path().join("installer.exe");
        Self {
            _tmp: tmp,
            host,
            origin,
            epoch,
            installer,
            dest,
        }
    }

    async fn download(
        &self,
        rx: watch::Receiver<bool>,
        progress: impl Fn(u64),
    ) -> Result<(), (String, &'static str)> {
        download(
            &self.installer,
            &self.dest,
            rx,
            &self.host.state,
            &self.origin,
            self.epoch,
            progress,
        )
        .await
    }

    fn partial(&self) -> std::path::PathBuf {
        self.dest
            .with_added_extension(format!("{}.part", self.installer.size))
    }
}

#[tokio::test]
async fn interrupted_installer_resumes_and_reuses_verified_cache() {
    let (origin, requests) = source(vec![
        Reply {
            range: None,
            status: 200,
            headers: "Content-Length: 12",
            body: &PACKAGE[..6],
        },
        Reply {
            range: Some("bytes=6-"),
            status: 206,
            headers: "Content-Range: bytes 6-11/12\r\nContent-Length: 6",
            body: &PACKAGE[6..],
        },
    ])
    .await;
    let f = Fixture::new(origin).await;
    let (_tx, rx) = watch::channel(false);
    let seen = Mutex::new(Vec::new());
    f.download(rx.clone(), |n| seen.lock().unwrap().push(n))
        .await
        .unwrap();
    requests.await.unwrap();
    assert_eq!(fs::read(&f.dest).unwrap(), PACKAGE);
    assert!(seen.lock().unwrap().contains(&6));
    f.download(rx, |_| {}).await.unwrap();
}

#[tokio::test]
async fn cancelled_transfer_retains_bytes_for_manual_retry_with_full_response() {
    let (origin, requests) = source(vec![
        Reply {
            range: None,
            status: 200,
            headers: "Content-Length: 12",
            body: &PACKAGE[..6],
        },
        Reply {
            range: Some("bytes=6-"),
            status: 200,
            headers: "Content-Length: 12",
            body: PACKAGE,
        },
    ])
    .await;
    let f = Fixture::new(origin).await;
    let (tx, rx) = watch::channel(false);
    let failed = f
        .download(rx, |done| {
            if done == 6 {
                tx.send(true).unwrap();
            }
        })
        .await
        .unwrap_err();
    assert_eq!(failed.1, "cancelled");
    assert_eq!(fs::read(f.partial()).unwrap(), &PACKAGE[..6]);
    assert!(!f.dest.exists());

    let (_tx, rx) = watch::channel(false);
    f.download(rx, |_| {}).await.unwrap();
    assert_eq!(fs::read(&f.dest).unwrap(), PACKAGE);
    requests.await.unwrap();
}

#[tokio::test]
async fn rejects_wrong_range_bad_prefix_and_invalid_responses_before_installing() {
    let (origin, requests) = source(vec![
        Reply {
            range: Some("bytes=6-"),
            status: 206,
            headers: "Content-Range: bytes 0-5/12\r\nContent-Length: 6",
            body: &PACKAGE[..6],
        },
        Reply {
            range: Some("bytes=6-"),
            status: 206,
            headers: "Content-Range: bytes 6-11/12\r\nContent-Length: 6",
            body: &PACKAGE[6..],
        },
        Reply {
            range: None,
            status: 200,
            headers: "Content-Type: text/html; charset=utf-8",
            body: b"<html>login</html>",
        },
        Reply {
            range: None,
            status: 404,
            headers: "Content-Length: 0",
            body: b"",
        },
        Reply {
            range: None,
            status: 200,
            headers: "Content-Length: 6",
            body: &PACKAGE[..6],
        },
        Reply {
            range: None,
            status: 200,
            headers: "Content-Length: 12",
            body: PACKAGE,
        },
    ])
    .await;
    let f = Fixture::new(origin).await;
    fs::write(f.partial(), b"BROKEN").unwrap();
    let (_tx, rx) = watch::channel(false);
    for code in [
        "installer_size_mismatch",
        "installer_hash_mismatch",
        "installer_unexpected_content",
        "installer_http_error",
        "installer_size_mismatch",
    ] {
        let error = f.download(rx.clone(), |_| {}).await.unwrap_err();
        assert_eq!(error.1, code, "{}", error.0);
        assert!(!f.dest.exists());
    }
    f.download(rx, |_| {}).await.unwrap();
    assert_eq!(fs::read(&f.dest).unwrap(), PACKAGE);
    requests.await.unwrap();
}

#[tokio::test]
async fn bounded_network_retries_keep_the_prefix_for_later_recovery() {
    let (origin, requests) = source(vec![
        Reply {
            range: None,
            status: 200,
            headers: "Content-Length: 12",
            body: &PACKAGE[..6],
        },
        Reply {
            range: Some("bytes=6-"),
            status: 503,
            headers: "Content-Length: 0",
            body: b"",
        },
        Reply {
            range: Some("bytes=6-"),
            status: 503,
            headers: "Content-Length: 0",
            body: b"",
        },
        Reply {
            range: Some("bytes=6-"),
            status: 206,
            headers: "Content-Range: bytes 6-11/12\r\nContent-Length: 6",
            body: &PACKAGE[6..],
        },
    ])
    .await;
    let f = Fixture::new(origin).await;
    let (_tx, rx) = watch::channel(false);
    assert_eq!(
        f.download(rx.clone(), |_| {}).await.unwrap_err().1,
        "installer_http_error"
    );
    assert_eq!(fs::read(f.partial()).unwrap(), &PACKAGE[..6]);
    assert!(!f.dest.exists());
    f.download(rx, |_| {}).await.unwrap();
    requests.await.unwrap();
    assert_eq!(fs::read(&f.dest).unwrap(), PACKAGE);
}
