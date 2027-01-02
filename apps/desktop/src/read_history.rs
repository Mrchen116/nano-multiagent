//! The resident desktop host is the only writer of these bounded, disposable snapshots.
use crate::config::{random_hex_token, sha256_hex};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{self, ErrorKind, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

const LIMIT: u64 = 32_000_000;
const CHATS: usize = 20;
const ROWS: usize = 50;
const TEMP: &str = ".writing";


#[derive(Clone, Copy, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Role {
    Member,
    Visitor,
    Observer,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum SenderType {
    User,
    Agent,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Entry {
    id: String,
    root_id: Option<String>,
    author: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    sender_user_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sender_type: Option<SenderType>,
    text: String,
    created_at: String,
    position: i64,
}

#[derive(Deserialize)]
pub(crate) struct ReadRequest {
    pub generation: String,
    pub conversation_id: String,
    pub root_id: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct WriteRequest {
    pub generation: String,
    #[serde(flatten)]
    pub action: Action,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub(crate) enum Action {
    Read {
        conversation_id: String,
        title: String,
        role: Role,
        revision: u64,
        messages: Vec<Entry>,
    },
    Touch {
        conversation_id: String,
        message_ids: Vec<String>,
    },
    Reconcile {
        conversation_id: String,
        role: Role,
        revision: u64,
        dissolved: bool,
        queried_ids: Vec<String>,
        messages: Vec<Entry>,
    },
    Suspend {
        conversation_id: String,
    },
    Forget {
        conversation_id: String,
        message_id: Option<String>,
    },
    Clear,
    ForgetOrigin,
}

#[derive(Clone, Serialize, Deserialize)]
struct Row {
    id: String,
    root_id: Option<String>,
    author: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    sender_user_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sender_type: Option<SenderType>,
    created_at: String,
    position: i64,
    seen: u64,
    start: u32,
    len: u32,
    preview: String,
}

#[derive(Clone, Serialize, Deserialize)]
struct Header {
    conversation_id: String,
    title: String,
    role: Role,
    revision: u64,
    suspended: bool,
    rows: Vec<Row>,
}

#[derive(Serialize)]
pub(crate) struct Topic {
    root_id: String,
    created_at: String,
    preview: String,
}

#[derive(Serialize)]
pub(crate) struct Conversation {
    conversation_id: String,
    title: String,
    role: Role,
    revision: u64,
    suspended: bool,
    message_ids: Vec<String>,
    topics: Vec<Topic>,
}

impl Header {
    fn recent(&self) -> u64 {
        self.rows.iter().map(|row| row.seen).max().unwrap_or(0)
    }

    fn topics(&self) -> Vec<Topic> {
        // Rows are stored in server timeline order. Take the last retained reply in each topic.
        let mut roots = HashSet::new();
        self.rows
            .iter()
            .rev()
            .filter_map(|row| {
                let root = row.root_id.as_ref()?;
                roots.insert(root).then(|| Topic {
                    root_id: root.clone(),
                    preview: row.preview.clone(),
                    created_at: row.created_at.clone(),
                })
            })
            .collect()
    }

    fn summary(&self) -> Conversation {
        Conversation {
            conversation_id: self.conversation_id.clone(),
            title: self.title.clone(),
            role: self.role,
            revision: self.revision,
            suspended: self.suspended,
            message_ids: self.rows.iter().map(|r| r.id.clone()).collect(),
            topics: if self.suspended {
                vec![]
            } else {
                self.topics()
            },
        }
    }
}

#[derive(Clone)]
struct Snapshot {
    file: PathBuf,
    header: Header,
    data_start: u64,
    size: u64,
}

fn invalid(detail: &str) -> io::Error {
    io::Error::new(ErrorKind::InvalidData, detail)
}
fn round_up(n: u64, block: u64) -> u64 {
    n.div_ceil(block) * block
}

#[cfg(windows)]
fn fs_path(path: &Path) -> std::borrow::Cow<'_, Path> {
    use std::borrow::Cow;
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStrExt;
    use std::path::{Component, Prefix};
    let raw = path.as_os_str();
    let utf16_len = raw.encode_wide().count();
    if utf16_len <= 240 || raw.to_string_lossy().starts_with(r"\\?\") {
        return Cow::Borrowed(path);
    }
    let mut prefix_str: Option<OsString> = None;
    let mut parts: Vec<OsString> = Vec::new();
    for comp in path.components() {
        match comp {
            Component::Prefix(p) => match p.kind() {
                Prefix::Verbatim(_) | Prefix::VerbatimUNC(..) | Prefix::VerbatimDisk(_) => {
                    return Cow::Borrowed(path);
                }
                Prefix::Disk(drive) => {
                    prefix_str = Some(OsString::from(format!(r"\\?\{}:", drive as char)));
                }
                Prefix::UNC(server, share) => {
                    let mut pfx = OsString::from(r"\\?\UNC\");
                    pfx.push(server);
                    pfx.push("\\");
                    pfx.push(share);
                    prefix_str = Some(pfx);
                }
                Prefix::DeviceNS(_) => return Cow::Borrowed(path),
            },
            Component::RootDir | Component::CurDir => {}
            Component::ParentDir => {
                parts.pop();
            }
            Component::Normal(seg) => parts.push(seg.to_os_string()),
        }
    }
    let Some(mut out) = prefix_str else {
        return Cow::Borrowed(path);
    };
    for part in parts {
        out.push("\\");
        out.push(part);
    }
    Cow::Owned(PathBuf::from(out))
}

#[cfg(not(windows))]
fn fs_path(path: &Path) -> std::borrow::Cow<'_, Path> {
    std::borrow::Cow::Borrowed(path)
}

#[cfg(unix)]
fn allocated(path: &Path) -> io::Result<u64> {
    use std::os::unix::fs::MetadataExt;
    let m = path.metadata()?;
    Ok(m.len().max(m.blocks() * 512))
}

#[cfg(unix)]
fn allocation_unit(path: &Path) -> io::Result<u64> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let name = CString::new(path.as_os_str().as_bytes())?;
    let mut info = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    if unsafe { libc::statvfs(name.as_ptr(), info.as_mut_ptr()) } != 0 {
        return Err(io::Error::last_os_error());
    }
    let unit = unsafe { info.assume_init() }.f_frsize as u64;
    if unit == 0 {
        return Err(invalid("invalid filesystem allocation unit"));
    }
    Ok(unit)
}

#[cfg(windows)]
mod volume {
    use super::*;
    use std::ffi::c_void;
    use std::os::windows::{ffi::OsStrExt, io::AsRawHandle};
    #[repr(C)]
    struct StandardInfo {
        allocation: i64,
        eof: i64,
        links: u32,
        delete_pending: u8,
        directory: u8,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetFileInformationByHandleEx(
            h: *mut c_void,
            class: i32,
            info: *mut c_void,
            length: u32,
        ) -> i32;
        fn GetVolumePathNameW(path: *const u16, volume: *mut u16, length: u32) -> i32;
        fn GetDiskFreeSpaceW(
            volume: *const u16,
            sectors: *mut u32,
            bytes: *mut u32,
            free: *mut u32,
            total: *mut u32,
        ) -> i32;
    }
    pub(super) fn allocated(path: &Path) -> io::Result<u64> {
        let file = File::open(fs_path(path))?;
        let mut info = std::mem::MaybeUninit::<StandardInfo>::uninit();
        // FILE_INFO_BY_HANDLE_CLASS::FileStandardInfo = 1.
        if unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle(),
                1,
                info.as_mut_ptr().cast(),
                std::mem::size_of::<StandardInfo>() as u32,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        let info = unsafe { info.assume_init() };
        Ok(info.allocation.max(info.eof) as u64)
    }
    pub(super) fn allocation_unit(path: &Path) -> io::Result<u64> {
        let resolved = fs_path(path);
        let wide: Vec<_> = resolved.as_os_str().encode_wide().chain(Some(0)).collect();
        let mut volume = vec![0_u16; 32768];
        let (mut sectors, mut bytes, mut free, mut total) = (0, 0, 0, 0);
        if unsafe { GetVolumePathNameW(wide.as_ptr(), volume.as_mut_ptr(), volume.len() as u32) }
            == 0
            || unsafe {
                GetDiskFreeSpaceW(
                    volume.as_ptr(),
                    &mut sectors,
                    &mut bytes,
                    &mut free,
                    &mut total,
                )
            } == 0
        {
            return Err(io::Error::last_os_error());
        }
        let unit = u64::from(sectors) * u64::from(bytes);
        if unit == 0 {
            return Err(invalid("invalid filesystem allocation unit"));
        }
        Ok(unit)
    }
}
#[cfg(windows)]
use volume::{allocated, allocation_unit};

fn private_file(path: &Path) -> io::Result<File> {
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.open(fs_path(path))
}

fn remove(path: &Path) -> io::Result<()> {
    match fs::remove_file(fs_path(path)) {
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

impl Snapshot {
    fn open(file: PathBuf) -> io::Result<Self> {
        let size = allocated(&file)?;
        if size > LIMIT {
            return Err(invalid("oversized history file"));
        }
        let mut handle = File::open(fs_path(&file))?;
        let mut prefix = [0; 4];
        handle.read_exact(&mut prefix)?;
        let len = u32::from_le_bytes(prefix) as usize;
        if len as u64 + 4 > handle.metadata()?.len() {
            return Err(invalid("invalid history header"));
        }
        let header: Header = serde_json::from_reader((&mut handle).take(len as u64))?;
        let data_start = 4 + len as u64;
        let end = handle.metadata()?.len() - data_start;
        if header.rows.len() > ROWS
            || header
                .rows
                .iter()
                .any(|r| u64::from(r.start) + u64::from(r.len) > end)
        {
            return Err(invalid("invalid history row offsets"));
        }
        Ok(Self {
            file,
            header,
            data_start,
            size,
        })
    }

    fn entries(&self, filter: impl Fn(&Row) -> bool) -> io::Result<Vec<(Entry, u64)>> {
        let mut file = File::open(fs_path(&self.file))?;
        self.header
            .rows
            .iter()
            .filter(|r| filter(r))
            .map(|r| {
                file.seek(SeekFrom::Start(self.data_start + u64::from(r.start)))?;
                let mut text = vec![0; r.len as usize];
                file.read_exact(&mut text)?;
                let text = String::from_utf8(text).map_err(|_| invalid("invalid message text"))?;
                Ok((
                    Entry {
                        id: r.id.clone(),
                        root_id: r.root_id.clone(),
                        author: r.author.clone(),
                        sender_user_id: r.sender_user_id.clone(),
                        sender_type: r.sender_type,
                        text,
                        created_at: r.created_at.clone(),
                        position: r.position,
                    },
                    r.seen,
                ))
            })
            .collect()
    }

    fn texts_match(&self, entries: &[&Entry]) -> io::Result<bool> {
        let mut file = File::open(fs_path(&self.file))?;
        let mut buf = Vec::new();
        for entry in entries {
            let Some(row) = self.header.rows.iter().find(|r| r.id == entry.id) else {
                return Ok(false);
            };
            buf.resize(row.len as usize, 0);
            file.seek(SeekFrom::Start(self.data_start + u64::from(row.start)))?;
            file.read_exact(&mut buf)?;
            if buf.as_slice() != entry.text.as_bytes() {
                return Ok(false);
            }
        }
        Ok(true)
    }
}

struct IndexCache {
    files: Vec<Snapshot>,
    total_size: u64,
    max_clock: u64,
    dir_modified: Option<SystemTime>,
}

pub(crate) struct Store {
    dir: PathBuf,
    token: String,
    // Retain a failed deletion intent in memory if the volume could not even create its marker.
    pending: Option<String>,
    index: Option<IndexCache>,
    #[cfg(test)]
    inventory_scans: usize,
    #[cfg(test)]
    file_writes: usize,
}

pub(crate) struct Scope {
    origin: String,
    prefix: String,
    legacy_prefix: String,
}

impl Scope {
    pub fn new(origin: &str, user: &str) -> Self {
        let origin_hash = sha256_hex(origin.as_bytes());
        let user_hash = sha256_hex(user.as_bytes());
        // DEC-W01: compact `<origin16>.<user16>.<conv24>.chat` (63 chars) avoids Windows MAX_PATH.
        let origin = format!("{}.", &origin_hash[..16]);
        let prefix = format!("{}{}.", origin, &user_hash[..16]);
        let legacy_prefix = format!("{origin_hash}.{user_hash}.");
        Self {
            origin,
            prefix,
            legacy_prefix,
        }
    }
    fn filename(&self, conversation: &str) -> String {
        format!(
            "{}{}.chat",
            self.prefix,
            &sha256_hex(conversation.as_bytes())[..24]
        )
    }
    fn legacy_filename(&self, conversation: &str) -> String {
        format!(
            "{}{}.chat",
            self.legacy_prefix,
            sha256_hex(conversation.as_bytes())
        )
    }
}

fn segment_matches(a: &str, b: &str) -> bool {
    !a.is_empty() && !b.is_empty() && (a.starts_with(b) || b.starts_with(a))
}

/// Match both compact 63-char (`<16>.<16>.<24>.chat`) and legacy 199-char (`<64>.<64>.<64>.chat`)
/// history filenames against origin, identity, conversation, or empty-string prefixes.
fn matches_history_prefix(file_name: &str, prefix: &str) -> bool {
    let Some(stem) = file_name.strip_suffix(".chat") else {
        return false;
    };
    if prefix.is_empty() || file_name.starts_with(prefix) {
        return true;
    }
    let mut f_parts = stem.split('.');
    let (Some(fo), Some(fu), Some(fc), None) =
        (f_parts.next(), f_parts.next(), f_parts.next(), f_parts.next())
    else {
        return false;
    };
    if let Some(p_stem) = prefix.strip_suffix(".chat") {
        let mut p_parts = p_stem.split('.');
        matches!(
            (p_parts.next(), p_parts.next(), p_parts.next(), p_parts.next()),
            (Some(po), Some(pu), Some(pc), None)
                if segment_matches(fo, po) && segment_matches(fu, pu) && segment_matches(fc, pc)
        )
    } else if let Some(trimmed) = prefix.strip_suffix('.') {
        let mut p_parts = trimmed.split('.');
        match (p_parts.next(), p_parts.next(), p_parts.next()) {
            (Some(po), None, None) => segment_matches(fo, po),
            (Some(po), Some(pu), None) => segment_matches(fo, po) && segment_matches(fu, pu),
            _ => false,
        }
    } else {
        false
    }
}

fn effective_id_order<'a>(rows: &[Row], ids: impl DoubleEndedIterator<Item = &'a str>) -> Vec<&'a str> {
    let existing: HashSet<&str> = rows.iter().map(|r| r.id.as_str()).collect();
    let mut seen = HashSet::new();
    let mut order = Vec::new();
    for id in ids.rev() {
        if existing.contains(id) && seen.insert(id) {
            order.push(id);
        }
    }
    order.reverse();
    order
}

fn seen_order_unchanged(rows: &[Row], effective_ids: &[&str]) -> bool {
    if effective_ids.is_empty() {
        return true;
    }
    let effective_set: HashSet<&str> = effective_ids.iter().copied().collect();
    let max_untouched = rows
        .iter()
        .filter(|r| !effective_set.contains(r.id.as_str()))
        .map(|r| r.seen)
        .max()
        .unwrap_or(0);
    let mut prev = max_untouched;
    for id in effective_ids {
        let Some(seen) = rows.iter().find(|r| r.id == *id).map(|r| r.seen) else {
            return false;
        };
        if seen <= prev {
            return false;
        }
        prev = seen;
    }
    true
}

fn is_strictly_most_recent(files: &[Snapshot], idx: usize) -> bool {
    idx == 0 && (files.len() == 1 || files[0].header.recent() > files[1].header.recent())
}

fn row_matches_entry_metadata(row: &Row, entry: &Entry) -> bool {
    row.id == entry.id
        && row.root_id == entry.root_id
        && row.author == entry.author
        && row.sender_user_id == entry.sender_user_id
        && row.sender_type == entry.sender_type
        && row.created_at == entry.created_at
        && row.position == entry.position
        && row.len as usize == entry.text.len()
}

fn find_conversation_index(
    files: &[Snapshot],
    filename: &str,
    legacy_filename: &str,
) -> Option<usize> {
    files
        .iter()
        .position(|s| s.file.file_name().and_then(|n| n.to_str()) == Some(filename))
        .or_else(|| {
            files
                .iter()
                .position(|s| s.file.file_name().and_then(|n| n.to_str()) == Some(legacy_filename))
        })
}

impl Store {
    pub fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            token: random_hex_token(16),
            pending: None,
            index: None,
            #[cfg(test)]
            inventory_scans: 0,
            #[cfg(test)]
            file_writes: 0,
        }
    }

    pub fn generation(&self, epoch: u64, scope: &Scope) -> String {
        format!("{}.{}.{}", self.token, epoch, scope.prefix)
    }

    fn invalidate(&mut self) {
        self.token = random_hex_token(16);
    }

    fn invalidate_index(&mut self) {
        self.index = None;
    }

    fn current_dir_modified(&self) -> Option<SystemTime> {
        fs::metadata(fs_path(&self.dir))
            .ok()
            .and_then(|m| m.modified().ok())
    }

    fn rebuild_index_from(&mut self, mut files: Vec<Snapshot>) {
        files.sort_by_key(|file| std::cmp::Reverse(file.header.recent()));
        let total_size = files.iter().map(|s| s.size).sum();
        let max_clock = files.first().map(|s| s.header.recent()).unwrap_or(0);
        let dir_modified = self.current_dir_modified();
        self.index = Some(IndexCache {
            files,
            total_size,
            max_clock,
            dir_modified,
        });
    }

    fn ensure_dir(&self) -> io::Result<()> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(&self.dir)
        }
        #[cfg(not(unix))]
        {
            fs::create_dir_all(fs_path(&self.dir))
        }
    }

    fn erase_matching(&self, prefix: &str) -> io::Result<()> {
        for item in fs::read_dir(fs_path(&self.dir))? {
            let item = item?;
            let name = item.file_name();
            if matches_history_prefix(&name.to_string_lossy(), prefix) {
                remove(&item.path())?;
            }
        }
        Ok(())
    }

    // Keep the intent beside the cache directory. A damaged or read-only cache must
    // not prevent revoking access while the host's profile remains writable.
    fn marker(&self) -> PathBuf {
        self.dir.with_extension("deleting")
    }

    fn mark(&mut self, prefix: &str) -> io::Result<()> {
        let marker = self.marker();
        if self.pending.as_deref() == Some(prefix) && fs_path(&marker).exists() {
            return Ok(());
        }
        self.pending = Some(prefix.to_owned());
        let mut file = match private_file(&marker) {
            Err(e) if e.kind() == ErrorKind::AlreadyExists => OpenOptions::new()
                .write(true)
                .truncate(true)
                .open(fs_path(&marker))?,
            result => result?,
        };
        // An empty or partially written marker is recovered by clearing all histories.
        file.write_all(&serde_json::to_vec(prefix)?)?;
        file.sync_all()
    }

    fn unmark(&mut self) -> io::Result<()> {
        remove(&self.marker())?;
        self.pending = None;
        Ok(())
    }

    fn recover(&mut self) -> io::Result<()> {
        match fs::metadata(fs_path(&self.dir)) {
            Err(e) if e.kind() == ErrorKind::NotFound => {
                self.invalidate_index();
                return self.unmark();
            }
            Ok(meta) if !meta.is_dir() => {
                self.invalidate_index();
                return Err(io::Error::new(
                    ErrorKind::NotADirectory,
                    "history cache path is not a directory",
                ));
            }
            Err(e) => {
                self.invalidate_index();
                return Err(e);
            }
            Ok(_) => {}
        }
        let temp = self.dir.join(TEMP);
        if fs_path(&temp).exists() {
            self.invalidate_index();
            remove(&temp)?;
        }
        match fs::read(fs_path(&self.marker())) {
            Ok(bytes) => {
                self.invalidate_index();
                let prefix: String = serde_json::from_slice(&bytes).unwrap_or_default();
                self.erase_matching(&prefix)?;
                self.unmark()
            }
            Err(e) if e.kind() == ErrorKind::NotFound => {
                if let Some(prefix) = self.pending.clone() {
                    self.invalidate_index();
                    self.mark(&prefix)?;
                    self.erase_matching(&prefix)?;
                    self.unmark()?;
                }
                Ok(())
            }
            Err(e) => {
                self.invalidate_index();
                Err(e)
            }
        }
    }

    fn inventory(&mut self) -> io::Result<Vec<Snapshot>> {
        #[cfg(test)]
        {
            self.inventory_scans += 1;
        }
        let mut list = Vec::new();
        let entries = match fs::read_dir(fs_path(&self.dir)) {
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(list),
            result => result?,
        };
        for e in entries {
            let path = e?.path();
            if path.extension().is_some_and(|e| e == "chat") {
                match Snapshot::open(path.clone()) {
                    Ok(snapshot) => list.push(snapshot),
                    Err(e)
                        if matches!(
                            e.kind(),
                            ErrorKind::InvalidData | ErrorKind::UnexpectedEof | ErrorKind::Other
                        ) =>
                    {
                        remove(&path)?
                    }
                    Err(e) => return Err(e),
                }
            }
        }
        list.sort_by_key(|file| std::cmp::Reverse(file.header.recent()));
        Ok(list)
    }

    fn ensure_index(&mut self) -> io::Result<&IndexCache> {
        let dir_modified = self.current_dir_modified();
        let valid = match &self.index {
            Some(cache) if cache.dir_modified.is_some() => cache.dir_modified == dir_modified,
            Some(cache) if cache.files.is_empty() && dir_modified.is_none() => {
                !fs_path(&self.dir).exists()
            }
            _ => false,
        };
        if !valid {
            let files = self.inventory()?;
            self.rebuild_index_from(files);
        }
        Ok(self.index.as_ref().expect("index populated"))
    }

    /// Count physical usage independently of opening a damaged snapshot or completing a deletion.
    pub fn usage(&self) -> io::Result<u64> {
        let mut total = match allocated(&self.marker()) {
            Ok(size) => size,
            Err(e) if e.kind() == ErrorKind::NotFound => 0,
            Err(e) => return Err(e),
        };
        let entries = match fs::read_dir(fs_path(&self.dir)) {
            Ok(entries) => entries,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(total),
            Err(e) if e.kind() == ErrorKind::NotADirectory => return Ok(total + allocated(&self.dir)?),
            Err(e) => return Err(e),
        };
        for entry in entries { total += allocated(&entry?.path())?; }
        Ok(total)
    }

    pub fn state(&mut self, scope: &Scope) -> io::Result<(u64, Vec<Conversation>)> {
        self.recover()?;
        let cache = self.ensure_index()?;
        let total = cache.total_size;
        let active = cache
            .files
            .iter()
            .filter(|s| {
                s.file
                    .file_name()
                    .is_some_and(|n| matches_history_prefix(&n.to_string_lossy(), &scope.prefix))
            })
            .map(|s| s.header.summary())
            .collect();
        Ok((total, active))
    }

    pub fn read(
        &mut self,
        scope: &Scope,
        id: &str,
        root: Option<&str>,
    ) -> io::Result<(Vec<Entry>, Vec<Topic>)> {
        self.recover()?;
        let primary_name = scope.filename(id);
        let (opened, used_legacy) = match Snapshot::open(self.dir.join(&primary_name)) {
            Err(e) if e.kind() == ErrorKind::NotFound => (
                Snapshot::open(self.dir.join(scope.legacy_filename(id))),
                true,
            ),
            other => (other, false),
        };
        if used_legacy {
            if let Some(cache) = &self.index {
                if cache.files.iter().any(|s| {
                    s.file.file_name().and_then(|n| n.to_str()) == Some(primary_name.as_str())
                }) {
                    self.invalidate_index();
                }
            }
        }
        let file = match opened {
            Ok(file) if !file.header.suspended => file,
            Ok(_) => return Ok((vec![], vec![])),
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok((vec![], vec![])),
            Err(e) => return Err(e),
        };
        let entries = file.entries(|r| r.root_id.as_deref() == root)?;
        Ok((
            entries.into_iter().map(|(entry, _)| entry).collect(),
            file.header.topics(),
        ))
    }

    pub fn forget_identity(&mut self, scope: &Scope) -> io::Result<()> {
        let result = self.erase(&scope.prefix);
        if result.is_err() { self.mark("")?; }
        result
    }

    pub fn forget_origin(&mut self, storage_key: &str) -> io::Result<()> {
        let origin_prefix = format!("{}.", &sha256_hex(storage_key.as_bytes())[..16]);
        let result = self.erase(&origin_prefix);
        if result.is_err() { self.mark("")?; }
        result
    }

    fn erase(&mut self, prefix: &str) -> io::Result<()> {
        self.invalidate();
        self.invalidate_index();
        self.recover()?;
        if !fs_path(&self.dir).exists() {
            return Ok(());
        }
        self.mark(prefix)?;
        self.erase_matching(prefix)?;
        self.unmark()
    }

    pub fn apply(&mut self, scope: &Scope, action: Action) -> io::Result<u64> {
        let intent = match &action {
            Action::Forget {conversation_id,..} | Action::Suspend {conversation_id}
            | Action::Reconcile {conversation_id,..} => Some(scope.filename(conversation_id)),
            Action::Clear => Some(String::new()),
            Action::ForgetOrigin => Some(scope.origin.clone()),
            _ => None,
        };
        if let Err(error) = self.recover() {
            if intent.is_some() { self.mark("")?; }
            return Err(error);
        }
        let marked = intent.filter(|_| fs_path(&self.dir).exists());
        if let Some(prefix) = &marked { self.mark(prefix)?; }
        let result = self.apply_ready(scope, action);
        if marked.is_some() && result.is_ok() { self.unmark()?; }
        result
    }

    fn apply_ready(&mut self, scope: &Scope, action: Action) -> io::Result<u64> {
        if matches!(action, Action::Clear) {
            self.erase("")?;
            return Ok(0);
        }
        if matches!(action, Action::ForgetOrigin) {
            self.erase(&scope.origin)?;
            return Ok(self.ensure_index()?.total_size);
        }
        let id = match &action {
            Action::Read {
                conversation_id, ..
            }
            | Action::Reconcile {
                conversation_id, ..
            }
            | Action::Touch {
                conversation_id, ..
            }
            | Action::Suspend { conversation_id }
            | Action::Forget {
                conversation_id, ..
            } => conversation_id,
            _ => unreachable!(),
        };
        let filename = scope.filename(id);
        let legacy_filename = scope.legacy_filename(id);
        let target = self.dir.join(&filename);

        // Fast-path idempotent no-op checks using the in-memory index before reading full bodies.
        let mut needs_reload = false;
        {
            let cache = self.ensure_index()?;
            let previous_total = cache.total_size;
            let current_idx = find_conversation_index(&cache.files, &filename, &legacy_filename);
            match &action {
                Action::Touch { message_ids, .. } => {
                    let Some(idx) = current_idx else {
                        return Ok(previous_total);
                    };
                    let current = &cache.files[idx];
                    if current.header.suspended {
                        return Ok(previous_total);
                    }
                    let effective = effective_id_order(
                        &current.header.rows,
                        message_ids.iter().map(String::as_str),
                    );
                    if effective.is_empty() {
                        return Ok(previous_total);
                    }
                    let is_canonical = current
                        .file
                        .file_name()
                        .and_then(|n| n.to_str())
                        == Some(filename.as_str());
                    if is_canonical
                        && is_strictly_most_recent(&cache.files, idx)
                        && seen_order_unchanged(&current.header.rows, &effective)
                    {
                        return Ok(previous_total);
                    }
                }
                Action::Read {
                    messages,
                    role,
                    title,
                    revision,
                    ..
                } => {
                    let valid_messages: Vec<&Entry> = messages
                        .iter()
                        .filter(|e| {
                            !e.id.is_empty()
                                && !e.text.trim().is_empty()
                                && entry_size(e) < LIMIT
                        })
                        .collect();
                    match current_idx {
                        None => {
                            if valid_messages.is_empty() {
                                return Ok(previous_total);
                            }
                        }
                        Some(idx) => {
                            let current = &cache.files[idx];
                            if current.header.suspended || *revision < current.header.revision {
                                return Ok(previous_total);
                            }
                            if *revision != current.header.revision || *role != current.header.role {
                                let old_size = current.size;
                                self.erase(&filename)?;
                                return Ok(previous_total - old_size);
                            }
                            let is_canonical = current
                                .file
                                .file_name()
                                .and_then(|n| n.to_str())
                                == Some(filename.as_str());
                            if valid_messages.is_empty()
                                && is_canonical
                                && current.header.title == *title
                            {
                                return Ok(previous_total);
                            }
                            if !valid_messages.is_empty()
                                && is_canonical
                                && current.header.title == *title
                                && is_strictly_most_recent(&cache.files, idx)
                                && valid_messages.iter().all(|e| {
                                    current
                                        .header
                                        .rows
                                        .iter()
                                        .find(|r| r.id == e.id)
                                        .is_some_and(|r| row_matches_entry_metadata(r, e))
                                })
                            {
                                let effective = effective_id_order(
                                    &current.header.rows,
                                    valid_messages.iter().map(|e| e.id.as_str()),
                                );
                                if seen_order_unchanged(&current.header.rows, &effective) {
                                    match current.texts_match(&valid_messages) {
                                        Ok(true) => return Ok(previous_total),
                                        Ok(false) => {}
                                        Err(e) if e.kind() == ErrorKind::NotFound => {
                                            needs_reload = true;
                                        }
                                        Err(e) => return Err(e),
                                    }
                                }
                            }
                        }
                    }
                }
                _ => {}
            }
        }
        if needs_reload {
            self.invalidate_index();
        }

        let (mut files, previous_total, mut clock, current, loaded_rows) = loop {
            let had_cache = self.index.is_some();
            let cache = self.ensure_index()?;
            let previous_total = cache.total_size;
            let clock = cache.max_clock;
            let mut files = cache.files.clone();
            let current = find_conversation_index(&files, &filename, &legacy_filename)
                .map(|idx| files.remove(idx));
            if let Some(s) = &current {
                match s.entries(|_| true) {
                    Ok(rows) => break (files, previous_total, clock, current, Some(rows)),
                    Err(e) if e.kind() == ErrorKind::NotFound && had_cache => {
                        self.invalidate_index();
                        continue;
                    }
                    Err(e) => return Err(e),
                }
            } else {
                break (files, previous_total, clock, None, None);
            }
        };
        let old_file = current.as_ref().map(|s| s.file.clone());
        let old_size = current.as_ref().map(|s| s.size).unwrap_or(0);

        let (mut header, mut rows) = if let (Some(s), Some(rows)) = (&current, loaded_rows) {
            (s.header.clone(), rows)
        } else if let Action::Read {
            title,
            role,
            revision,
            ..
        } = &action
        {
            (
                Header {
                    conversation_id: id.clone(),
                    title: title.clone(),
                    role: *role,
                    revision: *revision,
                    suspended: false,
                    rows: vec![],
                },
                vec![],
            )
        } else {
            // A pending 'read' for an unseen scope may still exist in another renderer callback.
            if matches!(action, Action::Forget { .. } | Action::Suspend { .. }) {
                self.invalidate();
            }
            return Ok(previous_total);
        };
        let protected = match action {
            Action::Read {
                messages,
                role,
                title,
                revision,
                ..
            } => {
                if header.suspended || revision < header.revision {
                    return Ok(previous_total);
                }
                if revision != header.revision || role != header.role {
                    self.erase(&filename)?;
                    return Ok(previous_total - old_size);
                }
                header.title = title;
                let mut changed = false;
                for entry in messages {
                    if entry.id.is_empty()
                        || entry.text.trim().is_empty()
                        || entry_size(&entry) >= LIMIT
                    {
                        continue;
                    }
                    clock += 1;
                    if let Some((old, seen)) = rows.iter_mut().find(|r| r.0.id == entry.id) {
                        changed |= old != &entry;
                        *old = entry;
                        *seen = clock;
                    } else {
                        rows.push((entry, clock));
                    }
                }
                changed
            }
            Action::Touch { message_ids, .. } => {
                if header.suspended {
                    return Ok(previous_total);
                }
                let mut touched = false;
                for id in message_ids {
                    if let Some(row) = rows.iter_mut().find(|r| r.0.id == id) {
                        clock += 1;
                        row.1 = clock;
                        touched = true;
                    }
                }
                if !touched {
                    return Ok(previous_total);
                }
                false
            }
            Action::Forget { message_id, .. } => {
                self.invalidate();
                if let Some(id) = message_id {
                    rows.retain(|(e, _)| e.id != id && e.root_id.as_ref() != Some(&id));
                } else {
                    rows.clear();
                }
                true
            }
            Action::Suspend { .. } => {
                self.invalidate();
                header.suspended = true;
                true
            }
            Action::Reconcile {
                role,
                revision,
                dissolved,
                queried_ids,
                messages,
                ..
            } => {
                if revision < header.revision {
                    return Ok(previous_total);
                }
                if dissolved || header.role != role || header.revision != revision {
                    self.erase(&filename)?;
                    return Ok(previous_total - old_size);
                }
                let mut changed = header.suspended;
                header.suspended = false;
                let queried: HashSet<_> = queried_ids.into_iter().collect();
                let mut visible: HashMap<_, _> =
                    messages.into_iter().map(|e| (e.id.clone(), e)).collect();
                let missing: HashSet<_> = queried
                    .iter()
                    .filter(|id| !visible.contains_key(*id))
                    .collect();
                rows.retain_mut(|(entry, _)| {
                    if missing.contains(&entry.id)
                        || entry
                            .root_id
                            .as_ref()
                            .is_some_and(|root| missing.contains(root))
                    {
                        changed = true;
                        return false;
                    }
                    if queried.contains(&entry.id) {
                        if let Some(new) = visible.remove(&entry.id) {
                            changed |= new != *entry;
                            if new.text.trim().is_empty() || entry_size(&new) >= LIMIT {
                                changed = true;
                                return false;
                            }
                            *entry = new;
                        }
                    }
                    true
                });
                if !changed {
                    return Ok(previous_total);
                }
                true
            }
            Action::Clear | Action::ForgetOrigin => unreachable!(),
        };
        if protected {
            self.invalidate();
            self.mark(&filename)?;
        }
        self.ensure_dir()?;
        let block = allocation_unit(&self.dir)?;
        let bytes = encode_bounded(&mut header, rows, block)?;
        if bytes.is_empty() {
            if old_size != 0 {
                self.erase(&filename)?;
            }
            return Ok(previous_total - old_size);
        }

        // Drop cached index before mutating disk so any partial IO failure triggers a clean rescan.
        self.invalidate_index();

        // Always leave a block for revocation intent, even when the current write has no marker.
        let new_size = round_up(bytes.len() as u64, block);
        let mut others_size = previous_total - old_size;
        while files.len() >= CHATS || others_size + block + new_size > LIMIT {
            let oldest = files
                .pop()
                .ok_or_else(|| invalid("history snapshot cannot fit"))?;
            remove(&oldest.file)?;
            others_size -= oldest.size;
        }
        if others_size + block + old_size + new_size > LIMIT {
            if let Some(ref old) = old_file {
                remove(old)?;
            } else {
                remove(&target)?;
            }
        }
        let staging = self.dir.join(TEMP);
        {
            let mut file = private_file(&staging)?;
            file.set_len(bytes.len() as u64)?;
            file.write_all(&bytes)?;
            file.sync_all()?;
        }
        let actual = allocated(&staging)?;
        if actual > new_size {
            remove(&staging)?;
            return Err(invalid("unexpected history file allocation"));
        }
        #[cfg(test)]
        {
            // Measure the exact peak from the filesystem, with the old snapshot, marker
            // and fully written staging file all still present when space allowed it.
            let peak = fs::read_dir(fs_path(&self.dir))?.try_fold(0_u64, |sum, e| {
                Ok::<_, io::Error>(sum + allocated(&e?.path())?)
            })?;
            let peak = peak
                + if fs_path(&self.marker()).exists() {
                    allocated(&self.marker())?
                } else {
                    0
                };
            assert!(peak <= LIMIT, "history directory peaked at {peak} bytes");
        }
        crate::file_io::rename_with_retry(&fs_path(&staging), &fs_path(&target))?;
        if let Some(old) = old_file {
            if old.file_name() != target.file_name() {
                remove(&old)?;
            }
        }
        if protected {
            self.unmark()?;
        }
        #[cfg(test)]
        {
            self.file_writes += 1;
        }
        let header_len = u32::from_le_bytes(bytes[..4].try_into().expect("4-byte header prefix"));
        files.push(Snapshot {
            file: target,
            header,
            data_start: 4 + u64::from(header_len),
            size: actual,
        });
        self.rebuild_index_from(files);
        Ok(others_size + actual)
    }
}

fn entry_size(entry: &Entry) -> u64 {
    (entry.id.len()
        + entry.author.len()
        + entry.sender_user_id.as_ref().map_or(0, String::len)
        + entry.text.len()
        + entry.created_at.len()
        + entry.root_id.as_ref().map_or(0, String::len)) as u64
}

fn row_index(e: &Entry, seen: u64, offset: u32) -> Row {
    Row {
        id: e.id.clone(),
        root_id: e.root_id.clone(),
        author: e.author.clone(),
        sender_user_id: e.sender_user_id.clone(),
        sender_type: e.sender_type,
        created_at: e.created_at.clone(),
        position: e.position,
        seen,
        start: offset,
        len: e.text.len() as u32,
        preview: if e.root_id.is_some() {
            e.text.chars().take(64).collect()
        } else {
            String::new()
        },
    }
}

fn encode_bounded(
    header: &mut Header,
    mut rows: Vec<(Entry, u64)>,
    block: u64,
) -> io::Result<Vec<u8>> {
    // Discard individually unsavable records before they can evict any older row.
    // The header with an empty JSON array has exactly the per-file overhead.
    header.rows.clear();
    let base = 4 + serde_json::to_vec(header)?.len() as u64;
    rows.retain(|(entry, seen)| {
        let index = row_index(entry, *seen, 0);
        // Row only contains ordinary strings and integers.
        let size = base
            + serde_json::to_vec(&index)
                .expect("serializable history index")
                .len() as u64
            + u64::from(index.len);
        round_up(size, block) + block <= LIMIT
    });
    rows.sort_by_key(|(_, seen)| std::cmp::Reverse(*seen));
    rows.truncate(ROWS);
    while !rows.is_empty() {
        rows.sort_by_key(|(e, _)| e.position);
        let mut offset = 0_u64;
        header.rows.clear();
        for (e, seen) in &rows {
            header.rows.push(row_index(e, *seen, offset as u32));
            offset += e.text.len() as u64;
        }
        let index = serde_json::to_vec(&header)?;
        let size = 4 + index.len() as u64 + offset;
        if round_up(size, block) + block <= LIMIT {
            let mut out = Vec::with_capacity(size as usize);
            out.extend_from_slice(&(index.len() as u32).to_le_bytes());
            out.extend_from_slice(&index);
            for (entry, _) in rows {
                out.extend_from_slice(entry.text.as_bytes());
            }
            return Ok(out);
        }
        let oldest = rows
            .iter()
            .enumerate()
            .min_by_key(|(_, (_, seen))| *seen)
            .unwrap()
            .0;
        rows.remove(oldest);
    }
    Ok(vec![])
}

#[cfg(test)]
#[path = "read_history_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "read_history_caching_tests.rs"]
mod caching_tests;
