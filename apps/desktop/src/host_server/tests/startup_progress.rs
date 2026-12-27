use super::*;

#[tokio::test]
async fn seed_preparation_splash_updates_reassurance_copy_during_slow_solo_startup() {
    let tmp = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&crate::config::DesktopCliOptions {
        isolated_root: Some(tmp.path().join("iso")),
        ..Default::default()
    })
    .unwrap();
    let host = start_host_server_full(
        paths,
        None,
        None,
        None,
        None,
        Arc::new(NoopUiBridge::default()),
    )
    .await
    .unwrap();
    *host.state.seed_status.write().unwrap() = SeedPreparationState::Ready;
    host.state.host_config.write().unwrap().workspace_mode = WorkspaceMode::Solo;
    *host.state.solo_status.write().unwrap() = SoloStartupState::Starting;
    host.state
        .begin_solo_startup_progress(SoloStartupPhase::PreparingRuntime);

    let html = render_seed_preparation_html(&host.state);
    assert!(html.contains("data-testid=\"solo-startup-meta\""));
    let script_start = html.find("<script>").unwrap() + "<script>".len();
    let script_end = html[script_start..].find("</script>").unwrap() + script_start;
    let script_file = tmp.path().join("slow-solo-splash.js");
    fs::write(&script_file, &html[script_start..script_end]).unwrap();

    let node_out = if cfg!(windows) {
        std::process::Command::new("where.exe").arg("node.exe").output().ok()
    } else {
        std::process::Command::new("which").arg("node").output().ok()
    };
    if let Some(node_bin) = node_out
        .filter(|o| o.status.success())
        .and_then(|o| {
            String::from_utf8_lossy(&o.stdout)
                .lines()
                .map(str::trim)
                .find(|line| !line.is_empty())
                .map(PathBuf::from)
        })
        .filter(|p| p.is_file())
    {
        let harness = tmp.path().join("slow-solo-vm.cjs");
        fs::write(
            &harness,
            r#"
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const scriptSrc = fs.readFileSync(process.argv[2], 'utf8');
let now = 1000;
let currentPhase = 'launching_im';
let backendElapsed = 8000;
const fetched = [];
const elements = new Map();
const makeEl = (id) => {
  const listeners = new Map();
  return {
    id, style: {}, textContent: '', value: '', placeholder: '', disabled: false, className: '',
    classList: { add() {}, remove() {}, contains() { return false; } },
    setAttribute() {}, appendChild() {}, focus() {},
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    click() {
      for (const fn of listeners.get('click') || []) fn({ preventDefault() {} });
    },
  };
};
const getEl = (id) => {
  if (!elements.has(id)) elements.set(id, makeEl(id));
  return elements.get(id);
};
const intervals = [];
const ctx = vm.createContext({
  Date: { now: () => now },
  window: { location: { replace() {}, reload() {} }, addEventListener() {} },
  document: { getElementById: getEl, createElement: () => makeEl('btn') },
  fetch: async (url, init) => {
    fetched.push({ url, method: init && init.method });
    if (url === '/desktop/v1/solo/retry') {
      currentPhase = 'preparing_runtime';
      backendElapsed = 0;
    }
    return {
      ok: true,
      json: async () => ({
        seed_ready: true, workspace_mode: 'solo', solo_startup_state: 'starting',
        solo_startup_phase: currentPhase,
        solo_startup_elapsed_ms: backendElapsed,
        solo_startup_timeout_secs: 180,
        solo_log_tail: backendElapsed >= 30000 ? 'booting im-server...' : null,
        host_log_tail: backendElapsed >= 30000 ? 'waiting for health' : null,
        im_origin: 'http://127.0.0.1:18011',
        pending_server_switch: null, deep_link_error: null,
      }),
    };
  },
  setInterval: (fn) => { intervals.push(fn); return 1; },
  encodeURIComponent,
});
vm.runInContext(scriptSrc, ctx);
(async () => {
  // Initial phase: preparing_runtime, elapsed < 30s -> calm progress, actions hidden.
  assert.equal(getEl('heading').textContent, '正在准备本机运行环境…');
  assert.match(getEl('startup-meta').textContent, /准备运行环境与数据目录/);
  assert.equal(getEl('actions').style.display, 'none');

  // Phase transition to launching_im at 8s.
  now += 8000;
  intervals[0]();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(getEl('heading').textContent, '正在启动本机工作区服务…');
  assert.match(getEl('startup-meta').textContent, /启动本机工作区服务 · 已等待 8 秒/);
  assert.equal(getEl('actions').style.display, 'none');

  // Phase transition to waiting_im_ready at 32s -> calm 30s reassurance + secondary log/retry controls.
  currentPhase = 'waiting_im_ready';
  backendElapsed = 32000;
  now += 24000;
  intervals[0]();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(getEl('heading').textContent, '本机团队仍在初始化中…');
  assert.match(getEl('desc').textContent, /首次启动或杀毒软件扫描可能耗时较长/);
  assert.match(getEl('desc').textContent, /3 分钟/);
  assert.match(getEl('startup-meta').textContent, /等待本机工作区服务就绪 · 已等待 32 秒/);
  assert.equal(getEl('progress').style.display, 'block');
  assert.equal(getEl('error-box').style.display, 'none');
  assert.equal(getEl('actions').style.display, 'flex');
  assert.equal(getEl('retry-btn').className, 'btn-secondary');
  assert.equal(getEl('retry-btn').textContent, '重试');

  // Secondary "查看本机日志" stays open and displays live log tails while still starting.
  getEl('view-log-btn').click();
  assert.equal(getEl('log-detail').style.display, 'block');
  assert.match(getEl('log-detail').textContent, /booting im-server/);
  intervals[0]();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(getEl('log-detail').style.display, 'block');

  // Secondary "重试" triggers POST /desktop/v1/solo/retry and resets elapsed timer.
  getEl('retry-btn').click();
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(fetched.some((req) => req.url === '/desktop/v1/solo/retry' && req.method === 'POST'));
  assert.equal(getEl('actions').style.display, 'none');
})().catch((e) => { console.error(e); process.exit(1); });
"#,
        )
        .unwrap();
        let out = std::process::Command::new(&node_bin)
            .arg(&harness)
            .arg(&script_file)
            .output()
            .expect("run slow solo splash vm test");
        assert!(
            out.status.success(),
            "slow solo splash vm failed:\nstdout: {}\nstderr: {}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
    }
}

#[tokio::test]
async fn solo_startup_context_exposes_phase_elapsed_logs_after_30s_and_allows_retry_while_starting() {
    let tmp = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&crate::config::DesktopCliOptions {
        isolated_root: Some(tmp.path().join("iso")),
        ..Default::default()
    })
    .unwrap();
    let host = start_host_server_full(
        paths.clone(),
        None,
        None,
        None,
        None,
        Arc::new(NoopUiBridge::default()),
    )
    .await
    .unwrap();

    *host.state.seed_status.write().unwrap() = SeedPreparationState::Ready;
    host.state.host_config.write().unwrap().workspace_mode = WorkspaceMode::Solo;
    *host.state.solo_status.write().unwrap() = SoloStartupState::Starting;
    host.state
        .begin_solo_startup_progress(SoloStartupPhase::WaitingImReady);

    fs::create_dir_all(paths.solo_im_log_path().parent().unwrap()).unwrap();
    fs::write(paths.solo_im_log_path(), "solo-im slow startup line\n").unwrap();
    append_host_log(Some(&paths), "INFO", "desktop host startup probe");

    // Under 30s: phase/elapsed/timeout are exposed while log tails stay omitted.
    let early_ctx = build_context_payload(&host.state);
    assert!(desktop_http::valid_context_reply(&early_ctx));
    assert_eq!(early_ctx["solo_startup_phase"], json!("waiting_im_ready"));
    assert!(early_ctx["solo_startup_elapsed_ms"].as_u64().is_some());
    assert_eq!(
        early_ctx["solo_startup_timeout_secs"],
        json!(solo_im_health_timeout().as_secs())
    );
    assert!(early_ctx["solo_log_tail"].is_null());

    // Over 30s: slow startup exposes live log tails for the secondary "查看本机日志" action.
    {
        let mut progress = host.state.solo_startup_progress.write().unwrap();
        progress.started_at = Instant::now().checked_sub(Duration::from_secs(35));
    }
    let slow_ctx = build_context_payload(&host.state);
    assert!(desktop_http::valid_context_reply(&slow_ctx));
    assert!(slow_ctx["solo_startup_elapsed_ms"].as_u64().unwrap_or(0) >= 30_000);
    assert!(
        slow_ctx["solo_log_tail"]
            .as_str()
            .is_some_and(|s| s.contains("solo-im slow startup line"))
    );

    // POST /desktop/v1/solo/retry while Starting cancels the in-flight attempt and resets progress.
    let (prev_cancel_tx, prev_cancel_rx) = watch::channel(false);
    *host.state.solo_start_cancel.lock().unwrap() = Some(prev_cancel_tx);
    let client = reqwest::Client::new();
    let retry_res = client
        .post(format!("http://127.0.0.1:{}/desktop/v1/solo/retry", host.port))
        .header("cookie", format!("{}={}", CAP_COOKIE_NAME, host.state.cap_token))
        .header("origin", format!("http://127.0.0.1:{}", host.port))
        .send()
        .await
        .unwrap();
    assert_eq!(retry_res.status(), StatusCode::OK);
    assert!(*prev_cancel_rx.borrow(), "retrying while Starting must cancel prior startup");
}
