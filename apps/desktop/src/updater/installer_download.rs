use super::download::{download_http_builder, resolve_effective_download_url};
use super::VerifiedPlatformInstaller;
use crate::local_node::file_sha256;
use crate::host_server::HostSharedState;
use reqwest::{header, Client, StatusCode};
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{watch, Mutex};

enum Failure {
    Network(String),
    Http(StatusCode),
    UnexpectedContent,
    Size(String),
    Digest,
    Disk(io::Error),
    Cancelled,
}

impl From<io::Error> for Failure {
    fn from(error: io::Error) -> Self {
        Self::Disk(error)
    }
}

impl From<reqwest::Error> for Failure {
    fn from(error: reqwest::Error) -> Self {
        Self::Network(error.to_string())
    }
}

impl Failure {
    fn retryable(&self) -> bool {
        match self {
            Self::Network(_) => true,
            Self::Http(status) => matches!(status.as_u16(), 408 | 429 | 500 | 502 | 503 | 504),
            _ => false,
        }
    }

    fn report(self) -> (String, &'static str) {
        match self {
            Self::Network(detail) => (detail, "installer_network_interrupted"),
            Self::Http(status) => (format!("Installer HTTP {status}"), "installer_http_error"),
            Self::UnexpectedContent => (
                "Installer source returned an HTML page".into(),
                "installer_unexpected_content",
            ),
            Self::Size(detail) => (detail, "installer_size_mismatch"),
            Self::Digest => (
                "Installer SHA-256 does not match the manifest".into(),
                "installer_hash_mismatch",
            ),
            Self::Disk(error) => (error.to_string(), "installer_write_failed"),
            Self::Cancelled => ("Cancelled".into(), "cancelled"),
        }
    }
}

fn partial_size(part: &Path) -> Result<u64, Failure> {
    match fs::metadata(part) {
        Ok(meta) => Ok(meta.len()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(0),
        Err(e) => Err(e.into()),
    }
}

fn looks_like_html(data: &[u8]) -> bool {
    let start = data.trim_ascii_start();
    [b"<!doctype html".as_slice(), b"<html"].iter().any(|tag| {
        start
            .get(..tag.len())
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case(tag))
    })
}

enum InstallerWriteCmd {
    Chunk(bytes::Bytes, tokio::sync::oneshot::Sender<io::Result<()>>),
    Flush(tokio::sync::oneshot::Sender<io::Result<()>>),
    AbortAndRemove(tokio::sync::oneshot::Sender<io::Result<()>>),
}

async fn join_active_writer(active_writer: &Mutex<Option<tokio::task::JoinHandle<()>>>) {
    let mut guard = active_writer.lock().await;
    if let Some(handle) = guard.as_mut() {
        let _ = handle.await;
    }
    *guard = None;
}

async fn remove_file_blocking(path: PathBuf) -> Result<(), Failure> {
    tokio::task::spawn_blocking(move || match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    })
    .await
    .map_err(|e| Failure::Disk(io::Error::other(e.to_string())))?
    .map_err(Failure::from)
}

async fn receive(
    client: &Client,
    url: &str,
    part: &Path,
    size: u64,
    offset: u64,
    active_writer: &Arc<Mutex<Option<tokio::task::JoinHandle<()>>>>,
    progress: &impl Fn(u64) -> Result<(), Failure>,
) -> Result<(), Failure> {
    let mut request = client.get(url).header(header::ACCEPT_ENCODING, "identity");
    if offset > 0 {
        request = request.header(header::RANGE, format!("bytes={offset}-"));
    }
    let mut response = request.send().await?;
    let mut received = match response.status() {
        StatusCode::OK => 0, // A source can ignore Range and return the complete representation.
        StatusCode::PARTIAL_CONTENT if offset > 0 => {
            let expected = format!("bytes {offset}-{}/{size}", size - 1);
            let range = response
                .headers()
                .get(header::CONTENT_RANGE)
                .and_then(|h| h.to_str().ok());
            if range != Some(expected.as_str()) {
                return Err(Failure::Size(format!(
                    "Expected Content-Range {expected}, got {range:?}"
                )));
            }
            offset
        }
        StatusCode::RANGE_NOT_SATISFIABLE if offset > 0 => {
            remove_file_blocking(part.to_path_buf()).await?;
            return Err(Failure::Size(format!(
                "Source rejected byte offset {offset}"
            )));
        }
        status => return Err(Failure::Http(status)),
    };
    if response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|h| h.to_str().ok())
        .is_some_and(|mime| {
            mime.split(';')
                .next()
                .unwrap_or("")
                .trim()
                .eq_ignore_ascii_case("text/html")
        })
    {
        return Err(Failure::UnexpectedContent);
    }
    let length = response.content_length();
    let mut chunk = response.chunk().await?;
    if received == 0 && chunk.as_deref().is_some_and(looks_like_html) {
        return Err(Failure::UnexpectedContent);
    }
    if length.is_some_and(|len| len != size - received) {
        return Err(Failure::Size(format!(
            "Expected {} response bytes, declared {length:?}",
            size - received
        )));
    }

    let part_owned = part.to_path_buf();
    let append_mode = received > 0;
    let (open_tx, open_rx) = tokio::sync::oneshot::channel::<io::Result<()>>();
    let (cmd_tx, mut cmd_rx) = tokio::sync::mpsc::channel::<InstallerWriteCmd>(16);
    let writer_join = tokio::task::spawn_blocking(move || {
        let mut file_opt = match fs::OpenOptions::new()
            .write(true)
            .create(true)
            .append(append_mode)
            .truncate(!append_mode)
            .open(&part_owned)
        {
            Ok(f) => {
                let _ = open_tx.send(Ok(()));
                Some(f)
            }
            Err(e) => {
                let _ = open_tx.send(Err(e));
                return;
            }
        };
        while let Some(cmd) = cmd_rx.blocking_recv() {
            match cmd {
                InstallerWriteCmd::Chunk(bytes, ack) => {
                    let res = file_opt
                        .as_mut()
                        .unwrap()
                        .write_all(&bytes)
                        .and_then(|()| file_opt.as_mut().unwrap().flush());
                    let failed = res.is_err();
                    let _ = ack.send(res);
                    if failed {
                        break;
                    }
                }
                InstallerWriteCmd::Flush(ack) => {
                    let res = match file_opt.take() {
                        Some(mut f) => f.flush(),
                        None => Ok(()),
                    };
                    let _ = ack.send(res);
                    break;
                }
                InstallerWriteCmd::AbortAndRemove(ack) => {
                    drop(file_opt.take());
                    let _ = ack.send(fs::remove_file(&part_owned));
                    break;
                }
            }
        }
        drop(file_opt);
    });
    *active_writer.lock().await = Some(writer_join);

    open_rx
        .await
        .map_err(|e| Failure::Disk(io::Error::other(e.to_string())))??;
    progress(received)?;
    while let Some(bytes) = chunk {
        if bytes.len() as u64 > size - received {
            let (rm_tx, rm_rx) = tokio::sync::oneshot::channel();
            let _ = cmd_tx.send(InstallerWriteCmd::AbortAndRemove(rm_tx)).await;
            drop(cmd_tx);
            rm_rx
                .await
                .map_err(|e| Failure::Disk(io::Error::other(e.to_string())))??;
            join_active_writer(active_writer).await;
            return Err(Failure::Size(format!(
                "Response exceeds manifest length {size}"
            )));
        }
        let chunk_len = bytes.len() as u64;
        let (ack_tx, ack_rx) = tokio::sync::oneshot::channel();
        cmd_tx
            .send(InstallerWriteCmd::Chunk(bytes, ack_tx))
            .await
            .map_err(|_| Failure::Disk(io::Error::other("Installer writer closed")))?;
        ack_rx
            .await
            .map_err(|e| Failure::Disk(io::Error::other(e.to_string())))??;
        received += chunk_len;
        progress(received)?;
        chunk = response.chunk().await?;
    }
    if received != size {
        drop(cmd_tx);
        join_active_writer(active_writer).await;
        return Err(Failure::Network(format!(
            "Transfer ended after {received} of {size} bytes"
        )));
    }
    let (flush_tx, flush_rx) = tokio::sync::oneshot::channel();
    let _ = cmd_tx.send(InstallerWriteCmd::Flush(flush_tx)).await;
    drop(cmd_tx);
    flush_rx
        .await
        .map_err(|e| Failure::Disk(io::Error::other(e.to_string())))??;
    join_active_writer(active_writer).await;
    Ok(())
}

/// Download an installer from the verified manifest. The caller serializes writers to the content-addressed cache.
pub(super) async fn download(
    installer: &VerifiedPlatformInstaller,
    dest: &Path,
    mut cancel_rx: watch::Receiver<bool>,
    state: &HostSharedState,
    origin: &str,
    epoch: u64,
    on_progress: impl Fn(u64),
) -> Result<(), (String, &'static str)> {
    let cancel_probe = cancel_rx.clone();
    let progress = |bytes| {
        if *cancel_probe.borrow() {
            return Err(Failure::Cancelled);
        }
        let cfg = state.host_config.read().unwrap();
        if (cfg.storage_key() != origin && cfg.im_origin != origin) || cfg.context_epoch != epoch {
            return Err(Failure::Cancelled);
        }
        drop(cfg);
        on_progress(bytes);
        if *cancel_probe.borrow() {
            return Err(Failure::Cancelled);
        }
        Ok(())
    };
    let active_writer: Arc<Mutex<Option<tokio::task::JoinHandle<()>>>> = Arc::new(Mutex::new(None));
    let active_writer_transfer = active_writer.clone();
    let transfer = async move {
        let dest_check = dest.to_path_buf();
        let expected_size = installer.size;
        let expected_sha = installer.sha256.clone();
        let cached_hit = tokio::task::spawn_blocking(move || -> Result<bool, Failure> {
            if dest_check.is_file()
                && fs::metadata(&dest_check)?.len() == expected_size
                && file_sha256(&dest_check)? == expected_sha
            {
                return Ok(true);
            }
            fs::create_dir_all(
                dest_check
                    .parent()
                    .expect("installer has cache directory"),
            )?;
            Ok(false)
        })
        .await
        .map_err(|e| Failure::Disk(io::Error::other(e.to_string())))??;
        if cached_hit {
            return Ok(());
        }
        // dest already includes the manifest SHA. A changed target cannot append to this partial.
        let part = dest.with_added_extension(format!("{}.part", installer.size));
        let url = resolve_effective_download_url(&installer.download_url);
        let client = download_http_builder(&url)
            .map_err(Failure::Network)?
            .read_timeout(Duration::from_secs(30))
            .build()?;
        for attempt in 0..3 {
            let part_probe = part.clone();
            let max_size = installer.size;
            let offset = tokio::task::spawn_blocking(move || -> Result<u64, Failure> {
                let current = partial_size(&part_probe)?;
                if current > max_size {
                    fs::remove_file(&part_probe)?;
                    Ok(0)
                } else {
                    Ok(current)
                }
            })
            .await
            .map_err(|e| Failure::Disk(io::Error::other(e.to_string())))??;
            progress(offset)?;
            if offset < installer.size {
                let recv_res = receive(
                    &client,
                    &url,
                    &part,
                    installer.size,
                    offset,
                    &active_writer_transfer,
                    &progress,
                )
                .await;
                join_active_writer(&active_writer_transfer).await;
                if let Err(error) = recv_res {
                    if attempt < 2 && error.retryable() {
                        tokio::time::sleep(Duration::from_secs(1 << attempt)).await;
                        continue;
                    }
                    return Err(error);
                }
            }
            // Hash the entire file, including bytes left on disk by an earlier process.
            let part_verify = part.clone();
            let expected_sha = installer.sha256.clone();
            let digest_ok = tokio::task::spawn_blocking(move || -> Result<bool, Failure> {
                let digest = file_sha256(&part_verify)?;
                if digest != expected_sha {
                    fs::remove_file(&part_verify)?;
                    return Ok(false);
                }
                Ok(true)
            })
            .await
            .map_err(|e| Failure::Disk(io::Error::other(e.to_string())))??;
            if !digest_ok {
                return Err(Failure::Digest);
            }
            progress(installer.size)?;
            let part_rename = part.clone();
            let dest_rename = dest.to_path_buf();
            tokio::task::spawn_blocking(move || {
                crate::file_io::rename_with_retry(&part_rename, &dest_rename)
            })
            .await
            .map_err(|e| Failure::Disk(io::Error::other(e.to_string())))??;
            return Ok(());
        }
        unreachable!("final attempt returns its result")
    };
    let outcome = tokio::select! {
        biased;
        _ = cancel_rx.wait_for(|cancel| *cancel) => Err(Failure::Cancelled),
        result = transfer => result,
    };
    join_active_writer(&active_writer).await;
    outcome.map_err(Failure::report)
}

#[cfg(test)]
mod tests;
