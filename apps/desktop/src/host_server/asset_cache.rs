use super::*;

#[derive(Clone, PartialEq, Eq)]
pub(super) struct FileMetaSignature {
    modified: Option<SystemTime>,
    len: u64,
    inode: u64,
}

#[derive(Clone, PartialEq, Eq)]
pub(super) struct UiBundleCacheKey {
    ui_active: Option<FileMetaSignature>,
    conn_active: Option<FileMetaSignature>,
    seed_marker: Option<FileMetaSignature>,
    reload_generation: u64,
}

const STATIC_ASSET_CACHE_MAX_BYTES: usize = 32 * 1024 * 1024;
const STATIC_ASSET_CACHE_MAX_ENTRY_BYTES: usize = 4 * 1024 * 1024;
const STATIC_ASSET_CACHE_MAX_ENTRIES: usize = 4096;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(super) struct StaticAssetBundleKey {
    pub(super) ui_frontend: PathBuf,
    pub(super) ui_trajectory: PathBuf,
    pub(super) version: String,
    pub(super) sha256: Option<String>,
}

impl StaticAssetBundleKey {
    pub(super) fn from_bundle(bundle: &ActiveBundlePaths) -> Self {
        Self {
            ui_frontend: bundle.ui_frontend.clone(),
            ui_trajectory: bundle.ui_trajectory.clone(),
            version: bundle.version.clone(),
            sha256: bundle.sha256.clone(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(super) struct StaticAssetCacheKey {
    pub(super) bundle: StaticAssetBundleKey,
    pub(super) scope: &'static str,
    pub(super) rel_key: String,
}

pub(super) struct CachedStaticAsset {
    bytes: Bytes,
    last_used: u64,
    signature: Option<FileMetaSignature>,
}

pub(super) struct StaticAssetByteCache {
    pub(super) entries: HashMap<StaticAssetCacheKey, CachedStaticAsset>,
    pub(super) total_bytes: usize,
    max_bytes: usize,
    max_entry_bytes: usize,
    max_entries: usize,
    clock: u64,
    pub(super) hits: u64,
    pub(super) misses: u64,
    pub(super) evictions: u64,
}

impl Default for StaticAssetByteCache {
    fn default() -> Self {
        Self::with_limits(
            STATIC_ASSET_CACHE_MAX_BYTES,
            STATIC_ASSET_CACHE_MAX_ENTRY_BYTES,
            STATIC_ASSET_CACHE_MAX_ENTRIES,
        )
    }
}

impl StaticAssetByteCache {
    pub(super) fn with_limits(max_bytes: usize, max_entry_bytes: usize, max_entries: usize) -> Self {
        Self {
            entries: HashMap::new(),
            total_bytes: 0,
            max_bytes,
            max_entry_bytes,
            max_entries,
            clock: 0,
            hits: 0,
            misses: 0,
            evictions: 0,
        }
    }

    fn next_tick(&mut self) -> u64 {
        self.clock = self.clock.wrapping_add(1);
        self.clock
    }

    pub(super) fn get(&mut self, key: &StaticAssetCacheKey, expected_sig: Option<&FileMetaSignature>) -> Option<Bytes> {
        let tick = self.next_tick();
        if let Some(entry) = self.entries.get_mut(key) {
            if let Some(sig) = expected_sig {
                if entry.signature.as_ref() != Some(sig) {
                    self.misses = self.misses.saturating_add(1);
                    return None;
                }
            }
            entry.last_used = tick;
            self.hits = self.hits.saturating_add(1);
            return Some(entry.bytes.clone());
        }
        self.misses = self.misses.saturating_add(1);
        None
    }

    pub(super) fn insert(&mut self, key: StaticAssetCacheKey, bytes: Bytes, signature: Option<FileMetaSignature>) {
        if key.rel_key.is_empty() || self.max_bytes == 0 || self.max_entries == 0 {
            return;
        }
        let byte_len = bytes.len();
        if byte_len > self.max_entry_bytes || byte_len > self.max_bytes {
            self.remove(&key);
            return;
        }
        if let Some(prev) = self.entries.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(prev.bytes.len());
        }
        while self.total_bytes.saturating_add(byte_len) > self.max_bytes
            || self.entries.len() >= self.max_entries
        {
            let Some(lru_key) = self
                .entries
                .iter()
                .min_by_key(|(_, entry)| entry.last_used)
                .map(|(k, _)| k.clone())
            else {
                break;
            };
            if let Some(evicted) = self.entries.remove(&lru_key) {
                self.total_bytes = self.total_bytes.saturating_sub(evicted.bytes.len());
                self.evictions = self.evictions.saturating_add(1);
            }
        }
        let tick = self.next_tick();
        self.total_bytes = self.total_bytes.saturating_add(byte_len);
        self.entries.insert(
            key,
            CachedStaticAsset {
                bytes,
                last_used: tick,
                signature,
            },
        );
    }

    pub(super) fn remove(&mut self, key: &StaticAssetCacheKey) {
        if let Some(removed) = self.entries.remove(key) {
            self.total_bytes = self.total_bytes.saturating_sub(removed.bytes.len());
        }
    }

    pub(super) fn remove_bundle(&mut self, bundle: &StaticAssetBundleKey) {
        let mut freed = 0usize;
        self.entries.retain(|k, v| {
            if &k.bundle == bundle {
                freed = freed.saturating_add(v.bytes.len());
                false
            } else {
                true
            }
        });
        self.total_bytes = self.total_bytes.saturating_sub(freed);
    }
}

pub(super) struct CachedUiBundleEntry {
    pub(super) key: UiBundleCacheKey,
    pub(super) bundle: ActiveBundlePaths,
    pub(super) bundle_key: StaticAssetBundleKey,
}

fn file_meta_signature(path: &Path) -> Option<FileMetaSignature> {
    let meta = fs::metadata(path).ok()?;
    #[cfg(unix)]
    let inode = {
        use std::os::unix::fs::MetadataExt;
        meta.ino()
    };
    #[cfg(not(unix))]
    let inode = 0;
    Some(FileMetaSignature {
        modified: meta.modified().ok(),
        len: meta.len(),
        inode,
    })
}

pub(super) fn read_and_cache_static_file(
    state: &HostSharedState,
    bundle_key: &StaticAssetBundleKey,
    scope: &'static str,
    rel_key: &str,
    full_path: &Path,
) -> Option<Bytes> {
    if rel_key.is_empty() {
        return None;
    }
    let cache_key = StaticAssetCacheKey {
        bundle: bundle_key.clone(),
        scope,
        rel_key: rel_key.to_string(),
    };
    let bytes = Bytes::from(fs::read(full_path).ok()?);
    state
        .static_asset_cache
        .lock()
        .unwrap()
        .insert(cache_key, bytes.clone(), None);
    Some(bytes)
}

pub(super) fn read_static_file_cached(
    state: &HostSharedState,
    bundle_key: &StaticAssetBundleKey,
    scope: &'static str,
    rel_key: &str,
    full_path: &Path,
    is_dev_source: bool,
) -> Option<Bytes> {
    if rel_key.is_empty() {
        return None;
    }
    let cache_key = StaticAssetCacheKey {
        bundle: bundle_key.clone(),
        scope,
        rel_key: rel_key.to_string(),
    };
    if !is_dev_source {
        if let Some(hit) = state.static_asset_cache.lock().unwrap().get(&cache_key, None) {
            return Some(hit);
        }
        return read_and_cache_static_file(state, bundle_key, scope, rel_key, full_path);
    }

    // Dev/source bundles may rebuild in place; validate mtime/len/inode on every hit
    // and skip caching when mtime is unavailable or changed mid-read.
    let Some(sig_before) = file_meta_signature(full_path) else {
        state.static_asset_cache.lock().unwrap().remove(&cache_key);
        return None;
    };
    if sig_before.modified.is_some() {
        if let Some(hit) = state
            .static_asset_cache
            .lock()
            .unwrap()
            .get(&cache_key, Some(&sig_before))
        {
            return Some(hit);
        }
    }
    let Ok(raw) = fs::read(full_path) else {
        state.static_asset_cache.lock().unwrap().remove(&cache_key);
        return None;
    };
    let bytes = Bytes::from(raw);
    let sig_after = file_meta_signature(full_path);
    if sig_before.modified.is_some() && sig_after.as_ref() == Some(&sig_before) {
        state
            .static_asset_cache
            .lock()
            .unwrap()
            .insert(cache_key, bytes.clone(), Some(sig_before));
    } else {
        state.static_asset_cache.lock().unwrap().remove(&cache_key);
    }
    Some(bytes)
}

impl HostSharedState {
    fn compute_ui_bundle_cache_key(&self, storage_key: &str) -> UiBundleCacheKey {
        let conn_active = self
            .paths
            .desktop_active_path(storage_key)
            .ok()
            .and_then(|p| file_meta_signature(&p));
        UiBundleCacheKey {
            ui_active: file_meta_signature(&self.paths.desktop_ui_active_path()),
            conn_active,
            seed_marker: file_meta_signature(&self.paths.seed_marker_path()),
            reload_generation: self
                .updater
                .reload_generation
                .load(std::sync::atomic::Ordering::SeqCst),
        }
    }

    /// Resolve the active UI bundle using a pointer-mtime/inode/generation-validated cache.
    /// Must be called from a blocking thread to keep FS metadata checks off Tokio worker threads.
    pub(crate) fn resolve_cached_ui_bundle(&self, storage_key: &str) -> Result<ActiveBundlePaths, String> {
        let key = self.compute_ui_bundle_cache_key(storage_key);
        if let Some(hit) = self
            .ui_bundle_cache
            .lock()
            .unwrap()
            .get(storage_key)
            .filter(|entry| entry.key == key)
            .map(|entry| entry.bundle.clone())
        {
            return Ok(hit);
        }
        let bundle = resolve_active_ui_bundle(&self.paths, storage_key, self.dev_repo_root.as_deref())?;
        let new_bundle_key = StaticAssetBundleKey::from_bundle(&bundle);
        // Lock ordering invariant: always acquire `ui_bundle_cache` before `static_asset_cache`.
        let mut cache = self.ui_bundle_cache.lock().unwrap();
        let old_bundle_key = cache
            .insert(
                storage_key.to_string(),
                CachedUiBundleEntry {
                    key,
                    bundle: bundle.clone(),
                    bundle_key: new_bundle_key.clone(),
                },
            )
            .map(|entry| entry.bundle_key);
        if let Some(old_key) = old_bundle_key {
            if old_key != new_bundle_key && !cache.values().any(|entry| entry.bundle_key == old_key) {
                self.static_asset_cache.lock().unwrap().remove_bundle(&old_key);
            }
        }
        Ok(bundle)
    }

    pub(super) fn invalidate_cached_ui_bundle(&self, storage_key: &str) {
        let mut cache = self.ui_bundle_cache.lock().unwrap();
        if let Some(removed) = cache.remove(storage_key) {
            if !cache.values().any(|entry| entry.bundle_key == removed.bundle_key) {
                self.static_asset_cache.lock().unwrap().remove_bundle(&removed.bundle_key);
            }
        }
    }

    pub(super) fn get_cached_static_bytes(
        &self,
        bundle_key: &StaticAssetBundleKey,
        scope: &'static str,
        rel_key: &str,
    ) -> Option<Bytes> {
        if rel_key.is_empty() {
            return None;
        }
        let cache_key = StaticAssetCacheKey {
            bundle: bundle_key.clone(),
            scope,
            rel_key: rel_key.to_string(),
        };
        self.static_asset_cache.lock().unwrap().get(&cache_key, None)
    }
}
