use super::*;

fn install_blocking_export_fixture(root: &Path, started_flag: &Path, release_flag: &Path, count_log: &Path) -> PathBuf {
    let fake_repo = root.join("repo");
    fs::create_dir_all(fake_repo.join("src/IM/frontend/dist")).unwrap();
    fs::write(
        fake_repo.join("src/IM/frontend/dist/index.html"),
        "<!doctype html><html><body>export</body></html>",
    )
    .unwrap();
    fs::create_dir_all(fake_repo.join("apps/im-server/lib")).unwrap();
    let mock_im = format!(
        r#"const fs = require('node:fs');
const path = require('node:path');
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', c => raw += c);
process.stdin.on('end', () => {{
  const args = process.argv.slice(2);
  const outIdx = args.indexOf('--output-dir');
  const outDir = outIdx >= 0 ? args[outIdx + 1] : '.';
  const input = JSON.parse(raw || '{{}}');
  fs.appendFileSync({count_log:?}, input.admin_username + '\n');
  if (input.admin_username === 'hold_first') {{
    fs.writeFileSync({started_flag:?}, '1');
    const deadline = Date.now() + 10000;
    while (!fs.existsSync({release_flag:?}) && Date.now() < deadline) {{
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }}
  }}
  if (input.admin_username === 'force_fail') {{
    process.stderr.write('simulated export failure\n');
    process.exit(1);
  }}
  const fileName = 'crewden-im-migration-' + input.admin_username + '.tar.gz';
  const archivePath = path.join(outDir, fileName);
  fs.writeFileSync(archivePath, 'fake-tar-gz');
  process.stdout.write(JSON.stringify({{
    ok: true,
    archive_path: archivePath,
    file_name: fileName,
    size_bytes: 11,
    admin_username: input.admin_username,
    public_url: input.public_url
  }}) + '\n');
}});
"#,
        started_flag = started_flag.to_string_lossy(),
        release_flag = release_flag.to_string_lossy(),
        count_log = count_log.to_string_lossy(),
    );
    fs::write(fake_repo.join("apps/im-server/lib/main.js"), mock_im).unwrap();
    fake_repo
}

#[tokio::test]
async fn solo_docker_export_enforces_single_flight_409_and_releases_guard_on_success_and_error() {
    let tmp = tempfile::tempdir().unwrap();
    let started_flag = tmp.path().join("started.flag");
    let release_flag = tmp.path().join("release.flag");
    let count_log = tmp.path().join("count.log");
    let fake_repo = install_blocking_export_fixture(tmp.path(), &started_flag, &release_flag, &count_log);

    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().join("iso")),
        ..Default::default()
    })
    .unwrap();
    fs::create_dir_all(paths.solo_im_data_dir()).unwrap();
    fs::write(paths.solo_im_db_path(), b"sqlite-solo-db").unwrap();

    let host = start_host_server_full(
        paths,
        Some("https://team.example.test"),
        None,
        Some(fake_repo),
        None,
        Arc::new(NoopUiBridge::default()),
    )
    .await
    .unwrap();

    let host_origin = format!("http://127.0.0.1:{}", host.port);
    let cap_cookie = format!("{CAP_COOKIE_NAME}={}", host.state.cap_token);
    let client = reqwest::Client::new();

    // 1. Start Export A which blocks until `release.flag` is created.
    let req_a = {
        let c = client.clone();
        let origin = host_origin.clone();
        let cookie = cap_cookie.clone();
        tokio::spawn(async move {
            super::desktop_http::SOLO_DOCKER_EXPORT
                .request(
                    &c,
                    &origin,
                    &json!({
                        "admin_username": "hold_first",
                        "admin_password": "StrongPassword123!",
                        "public_url": "http://localhost:8011"
                    }),
                )
                .header("Origin", &origin)
                .header("Cookie", &cookie)
                .send()
                .await
                .unwrap()
        })
    };

    let deadline = Instant::now() + Duration::from_secs(10);
    while !started_flag.is_file() && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(started_flag.is_file(), "Export A process did not start in time");

    // 2. Concurrent Export B must fail fast with 409 Conflict and NOT spawn a second process.
    let res_b = super::desktop_http::SOLO_DOCKER_EXPORT
        .request(
            &client,
            &host_origin,
            &json!({
                "admin_username": "concurrent_second",
                "admin_password": "StrongPassword123!",
                "public_url": "http://localhost:8011"
            }),
        )
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(res_b.status(), StatusCode::CONFLICT);
    let body_b: Value = res_b.json().await.unwrap();
    assert_eq!(body_b["code"], json!("solo_export_in_progress"));
    assert!(body_b["detail"].as_str().is_some_and(|s| !s.is_empty()));

    // Release Export A and confirm it completes with 200.
    fs::write(&release_flag, "go").unwrap();
    let res_a = req_a.await.unwrap();
    assert_eq!(res_a.status(), StatusCode::OK);
    let body_a: Value = res_a.json().await.unwrap();
    assert_eq!(body_a["file_name"], json!("crewden-im-migration-hold_first.tar.gz"));

    // 3. Failing export must still release the RAII guard cleanly.
    let res_fail = super::desktop_http::SOLO_DOCKER_EXPORT
        .request(
            &client,
            &host_origin,
            &json!({
                "admin_username": "force_fail",
                "admin_password": "StrongPassword123!",
                "public_url": "http://localhost:8011"
            }),
        )
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(res_fail.status(), StatusCode::INTERNAL_SERVER_ERROR);

    // 4. Subsequent Export C succeeds after both completion and failure released the guard.
    let res_c = super::desktop_http::SOLO_DOCKER_EXPORT
        .request(
            &client,
            &host_origin,
            &json!({
                "admin_username": "after_recovery",
                "admin_password": "StrongPassword123!",
                "public_url": "http://localhost:8011"
            }),
        )
        .header("Origin", &host_origin)
        .header("Cookie", &cap_cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(res_c.status(), StatusCode::OK);

    let spawned: Vec<String> = fs::read_to_string(&count_log)
        .unwrap()
        .lines()
        .map(str::to_string)
        .collect();
    assert_eq!(spawned, vec!["hold_first", "force_fail", "after_recovery"]);
}
