use super::*;

#[tokio::test]
async fn cold_start_mode_resolution_priority_and_legacy_remote_preservation() {
    use tempfile::tempdir;
    let fake_repo = tempdir().unwrap();
    fs::create_dir_all(fake_repo.path().join("src/IM/frontend/dist")).unwrap();
    fs::write(
        fake_repo.path().join("src/IM/frontend/dist/index.html"),
        "<!doctype html><html><head><title>App</title></head><body>ok</body></html>",
    )
    .unwrap();
    fs::create_dir_all(fake_repo.path().join("apps/node/lib")).unwrap();
    fs::write(fake_repo.path().join("apps/node/lib/cli.js"), "// stub").unwrap();
    fs::create_dir_all(fake_repo.path().join("apps/im-server/lib")).unwrap();
    fs::write(fake_repo.path().join("apps/im-server/lib/main.js"), "// stub").unwrap();

    // Level 5: Clean generic install -> defaults to Solo mode (`storage_key == "solo://local"`).
    {
        let tmp = tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(tmp.path().to_path_buf()),
            ..Default::default()
        })
        .unwrap();
        // Create a file where `solo-im` directory should be so Solo startup fails deterministically in <1ms without spawning Node.
        fs::create_dir_all(&paths.nano_install_root).unwrap();
        fs::write(paths.solo_im_data_dir(), "not-a-dir").unwrap();
        let host = start_host_server_full(
            paths.clone(),
            None,
            None,
            Some(fake_repo.path().to_path_buf()),
            None,
            Arc::new(NoopUiBridge::default()),
        )
        .await
        .unwrap();
        let cfg = host.state.host_config.read().unwrap().clone();
        assert_eq!(cfg.workspace_mode, WorkspaceMode::Solo);
        assert_eq!(cfg.storage_key(), SOLO_STORAGE_KEY);
        assert_eq!(cfg.im_origin, format!("http://127.0.0.1:{}", DEFAULT_SOLO_IM_PORT));
        // Wait briefly for deterministic missing-bundle failure -> diagnostic page renders "加入团队"
        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        while !matches!(*host.state.solo_status.read().unwrap(), SoloStartupState::Failed(_))
            && std::time::Instant::now() < deadline
        {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        let page = reqwest::get(format!("http://127.0.0.1:{}/", host.port))
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert!(page.contains("加入团队"));
        assert!(page.contains("本机工作区未能启动"));
    }

    // Level 4: Clean install with `desktop-defaults.json` -> defaults to Remote mode.
    {
        let tmp = tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(tmp.path().to_path_buf()),
            ..Default::default()
        })
        .unwrap();
        let seed_dir = tmp.path().join("enterprise-seed");
        fs::create_dir_all(&seed_dir).unwrap();
        fs::write(
            seed_dir.join("desktop-defaults.json"),
            r#"{"default_im_origin":"http://10.88.1.12:8011"}"#,
        )
        .unwrap();
        let host = start_host_server_full(
            paths,
            None,
            Some(seed_dir),
            Some(fake_repo.path().to_path_buf()),
            None,
            Arc::new(NoopUiBridge::default()),
        )
        .await
        .unwrap();
        let cfg = host.state.host_config.read().unwrap().clone();
        assert_eq!(cfg.workspace_mode, WorkspaceMode::Remote);
        assert_eq!(cfg.im_origin, "http://10.88.1.12:8011");
        assert_eq!(cfg.storage_key(), "http://10.88.1.12:8011");
    }

    // Level 3: Existing legacy `host-config.json` without `workspace_mode` -> deserializes as Remote!
    {
        let tmp = tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(tmp.path().to_path_buf()),
            ..Default::default()
        })
        .unwrap();
        fs::create_dir_all(&paths.desktop_home).unwrap();
        fs::write(
            paths.host_config_path(),
            r#"{"persisted_port":0,"im_origin":"https://im.crewden.work","context_epoch":7}"#,
        )
        .unwrap();
        let host = start_host_server_full(
            paths,
            None,
            None,
            Some(fake_repo.path().to_path_buf()),
            None,
            Arc::new(NoopUiBridge::default()),
        )
        .await
        .unwrap();
        let cfg = host.state.host_config.read().unwrap().clone();
        assert_eq!(cfg.workspace_mode, WorkspaceMode::Remote);
        assert_eq!(cfg.im_origin, "https://im.crewden.work");
        assert_eq!(cfg.context_epoch, 7);
    }

    // Level 2 & Level 1: Cold-start deep link and explicit `--im-origin` initialize Remote mode.
    {
        let tmp = tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(tmp.path().to_path_buf()),
            ..Default::default()
        })
        .unwrap();
        let host = start_host_server_full(
            paths,
            None,
            None,
            Some(fake_repo.path().to_path_buf()),
            Some("crewden-desktop://connect?origin=https%3A%2F%2Fteam.example.com"),
            Arc::new(NoopUiBridge::default()),
        )
        .await
        .unwrap();
        let cfg = host.state.host_config.read().unwrap().clone();
        assert_eq!(cfg.workspace_mode, WorkspaceMode::Remote);
        assert_eq!(
            host.state
                .pending_server_switch
                .lock()
                .unwrap()
                .as_ref()
                .map(|p| p.target_origin.as_str()),
            Some("https://team.example.com")
        );
    }
    {
        let tmp = tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(tmp.path().to_path_buf()),
            ..Default::default()
        })
        .unwrap();
        let host = start_host_server_full(
            paths,
            Some("http://127.0.0.1:18055"),
            None,
            Some(fake_repo.path().to_path_buf()),
            Some("crewden-desktop://connect?origin=https%3A%2F%2Fteam.example.com"),
            Arc::new(NoopUiBridge::default()),
        )
        .await
        .unwrap();
        let cfg = host.state.host_config.read().unwrap().clone();
        assert_eq!(cfg.workspace_mode, WorkspaceMode::Remote);
        assert_eq!(cfg.im_origin, "http://127.0.0.1:18055");
    }
}
