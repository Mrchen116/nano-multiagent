use super::*;

#[test]
fn static_asset_byte_cache_hits_evicts_lru_and_skips_oversized_entries() {
    let mut cache = StaticAssetByteCache::with_limits(10, 6, 8);
    let b1 = StaticAssetBundleKey {
        ui_frontend: PathBuf::from("/bundle-v1/ui/frontend"),
        ui_trajectory: PathBuf::from("/bundle-v1/ui/trajectory"),
        version: "1.0.0".to_string(),
        sha256: Some("1".repeat(64)),
    };
    let b2 = StaticAssetBundleKey {
        ui_frontend: PathBuf::from("/bundle-v2/ui/frontend"),
        ui_trajectory: PathBuf::from("/bundle-v2/ui/trajectory"),
        version: "2.0.0".to_string(),
        sha256: Some("2".repeat(64)),
    };
    let key = |b: &StaticAssetBundleKey, rel: &str| StaticAssetCacheKey {
        bundle: b.clone(),
        scope: "frontend",
        rel_key: rel.to_string(),
    };
    let ka = key(&b1, "assets/a-AbCd1234.js");
    let kb = key(&b1, "assets/b-EfGh5678.js");
    let kc = key(&b1, "assets/c-IjKl9012.js");
    let kbig = key(&b1, "assets/big-MnOp3456.js");
    let kother = key(&b2, "assets/a-AbCd1234.js");

    assert_eq!(cache.get(&ka, None), None);
    assert_eq!(cache.misses, 1);

    cache.insert(ka.clone(), Bytes::from_static(b"aaaa"), None); // 4 bytes
    cache.insert(kb.clone(), Bytes::from_static(b"bbbb"), None); // 8 bytes total
    assert_eq!(cache.total_bytes, 8);

    // Touch `ka` so `kb` becomes the least-recently-used entry.
    assert_eq!(cache.get(&ka, None), Some(Bytes::from_static(b"aaaa")));
    assert_eq!(cache.hits, 1);

    // Inserting `kc` (4 bytes) exceeds 10 bytes -> evicts `kb`, retains `ka`.
    cache.insert(kc.clone(), Bytes::from_static(b"cccc"), None);
    assert_eq!(cache.evictions, 1);
    assert_eq!(cache.total_bytes, 8);
    assert_eq!(cache.get(&kb, None), None);
    assert_eq!(cache.get(&ka, None), Some(Bytes::from_static(b"aaaa")));
    assert_eq!(cache.get(&kc, None), Some(Bytes::from_static(b"cccc")));

    // Oversized entry (> max_entry_bytes = 6) is skipped without evicting live entries.
    cache.insert(kbig.clone(), Bytes::from_static(b"1234567"), None);
    assert_eq!(cache.total_bytes, 8);
    assert_eq!(cache.get(&kbig, None), None);
    assert_eq!(cache.get(&ka, None), Some(Bytes::from_static(b"aaaa")));

    // Removing `b1` clears only `b1` entries and keeps `b2`.
    cache.remove_bundle(&b1);
    assert_eq!(cache.total_bytes, 0);
    cache.insert(kother.clone(), Bytes::from_static(b"22"), None);
    cache.insert(ka.clone(), Bytes::from_static(b"11"), None);
    cache.remove_bundle(&b1);
    assert_eq!(cache.total_bytes, 2);
    assert_eq!(cache.get(&kother, None), Some(Bytes::from_static(b"22")));
    assert_eq!(cache.get(&ka, None), None);

    // Replacing an existing key updates `total_bytes` accurately, and replacing with
    // an oversized entry evicts the prior value.
    cache.insert(kother.clone(), Bytes::from_static(b"22222"), None);
    assert_eq!(cache.total_bytes, 5);
    cache.insert(kother.clone(), Bytes::from_static(b"1234567"), None);
    assert_eq!(cache.total_bytes, 0);
    assert_eq!(cache.get(&kother, None), None);

    // Entry-count cap evicts LRU even when byte budget is not exceeded.
    let mut count_capped = StaticAssetByteCache::with_limits(1024, 64, 2);
    count_capped.insert(ka.clone(), Bytes::from_static(b"a"), None);
    count_capped.insert(kb.clone(), Bytes::from_static(b"b"), None);
    assert_eq!(count_capped.get(&ka, None), Some(Bytes::from_static(b"a")));
    count_capped.insert(kc.clone(), Bytes::from_static(b"c"), None);
    assert_eq!(count_capped.entries.len(), 2);
    assert_eq!(count_capped.total_bytes, 2);
    assert_eq!(count_capped.get(&kb, None), None);
    assert_eq!(count_capped.get(&ka, None), Some(Bytes::from_static(b"a")));
    assert_eq!(count_capped.get(&kc, None), Some(Bytes::from_static(b"c")));
}

#[test]
fn static_vite_content_hashed_cache_control_distinguishes_hashed_and_entry_assets() {
    for hashed in [
        "assets/index-AnViYfjU.js",
        "assets/maplibre-gl-worker-VaXr2Fck.mjs",
        "assets/interactive-card-D-21ZBsw.css",
        "assets/book-heart--pZXOps_.js",
        "assets/KaTeX_Caligraphic-Regular-Di6jR-x-.woff2",
        "assets/message-circle-question-mark-my6ewmec.js",
        "assets/hero-poster-BJaHr_EL.webp",
    ] {
        assert_eq!(
            cache_control_for_frontend_asset(hashed, false),
            CACHE_CONTROL_IMMUTABLE_ASSET,
            "expected immutable for packaged hashed asset {hashed}"
        );
        assert_eq!(
            cache_control_for_frontend_asset(hashed, true),
            CACHE_CONTROL_NO_STORE,
            "dev/source bundle must stay no-store for {hashed}"
        );
    }

    for unhashed in [
        "index.html",
        "artifact-sandbox.html",
        "favicon.svg",
        "manifest.webmanifest",
        "assets/account-entry.js",
        "assets/app.js",
        "assets/account-settings.js",
        "assets/app-v2.js",
        "assets/Inter-ExtraBold.woff2",
        "assets/vendor-20260401a.js",
        "assets/icon-1024x1024.png",
        "assets/app-MainBundle.js",
        "assets/chunk-1234567890ab.js",
        "assets/foo-AbCdEfGh.html",
        "assets/foo-AbCdEfGh.json",
        "assets/-AbCdEfGh.js",
        "assets/nested/chunk-AbCd1234.js",
        "index-AnViYfjU.js",
    ] {
        assert_eq!(
            cache_control_for_frontend_asset(unhashed, false),
            CACHE_CONTROL_NO_STORE,
            "expected no-store for non-immutable frontend path {unhashed}"
        );
    }

    for hashed_traj in ["KaTeX_AMS-Regular-CYEKBG2K.woff", "asciidoc-FSJKQ72U.js"] {
        assert_eq!(
            cache_control_for_trajectory_asset(hashed_traj, false),
            CACHE_CONTROL_IMMUTABLE_ASSET
        );
        assert_eq!(
            cache_control_for_trajectory_asset(hashed_traj, true),
            CACHE_CONTROL_NO_STORE
        );
    }
    for unhashed_traj in [
        "index.html",
        "boot.js",
        "boot.css",
        "manifest.json",
        "plugins/@nano/viewer-AbCd1234.js",
    ] {
        assert_eq!(
            cache_control_for_trajectory_asset(unhashed_traj, false),
            CACHE_CONTROL_NO_STORE
        );
    }
}
