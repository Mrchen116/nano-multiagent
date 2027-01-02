use super::*;
use std::process::Command;

fn backdate_path(path: &Path) {
    // Use `node` to set mtime to epoch+1s so directories and junctions work identically on Windows and Unix.
    let status = Command::new("node")
        .args([
            "-e",
            "const fs = require('node:fs'); if (fs.lutimesSync) { fs.lutimesSync(process.argv[1], 1, 1); } else { fs.utimesSync(process.argv[1], 1, 1); }",
        ])
        .arg(path)
        .status()
        .expect("node utimes");
    assert!(status.success(), "failed to backdate {}", path.display());
}

#[test]
fn active_runtime_and_cache_publish_locks_abort_both_runtime_and_startup_gc() {
    let tmp = tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_path_buf()),
        ..Default::default()
    })
    .unwrap();

    let versions_dir = paths.desktop_home.join("versions");
    let runtimes_dir = paths.desktop_home.join("runtimes");
    let cache_dir = paths.desktop_home.join("cache");
    fs::create_dir_all(&versions_dir).unwrap();
    fs::create_dir_all(&runtimes_dir).unwrap();
    fs::create_dir_all(&cache_dir).unwrap();

    let rt_sha = "a".repeat(64);
    let orphan_ver = versions_dir.join("b".repeat(64));
    let rt_stage = runtimes_dir.join(".runtime-stage-live");
    let cache_blob = cache_dir.join("in-flight-archive.tar.gz");
    let rt_lock = runtimes_dir.join(format!("{rt_sha}.publish-lock"));
    fs::create_dir_all(&orphan_ver).unwrap();
    fs::create_dir_all(&rt_stage).unwrap();
    fs::write(&cache_blob, b"archive-bytes").unwrap();
    fs::create_dir_all(&rt_lock).unwrap();
    backdate_path(&rt_stage);

    // Live `runtimes/<sha>.publish-lock` must abort BOTH runtime GC and startup GC.
    prune_stale_update_cache(&paths, &[]);
    prune_stale_desktop_artifacts_on_startup(&paths);
    assert!(rt_lock.is_dir());
    assert!(rt_stage.is_dir(), "live runtime lock must protect .runtime-stage-*");
    assert!(orphan_ver.is_dir(), "live runtime lock must abort version pruning");
    assert!(cache_blob.is_file(), "live runtime lock must protect cache/");

    // Live `cache/.prepare-*.publish-lock` must also abort BOTH runtime GC and startup GC.
    fs::remove_dir(&rt_lock).unwrap();
    let prep_lock = cache_dir.join(".prepare-live.publish-lock");
    fs::create_dir_all(&prep_lock).unwrap();
    prune_stale_update_cache(&paths, &[]);
    prune_stale_desktop_artifacts_on_startup(&paths);
    assert!(prep_lock.is_dir());
    assert!(rt_stage.is_dir(), "live cache prepare lock must protect .runtime-stage-*");
    assert!(orphan_ver.is_dir(), "live cache prepare lock must abort version pruning");
    assert!(cache_blob.is_file(), "live cache prepare lock must protect cache/");
}

#[test]
fn runtime_gc_preserves_staging_and_locks_while_startup_gc_reclaims_stale_orphans() {
    let tmp = tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_path_buf()),
        ..Default::default()
    })
    .unwrap();

    let active_ver = "1".repeat(64);
    let abandoned_ver = "2".repeat(64);
    let orphan_lock_ver = "3".repeat(64);
    let active_rt = "4".repeat(64);
    let stale_rt = "5".repeat(64);

    let versions_dir = paths.desktop_home.join("versions");
    let runtimes_dir = paths.desktop_home.join("runtimes");
    let cache_dir = paths.desktop_home.join("cache");
    fs::create_dir_all(versions_dir.join(&active_ver)).unwrap();
    fs::write(versions_dir.join(&active_ver).join(".ready"), format!("{active_ver}\n")).unwrap();
    fs::create_dir_all(runtimes_dir.join(&active_rt)).unwrap();
    fs::write(runtimes_dir.join(&active_rt).join(".ready"), b"").unwrap();
    fs::create_dir_all(&cache_dir).unwrap();

    write_private_json(
        &paths.seed_marker_path(),
        &json!({
            "version": "1.0.0",
            "sha256": active_ver,
            "runtime_sha256": active_rt,
            "version_root": versions_dir.join(&active_ver).to_string_lossy()
        }),
    )
    .unwrap();

    // Stale orphaned staging dirs and expired locks from a crashed update-worker.
    let stale_ver_stage = versions_dir.join(".version-stage-crashed");
    let stale_app_extract = versions_dir.join(".app-extract-crashed");
    let fresh_ver_stage = versions_dir.join(".version-stage-fresh");
    let abandoned_slot = versions_dir.join(&abandoned_ver);
    let abandoned_lock = versions_dir.join(format!("{abandoned_ver}.publish-lock"));
    let orphan_ver_lock = versions_dir.join(format!("{orphan_lock_ver}.publish-lock"));
    let stale_rt_stage = runtimes_dir.join(".runtime-stage-crashed");
    let stale_rt_junction = runtimes_dir.join(".runtime-stage-crashed.junction");
    let fresh_rt_stage = runtimes_dir.join(".runtime-stage-fresh");
    let stale_rt_lock = runtimes_dir.join(format!("{stale_rt}.publish-lock"));
    let stale_cache_lock = cache_dir.join(".prepare-crashed.publish-lock");

    for dir in [
        &stale_ver_stage,
        &stale_app_extract,
        &fresh_ver_stage,
        &abandoned_slot,
        &abandoned_lock,
        &orphan_ver_lock,
        &stale_rt_stage,
        &stale_rt_junction,
        &fresh_rt_stage,
        &stale_rt_lock,
        &stale_cache_lock,
    ] {
        fs::create_dir_all(dir).unwrap();
    }
    fs::write(stale_ver_stage.join("partial"), b"v").unwrap();
    fs::write(stale_app_extract.join("partial"), b"a").unwrap();
    fs::write(stale_rt_stage.join("partial"), b"r").unwrap();
    fs::write(abandoned_slot.join("partial"), b"old").unwrap();

    for stale in [
        &stale_ver_stage,
        &stale_app_extract,
        &abandoned_slot,
        &abandoned_lock,
        &orphan_ver_lock,
        &stale_rt_stage,
        &stale_rt_junction,
        &stale_rt_lock,
        &stale_cache_lock,
    ] {
        backdate_path(stale);
    }

    // 1. Runtime GC (`clean_stale_temps == false`) must NEVER delete `.runtime-stage-*`,
    // `.version-stage-*`, `.app-extract-*`, or `*.publish-lock`.
    prune_stale_update_cache(&paths, &[]);
    assert!(stale_ver_stage.is_dir());
    assert!(stale_app_extract.is_dir());
    assert!(stale_rt_stage.is_dir());
    assert!(stale_rt_junction.is_dir());
    assert!(fresh_rt_stage.is_dir());
    assert!(abandoned_lock.is_dir());
    assert!(orphan_ver_lock.is_dir());
    assert!(stale_rt_lock.is_dir());
    assert!(stale_cache_lock.is_dir());

    // 2. Startup GC (`clean_stale_temps == true`) reclaims all expired locks, stale orphaned
    // staging dirs, and abandoned unready version slots while preserving active and fresh entries.
    prune_stale_desktop_artifacts_on_startup(&paths);
    assert!(!stale_ver_stage.exists(), "stale .version-stage-* must be reclaimed");
    assert!(!stale_app_extract.exists(), "stale .app-extract-* must be reclaimed");
    assert!(!abandoned_lock.exists(), "expired versions/*.publish-lock must be reclaimed");
    assert!(!abandoned_slot.exists(), "abandoned unready version must not stay pinned forever");
    assert!(!orphan_ver_lock.exists(), "orphan versions/*.publish-lock must be reclaimed");
    assert!(!stale_rt_stage.exists(), "stale .runtime-stage-* must be reclaimed");
    assert!(!stale_rt_junction.exists(), "stale .runtime-stage-*.junction must be reclaimed");
    assert!(!stale_rt_lock.exists(), "expired runtimes/*.publish-lock must be reclaimed");
    assert!(!stale_cache_lock.exists(), "expired cache/*.publish-lock must be reclaimed");

    // Grace-window stages and active slots are preserved.
    assert!(fresh_ver_stage.is_dir(), "fresh .version-stage-* inside grace window stays");
    assert!(fresh_rt_stage.is_dir(), "fresh .runtime-stage-* inside grace window stays");
    assert!(versions_dir.join(&active_ver).is_dir());
    assert!(runtimes_dir.join(&active_rt).is_dir());
}

#[test]
fn runtime_archive_install_respects_active_runtime_publish_lock() {
    let tmp = tempdir().unwrap();
    let runtimes_dir = tmp.path().join("runtimes");
    fs::create_dir_all(&runtimes_dir).unwrap();
    let rt_sha = "6".repeat(64);
    let target = runtimes_dir.join(&rt_sha);
    let lock_dir = target.with_added_extension("publish-lock");
    fs::create_dir_all(&lock_dir).unwrap();
    let dummy_archive = tmp.path().join("runtime.tgz");
    fs::write(&dummy_archive, b"not-a-tar").unwrap();

    let err = crate::local_node::RuntimeArchive::HotUpdate
        .install(&dummy_archive, &runtimes_dir, &target)
        .unwrap_err();
    assert!(
        err.contains("Cannot lock runtime"),
        "expected runtime publication lock rejection, got: {err}"
    );
    assert!(!target.exists());
}
