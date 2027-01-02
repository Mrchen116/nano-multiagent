use super::boot_context::escape_inline_script_json;
use super::diagnostics::read_log_tail;
use super::*;

pub(super) fn render_seed_preparation_html(state: &HostSharedState) -> String {
    let cfg = state.host_config.read().unwrap().clone();
    let seed_ready = state.is_seed_ready();
    let seed_err = state.seed_error();
    let seed_guidance = seed_err.as_deref().map(seed_error_guidance);
    let solo_state = state.effective_solo_state(&cfg);
    let solo_starting = cfg.is_solo() && solo_state.as_str() == "starting";
    let solo_err = if cfg.is_solo() { solo_state.error() } else { None };
    let solo_guidance = solo_err.as_deref().map(solo_error_guidance);
    let solo_phase = if solo_starting {
        state.solo_startup_phase().map(SoloStartupPhase::as_str)
    } else {
        None
    };
    let solo_elapsed_ms = if solo_starting {
        state.solo_startup_elapsed_ms()
    } else {
        None
    };
    let host_log_tail = read_log_tail(&state.paths.host_log_path(), 4096);
    let solo_log_tail = read_log_tail(&state.paths.solo_im_log_path(), 4096);
    let saved_remote_workspaces: Vec<Value> = cfg
        .saved_workspaces
        .iter()
        .filter(|w| w.mode == WorkspaceMode::Remote)
        .map(|w| {
            json!({
                "label": w.label,
                "im_origin": w.im_origin,
            })
        })
        .collect();
    let init = json!({
        "retry": {"path": desktop_http::SEED_RETRY.path, "method": desktop_http::SEED_RETRY.method.as_str()},
        "soloRetry": {"path": desktop_http::SOLO_RETRY.path, "method": desktop_http::SOLO_RETRY.method.as_str()},
        "switchServer": {"path": desktop_http::SWITCH_SERVER.path, "method": desktop_http::SWITCH_SERVER.method.as_str()},
        "dismissPendingServer": {"path": desktop_http::DISMISS_PENDING_SERVER.path, "method": desktop_http::DISMISS_PENDING_SERVER.method.as_str()},
        "context": {"path": desktop_http::CONTEXT.path, "method": desktop_http::CONTEXT.method.as_str()},
        "contextEventName": desktop_http::WINDOW_CONTEXT,
        "seedReady": seed_ready,
        "seedError": seed_err,
        "seedErrorGuidance": seed_guidance,
        "workspaceMode": cfg.workspace_mode.as_str(),
        "soloStartupState": solo_state.as_str(),
        "soloStartupError": solo_err,
        "soloStartupPhase": solo_phase,
        "soloStartupElapsedMs": solo_elapsed_ms,
        "soloStartupTimeoutSecs": solo_im_health_timeout().as_secs(),
        "soloErrorGuidance": solo_guidance,
        "lastRemoteImOrigin": cfg.last_remote_im_origin,
        "officialImOrigin": crate::config::OFFICIAL_IM_ORIGIN,
        "savedRemoteWorkspaces": saved_remote_workspaces,
        "imOrigin": cfg.im_origin,
        "pendingServerSwitch": state.pending_server_switch.lock().unwrap().clone(),
        "deepLinkError": state.deep_link_error.lock().unwrap().clone(),
        "hostLogPath": state.paths.host_log_path().to_string_lossy(),
        "soloLogPath": state.paths.solo_im_log_path().to_string_lossy(),
        "hostLogTail": host_log_tail,
        "soloLogTail": solo_log_tail,
    });
    let template = [r##"<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>Crewden</title>
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0; width: 100%; height: 100%; overflow: auto;
    background-color: #FCFBFE;
    background-image:
      radial-gradient(ellipse 50% 46% at 16% 14%, rgba(255, 226, 128, 0.24), transparent 72%),
      radial-gradient(ellipse 54% 50% at 86% 86%, rgba(214, 199, 252, 0.28), transparent 72%);
    color: #241D31;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif;
    display: flex; align-items: center; justify-content: center; padding: 20px;
  }
  .card {
    width: min(472px, 100%);
    background: #FFFFFF;
    border: 1px solid #EBE6F4;
    border-radius: 22px;
    padding: 30px 28px 26px;
    box-shadow: 0 22px 54px -22px rgba(48, 32, 73, 0.16);
  }
  .brand { display: flex; align-items: center; gap: 12px; margin-bottom: 20px; }
  .mark {
    width: 44px; height: 44px; border-radius: 14px; background: #FFE688; border: 1px solid #EFD062;
    display: grid; place-items: center; flex-shrink: 0;
  }
  .mark svg { width: 26px; height: 26px; }
  .brand-name { font-size: 16px; font-weight: 700; color: #241D31; letter-spacing: -0.2px; }
  h1 { margin: 0 0 8px; font-size: 21px; font-weight: 700; line-height: 1.3; }
  p { margin: 0; font-size: 13.5px; line-height: 1.55; color: #726886; }
  .bar-track {
    margin-top: 22px; height: 7px; border-radius: 999px;
    background: #F1ECFC; overflow: hidden; position: relative;
  }
  .bar-fill {
    position: absolute; inset: 0 auto 0 0; width: 42%; border-radius: 999px;
    background: linear-gradient(90deg, #D8CEF3, #FFD966);
    animation: slide 1.35s ease-in-out infinite;
  }
  @keyframes slide {
    0% { transform: translateX(-85%); }
    100% { transform: translateX(260%); }
  }
  .startup-meta {
    display: none; margin-top: 10px; font-size: 12px; color: #7C7391;
    line-height: 1.45;
  }
  .error-box {
    display: none; margin-top: 18px; padding: 12px 14px; border-radius: 12px;
    background: #FEF2F2; border: 1px solid #FECACA; color: #991B1B; font-size: 12.5px; line-height: 1.5;
    overflow-wrap: anywhere;
  }
  .log-path {
    margin-top: 8px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 11.5px; color: #655D77; overflow-wrap: anywhere;
  }
  .log-detail {
    display: none; margin-top: 12px; padding: 10px 12px; border-radius: 10px;
    background: #1E192B; color: #EDE9F8; font-size: 11px; line-height: 1.45;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    max-height: 150px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere;
  }
  .actions { display: none; margin-top: 16px; gap: 10px; flex-wrap: wrap; }
  button {
    border: 1px solid #E8BF44; border-radius: 10px; padding: 9px 16px; font-size: 13px; font-weight: 650;
    background: #FFD966; color: #231B2E; cursor: pointer;
  }
  button:hover { background: #FFCF44; }
  button:disabled { opacity: 0.6; cursor: default; }
  .btn-secondary {
    background: #F1ECFC; color: #241D31; border: 1px solid #D8CEF3;
  }
  .btn-secondary:hover { background: #E7DEFA; }
  .team-divider {
    margin-top: 22px; padding-top: 16px;
    border-top: 1px solid rgba(36, 28, 53, 0.08);
  }
  .team-row {
    display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
  }
  .team-hint { font-size: 12.5px; color: #655D77; }
  .team-form { display: none; margin-top: 12px; }
  .team-form label { display: block; font-size: 12px; font-weight: 600; color: #4B435C; margin-bottom: 6px; }
  .team-input-row { display: flex; gap: 8px; }
  .team-input-row input {
    flex: 1; min-width: 0; height: 36px; border-radius: 10px;
    border: 1px solid rgba(36, 28, 53, 0.16); padding: 0 12px; font-size: 13px; color: #1F1D24;
  }
  .team-input-row input:focus { outline: 3px solid rgba(185, 169, 238, 0.35); border-color: #B9A9EE; }
  .team-err { display: none; margin-top: 8px; font-size: 12px; color: #B91C1C; }
  .dl-overlay {
    display: none; position: fixed; inset: 0; z-index: 40;
    background: rgba(20, 18, 26, 0.48); backdrop-filter: blur(2px);
    align-items: center; justify-content: center; padding: 20px;
  }
  .dl-overlay.open { display: flex; }
  .dl-card {
    width: min(460px, 100%); background: #FFFFFF;
    border: 1px solid rgba(36, 28, 53, 0.12); border-radius: 20px;
    padding: 24px 24px 22px; box-shadow: 0 24px 56px -18px rgba(24, 18, 38, 0.32);
  }
  .dl-chip {
    display: inline-block; padding: 3px 10px; border-radius: 999px;
    font-size: 11.5px; font-weight: 600; background: #F1EDFB; color: #1F1D24;
    margin-bottom: 10px;
  }
  .dl-chip.warn { background: #FEF3C7; color: #92400E; }
  .dl-card h2 { margin: 0 0 8px; font-size: 18px; font-weight: 700; color: #1F1D24; }
  .dl-compare {
    margin-top: 14px; padding: 12px 14px; border-radius: 12px;
    background: #F8F7FC; border: 1px solid rgba(36, 28, 53, 0.08);
    display: grid; gap: 10px;
  }
  .dl-compare-row span { display: block; font-size: 11.5px; color: #655D77; margin-bottom: 2px; }
  .dl-compare-row code {
    display: block; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 12.5px; color: #1F1D24; overflow-wrap: anywhere;
  }
  .dl-http-warn {
    display: none; margin-top: 12px; padding: 10px 12px; border-radius: 10px;
    background: #FFFBEB; border: 1px solid #FDE68A; color: #78350F;
    font-size: 12px; line-height: 1.5;
  }
  .dl-http-warn strong { display: block; margin-bottom: 2px; }
  .dl-actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 18px; flex-wrap: wrap; }
</style>
</head>
<body>
  <div class="dl-overlay" id="dl-overlay" data-testid="splash-deep-link-modal">
    <div class="dl-card" id="dl-card" role="dialog" aria-modal="true" aria-labelledby="dl-title">
      <span class="dl-chip" id="dl-chip">外部连接请求</span>
      <h2 id="dl-title">确认切换连接的 IM 服务？</h2>
      <p id="dl-desc"></p>
      <div class="dl-compare">
        <div class="dl-compare-row">
          <span id="dl-current-label">当前服务</span>
          <code id="dl-current-origin"></code>
        </div>
        <div class="dl-compare-row" id="dl-target-row">
          <span>目标服务</span>
          <code id="dl-target-origin"></code>
        </div>
      </div>
      <div class="dl-http-warn" id="dl-http-warn" role="alert">
        <strong>未加密的内网 HTTP 连接</strong>
        <span>目标地址未使用 HTTPS 加密，仅建议在受信任的内网局域网环境连接，请勿在公共网络下输入账号密码或密钥。</span>
      </div>
      <div class="team-err" id="dl-action-err" role="alert"></div>
      <div class="dl-actions">
        <button type="button" class="btn-secondary" id="dl-dismiss-btn">保留原服务</button>
        <button type="button" id="dl-confirm-btn">确认切换</button>
      </div>
    </div>
  </div>
  <main class="card">
    <div class="brand">
      <div class="mark" aria-hidden="true">
        <svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
          <g transform="translate(51 49) rotate(-9) translate(-50 -50)">
            <path fill="#6B43D8" d="M 33,12 H 67 C 82.5,12 91,20.5 91,36 V 52 C 91,67.5 82.5,76 67,76 H 44 L 23.5,90.5 C 20.6,92.5 17,90.4 17,86.9 V 73.2 C 11.2,68.8 9,61.5 9,52 V 36 C 9,20.5 17.5,12 33,12 Z"/>
            <rect x="32.5" y="33" width="12" height="19" rx="6" fill="#FFF0B5"/>
            <path d="M 55.5,44.5 Q 63,34.5 70.5,44.5" fill="none" stroke="#FFF0B5" stroke-width="8.5" stroke-linecap="round"/>
          </g>
        </svg>
      </div>
      <span class="brand-name">Crewden</span>
    </div>
    <h1 id="heading">正在准备启动…</h1>
    <p id="desc">正在准备首次启动环境，完成后将自动进入工作台。</p>
    <div class="bar-track" id="progress"><div class="bar-fill"></div></div>
    <div class="startup-meta" id="startup-meta" data-testid="solo-startup-meta"></div>
    <div class="error-box" id="error-box">
      <div id="error-text"></div>
      <div class="log-path" id="log-path"></div>
    </div>
    <div class="actions" id="actions">
      <button type="button" id="retry-btn">重试</button>
      <button type="button" class="btn-secondary" id="view-log-btn">查看本机日志</button>
    </div>
    <pre class="log-detail" id="log-detail"></pre>
    <div class="team-divider">
      <div class="team-row">
        <span class="team-hint" id="team-status-hint">已有团队账号？</span>
        <button type="button" class="btn-secondary" id="team-toggle-btn" data-testid="prep-connect-team-btn">加入团队</button>
      </div>
      <div id="saved-teams-list" style="display:none; margin-top:10px; gap:8px; flex-wrap:wrap;"></div>
      <form class="team-form" id="team-form" data-testid="prep-connect-team-form">
        <label for="team-origin-input">团队地址</label>
        <div class="team-input-row">
          <input id="team-origin-input" type="url" autocomplete="url" />
          <button type="submit" id="team-submit-btn">前往登录</button>
        </div>
        <div class="team-err" id="team-err"></div>
      </form>
    </div>
  </main>
<script>
"##, startup_script::SCRIPT, r##"</script>
</body>
</html>"##].concat();
    template.replace("__CREWDEN_SEED_INIT__", &escape_inline_script_json(&init))
}
