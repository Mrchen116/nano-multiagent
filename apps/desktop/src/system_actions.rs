//! Loopback system actions. A path is never accepted as an authority to open a file.
use super::*;
use same_file::Handle;
use std::collections::VecDeque;
use tempfile::{NamedTempFile, TempPath};

type Reply = Result<Json<Value>, Response>;

fn error(code: &str) -> Response {
    let status = match code {
        "download_invalid" | "mail_invalid" => StatusCode::BAD_REQUEST,
        "download_denied" | "download_open_blocked" => StatusCode::FORBIDDEN,
        "download_missing" => StatusCode::NOT_FOUND,
        "download_network" | "download_interrupted" => StatusCode::BAD_GATEWAY,
        "download_write" | "desktop_launch_failed" => StatusCode::INTERNAL_SERVER_ERROR,
        _ => StatusCode::CONFLICT,
    };
    (status, Json(json!({"code":code,"detail":code}))).into_response()
}

fn changed() -> Response {
    error("desktop_session_changed")
}

#[derive(Clone, Eq, PartialEq)]
struct Session {
    epoch: u64,
    key: String,
    origin: String,
    user: String,
}

impl Session {
    fn snapshot(
        state: &HostSharedState,
        headers: &HeaderMap,
        epoch: u64,
    ) -> Result<Self, Response> {
        verify_capability_guard(state, headers)?;
        let config = state.host_config.read().unwrap();
        let key = config.storage_key();
        let sessions = state.sessions.read().unwrap();
        let entry = sessions.by_origin.get(&key).ok_or_else(changed)?;
        if epoch != config.context_epoch {
            return Err(changed());
        }
        Ok(Self {
            epoch,
            key,
            origin: config.runtime_im_origin(),
            user: entry.user_id.clone(),
        })
    }

    async fn authenticate(
        &self,
        state: &HostSharedState,
        headers: &HeaderMap,
    ) -> Result<String, Response> {
        let (token, caller) = authenticate_at(state, headers, &self.origin, &self.key).await?;
        if caller.user_id != self.user {
            return Err(changed());
        }
        self.current(state, || Ok(token))
    }

    // Keep the same lock order as logout and team switching through the commit.
    fn current<T>(
        &self,
        state: &HostSharedState,
        commit: impl FnOnce() -> Result<T, Response>,
    ) -> Result<T, Response> {
        let config = state.host_config.read().unwrap();
        let sessions = state.sessions.read().unwrap();
        if config.context_epoch != self.epoch
            || config.storage_key() != self.key
            || config.runtime_im_origin() != self.origin
            || sessions
                .by_origin
                .get(&self.key)
                .is_none_or(|s| s.user_id != self.user)
        {
            return Err(changed());
        }
        commit()
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Save {
    context_epoch: u64,
    request_id: String,
    path: String,
    file_name: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Cancel {
    context_epoch: u64,
    request_id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Action {
    context_epoch: u64,
    download_id: String,
    action: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Status {
    context_epoch: u64,
    paths: Vec<String>,
}

struct Transfer {
    token_hash: String,
    cancel: watch::Sender<bool>,
    source: String,
    received: u64,
    total: Option<u64>,
}

type RequestKey = (u64, String);
#[derive(Default)]
pub(super) struct Downloads {
    pending: HashMap<RequestKey, Transfer>,
    early_cancel: VecDeque<(RequestKey, Instant)>,
    // Only needed if the file was committed but its local index could not be written.
    unsynced: HashMap<PathBuf, Record>,
}

struct Pending<'a> {
    state: &'a HostSharedState,
    key: RequestKey,
}

impl Drop for Pending<'_> {
    fn drop(&mut self) {
        self.state
            .downloads
            .lock()
            .unwrap()
            .pending
            .remove(&self.key);
    }
}

fn bearer_hash(headers: &HeaderMap) -> Result<String, Response> {
    extract_bearer_token(headers)
        .map(|token| sha256_hex(token.as_bytes()))
        .ok_or_else(|| json_error(StatusCode::UNAUTHORIZED, "Missing Bearer access token"))
}

pub(super) async fn cancel(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<Cancel>,
) -> Reply {
    let session = Session::snapshot(&state, &headers, body.context_epoch)?;
    if !is_valid_im_id_segment(&body.request_id) {
        return Err(error("download_invalid"));
    }
    let key = (body.context_epoch, body.request_id);
    // A caller can abandon its own pending request even if IM has stopped responding.
    let hash = bearer_hash(&headers)?;
    if let Some(transfer) = state.downloads.lock().unwrap().pending.get(&key) {
        if hash == transfer.token_hash {
            transfer.cancel.send_replace(true);
            return Ok(Json(json!({"ok": true})));
        }
    }
    // An early cancel or a refreshed token must independently prove the current identity.
    session.authenticate(&state, &headers).await?;
    let mut downloads = state.downloads.lock().unwrap();
    if let Some(transfer) = downloads.pending.get(&key) {
        transfer.cancel.send_replace(true);
    } else {
        // A separate cancellation POST may arrive before the original save.
        if downloads.early_cancel.len() >= 64 {
            downloads.early_cancel.pop_front();
        }
        downloads.early_cancel.push_back((key, Instant::now()));
    }
    Ok(Json(json!({"ok": true})))
}

fn valid_source(path: &str) -> bool {
    matches!(path.split('/').collect::<Vec<_>>().as_slice(),
        ["","im","v1","conversations",c,"attachments" | "images",r]
        if is_valid_im_id_segment(c) && is_valid_im_id_segment(r))
}

fn valid_name(name: &str) -> bool {
    if name.is_empty()
        || name.trim() != name
        || name.starts_with('.')
        || name.ends_with('.')
        || name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        || name.chars().any(|c| {
            c.is_control() || matches!(c,'\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
    {
        return false;
    }
    let stem = name
        .split('.')
        .next()
        .unwrap()
        .trim_end()
        .to_ascii_uppercase();
    !matches!(
        stem.as_str(),
        "NUL" | "PRN" | "AUX" | "CON" | "CONIN$" | "CONOUT$"
    ) && !stem
        .strip_prefix("COM")
        .or_else(|| stem.strip_prefix("LPT"))
        .is_some_and(|n| n.chars().count() == 1 && "0123456789¹²³".contains(n))
}

pub(super) async fn save(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<Save>,
) -> Reply {
    let mut epoch = state.session_epoch_tx.subscribe();
    let session = Session::snapshot(&state, &headers, body.context_epoch)?;
    if !valid_source(&body.path)
        || !valid_name(&body.file_name)
        || !is_valid_im_id_segment(&body.request_id)
    {
        return Err(error("download_invalid"));
    }
    let key = (body.context_epoch, body.request_id);
    let (tx, mut cancel) = watch::channel(false);
    {
        let mut downloads = state.downloads.lock().unwrap();
        if downloads
            .early_cancel
            .iter()
            .any(|(id, at)| *id == key && at.elapsed() < Duration::from_secs(180))
        {
            return Err(error("download_cancelled"));
        }
        if downloads.pending.len() >= 16 || downloads.pending.contains_key(&key) {
            return Err(error("download_busy"));
        }
        downloads.pending.insert(
            key.clone(),
            Transfer {
                token_hash: bearer_hash(&headers)?,
                cancel: tx,
                source: body.path.clone(),
                received: 0,
                total: None,
            },
        );
    }
    let _pending = Pending { state: &state, key };
    let file = tokio::select! {
        biased;
        _ = epoch.changed() => return Err(changed()),
        _ = cancel.changed() => return Err(error("download_cancelled")),
        result = transfer(&state, &session, &headers, &body.path, &_pending.key) => result?,
    };
    session.current(&state, || {
        // Once this lock is held a later cancellation cannot change the outcome.
        let mut downloads = state.downloads.lock().unwrap();
        if *cancel.borrow() {
            return Err(error("download_cancelled"));
        }
        let key = sha256_hex(body.path.as_bytes());
        let index = record_path(&state.paths, &session, &key);
        let identity =
            file_identity(file.identity.as_file()).map_err(|_| error("download_write"))?;
        let path = publish(file.temp, &body.file_name).map_err(|_| error("download_write"))?;
        let record = Record {
            id: format!("{key}{}", random_hex_token(16)),
            name: path.file_name().unwrap().to_string_lossy().into_owned(),
            identity,
            modified: file.modified,
        };
        let remembered = write_private_json(&index, &record).is_ok();
        if remembered {
            downloads.unsynced.remove(&index);
        } else {
            downloads.unsynced.insert(index, record.clone());
        }
        Ok(Json(
            Receipt {
                record,
                path,
                identity: file.identity,
                remembered,
            }
            .reply(),
        ))
    })
}

struct Staged {
    temp: TempPath,
    identity: Handle,
    modified: SystemTime,
}

fn download_dir(paths: &DesktopPaths) -> Option<PathBuf> {
    if paths.test_autostart_dir.is_some() {
        if let Some(dir) = std::env::var_os("CREWDEN_TEST_DOWNLOAD_DIR") {
            return Some(PathBuf::from(dir));
        }
    }
    dirs::download_dir()
}

async fn transfer(
    state: &HostSharedState,
    session: &Session,
    headers: &HeaderMap,
    path: &str,
    key: &RequestKey,
) -> Result<Staged, Response> {
    let token = session.authenticate(state, headers).await?;
    let network = |_| error("download_network");
    lan::check(state, &session.key, &session.origin)
        .await
        .map_err(|_| error("download_network"))?;
    let uri = path.parse().map_err(|_| error("download_invalid"))?;
    let mut res = im_proxy_request(
        &state.im_proxy_client(&session.key),
        &session.origin,
        &Method::GET,
        &uri,
    )
    .bearer_auth(token)
    .send()
    .await
    .map_err(network)?;
    match res.status() {
        StatusCode::OK if !res.headers().contains_key("content-range") => {}
        StatusCode::PARTIAL_CONTENT | StatusCode::OK => return Err(error("download_interrupted")),
        StatusCode::UNAUTHORIZED => {
            return Err(json_error(StatusCode::UNAUTHORIZED, "Expired session"))
        }
        StatusCode::FORBIDDEN => return Err(error("download_denied")),
        StatusCode::NOT_FOUND => return Err(error("download_missing")),
        _ => return Err(error("download_network")),
    }
    let write = |_| error("download_write");
    let dir = download_dir(&state.paths)
        .filter(|p| p.is_absolute() && p.to_str().is_some())
        .ok_or_else(|| error("download_write"))?;
    let (file, temp) = NamedTempFile::new_in(dir).map_err(write)?.into_parts();
    let mut file = tokio::fs::File::from_std(file);
    let expected = res.content_length();
    let mut total = 0u64;
    while let Some(chunk) = res
        .chunk()
        .await
        .map_err(|_| error("download_interrupted"))?
    {
        file.write_all(&chunk).await.map_err(write)?;
        total += chunk.len() as u64;
        if let Some(active) = state.downloads.lock().unwrap().pending.get_mut(key) {
            active.received = total;
            active.total = expected;
        }
    }
    if expected.is_some_and(|len| len != total) {
        return Err(error("download_interrupted"));
    }
    file.flush().await.map_err(write)?;
    file.sync_all().await.map_err(write)?;
    let file = file.into_std().await;
    mark(&file, &temp);
    let identity = Handle::from_path(&temp).map_err(write)?;
    if identity != Handle::from_file(file).map_err(write)? {
        return Err(error("download_write"));
    }
    // Windows finalizes the modification time when the last writer closes.
    let modified = identity
        .as_file()
        .metadata()
        .and_then(|m| m.modified())
        .map_err(write)?;
    Ok(Staged {
        temp,
        identity,
        modified,
    })
}

fn publish(mut temp: TempPath, name: &str) -> std::io::Result<PathBuf> {
    let original = temp.with_file_name(name);
    let mut path = original.clone();
    for i in 1..=1000 {
        match temp.persist_noclobber(&path) {
            Ok(()) => return Ok(path),
            Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => temp = e.path,
            Err(e) => return Err(e.error),
        }
        let stem = original.file_stem().unwrap().to_string_lossy();
        let suffix = original
            .extension()
            .map(|v| format!(".{}", v.to_string_lossy()))
            .unwrap_or_default();
        path = original.with_file_name(format!("{stem} ({i}){suffix}"));
    }
    Err(std::io::ErrorKind::AlreadyExists.into())
}

#[derive(Clone, serde::Serialize, Deserialize)]
struct Record {
    id: String,
    name: String,
    identity: (u64, u64),
    modified: SystemTime,
}

fn record_path(paths: &DesktopPaths, session: &Session, key: &str) -> PathBuf {
    let scope = sha256_hex(format!("{}\0{}", session.key, session.user).as_bytes());
    paths.desktop_home.join("downloads").join(scope).join(key)
}

#[cfg(unix)]
fn file_identity(file: &fs::File) -> std::io::Result<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    let m = file.metadata()?;
    Ok((m.dev(), m.ino()))
}

#[cfg(windows)]
fn file_identity(file: &fs::File) -> std::io::Result<(u64, u64)> {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION},
    };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // The borrowed file stays open throughout the call.
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }
        .map_err(|_| std::io::Error::last_os_error())?;
    Ok((
        info.dwVolumeSerialNumber as u64,
        ((info.nFileIndexHigh as u64) << 32) | info.nFileIndexLow as u64,
    ))
}

struct Receipt {
    record: Record,
    path: PathBuf,
    identity: Handle,
    remembered: bool,
}

impl Receipt {
    fn load(state: &HostSharedState, session: &Session, key: &str) -> Option<Self> {
        let index = record_path(&state.paths, session, key);
        let unsynced = state
            .downloads
            .lock()
            .unwrap()
            .unsynced
            .get(&index)
            .cloned();
        let remembered = unsynced.is_none();
        let record = unsynced.or_else(|| serde_json::from_slice(&fs::read(index).ok()?).ok())?;
        if !valid_name(&record.name) {
            return None;
        }
        let path = download_dir(&state.paths)?.join(&record.name);
        let meta = fs::symlink_metadata(&path).ok()?;
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                return None;
            }
        }
        if !meta.is_file() || meta.modified().ok()? != record.modified {
            return None;
        }
        let identity = Handle::from_path(&path).ok()?;
        if file_identity(identity.as_file()).ok()? != record.identity {
            return None;
        }
        Some(Self {
            record,
            path,
            identity,
            remembered,
        })
    }

    fn reply(&self) -> Value {
        json!({"download_id":self.record.id, "file_name":self.record.name,
            "path":self.path,"can_open":self.can_open(),"remembered":self.remembered})
    }

    fn can_open(&self) -> bool {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if self
                .identity
                .as_file()
                .metadata()
                .is_ok_and(|m| m.permissions().mode() & 0o111 != 0)
            {
                return false;
            }
        }
        let extension = self
            .path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        const OPENABLE: &[&str] = &[
            "pdf", "txt", "md", "csv", "docx", "xlsx", "pptx", "png", "jpeg", "jpg", "webp", "gif",
            "heic", "mp4", "mov", "m4v", "webm", "mp3", "wav", "m4a",
        ];
        OPENABLE.contains(&extension.as_str()) && marked(self.identity.as_file(), &self.path)
    }
}

pub(super) async fn status(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<Status>,
) -> Reply {
    let session = Session::snapshot(&state, &headers, body.context_epoch)?;
    if body.paths.len() > 128 || body.paths.iter().any(|p| !valid_source(p)) {
        return Err(error("download_invalid"));
    }
    session.authenticate(&state, &headers).await?;
    tokio::task::spawn_blocking(move || {
        let mut items = Vec::new();
        for source in body.paths {
            let mut item = json!({"source":source});
            let progress = state
                .downloads
                .lock()
                .unwrap()
                .pending
                .iter()
                .find(|((epoch, _), t)| *epoch == session.epoch && t.source == source)
                .map(|(_, t)| (t.received, t.total));
            if let Some((received, total)) = progress {
                item["received"] = json!(received);
                if let Some(total) = total {
                    item["total"] = json!(total);
                }
            } else if let Some(receipt) =
                Receipt::load(&state, &session, &sha256_hex(source.as_bytes()))
            {
                item["file"] = receipt.reply();
            }
            items.push(item);
        }
        session.current(&state, || Ok(Json(json!({"items":items}))))
    })
    .await
    .map_err(|_| error("download_changed"))?
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Preview {
    context_epoch: u64,
    path: String,
    download_id: String,
    kind: String,
}

/// Read the same file handle whose identity was checked, never a caller-supplied local path.
pub(super) async fn preview(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<Preview>,
) -> Result<Response, Response> {
    let session = Session::snapshot(&state, &headers, body.context_epoch)?;
    if !valid_source(&body.path) {
        return Err(error("download_invalid"));
    }
    let limit: u64 = match body.kind.as_str() {
        "text" => 512 * 1024,
        "pdf" => 25 * 1024 * 1024,
        "excel" => 16 * 1024 * 1024,
        "html" => 10 * 1024 * 1024,
        _ => return Err(error("download_invalid")),
    };
    session.authenticate(&state, &headers).await?;
    tokio::task::spawn_blocking(move || {
        use std::io::Read;
        let key = sha256_hex(body.path.as_bytes());
        let receipt = Receipt::load(&state, &session, &key)
            .filter(|r| r.record.id == body.download_id)
            .ok_or_else(|| error("download_changed"))?;
        let file = receipt.identity.as_file();
        let len = file
            .metadata()
            .map_err(|_| error("download_changed"))?
            .len();
        if len > limit && body.kind != "text" {
            return Ok(StatusCode::PAYLOAD_TOO_LARGE.into_response());
        }
        // A single extra byte tells the existing UTF-8 decoder to trim at a safe boundary.
        let mut bytes = Vec::with_capacity(len.min(limit + 1) as usize);
        file.take(limit + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| error("download_changed"))?;
        if bytes.len() as u64 != len.min(limit + 1) {
            return Err(error("download_changed"));
        }
        session.current(&state, || {
            Ok((
                [
                    ("cache-control", "private, no-store"),
                    ("x-content-type-options", "nosniff"),
                    ("content-type", "application/octet-stream"),
                    ("x-crewden-file-size", &len.to_string()),
                ],
                bytes,
            )
                .into_response())
        })
    })
    .await
    .map_err(|_| error("download_changed"))?
}

pub(super) async fn act(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<Action>,
) -> Reply {
    let session = Session::snapshot(&state, &headers, body.context_epoch)?;
    session.authenticate(&state, &headers).await?;
    let reveal = match body.action.as_str() {
        "open" => false,
        "reveal" => true,
        _ => return Err(error("download_invalid")),
    };
    if body.download_id.len() != 96 || !body.download_id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(error("download_changed"));
    }
    tokio::task::spawn_blocking(move || {
        let receipt = Receipt::load(&state, &session, &body.download_id[..64])
            .filter(|r| r.record.id == body.download_id)
            .ok_or_else(|| error("download_changed"))?;
        session.current(&state, || {
            if !reveal && !receipt.can_open() {
                return Err(error("download_open_blocked"));
            }
            launch(receipt.path.to_str().unwrap(), reveal)
        })
    })
    .await
    .map_err(|_| error("desktop_launch_failed"))?
}

#[cfg(target_os = "macos")]
fn mark(file: &fs::File, _: &Path) {
    use std::os::fd::AsRawFd;
    let marker = format!("0083;{:x};Crewden;{}", now_secs(), uuid::Uuid::new_v4());
    // A failed write still permits revealing, never opening, the saved file.
    unsafe {
        libc::fsetxattr(
            file.as_raw_fd(),
            c"com.apple.quarantine".as_ptr(),
            marker.as_ptr().cast(),
            marker.len(),
            0,
            0,
        );
    }
}

#[cfg(target_os = "macos")]
fn marked(file: &fs::File, _: &Path) -> bool {
    use std::os::fd::AsRawFd;
    let mut marker = [0u8; 256];
    let size = unsafe {
        libc::fgetxattr(
            file.as_raw_fd(),
            c"com.apple.quarantine".as_ptr(),
            marker.as_mut_ptr().cast(),
            marker.len(),
            0,
            0,
        )
    };
    size > 5 && marker.starts_with(b"0083;")
}

#[cfg(windows)]
const ZONE: &[u8] = b"[ZoneTransfer]\r\nZoneId=3\r\n";

#[cfg(windows)]
fn mark(_: &fs::File, path: &Path) {
    let _ = fs::write(format!("{}:Zone.Identifier", path.display()), ZONE);
}

#[cfg(windows)]
fn marked(_: &fs::File, path: &Path) -> bool {
    use std::io::Read;
    let mut data = [0u8; ZONE.len()];
    fs::File::open(format!("{}:Zone.Identifier", path.display()))
        .and_then(|mut f| f.read_exact(&mut data))
        .is_ok()
        && data == ZONE
}

#[cfg(not(any(target_os = "macos", windows)))]
fn mark(_: &fs::File, _: &Path) {}
#[cfg(not(any(target_os = "macos", windows)))]
fn marked(_: &fs::File, _: &Path) -> bool {
    false
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Mail {
    context_epoch: u64,
    url: String,
}

fn mail_url(raw: &str) -> Option<String> {
    if raw.len() > 8192
        || !raw.get(..7)?.eq_ignore_ascii_case("mailto:")
        || raw.contains('#')
        || raw.chars().any(char::is_control)
    {
        return None;
    }
    let (recipient, query) = raw[7..].split_once('?').unwrap_or((&raw[7..], ""));
    let address = percent_decode_ascii(recipient);
    let (local, domain) = address.split_once('@')?;
    if local.is_empty()
        || local.len() > 64
        || local.starts_with('.')
        || local.ends_with('.')
        || local.contains("..")
        || !local
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b".-_+".contains(&c))
        || domain.len() > 253
        || domain.split('.').any(|part| {
            part.is_empty()
                || part.len() > 63
                || part.starts_with('-')
                || part.ends_with('-')
                || !part.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
        })
    {
        return None;
    }
    let mut result = format!("mailto:{address}");
    let mut seen = Vec::new();
    for pair in query.split('&').filter(|p| !p.is_empty()) {
        let (key, value) = pair.split_once('=')?;
        let key = key.to_ascii_lowercase();
        let value = percent_decode_ascii(value);
        if !matches!(key.as_str(), "subject" | "body")
            || seen.contains(&key)
            || value.chars().any(char::is_control)
            || percent_decode_ascii(&value).chars().any(char::is_control)
        {
            return None;
        }
        result.push(if seen.is_empty() { '?' } else { '&' });
        result.push_str(&key);
        result.push('=');
        result.push_str(
            &url::form_urlencoded::byte_serialize(value.as_bytes())
                .collect::<String>()
                .replace('+', "%20"),
        );
        seen.push(key);
    }
    Some(result)
}

pub(super) async fn open_mail(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(body): Json<Mail>,
) -> Reply {
    let session = Session::snapshot(&state, &headers, body.context_epoch)?;
    let url = mail_url(&body.url).ok_or_else(|| error("mail_invalid"))?;
    session.authenticate(&state, &headers).await?;
    tokio::task::spawn_blocking(move || session.current(&state, || launch(&url, false)))
        .await
        .map_err(|_| error("desktop_launch_failed"))?
}

fn launch(target: &str, reveal: bool) -> Reply {
    #[cfg(target_os = "macos")]
    let accepted = {
        let mut command = std::process::Command::new("/usr/bin/open");
        if reveal {
            command.arg("-R");
        }
        command.arg(target).status().is_ok_and(|s| s.success())
    };
    #[cfg(windows)]
    let accepted = {
        use windows::{
            core::{w, HSTRING, PCWSTR},
            Win32::{
                System::SystemInformation::GetWindowsDirectoryW,
                UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
            },
        };
        let (file, params) = if reveal {
            let mut dir = [0u16; 260];
            let len = unsafe { GetWindowsDirectoryW(Some(&mut dir)) } as usize;
            if len == 0 || len >= dir.len() {
                return Err(error("desktop_launch_failed"));
            }
            (
                HSTRING::from(format!(
                    "{}\\explorer.exe",
                    String::from_utf16_lossy(&dir[..len])
                )),
                HSTRING::from(format!("/select,\"{target}\"")),
            )
        } else {
            (HSTRING::from(target), HSTRING::new())
        };
        let instance = unsafe {
            ShellExecuteW(
                None,
                w!("open"),
                &file,
                &params,
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        instance.0 as isize > 32
    };
    #[cfg(not(any(target_os = "macos", windows)))]
    let accepted = false;
    if !accepted {
        return Err(error("desktop_launch_failed"));
    }
    Ok(Json(json!({"ok":true})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_records_follow_team_and_account_across_sessions() {
        let root = tempfile::tempdir().unwrap();
        let paths = DesktopPaths::resolve(&crate::config::DesktopCliOptions {
            isolated_root: Some(root.path().to_owned()),
            ..Default::default()
        })
        .unwrap();
        let mut session = Session {
            key: "team-a".into(),
            user: "person".into(),
            epoch: 1,
            origin: "localhost".into(),
        };
        let original = record_path(&paths, &session, "resource");
        session.epoch += 1;
        assert_eq!(record_path(&paths, &session, "resource"), original);
        session.user = "other".into();
        assert_ne!(record_path(&paths, &session, "resource"), original);
        session.user = "person".into();
        session.key = "team-b".into();
        assert_ne!(record_path(&paths, &session, "resource"), original);
    }

    #[test]
    fn only_original_im_resources_and_safe_basenames() {
        assert!(valid_source("/im/v1/conversations/c-1/images/i_2"));
        assert!(valid_source("/im/v1/conversations/c-1/attachments/file2"));
        for path in [
            "https://elsewhere.invalid/im/v1/conversations/c/images/i",
            "/im/v1/conversations/c/images/..",
            "/im/v1/conversations/c/images/i?x=1",
            "/im/v1/conversations/c/attachments/a/video-stream",
            "/im/v1/conversations/%2e/images/i",
            "/im/v1/auth/me",
        ] {
            assert!(!valid_source(path), "{path}");
        }
        for name in [
            "../a",
            "a\\b",
            "data:stream",
            "a*",
            "CON.txt",
            "con .txt",
            "COM1",
            "NUL",
            "LPT².ini",
            "a.",
            "..",
            ".hidden",
            "a\u{202e}exe.pdf",
        ] {
            assert!(!valid_name(name), "{name}");
        }
    }

    #[test]
    fn only_mail_composition_fields_are_forwarded() {
        let normal = "mailto:team+docs@example.org?subject=Draft%20review&body=A%26B";
        assert_eq!(mail_url(normal).as_deref(), Some(normal));
        assert_eq!(
            mail_url("MAILTO:a%40example.org?Subject=你好").unwrap(),
            "mailto:a@example.org?subject=%E4%BD%A0%E5%A5%BD"
        );
        for url in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "mailto://a@b.com",
            "mailto:a",
            "mailto:a@b.com?bcc=x@y.com",
            "mailto:a@b.com?attach=file:///x",
            "mailto:a@b.com?subject=A%0Ab",
            "mailto:a@b.com?body=A%250db",
            "mailto:a@b.com?subject=a&subject=b",
            "mailto:%22a@b.com",
            "mailto:a@b.com\0",
        ] {
            assert_eq!(mail_url(url), None, "{url}");
        }
    }
}
