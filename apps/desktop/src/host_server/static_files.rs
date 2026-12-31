use super::asset_cache::{
    StaticAssetBundleKey, StaticAssetCacheKey, read_and_cache_static_file,
    read_static_file_cached,
};
use super::boot_context::inject_desktop_boot_script;
use super::html_preview::WORKSPACE_HTML_PREVIEW_CSP;
use super::startup_page::render_seed_preparation_html;
use super::*;

pub(super) const CACHE_CONTROL_NO_STORE: &str = "no-store";
pub(super) const CACHE_CONTROL_IMMUTABLE_ASSET: &str = "public, max-age=31536000, immutable";

fn sanitize_rel_path(raw: &str) -> Option<PathBuf> {
    let trimmed = raw.trim_start_matches('/');
    let mut clean = PathBuf::new();
    for comp in Path::new(trimmed).components() {
        match comp {
            Component::Normal(seg) => clean.push(seg),
            Component::CurDir => {}
            _ => return None,
        }
    }
    Some(clean)
}

fn mime_for_path(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "application/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "wasm" => "application/wasm",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn is_dev_source_bundle(bundle: &ActiveBundlePaths) -> bool {
    bundle.version == "source" && bundle.sha256.is_none()
}

fn normalize_rel_key(rel: &Path) -> String {
    let mut parts = Vec::new();
    for comp in rel.components() {
        if let Component::Normal(seg) = comp {
            parts.push(seg.to_string_lossy().into_owned());
        }
    }
    parts.join("/")
}

fn is_immutable_asset_extension(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "js" | "mjs"
            | "css"
            | "woff2"
            | "woff"
            | "ttf"
            | "otf"
            | "svg"
            | "png"
            | "jpg"
            | "jpeg"
            | "webp"
            | "gif"
            | "avif"
            | "ico"
            | "wasm"
    )
}

fn has_ascii_upper_or_digit(bytes: &[u8]) -> bool {
    bytes.iter().any(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
}

fn is_vite_content_hashed_filename(file_name: &str) -> bool {
    let Some((stem, ext)) = file_name.rsplit_once('.') else {
        return false;
    };
    if stem.is_empty() || !is_immutable_asset_extension(ext) {
        return false;
    }
    let stem_bytes = stem.as_bytes();
    // Vite/Rollup and esbuild emit `<name>-<8 base64url chars>.<ext>`. The 8-char hash
    // may contain `-` (e.g. `book-heart--pZXOps_.js`) and may have no digits, so require
    // an exact 8-char suffix containing at least one ASCII uppercase letter or digit.
    // Hand-named unhashed assets must stay outside `public/assets/`.
    if stem_bytes.len() >= 10 && stem_bytes[stem_bytes.len() - 9] == b'-' {
        let hash = &stem_bytes[stem_bytes.len() - 8..];
        let all_hash_chars = hash
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || *b == b'_' || *b == b'-');
        if all_hash_chars && has_ascii_upper_or_digit(hash) {
            return true;
        }
    }
    false
}

pub(super) fn cache_control_for_frontend_asset(rel_key: &str, is_dev_source: bool) -> &'static str {
    if is_dev_source {
        return CACHE_CONTROL_NO_STORE;
    }
    if let Some(file_name) = rel_key.strip_prefix("assets/") {
        if !file_name.contains('/') && is_vite_content_hashed_filename(file_name) {
            return CACHE_CONTROL_IMMUTABLE_ASSET;
        }
    }
    CACHE_CONTROL_NO_STORE
}

pub(super) fn cache_control_for_trajectory_asset(rel_key: &str, is_dev_source: bool) -> &'static str {
    if is_dev_source || rel_key.contains('/') {
        return CACHE_CONTROL_NO_STORE;
    }
    if is_vite_content_hashed_filename(rel_key) {
        return CACHE_CONTROL_IMMUTABLE_ASSET;
    }
    CACHE_CONTROL_NO_STORE
}

enum StaticOrSpaOutcome {
    BundleUnavailable,
    BadRequest,
    NotFound(&'static str),
    TrajectoryFile {
        bytes: Bytes,
        mime: &'static str,
        cache_control: &'static str,
    },
    StaticAsset {
        bytes: Bytes,
        mime: &'static str,
        is_artifact_sandbox: bool,
        cache_control: &'static str,
    },
    SpaIndex {
        injected: String,
        sha256: Option<String>,
        needs_boot_timer: bool,
    },
}

fn read_spa_index_utf8_cached(
    state: &HostSharedState,
    bundle_key: &StaticAssetBundleKey,
    index_path: &Path,
    is_dev_source: bool,
) -> Option<Bytes> {
    let bytes = read_static_file_cached(
        state,
        bundle_key,
        "frontend",
        "index.html",
        index_path,
        is_dev_source,
    )?;
    if std::str::from_utf8(&bytes).is_err() {
        let key = StaticAssetCacheKey {
            bundle: bundle_key.clone(),
            scope: "frontend",
            rel_key: "index.html".to_string(),
        };
        state.static_asset_cache.lock().unwrap().remove(&key);
        return None;
    }
    Some(bytes)
}

fn resolve_and_read_static_or_spa_blocking(
    state: &HostSharedState,
    cfg: &PersistedHostConfig,
    storage_key: &str,
    req_path: &str,
) -> StaticOrSpaOutcome {
    let Ok(mut bundle) = state.resolve_cached_ui_bundle(storage_key) else {
        return StaticOrSpaOutcome::BundleUnavailable;
    };
    let mut bundle_key = StaticAssetBundleKey::from_bundle(&bundle);
    let mut is_dev_source = is_dev_source_bundle(&bundle);

    // Serve isolated `/trajectory/*` viewer bundle without injecting main-window globals
    if req_path == "/trajectory" || req_path.starts_with("/trajectory/") {
        let sub = req_path.strip_prefix("/trajectory").unwrap_or("").trim_start_matches('/');
        let rel = if sub.is_empty() {
            PathBuf::from("index.html")
        } else {
            let Some(clean) = sanitize_rel_path(sub) else {
                return StaticOrSpaOutcome::BadRequest;
            };
            clean
        };
        let rel_key = normalize_rel_key(&rel);
        let can_fast_hit = !is_dev_source
            && !rel_key.is_empty()
            && !sub.ends_with('/')
            && rel.extension().is_some();
        if can_fast_hit {
            if let Some(bytes) = state.get_cached_static_bytes(&bundle_key, "trajectory", &rel_key) {
                return StaticOrSpaOutcome::TrajectoryFile {
                    bytes,
                    mime: mime_for_path(&rel),
                    cache_control: cache_control_for_trajectory_asset(&rel_key, false),
                };
            }
        }
        let target = bundle.ui_trajectory.join(&rel);
        let (file_to_read, resolved_rel_key, resolved_rel_path, already_missed) = if target.is_file() {
            (target, rel_key, rel, can_fast_hit)
        } else {
            (
                bundle.ui_trajectory.join("index.html"),
                "index.html".to_string(),
                PathBuf::from("index.html"),
                false,
            )
        };
        let bytes = if already_missed {
            read_and_cache_static_file(state, &bundle_key, "trajectory", &resolved_rel_key, &file_to_read)
        } else {
            read_static_file_cached(
                state,
                &bundle_key,
                "trajectory",
                &resolved_rel_key,
                &file_to_read,
                is_dev_source,
            )
        };
        if let Some(bytes) = bytes {
            return StaticOrSpaOutcome::TrajectoryFile {
                bytes,
                mime: mime_for_path(&resolved_rel_path),
                cache_control: cache_control_for_trajectory_asset(&resolved_rel_key, is_dev_source),
            };
        }
        return StaticOrSpaOutcome::NotFound("");
    }

    if let Some(rel) = sanitize_rel_path(req_path) {
        if !rel.as_os_str().is_empty() {
            let is_index_html = rel.file_name().and_then(|n| n.to_str()) == Some("index.html");
            if !is_index_html {
                let rel_key = normalize_rel_key(&rel);
                let can_fast_hit = !is_dev_source
                    && !rel_key.is_empty()
                    && !req_path.ends_with('/')
                    && rel.extension().is_some();
                if can_fast_hit {
                    if let Some(bytes) = state.get_cached_static_bytes(&bundle_key, "frontend", &rel_key) {
                        let is_artifact_sandbox =
                            rel.file_name().and_then(|n| n.to_str()) == Some("artifact-sandbox.html");
                        return StaticOrSpaOutcome::StaticAsset {
                            bytes,
                            mime: mime_for_path(&rel),
                            is_artifact_sandbox,
                            cache_control: cache_control_for_frontend_asset(&rel_key, false),
                        };
                    }
                }
                let candidate = bundle.ui_frontend.join(&rel);
                // During activation an already-open document may still request an old lazy chunk.
                // Only serve immutable assets from this origin's retained, ready rollback bundle.
                if can_fast_hit && !candidate.is_file()
                    && cache_control_for_frontend_asset(&rel_key, false) == CACHE_CONTROL_IMMUTABLE_ASSET
                {
                    let ui = crate::updater::read_ui_active_file(&state.paths);
                    if let Some(previous) = ui.previous_ui.get(storage_key) {
                        let root = Path::new(&previous.version_root);
                        if crate::local_node::verify_ready_ui_version_root(root) {
                            if let Ok(bytes) = std::fs::read(root.join("ui/frontend").join(&rel)) {
                                return StaticOrSpaOutcome::StaticAsset {
                                    bytes: Bytes::from(bytes),
                                    mime: mime_for_path(&rel),
                                    is_artifact_sandbox: false,
                                    cache_control: CACHE_CONTROL_IMMUTABLE_ASSET,
                                };
                            }
                        }
                    }
                }
                if candidate.is_file() {
                    let bytes = if can_fast_hit {
                        read_and_cache_static_file(state, &bundle_key, "frontend", &rel_key, &candidate)
                    } else {
                        read_static_file_cached(
                            state,
                            &bundle_key,
                            "frontend",
                            &rel_key,
                            &candidate,
                            is_dev_source,
                        )
                    };
                    if let Some(bytes) = bytes {
                        let is_artifact_sandbox =
                            rel.file_name().and_then(|n| n.to_str()) == Some("artifact-sandbox.html");
                        return StaticOrSpaOutcome::StaticAsset {
                            bytes,
                            mime: mime_for_path(&rel),
                            is_artifact_sandbox,
                            cache_control: cache_control_for_frontend_asset(&rel_key, is_dev_source),
                        };
                    }
                }
            }
        }
    }

    // SPA route fallback -> cache raw index.html template bytes, then inject window.__CREWDEN_DESKTOP__
    let mut index_path = bundle.ui_frontend.join("index.html");
    let raw_bytes = match read_spa_index_utf8_cached(state, &bundle_key, &index_path, is_dev_source) {
        Some(bytes) => bytes,
        None => {
            // Re-resolve once in case the cached bundle directory was replaced or removed.
            state.invalidate_cached_ui_bundle(storage_key);
            let Ok(fresh_bundle) = state.resolve_cached_ui_bundle(storage_key) else {
                return StaticOrSpaOutcome::BundleUnavailable;
            };
            bundle = fresh_bundle;
            bundle_key = StaticAssetBundleKey::from_bundle(&bundle);
            is_dev_source = is_dev_source_bundle(&bundle);
            index_path = bundle.ui_frontend.join("index.html");
            let Some(bytes) = read_spa_index_utf8_cached(state, &bundle_key, &index_path, is_dev_source) else {
                return StaticOrSpaOutcome::NotFound("Frontend index.html missing");
            };
            bytes
        }
    };
    let Ok(raw_html) = std::str::from_utf8(&raw_bytes) else {
        return StaticOrSpaOutcome::NotFound("Frontend index.html missing");
    };
    crate::updater::remember_served_ui(&state.paths, storage_key, &bundle);
    let injected = inject_desktop_boot_script(raw_html, state, cfg, bundle.sha256.as_deref(), Some(&bundle.version));
    let needs_boot_timer = crate::updater::read_ui_active_file(&state.paths)
        .previous_ui
        .contains_key(storage_key);
    StaticOrSpaOutcome::SpaIndex {
        injected,
        sha256: bundle.sha256,
        needs_boot_timer,
    }
}

pub(super) async fn handle_static_or_spa(
    State(state): State<Arc<HostSharedState>>,
    req: Request,
) -> Response {
    let req_path = req.uri().path().to_string();
    let cfg = state.host_config.read().unwrap().clone();
    if !state.is_workspace_ready(&cfg) && !state.can_boot_solo_offline_cache(&cfg) {
        let state_bg = state.clone();
        let html = tokio::task::spawn_blocking(move || render_seed_preparation_html(&state_bg))
            .await
            .unwrap_or_default();
        return Response::builder()
            .status(StatusCode::OK)
            .header("content-type", "text/html; charset=utf-8")
            .header("cache-control", CACHE_CONTROL_NO_STORE)
            .body(Body::from(html))
            .unwrap();
    }
    let storage_key = cfg.storage_key();
    let state_bg = state.clone();
    let cfg_bg = cfg.clone();
    let storage_key_bg = storage_key.clone();
    let outcome = tokio::task::spawn_blocking(move || {
        resolve_and_read_static_or_spa_blocking(&state_bg, &cfg_bg, &storage_key_bg, &req_path)
    })
    .await
    .unwrap_or(StaticOrSpaOutcome::BundleUnavailable);

    match outcome {
        StaticOrSpaOutcome::BundleUnavailable => {
            (StatusCode::SERVICE_UNAVAILABLE, "Desktop UI bundle unavailable").into_response()
        }
        StaticOrSpaOutcome::BadRequest => StatusCode::BAD_REQUEST.into_response(),
        StaticOrSpaOutcome::NotFound("") => StatusCode::NOT_FOUND.into_response(),
        StaticOrSpaOutcome::NotFound(msg) => (StatusCode::NOT_FOUND, msg).into_response(),
        StaticOrSpaOutcome::TrajectoryFile {
            bytes,
            mime,
            cache_control,
        } => Response::builder()
            .status(StatusCode::OK)
            .header("content-type", mime)
            .header("cache-control", cache_control)
            .header("access-control-allow-origin", "*")
            .header("x-frame-options", "SAMEORIGIN")
            .header("x-content-type-options", "nosniff")
            .body(Body::from(bytes))
            .unwrap(),
        StaticOrSpaOutcome::StaticAsset {
            bytes,
            mime,
            is_artifact_sandbox,
            cache_control,
        } => {
            let mut builder = Response::builder()
                .status(StatusCode::OK)
                .header("content-type", mime)
                .header("cache-control", cache_control)
                .header("x-content-type-options", "nosniff");
            if is_artifact_sandbox {
                builder = builder
                    .header("content-security-policy", WORKSPACE_HTML_PREVIEW_CSP)
                    .header("referrer-policy", "no-referrer")
                    .header("x-frame-options", "SAMEORIGIN");
            }
            builder.body(Body::from(bytes)).unwrap()
        }
        StaticOrSpaOutcome::SpaIndex {
            injected,
            sha256,
            needs_boot_timer,
        } => {
            if needs_boot_timer {
                if let Some(sha) = sha256 {
                    let check_state = state.clone();
                    let check_key = storage_key.clone();
                    tokio::spawn(async move {
                        tokio::time::sleep(Duration::from_secs(30)).await;
                        crate::updater::finish_ui_boot(&check_state, &check_key, &sha, false);
                    });
                }
            }
            Response::builder()
                .status(StatusCode::OK)
                .header("content-type", "text/html; charset=utf-8")
                .header("cache-control", CACHE_CONTROL_NO_STORE)
                .body(Body::from(injected))
                .unwrap()
        }
    }
}
