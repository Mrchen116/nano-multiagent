use super::assets::seed_manifest_filename;
use super::seed::ensure_seed_bundle_installed_inner;
use super::*;
use crate::config::{sha256_hex, write_private_json, DesktopCliOptions};
use crate::host_server::{start_host_server_full, RunningHostServer};
use crate::notifications::NoopUiBridge;
use std::sync::Arc;
use std::time::Duration;

fn archive(seed: &Path, name: &str, contents: &Path) -> Value {
    let filename = format!("{name}.tar.gz");
    let archive = seed.join(&filename);
    assert!(Command::new("tar")
        .arg("-czf")
        .arg(&archive)
        .arg("-C")
        .arg(contents)
        .arg(".")
        .status()
        .unwrap()
        .success());
    json!({ "name": filename, "sha256": sha256_hex(&fs::read(archive).unwrap()) })
}

fn isolated_paths(root: &Path) -> DesktopPaths {
    DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(root.to_path_buf()),
        ..Default::default()
    })
    .unwrap()
}

async fn wait_for_seed_error(host: &RunningHostServer) -> String {
    tokio::time::timeout(Duration::from_secs(60), async {
        loop {
            if let Some(error) = host.state.seed_error() {
                return error;
            }
            assert!(!host.state.is_seed_ready(), "seed unexpectedly ready");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("seed worker did not report a failure")
}

#[tokio::test]
async fn seed_retry_repairs_cached_archives_from_bundle() {
    let tmp = tempfile::tempdir().unwrap();
    let seed = tmp.path();
    let runtime = seed.join("runtime");
    let app = seed.join("app");
    let node = runtime.join(standalone_node_rel_path());
    fs::create_dir_all(node.parent().unwrap()).unwrap();
    // Homebrew's node depends on libraries relative to its installation directory.
    #[cfg(unix)]
    fs::write(&node, "#!/bin/sh\nexec node \"$@\"\n").unwrap();
    #[cfg(windows)]
    copy_test_node(&node);
    fs::write(
        runtime.join("layout.mjs"),
        include_bytes!("../../../../packaging/desktop/layout.mjs"),
    )
    .unwrap();
    fs::write(runtime.join("dependencies.json"), "{}").unwrap();
    fs::create_dir_all(app.join("ui/frontend")).unwrap();
    fs::write(
        app.join("ui/frontend/index.html"),
        "<html><head></head><body>fresh desktop</body></html>",
    )
    .unwrap();
    fs::write(app.join("workspaces.json"), "{}").unwrap();
    let descriptor = json!({
        "runtime": archive(seed, "runtime", &runtime),
        "app": archive(seed, "app", &app),
    });
    let raw = serde_json::to_vec(&descriptor).unwrap();
    let target = sha256_hex(&raw);
    fs::write(seed.join("descriptor.json"), &raw).unwrap();
    fs::write(
        seed.join(seed_manifest_filename()),
        json!({
            "package": "descriptor.json", "sha256": target, "version": "1.0.0"
        })
        .to_string(),
    )
    .unwrap();

    let clean = isolated_paths(&seed.join("first-install"));
    let cold = start_host_server_full(
        clean.clone(),
        Some("https://im.crewden.work"),
        Some(seed.to_owned()),
        None,
        None,
        Arc::new(NoopUiBridge::default()),
    )
    .await
    .unwrap();
    tokio::time::timeout(Duration::from_secs(60), async {
        while !cold.state.is_seed_ready() {
            assert!(cold.state.seed_error().is_none(), "{:?}", cold.state.seed_error());
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    let page = reqwest::get(format!("http://127.0.0.1:{}/chat", cold.port))
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(page.contains("fresh desktop"), "{page}");
    let installed = clean.desktop_home.join("versions").join(&target);
    assert!(installed.join("runtime/layout.mjs").is_file());
    assert_eq!(fs::read(installed.join("workspaces.json")).unwrap(), b"{}");

    let paths = isolated_paths(&seed.join("retry"));
    let cache = paths.desktop_home.join("cache");
    fs::create_dir(&cache).unwrap();
    let cached_archive = |name: &str| {
        cache.join(format!(
            "{}-{name}.tar.gz",
            descriptor[name]["sha256"].as_str().unwrap()
        ))
    };
    fs::write(cached_archive("runtime"), b"partial").unwrap();
    let app_archive = seed.join("app.tar.gz");
    let app_bytes = fs::read(&app_archive).unwrap();
    fs::write(cached_archive("app"), vec![0; app_bytes.len()]).unwrap();
    let cached_desc = cache.join(format!("descriptor-{target}.json"));
    fs::write(&cached_desc, b"{").unwrap();
    let older = paths.desktop_home.join("versions/older");
    fs::create_dir_all(&older).unwrap();
    fs::write(older.join(".ready"), "older").unwrap();
    let active = paths
        .desktop_active_path("https://im.crewden.work")
        .unwrap();
    let previous = json!({ "managed_by": "crewden-desktop", "version_root": older, "sha256": "older", "user_stopped": true });
    write_private_json(&active, &previous).unwrap();

    let session_bytes = br#"{"by_origin":{}}"#;
    fs::write(paths.sessions_path(), session_bytes).unwrap();
    let workspace_file = paths.nano_install_root.join("workspace-note.txt");
    fs::write(&workspace_file, "saved note").unwrap();
    fs::write(&app_archive, b"damaged installer").unwrap();

    let host = start_host_server_full(
        paths.clone(),
        Some("https://im.crewden.work"),
        Some(seed.to_owned()),
        None,
        None,
        Arc::new(NoopUiBridge::default()),
    )
    .await
    .unwrap();
    let error = wait_for_seed_error(&host).await;
    assert!(
        error.contains("app.tar.gz") && error.contains("SHA-256 mismatch"),
        "{error}"
    );
    assert!(!paths.seed_marker_path().exists());
    assert!(!paths.desktop_home.join("versions").join(&target).exists());
    assert_eq!(fs::read(older.join(".ready")).unwrap(), b"older");

    fs::write(&app_archive, &app_bytes).unwrap();
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    let bootstrap = client.get(&host.bootstrap_url).send().await.unwrap();
    let cookie = bootstrap.headers()["set-cookie"]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap();
    let retry = || async {
        client
            .post(format!(
                "http://127.0.0.1:{}/desktop/v1/seed/retry",
                host.port
            ))
            .header("Cookie", cookie)
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap();
    };
    #[cfg(windows)]
    {
        let runtimes = paths.desktop_home.join("runtimes");
        // Deny only creation of a child directory so the GUI sees a deterministic
        // filesystem failure before tar starts. The rename ACL is tested separately.
        set_test_acl(&runtimes, "/deny", "*S-1-1-0:(AD)");
        retry().await;
        let error = wait_for_seed_error(&host).await;
        set_test_acl(&runtimes, "/remove:d", "*S-1-1-0");
        assert!(
            error.contains("Create runtime directory") && error.contains("os error 5"),
            "{error}"
        );
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(&active).unwrap()).unwrap(),
            previous
        );
        let page = client
            .get(format!("http://127.0.0.1:{}/chat", host.port))
            .header("Cookie", cookie)
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert!(page.contains("Create runtime directory"));
        assert!(!paths.seed_marker_path().exists());
        assert!(!paths.desktop_home.join("versions").join(&target).exists());
        assert_eq!(fs::read(older.join(".ready")).unwrap(), b"older");
        assert_eq!(fs::read(paths.sessions_path()).unwrap(), session_bytes);
        assert_eq!(fs::read(&workspace_file).unwrap(), b"saved note");
    }
    retry().await;
    tokio::time::timeout(Duration::from_secs(60), async {
        while !host.state.is_seed_ready() {
            assert!(
                host.state.seed_error().is_none(),
                "{:?}",
                host.state.seed_error()
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    let version = paths.desktop_home.join("versions").join(&target);
    assert!(version.join("runtime/layout.mjs").is_file());
    assert_eq!(fs::read(version.join("workspaces.json")).unwrap(), b"{}");
    let current: Value = serde_json::from_slice(&fs::read(active).unwrap()).unwrap();
    assert_eq!(current["sha256"], target);
    assert_eq!(current["user_stopped"], true);
    assert_eq!(fs::read(cached_desc).unwrap(), raw);
    assert_eq!(fs::read(cached_archive("app")).unwrap(), app_bytes);
    assert_eq!(fs::read(older.join(".ready")).unwrap(), b"older");
    assert_eq!(fs::read(paths.sessions_path()).unwrap(), session_bytes);
    assert_eq!(fs::read(workspace_file).unwrap(), b"saved note");
}

#[test]
fn seed_preflight_rejects_low_disk_space_before_unpacking() {
    let tmp = tempfile::tempdir().unwrap();
    let seed = tmp.path();
    let runtime = seed.join("runtime");
    let app = seed.join("app");
    let node = runtime.join(standalone_node_rel_path());
    fs::create_dir_all(node.parent().unwrap()).unwrap();
    #[cfg(unix)]
    fs::write(&node, "#!/bin/sh\nexec node \"$@\"\n").unwrap();
    #[cfg(windows)]
    copy_test_node(&node);
    fs::write(
        runtime.join("layout.mjs"),
        include_bytes!("../../../../packaging/desktop/layout.mjs"),
    )
    .unwrap();
    fs::write(runtime.join("dependencies.json"), "{}").unwrap();
    fs::create_dir(&app).unwrap();
    fs::write(app.join("workspaces.json"), "{}").unwrap();

    let mut rt_meta = archive(seed, "runtime", &runtime);
    let mut app_meta = archive(seed, "app", &app);
    // Simulate production archive metadata (~180 MiB runtime + ~25 MiB app) on a 1.1 GiB free drive.
    rt_meta["size"] = json!(180 * 1024 * 1024u64);
    app_meta["size"] = json!(25 * 1024 * 1024u64);
    let descriptor = json!({
        "runtime": rt_meta,
        "app": app_meta,
    });
    let raw = serde_json::to_vec(&descriptor).unwrap();
    let target = sha256_hex(&raw);
    fs::write(seed.join("descriptor.json"), &raw).unwrap();
    fs::write(
        seed.join(seed_manifest_filename()),
        json!({
            "package": "descriptor.json",
            "sha256": target,
            "version": "1.0.0"
        })
        .to_string(),
    )
    .unwrap();

    let paths = isolated_paths(&seed.join("low-disk"));
    let one_point_one_gib = 1_181_116_006u64; // 1.1 GiB
    let err = ensure_seed_bundle_installed_with_available_bytes(
        &paths,
        Some(seed),
        Some(one_point_one_gib),
    )
    .expect_err("Expected preflight disk space check to fail when only 1.1 GiB is free");
    assert!(err.contains("磁盘可用空间不足"), "unexpected error: {err}");
    assert!(err.contains("1.1 GB"), "expected available 1.1 GB in message: {err}");
    assert!(!paths.desktop_home.join("versions").join(&target).exists());
    assert!(
        query_available_disk_bytes(&paths.desktop_home).unwrap_or(0) > 0,
        "OS free disk space query should return positive available bytes"
    );
    assert_eq!(
        classify_seed_error("Extract app.tar.gz: tar extraction failed: Write failed: No space left on device"),
        SeedErrorKind::DiskFull
    );
    assert_eq!(
        classify_seed_error_for_os(
            "Copy runtime.tar.gz: There is not enough space on the disk. (os error 112)",
            true
        ),
        SeedErrorKind::DiskFull
    );
    assert_eq!(
        classify_seed_error_for_os("Write file: (os error 28)", false),
        SeedErrorKind::DiskFull
    );
    assert_eq!(
        classify_seed_error_for_os("Rename dir: (os error 5)", true),
        SeedErrorKind::PermissionOrLocked
    );
    // Win32 os error 50 (ERROR_NOT_SUPPORTED) and POSIX os error 5 (EIO) / 32 (EPIPE) must NOT match PermissionOrLocked!
    assert_eq!(
        classify_seed_error_for_os("Request failed (os error 50)", true),
        SeedErrorKind::Other
    );
    assert_eq!(
        classify_seed_error_for_os("Read archive: Input/output error (os error 5)", false),
        SeedErrorKind::Other
    );
    assert_eq!(
        classify_seed_error_for_os("Write pipe: Broken pipe (os error 32)", false),
        SeedErrorKind::Other
    );
}

#[cfg(windows)]
fn copy_test_node(destination: &Path) {
    let found = Command::new("node")
        .args(["-p", "process.execPath"])
        .output()
        .unwrap();
    assert!(found.status.success());
    fs::copy(String::from_utf8(found.stdout).unwrap().trim(), destination).unwrap();
}

#[cfg(windows)]
#[test]
fn windows_publishes_ready_runtime_while_backing_file_remains_open() {
    use std::os::windows::fs::OpenOptionsExt;
    let tmp = tempfile::tempdir().unwrap();
    let stage = tmp.path().join("runtime backing");
    let target = tmp.path().join("published-runtime");
    fs::create_dir(&stage).unwrap();
    copy_test_node(&stage.join("node.exe"));
    fs::write(stage.join(".ready"), b"complete").unwrap();
    let held = fs::OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(stage.join(".ready"))
        .unwrap();
    assert_eq!(
        fs::rename(&stage, &target).unwrap_err().raw_os_error(),
        Some(5)
    );
    publish_seed_runtime(&stage, &target).unwrap();
    assert_eq!(fs::read(target.join(".ready")).unwrap(), b"complete");
    drop(held);
}

#[cfg(windows)]
#[test]
fn windows_seed_directory_rename_recovers_after_child_handle_closes() {
    use std::os::windows::fs::OpenOptionsExt;

    let tmp = tempfile::tempdir().unwrap();
    let stage = tmp.path().join(".seed-rt-stage");
    let target = tmp.path().join("installed-runtime");
    fs::create_dir(&stage).unwrap();
    let node = stage.join("node.exe");
    fs::write(&node, b"runtime fixture").unwrap();
    let held = fs::OpenOptions::new()
        .read(true)
        .share_mode(1) // FILE_SHARE_READ, as with a scanner reading the extracted file
        .open(node)
        .unwrap();
    assert_eq!(
        fs::rename(&stage, &target).unwrap_err().raw_os_error(),
        Some(5)
    );
    assert!(!target.exists());
    let release = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(100));
        drop(held);
    });
    publish_seed_directory(&stage, &target).unwrap();
    release.join().unwrap();
    assert_eq!(
        fs::read(target.join("node.exe")).unwrap(),
        b"runtime fixture"
    );
}

#[cfg(windows)]
fn set_test_acl(path: &Path, action: &str, ace: &str) {
    assert!(Command::new("icacls.exe")
        .arg(path)
        .args([action, ace])
        .status()
        .unwrap()
        .success());
}

#[cfg(windows)]
#[test]
fn windows_seed_directory_rename_reports_real_acl_denial() {
    let tmp = tempfile::tempdir().unwrap();
    let stage = tmp.path().join(".seed-ver-stage");
    let target = tmp.path().join("installed-version");
    fs::create_dir(&stage).unwrap();
    fs::write(stage.join(".ready"), "pending").unwrap();
    // NTFS grants rename through DELETE on the object or DELETE_CHILD on its parent.
    set_test_acl(tmp.path(), "/deny", "*S-1-1-0:(DC)");
    set_test_acl(&stage, "/deny", "*S-1-1-0:(D)");
    let result = publish_seed_directory(&stage, &target);
    set_test_acl(&stage, "/remove:d", "*S-1-1-0");
    set_test_acl(tmp.path(), "/remove:d", "*S-1-1-0");
    let error = result.unwrap_err();
    assert!(error.contains("os error 5"), "{error}");
    assert!(error.contains(&*stage.to_string_lossy()), "{error}");
    assert!(error.contains(&*target.to_string_lossy()), "{error}");
    assert!(stage.join(".ready").exists());
    assert!(!target.exists());
}

#[test]
fn installer_preparation_uses_packaged_layout_tools_when_reusing_a_runtime() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let paths = isolated_paths(&root.join("install"));
    let runtime = root.join("runtime-fixture");
    let app = root.join("app-fixture");
    let node = runtime.join(standalone_node_rel_path());
    fs::create_dir_all(node.parent().unwrap()).unwrap();
    #[cfg(windows)]
    copy_test_node(&node);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::write(&node, "#!/bin/sh\nexec node \"$@\"\n").unwrap();
        fs::set_permissions(&node, fs::Permissions::from_mode(0o755)).unwrap();
    }
    let layout_script = concat!(
        "if (process.argv[1].split(/[\\\\/]/).includes('runtimes')) throw Error('cannot execute through the installed runtime');\n",
        include_str!("../../../../packaging/desktop/layout.mjs")
    );
    fs::write(runtime.join("layout.mjs"), layout_script).unwrap();
    fs::write(runtime.join("dependencies.json"), "{}").unwrap();
    fs::create_dir_all(app.join("ui/frontend")).unwrap();
    fs::write(app.join("ui/frontend/index.html"), "new version").unwrap();
    fs::write(app.join("workspaces.json"), "{}").unwrap();
    let descriptor =
        json!({"runtime": archive(root, "runtime", &runtime), "app": archive(root, "app", &app)});
    let raw = serde_json::to_vec(&descriptor).unwrap();
    let target = sha256_hex(&raw);
    fs::write(root.join("descriptor.json"), raw).unwrap();
    fs::write(
        root.join(seed_manifest_filename()),
        json!({"package":"descriptor.json","sha256":target,"version":"3.0.3"}).to_string(),
    )
    .unwrap();

    // An installer cannot launch through a prior per-user runtime junction on Windows 10.
    // Only its packaged tools can be executed in this fixture.
    let reusable = paths
        .desktop_home
        .join("runtimes")
        .join(descriptor["runtime"]["sha256"].as_str().unwrap());
    let installed_node = reusable.join(standalone_node_rel_path());
    fs::create_dir_all(installed_node.parent().unwrap()).unwrap();
    fs::copy(&node, installed_node).unwrap();
    fs::write(reusable.join("layout.mjs"), layout_script).unwrap();
    fs::write(reusable.join(".ready"), "").unwrap();
    let version = paths.desktop_home.join("versions").join(&target);
    fs::create_dir_all(&version).unwrap();
    fs::write(version.join("preserve"), "old").unwrap();
    let install = || ensure_seed_bundle_installed_inner(&paths, Some(root), None, true);
    assert!(install().is_err());
    assert!(!paths.seed_marker_path().exists());
    assert_eq!(fs::read(version.join("preserve")).unwrap(), b"old");

    // OTA crashed after publication, before the readiness marker.
    fs::copy(root.join(seed_manifest_filename()), version.join(".release-manifest.json")).unwrap();
    // Hold the same proper-lockfile lease used by prepareDesktopUpdate.
    let mut publisher = Command::new("node")
        .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("../node"))
        .args(["-e", r#"
            const slot = process.argv[1];
            const release = require('proper-lockfile').lockSync(require('node:path').dirname(slot), {
              lockfilePath: slot + '.publish-lock', realpath: false
            });
            console.log('locked');
            process.stdin.resume().on('end', release);
        "#])
        .arg(&version).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    let mut ack = String::new();
    use std::io::BufRead;
    std::io::BufReader::new(publisher.stdout.take().unwrap()).read_line(&mut ack).unwrap();
    assert_eq!(ack.trim(), "locked");
    let node_stage = version.parent().unwrap().join(".version-stage-live");
    fs::create_dir(&node_stage).unwrap();
    crate::updater::prune_stale_desktop_artifacts_on_startup(&paths);
    assert!(node_stage.exists());
    assert!(install().is_err());
    assert_eq!(fs::read(version.join("preserve")).unwrap(), b"old");
    assert!(!paths.seed_marker_path().exists());
    publisher.kill().unwrap();
    publisher.wait().unwrap();
    let lease = version.with_added_extension("publish-lock");
    assert!(lease.is_dir());
    assert!(Command::new("node").args(["-e", "require('fs').utimesSync(process.argv[1], 1, 1)"])
        .arg(&lease).status().unwrap().success());
    let orphan = version.parent().unwrap().join("c".repeat(64));
    fs::create_dir(&orphan).unwrap();
    crate::updater::prune_stale_desktop_artifacts_on_startup(&paths);
    assert!(!orphan.exists());
    assert!(version.join("preserve").is_file());
    #[cfg(unix)]
    {
        // Only Windows has a deny-delete handle. Elsewhere the existing
        // proper-lockfile owner reclaims its stale lease.
        assert!(install().is_err());
        assert!(Command::new("node")
            .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("../node"))
            .args(["-e", "require('proper-lockfile').lockSync(process.argv[1], { lockfilePath: process.argv[2], realpath: false })()"])
            .arg(version.parent().unwrap()).arg(&lease).status().unwrap().success());
    }
    install().unwrap();
    assert!(!lease.exists());
    crate::updater::prune_stale_desktop_artifacts_on_startup(&paths);
    assert!(fs::read_dir(&paths.desktop_home).unwrap().flatten().any(|entry|
        fs::read(entry.path().join("preserve")).ok().as_deref() == Some(b"old")));
    assert!(!version.join("preserve").exists());
    assert!(version.join(node_rel_path()).is_file());
    assert_eq!(
        fs::read_to_string(version.join("ui/frontend/index.html")).unwrap(),
        "new version"
    );
    assert!(version.join(".ready").is_file());

    // Windows over-installation can also encounter a completely empty SHA slot.
    fs::rename(&version, root.join("previous")).unwrap();
    fs::create_dir(&version).unwrap();
    install().unwrap();
    assert!(verify_ready_ui_version_root(&version));
}

#[test]
fn seed_and_cleanup_reject_linked_version_directories() {
    let tmp = tempfile::tempdir().unwrap();
    let seed = tmp.path();
    let paths = isolated_paths(&seed.join("install"));
    let sha = "b".repeat(64);
    let manifest = json!({"sha256":sha,"package":"descriptor.json"}).to_string();
    fs::write(seed.join(seed_manifest_filename()), &manifest).unwrap();
    let versions = paths.desktop_home.join("versions");
    let outside = seed.join("outside");
    fs::create_dir_all(outside.join("sentinel")).unwrap();
    fs::write(outside.join(".release-manifest.json"), manifest).unwrap();
    let link = |path: &Path| {
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, path).unwrap();
        #[cfg(windows)]
        assert!(Command::new("cmd").args(["/C", "mklink", "/J"])
            .arg(path).arg(&outside).status().unwrap().success());
    };
    link(&versions);
    crate::updater::prune_stale_desktop_artifacts_on_startup(&paths);
    assert!(outside.join("sentinel").is_dir());
    assert!(prepare_installer_seed(&paths, Some(seed)).is_err());
    #[cfg(unix)]
    fs::remove_file(&versions).unwrap();
    #[cfg(windows)]
    fs::remove_dir(&versions).unwrap();
    fs::create_dir(&versions).unwrap();
    link(&versions.join(&sha));
    let stage = seed.join("stage");
    fs::create_dir_all(stage.join(node_rel_path()).parent().unwrap()).unwrap();
    fs::write(stage.join(node_rel_path()), b"node").unwrap();
    fs::create_dir_all(stage.join("ui/frontend")).unwrap();
    fs::write(stage.join("ui/frontend/index.html"), b"ui").unwrap();
    let _lock = lock_versions(&paths, false).unwrap();
    assert!(publish_version(&stage, &versions.join(sha), &paths).is_err());
    let busy = versions.join(".seed-busy");
    fs::create_dir(&busy).unwrap();
    crate::updater::prune_stale_desktop_artifacts_on_startup(&paths);
    assert!(busy.exists());
    assert!(outside.join("sentinel").is_dir());
    assert!(!paths.seed_marker_path().exists());
}

#[test]
fn seed_withholds_ready_when_layout_verify_fails_and_recovers_damaged_ready_slot() {
    let tmp = tempfile::tempdir().unwrap();
    let seed = tmp.path();
    let runtime = seed.join("runtime");
    let app = seed.join("app");
    let node = runtime.join(standalone_node_rel_path());
    fs::create_dir_all(node.parent().unwrap()).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::write(&node, "#!/bin/sh\nexec node \"$@\"\n").unwrap();
        fs::set_permissions(&node, fs::Permissions::from_mode(0o755)).unwrap();
    }
    #[cfg(windows)]
    copy_test_node(&node);
    // Custom layout.mjs that links runtime/app and verifies `sentinel.ok` exists during `verify`.
    fs::write(
        runtime.join("layout.mjs"),
        r#"
import { cpSync, existsSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
const [action, stage, _final, rtDir, appDir] = process.argv.slice(2);
if (action === 'version') {
  cpSync(appDir, stage, { recursive: true });
  symlinkSync(resolve(rtDir), join(stage, 'runtime'), process.platform === 'win32' ? 'junction' : 'dir');
} else if (action === 'verify') {
  if (!existsSync(join(stage, 'sentinel.ok'))) process.exit(3);
}
"#,
    )
    .unwrap();
    fs::write(runtime.join("dependencies.json"), "{}").unwrap();
    fs::create_dir_all(app.join("ui/frontend")).unwrap();
    fs::create_dir_all(app.join("apps/node/lib")).unwrap();
    fs::write(app.join("ui/frontend/index.html"), "<html>ok</html>").unwrap();
    fs::write(app.join("apps/node/lib/cli.js"), "export {};").unwrap();
    fs::write(app.join("workspaces.json"), "{}").unwrap();

    // 1. Archive missing `sentinel.ok` -> layout.mjs verify fails -> seed MUST NOT write `.ready`.
    let bad_desc = json!({
        "runtime": archive(seed, "runtime", &runtime),
        "app": archive(seed, "app-bad", &app),
    });
    let bad_raw = serde_json::to_vec(&bad_desc).unwrap();
    let bad_sha = sha256_hex(&bad_raw);
    fs::write(seed.join("bad-desc.json"), &bad_raw).unwrap();
    fs::write(
        seed.join(seed_manifest_filename()),
        json!({"package": "bad-desc.json", "sha256": bad_sha, "version": "1.0.0"}).to_string(),
    )
    .unwrap();
    let paths = isolated_paths(&seed.join("iso-verify"));
    let err = ensure_seed_bundle_installed(&paths, Some(seed))
        .expect_err("Expected layout.mjs verify failure to fail seed install");
    assert!(err.contains("layout.mjs verify failed"), "{err}");
    let bad_version = paths.desktop_home.join("versions").join(&bad_sha);
    assert!(!bad_version.join(".ready").exists());

    // 2. Healthy archive installs cleanly; then delete `sentinel.ok` while leaving `.ready` intact ->
    // `ensure_seed_bundle_installed` must detect the damaged `.ready` slot and repair it cleanly!
    fs::write(app.join("sentinel.ok"), "ok").unwrap();
    let good_desc = json!({
        "runtime": archive(seed, "runtime-good", &runtime),
        "app": archive(seed, "app-good", &app),
    });
    let good_raw = serde_json::to_vec(&good_desc).unwrap();
    let good_sha = sha256_hex(&good_raw);
    fs::write(seed.join("good-desc.json"), &good_raw).unwrap();
    fs::write(
        seed.join(seed_manifest_filename()),
        json!({"package": "good-desc.json", "sha256": good_sha, "version": "1.0.1"}).to_string(),
    )
    .unwrap();
    let installed = ensure_seed_bundle_installed(&paths, Some(seed))
        .unwrap()
        .unwrap();
    assert!(installed.join(".ready").is_file());
    assert!(installed.join("sentinel.ok").is_file());

    // Damage the ready slot without removing `.ready`, then re-run seed install -> must self-heal!
    fs::remove_file(installed.join("sentinel.ok")).unwrap();
    assert!(!verify_ready_version_bundle_deep(&installed));
    let repaired = ensure_seed_bundle_installed(&paths, Some(seed))
        .unwrap()
        .unwrap();
    assert_eq!(repaired, installed);
    assert!(installed.join("sentinel.ok").is_file());
    assert!(verify_ready_version_bundle_deep(&installed));
}
