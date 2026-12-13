use super::{
    download_http_builder, file_sha256, resolve_effective_download_url, VerifiedPlatformInstaller,
};
use crate::host_server::HostSharedState;
use reqwest::{header, Client, StatusCode};
use std::fs;
use std::io::{self, Write};
use std::path::Path;
use std::time::Duration;
use tokio::sync::watch;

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

async fn receive(
    client: &Client,
    url: &str,
    part: &Path,
    size: u64,
    offset: u64,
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
            fs::remove_file(part)?;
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
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .append(received > 0)
        .truncate(received == 0)
        .open(part)?;
    progress(received)?;
    while let Some(bytes) = chunk {
        if bytes.len() as u64 > size - received {
            drop(file);
            fs::remove_file(part)?;
            return Err(Failure::Size(format!(
                "Response exceeds manifest length {size}"
            )));
        }
        file.write_all(&bytes)?;
        received += bytes.len() as u64;
        progress(received)?;
        chunk = response.chunk().await?;
    }
    if received != size {
        return Err(Failure::Network(format!(
            "Transfer ended after {received} of {size} bytes"
        )));
    }
    file.flush()?;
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
    let progress = |bytes| {
        let cfg = state.host_config.read().unwrap();
        if (cfg.storage_key() != origin && cfg.im_origin != origin) || cfg.context_epoch != epoch {
            return Err(Failure::Cancelled);
        }
        drop(cfg);
        on_progress(bytes);
        Ok(())
    };
    let transfer = async {
        if dest.is_file()
            && fs::metadata(dest)?.len() == installer.size
            && file_sha256(dest)? == installer.sha256
        {
            return Ok(());
        }
        fs::create_dir_all(dest.parent().expect("installer has cache directory"))?;
        // dest already includes the manifest SHA. A changed target cannot append to this partial.
        let part = dest.with_added_extension(format!("{}.part", installer.size));
        let url = resolve_effective_download_url(&installer.download_url);
        let client = download_http_builder(&url)
            .map_err(Failure::Network)?
            .read_timeout(Duration::from_secs(30))
            .build()?;
        for attempt in 0..3 {
            let mut offset = partial_size(&part)?;
            if offset > installer.size {
                fs::remove_file(&part)?;
                offset = 0;
            }
            progress(offset)?;
            if offset < installer.size {
                if let Err(error) =
                    receive(&client, &url, &part, installer.size, offset, &progress).await
                {
                    if attempt < 2 && error.retryable() {
                        tokio::time::sleep(Duration::from_secs(1 << attempt)).await;
                        continue;
                    }
                    return Err(error);
                }
            }
            // Hash the entire file, including bytes left on disk by an earlier process.
            if file_sha256(&part)? != installer.sha256 {
                fs::remove_file(&part)?;
                return Err(Failure::Digest);
            }
            progress(installer.size)?;
            crate::file_io::rename_with_retry(&part, dest)?;
            return Ok(());
        }
        unreachable!("final attempt returns its result")
    };
    tokio::select! {
        biased;
        _ = cancel_rx.wait_for(|cancel| *cancel) => Err(Failure::Cancelled),
        result = transfer => result,
    }
    .map_err(Failure::report)
}

#[cfg(test)]
mod tests;
