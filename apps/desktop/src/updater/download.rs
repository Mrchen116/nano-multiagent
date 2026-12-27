use super::{GITHUB_RELEASE_PREFIX, MAX_HTTPS_REDIRECTS};
use crate::config::random_hex_token;
use crate::host_server::HostSharedState;
use crate::local_node::file_sha256;
use futures_util::StreamExt;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Write;
use std::path::Path;
use std::time::Duration;
use tokio::sync::watch;
use url::Url;

pub(super) fn resolve_effective_download_url(url: &str) -> String {
    if let Ok(override_origin) = std::env::var("NANO_LOOPBACK_RELEASE_ORIGIN") {
        let trimmed = override_origin.trim().trim_end_matches('/');
        if !trimmed.is_empty() && url.starts_with(GITHUB_RELEASE_PREFIX) {
            if let Ok(parsed) = Url::parse(trimmed) {
                if parsed.scheme() == "http"
                    && matches!(parsed.host_str(), Some("127.0.0.1") | Some("localhost"))
                {
                    return format!("{}/{}", trimmed, &url[GITHUB_RELEASE_PREFIX.len()..]);
                }
            }
        }
    }
    url.to_string()
}

/// Pure validation helper for HTTPS CDN redirect hops (e.g. GitHub Releases -> `objects.githubusercontent.com`).
pub fn validate_https_redirect_hop(next_url: &Url, hop_count: usize) -> Result<(), &'static str> {
    if hop_count >= MAX_HTTPS_REDIRECTS {
        return Err("Too many redirects");
    }
    if next_url.scheme() != "https" {
        return Err("Refusing protocol downgrade redirect from https:// to non-https");
    }
    if !next_url.username().is_empty() || next_url.password().is_some() {
        return Err("Refusing redirect URL with embedded credentials");
    }
    Ok(())
}

pub(super) fn download_http_builder(effective_url: &str) -> Result<reqwest::ClientBuilder, String> {
    let parsed = Url::parse(effective_url).map_err(|_| "Invalid download URL".to_string())?;
    let policy = if parsed.scheme() == "https" {
        reqwest::redirect::Policy::custom(|attempt| {
            match validate_https_redirect_hop(attempt.url(), attempt.previous().len()) {
                Ok(()) => attempt.follow(),
                Err(reason) => attempt.error(reason),
            }
        })
    } else {
        // Cleartext trusted LAN / loopback sources strictly forbid redirects.
        reqwest::redirect::Policy::none()
    };
    let mut builder = reqwest::Client::builder()
        .no_proxy()
        .redirect(policy)
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(600));
    if let Some(broker_url) = crate::network_proxy::active_broker_url() {
        builder = builder.proxy(reqwest::Proxy::custom(move |url| {
            let host = url.host_str().unwrap_or("");
            if crate::network_proxy::parse::is_loopback_host(host) {
                None
            } else {
                Some(broker_url.clone())
            }
        }));
    }
    Ok(builder)
}

pub fn build_download_http_client(effective_url: &str) -> Result<reqwest::Client, String> {
    download_http_builder(effective_url)?
        .build()
        .map_err(|e| e.to_string())
}

pub(super) async fn download_verified_file(
    raw_url: &str,
    dest_path: &Path,
    expected_sha256: &str,
    expected_size: Option<u64>,
    mut cancel_rx: watch::Receiver<bool>,
    state: &HostSharedState,
    expected_origin: &str,
    expected_epoch: u64,
    on_progress: impl Fn(u64, Option<u64>),
) -> Result<bool, (String, &'static str)> {
    let dest_check = dest_path.to_path_buf();
    let expected_sha_check = expected_sha256.to_string();
    let already_cached = tokio::task::spawn_blocking(move || -> Result<bool, String> {
        if let Ok(meta) = fs::metadata(&dest_check) {
            if meta.is_file() && expected_size.map(|exp| meta.len() == exp).unwrap_or(true) {
                if let Ok(existing_sha) = file_sha256(&dest_check) {
                    if existing_sha == expected_sha_check {
                        return Ok(true);
                    }
                }
            }
        }
        if let Some(parent) = dest_check.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        Ok(false)
    })
    .await
    .map_err(|e| (e.to_string(), "disk_or_unpack_failed"))?
    .map_err(|e| (e, "disk_or_unpack_failed"))?;
    if already_cached {
        return Ok(true);
    }

    let effective_url = resolve_effective_download_url(raw_url);
    let client = build_download_http_client(&effective_url).map_err(|e| (e, "network_unreachable"))?;
    let res = client
        .get(&effective_url)
        .send()
        .await
        .map_err(|e| (format!("Download request failed: {e}"), "network_unreachable"))?;
    if !res.status().is_success() {
        return Err((format!("Download HTTP {}", res.status()), "network_unreachable"));
    }
    let total = expected_size.or_else(|| res.content_length());
    let part_path = dest_path.with_extension(format!("part-{}-{}", std::process::id(), random_hex_token(4)));

    enum WriteCmd {
        Chunk(bytes::Bytes, tokio::sync::oneshot::Sender<Result<(), String>>),
        Finalize(tokio::sync::oneshot::Sender<Result<(), (String, &'static str)>>),
    }

    let (cmd_tx, mut cmd_rx) = tokio::sync::mpsc::channel::<WriteCmd>(16);
    let part_writer = part_path.clone();
    let dest_writer = dest_path.to_path_buf();
    let expected_sha_writer = expected_sha256.to_string();
    let writer_task = tokio::task::spawn_blocking(move || -> Result<(), (String, &'static str)> {
        let mut file_opt = Some(
            fs::File::create(&part_writer).map_err(|e| (e.to_string(), "disk_or_unpack_failed"))?,
        );
        let mut hasher = Sha256::new();
        let mut promoted = false;

        while let Some(cmd) = cmd_rx.blocking_recv() {
            match cmd {
                WriteCmd::Chunk(chunk, ack) => {
                    hasher.update(&chunk);
                    let res = file_opt
                        .as_mut()
                        .unwrap()
                        .write_all(&chunk)
                        .map_err(|e| e.to_string());
                    let failed = res.is_err();
                    let _ = ack.send(res);
                    if failed {
                        break;
                    }
                }
                WriteCmd::Finalize(done) => {
                    let finish_res = (|| -> Result<(), (String, &'static str)> {
                        if let Some(mut file) = file_opt.take() {
                            file.flush()
                                .map_err(|e| (e.to_string(), "disk_or_unpack_failed"))?;
                        }
                        let digest = format!("{:x}", hasher.finalize());
                        if digest != expected_sha_writer {
                            return Err((
                                "SHA-256 verification mismatch".to_string(),
                                "verification_failed",
                            ));
                        }
                        crate::file_io::rename_with_retry(&part_writer, &dest_writer)
                            .map_err(|e| (e.to_string(), "disk_or_unpack_failed"))?;
                        promoted = true;
                        Ok(())
                    })();
                    let _ = done.send(finish_res);
                    break;
                }
            }
        }
        drop(file_opt);
        if !promoted {
            let _ = fs::remove_file(&part_writer);
        }
        Ok(())
    });

    let mut downloaded: u64 = 0;
    let mut stream = res.bytes_stream();
    let cancel_probe = cancel_rx.clone();

    let stream_res: Result<(), (String, &'static str)> = async {
        if *cancel_probe.borrow() {
            return Err(("Cancelled".to_string(), "cancelled"));
        }
        loop {
            tokio::select! {
                biased;
                _ = cancel_rx.changed() => {
                    if *cancel_rx.borrow() {
                        return Err(("Cancelled".to_string(), "cancelled"));
                    }
                }
                chunk_opt = stream.next() => {
                    let Some(chunk_res) = chunk_opt else { break; };
                    let cfg = state.host_config.read().unwrap().clone();
                    if (cfg.storage_key() != expected_origin && cfg.im_origin != expected_origin)
                        || cfg.context_epoch != expected_epoch
                    {
                        return Err(("Server switched".to_string(), "cancelled"));
                    }
                    let chunk = chunk_res.map_err(|e| (e.to_string(), "network_unreachable"))?;
                    downloaded += chunk.len() as u64;
                    if let Some(max_sz) = expected_size {
                        if downloaded > max_sz {
                            return Err(("Downloaded size exceeded manifest size".to_string(), "verification_failed"));
                        }
                    }
                    let (ack_tx, ack_rx) = tokio::sync::oneshot::channel();
                    cmd_tx
                        .send(WriteCmd::Chunk(chunk, ack_tx))
                        .await
                        .map_err(|_| ("Download writer closed".to_string(), "disk_or_unpack_failed"))?;
                    ack_rx
                        .await
                        .map_err(|_| ("Download writer aborted".to_string(), "disk_or_unpack_failed"))?
                        .map_err(|e| (e, "disk_or_unpack_failed"))?;
                    on_progress(downloaded, total);
                    if *cancel_probe.borrow() {
                        return Err(("Cancelled".to_string(), "cancelled"));
                    }
                }
            }
        }
        if *cancel_probe.borrow() {
            return Err(("Cancelled".to_string(), "cancelled"));
        }
        if let Some(exp_sz) = expected_size {
            if downloaded != exp_sz {
                return Err(("Incomplete download length".to_string(), "verification_failed"));
            }
        }
        let (done_tx, done_rx) = tokio::sync::oneshot::channel();
        cmd_tx
            .send(WriteCmd::Finalize(done_tx))
            .await
            .map_err(|_| ("Download writer closed".to_string(), "disk_or_unpack_failed"))?;
        done_rx
            .await
            .map_err(|_| ("Download writer aborted".to_string(), "disk_or_unpack_failed"))?
    }
    .await;

    drop(cmd_tx);
    let writer_init = writer_task
        .await
        .map_err(|e| (e.to_string(), "disk_or_unpack_failed"))?;
    if let Err(init_err) = writer_init {
        return Err(init_err);
    }
    stream_res?;
    Ok(false)
}
