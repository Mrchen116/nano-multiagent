pub(super) const SCRIPT: &str = r##"  const INIT = __CREWDEN_SEED_INIT__;
  let latestState = { ...INIT };
  let currentMode = INIT.workspaceMode || "solo";
  let retryTarget = "seed";
  let dlBusy = false;
  let ctxSeq = 0;
  let dlModalKey = "";
  let pendingPostSeedRoute = null;

  function buildPostSwitchRoute(pending) {
    const pairCode = pending && typeof pending.pairing_code === "string"
      ? pending.pairing_code.trim()
      : "";
    if (pairCode) {
      const pairKind = (pending && pending.pairing_kind) || "node";
      return "/pair?kind=" + encodeURIComponent(pairKind) + "#code=" + encodeURIComponent(pairCode);
    }
    return "/login";
  }

  function renderDeepLinkModal() {
    const overlay = document.getElementById("dl-overlay");
    const card = document.getElementById("dl-card");
    const chip = document.getElementById("dl-chip");
    const title = document.getElementById("dl-title");
    const desc = document.getElementById("dl-desc");
    const currentLabel = document.getElementById("dl-current-label");
    const currentOriginEl = document.getElementById("dl-current-origin");
    const targetRow = document.getElementById("dl-target-row");
    const targetOriginEl = document.getElementById("dl-target-origin");
    const httpWarn = document.getElementById("dl-http-warn");
    const actionErr = document.getElementById("dl-action-err");
    const dismissBtn = document.getElementById("dl-dismiss-btn");
    const confirmBtn = document.getElementById("dl-confirm-btn");

    const dlError = latestState.deepLinkError || null;
    const pending = latestState.pendingServerSwitch || null;
    const nextModalKey = dlError
      ? ("err:" + dlError)
      : (pending && pending.target_origin
        ? ("sw:" + pending.target_origin + "|" + (pending.pairing_code || "") + "|" + (pending.pairing_kind || ""))
        : "");
    const modalChanged = nextModalKey !== dlModalKey;
    const modalOpened = modalChanged && nextModalKey !== "";
    if (modalChanged) {
      dlModalKey = nextModalKey;
      actionErr.textContent = "";
      actionErr.style.display = "none";
    }
    const currentDisplay = currentMode === "solo"
      ? "本机团队"
      : (latestState.imOrigin || "");

    if (dlError) {
      overlay.classList.add("open");
      card.setAttribute("role", "alertdialog");
      chip.textContent = dlError.includes("明文") ? "安全保护已拦截" : "连接请求无效";
      chip.className = "dl-chip warn";
      title.textContent = dlError.includes("明文")
        ? "已拦截不安全的明文连接请求"
        : "无法识别的服务连接请求";
      desc.textContent = dlError;
      currentLabel.textContent = "当前保持连接的服务";
      currentOriginEl.textContent = currentDisplay;
      targetRow.style.display = "none";
      httpWarn.style.display = "none";
      dismissBtn.textContent = "我知道了";
      dismissBtn.className = "";
      dismissBtn.disabled = dlBusy;
      confirmBtn.style.display = "none";
      if (modalOpened && typeof dismissBtn.focus === "function") dismissBtn.focus();
      return;
    }

    if (pending && pending.target_origin) {
      overlay.classList.add("open");
      card.setAttribute("role", "dialog");
      chip.textContent = "外部连接请求";
      chip.className = "dl-chip";
      const isPair = Boolean(pending.pairing_code && String(pending.pairing_code).trim());
      title.textContent = isPair
        ? "确认连接此本机团队并绑定本机节点？"
        : "确认切换连接的 IM 服务？";
      let bodyText = isPair
        ? "确认后将使用一次性配对码免密登录目标空间，并自动将这台机器作为执行节点绑定上线；当前工作区的本机数据仍会独立保留。"
        : "检测到来自浏览器的服务切换请求。切换后将进入新服务的登录页，原服务的本机配置仍会独立保留。";
      if (!latestState.seedReady) {
        bodyText += " 运行环境准备完成后将自动前往目标团队。";
      }
      desc.textContent = bodyText;
      currentLabel.textContent = "当前服务";
      currentOriginEl.textContent = currentDisplay;
      targetRow.style.display = "block";
      targetOriginEl.textContent = pending.target_origin;
      httpWarn.style.display = pending.is_cleartext_http ? "block" : "none";
      dismissBtn.textContent = "保留原服务";
      dismissBtn.className = "btn-secondary";
      dismissBtn.disabled = dlBusy;
      confirmBtn.style.display = "inline-block";
      confirmBtn.disabled = dlBusy;
      confirmBtn.textContent = dlBusy ? "正在切换…" : "确认切换";
      if (modalOpened && typeof dismissBtn.focus === "function") dismissBtn.focus();
      return;
    }

    overlay.classList.remove("open");
  }

  function formatLogDetail(state) {
    const parts = [];
    if (state.soloLogPath) {
      parts.push("[Solo IM 日志] " + state.soloLogPath + (state.soloLogTail ? "\n" + state.soloLogTail : ""));
    }
    if (state.hostLogPath) {
      parts.push("[Desktop 宿主日志] " + state.hostLogPath + (state.hostLogTail ? "\n" + state.hostLogTail : ""));
    }
    return parts.join("\n\n") || "暂无更多日志输出";
  }

  function soloGuidanceFor(err) {
    if (!err) return "";
    if (err.includes("空间不足") || /no space|enospc|disk full/i.test(err)) {
      return "本机磁盘可用空间不足，释放空间后点击「重试启动」即可继续。";
    }
    if (err.includes("权限") || err.includes("只读") || /permission|access is denied|eacces|eperm|readonly/i.test(err)) {
      return "本机数据目录无写入权限或文件被占用，请检查目录权限后点击「重试启动」，或直接加入团队。";
    }
    return "本机工作区启动遇到异常，请根据下方原因与日志排查后点击「重试启动」，或直接加入团队。";
  }

  let soloStartingSince = null;
  let pollTimer = null;

  function isTerminalFailureState() {
    return (!latestState.seedReady && Boolean(latestState.seedError))
      || (currentMode === "solo" && latestState.soloStartupState === "failed");
  }

  function stopPolling() {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function syncPolling() {
    if (isTerminalFailureState()) {
      stopPolling();
    } else if (pollTimer === null) {
      pollTimer = setInterval(() => { void refreshContext(); }, 600);
    }
  }

  function formatElapsedZh(elapsedMs) {
    const totalSecs = Math.max(0, Math.floor(elapsedMs / 1000));
    if (totalSecs < 60) return totalSecs + " 秒";
    const mins = Math.floor(totalSecs / 60);
    const secs = totalSecs % 60;
    return secs === 0 ? (mins + " 分钟") : (mins + " 分 " + secs + " 秒");
  }

  function formatTimeoutZh(timeoutSecs) {
    const secs = typeof timeoutSecs === "number" && timeoutSecs > 0 ? timeoutSecs : 180;
    return secs >= 60 && secs % 60 === 0 ? ((secs / 60) + " 分钟") : (secs + " 秒");
  }

  function soloPhaseLabel(phase) {
    switch (phase) {
      case "preparing_runtime": return "准备运行环境与数据目录";
      case "launching_im": return "启动本机工作区服务";
      case "waiting_im_ready": return "等待本机工作区服务就绪";
      case "connecting_node": return "连接本机助手节点";
      default: return "初始化本机工作区";
    }
  }

  function soloPhaseHeading(phase) {
    switch (phase) {
      case "preparing_runtime": return "正在准备本机运行环境…";
      case "launching_im": return "正在启动本机工作区服务…";
      case "waiting_im_ready": return "正在等待本机工作区服务就绪…";
      case "connecting_node": return "正在连接本机助手节点…";
      default: return "正在启动本机团队…";
    }
  }

  function soloStartingCopy(elapsedMs, phase, timeoutSecs) {
    const meta = "当前阶段：" + soloPhaseLabel(phase) + " · 已等待 " + formatElapsedZh(elapsedMs);
    if (elapsedMs >= 30000) {
      const cap = formatTimeoutZh(timeoutSecs);
      return {
        heading: "本机团队仍在初始化中…",
        desc: "首次启动或杀毒软件扫描可能耗时较长，服务仍在正常初始化中，请耐心稍候（最多等待 " + cap + "）；也可以查看日志或重试。",
        meta,
        showSecondaryActions: true
      };
    }
    return {
      heading: soloPhaseHeading(phase),
      desc: "正在准备这台电脑上的本机团队，完成后将自动进入引导。",
      meta,
      showSecondaryActions: false
    };
  }

  function applyState(state) {
    latestState = {
      ...latestState,
      ...state,
      hostLogPath: state.hostLogPath || latestState.hostLogPath || INIT.hostLogPath,
      soloLogPath: state.soloLogPath || latestState.soloLogPath || INIT.soloLogPath,
      hostLogTail: state.hostLogTail !== undefined && state.hostLogTail !== null
        ? state.hostLogTail
        : latestState.hostLogTail,
      soloLogTail: state.soloLogTail !== undefined && state.soloLogTail !== null
        ? state.soloLogTail
        : latestState.soloLogTail,
      pendingServerSwitch: dlBusy
        ? latestState.pendingServerSwitch
        : (state.pendingServerSwitch !== undefined ? state.pendingServerSwitch : latestState.pendingServerSwitch),
      deepLinkError: dlBusy
        ? latestState.deepLinkError
        : (state.deepLinkError !== undefined ? state.deepLinkError : latestState.deepLinkError)
    };
    currentMode = latestState.workspaceMode || "solo";
    renderDeepLinkModal();
    const hasFailure = (!latestState.seedReady && Boolean(latestState.seedError))
      || (currentMode === "solo" && latestState.soloStartupState === "failed");
    syncPolling();
    const progress = document.getElementById("progress");
    const startupMeta = document.getElementById("startup-meta");
    const errBox = document.getElementById("error-box");
    const actions = document.getElementById("actions");
    const logDetail = document.getElementById("log-detail");
    const retryBtn = document.getElementById("retry-btn");
    const heading = document.getElementById("heading");
    const desc = document.getElementById("desc");
    const hint = document.getElementById("team-status-hint");

    if (currentMode === "remote") {
      hint.textContent = "目标团队地址：" + (latestState.imOrigin || "");
    } else {
      hint.textContent = "已有团队账号？";
    }

    if (!latestState.seedReady) {
      soloStartingSince = null;
      if (startupMeta) startupMeta.style.display = "none";
      if (logDetail) {
        if (!hasFailure) logDetail.style.display = "none";
        else if (logDetail.style.display === "block") logDetail.textContent = formatLogDetail(latestState);
      }
      if (latestState.seedError) {
        retryTarget = "seed";
        heading.textContent = "运行环境初始化未完成";
        desc.textContent = latestState.seedErrorGuidance || "初始化过程中遇到异常，请根据下方错误说明排查后点击重试。";
        retryBtn.className = "";
        retryBtn.textContent = "重试初始化";
        progress.style.display = "none";
        errBox.style.display = "block";
        actions.style.display = "flex";
        document.getElementById("error-text").textContent = latestState.seedError;
        document.getElementById("log-path").textContent = "日志文件：" + (latestState.hostLogPath || "");
      } else {
        heading.textContent = "正在准备运行环境…";
        desc.textContent = currentMode === "remote"
          ? "正在完成首次运行环境解压，完成后将自动前往团队服务器登录页。"
          : "首次启动正在准备内置运行环境，无需打开命令行，完成后将自动进入本机工作区。";
        progress.style.display = "block";
        errBox.style.display = "none";
        actions.style.display = "none";
      }
      return;
    }

    if (currentMode === "solo" && latestState.soloStartupState === "failed") {
      soloStartingSince = null;
      retryTarget = "solo";
      if (startupMeta) startupMeta.style.display = "none";
      if (logDetail && logDetail.style.display === "block") {
        logDetail.textContent = formatLogDetail(latestState);
      }
      heading.textContent = "本机工作区未能启动";
      desc.textContent = state.soloErrorGuidance || soloGuidanceFor(latestState.soloStartupError);
      retryBtn.className = "";
      retryBtn.textContent = "重试启动";
      progress.style.display = "none";
      errBox.style.display = "block";
      actions.style.display = "flex";
      document.getElementById("error-text").textContent = latestState.soloStartupError || "本机工作区服务启动失败";
      const logs = [latestState.soloLogPath, latestState.hostLogPath].filter(Boolean).join(" / ");
      document.getElementById("log-path").textContent = "本机日志：" + logs;
    } else {
      let showSecondaryActions = false;
      if (currentMode === "solo") {
        if (soloStartingSince === null) soloStartingSince = Date.now();
        const backendElapsed = typeof latestState.soloStartupElapsedMs === "number"
          ? Math.max(0, latestState.soloStartupElapsedMs)
          : 0;
        const elapsedMs = Math.max(backendElapsed, Date.now() - soloStartingSince);
        const copy = soloStartingCopy(elapsedMs, latestState.soloStartupPhase, latestState.soloStartupTimeoutSecs);
        heading.textContent = copy.heading;
        desc.textContent = copy.desc;
        if (startupMeta) {
          startupMeta.textContent = copy.meta;
          startupMeta.style.display = "block";
        }
        showSecondaryActions = copy.showSecondaryActions;
      } else {
        soloStartingSince = null;
        if (startupMeta) startupMeta.style.display = "none";
        heading.textContent = "正在启动本机团队…";
        desc.textContent = "正在准备这台电脑上的本机团队，完成后将自动进入引导。";
      }
      progress.style.display = "block";
      errBox.style.display = "none";
      if (showSecondaryActions) {
        retryTarget = "solo";
        retryBtn.className = "btn-secondary";
        retryBtn.textContent = "重试";
        actions.style.display = "flex";
        if (logDetail && logDetail.style.display === "block") {
          logDetail.textContent = formatLogDetail(latestState);
        }
      } else {
        actions.style.display = "none";
        if (logDetail) logDetail.style.display = "none";
      }
    }
  }

  applyState(INIT);
  const teamInput = document.getElementById("team-origin-input");
  teamInput.placeholder = INIT.officialImOrigin;
  teamInput.value = INIT.lastRemoteImOrigin || INIT.officialImOrigin;

  async function switchToRemoteOrigin(url) {
    const errEl = document.getElementById("team-err");
    errEl.style.display = "none";
    try {
      const res = await fetch(INIT.switchServer.path, {
        method: INIT.switchServer.method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "remote", im_origin: url })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        errEl.textContent = data.detail || "服务器地址无效，请检查后重试";
        errEl.style.display = "block";
        return;
      }
      if (data.seed_ready) {
        window.location.replace("/login");
        return;
      }
      ctxSeq += 1;
      pendingPostSeedRoute = "/login";
      document.getElementById("team-form").style.display = "none";
      applyState({
        seedReady: Boolean(data.seed_ready),
        seedError: data.seed_error,
        seedErrorGuidance: data.seed_error_guidance,
        workspaceMode: data.workspace_mode,
        soloStartupState: data.solo_startup_state,
        soloStartupError: data.solo_startup_error,
        soloStartupPhase: data.solo_startup_phase ?? null,
        soloStartupElapsedMs: data.solo_startup_elapsed_ms ?? null,
        soloStartupTimeoutSecs: data.solo_startup_timeout_secs ?? latestState.soloStartupTimeoutSecs,
        imOrigin: data.im_origin,
        pendingServerSwitch: null,
        deepLinkError: null,
        hostLogPath: data.host_log_path,
        soloLogPath: INIT.soloLogPath,
        hostLogTail: data.host_log_tail,
        soloLogTail: data.solo_log_tail
      });
    } catch {
      errEl.textContent = "连接切换失败，请稍后重试";
      errEl.style.display = "block";
    }
  }

  if (Array.isArray(INIT.savedRemoteWorkspaces) && INIT.savedRemoteWorkspaces.length > 0) {
    const savedList = document.getElementById("saved-teams-list");
    savedList.style.display = "flex";
    INIT.savedRemoteWorkspaces.forEach((ws) => {
      if (!ws || !ws.im_origin) return;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn-secondary";
      btn.textContent = "切换到 " + (ws.label || ws.im_origin);
      btn.addEventListener("click", () => { void switchToRemoteOrigin(ws.im_origin); });
      savedList.appendChild(btn);
    });
  }

  document.getElementById("team-toggle-btn").addEventListener("click", () => {
    const form = document.getElementById("team-form");
    const open = form.style.display === "block";
    form.style.display = open ? "none" : "block";
    if (!open) teamInput.focus();
  });

  document.getElementById("team-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const errEl = document.getElementById("team-err");
    const submitBtn = document.getElementById("team-submit-btn");
    const url = (teamInput.value || "").trim();
    if (!url) {
      errEl.textContent = "请输入团队地址";
      errEl.style.display = "block";
      return;
    }
    errEl.style.display = "none";
    submitBtn.disabled = true;
    try {
      const res = await fetch(INIT.switchServer.path, {
        method: INIT.switchServer.method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "remote", im_origin: url })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        errEl.textContent = data.detail || "服务器地址无效，请检查后重试";
        errEl.style.display = "block";
        return;
      }
      if (data.seed_ready) {
        window.location.replace("/login");
        return;
      }
      ctxSeq += 1;
      pendingPostSeedRoute = "/login";
      document.getElementById("team-form").style.display = "none";
      applyState({
        seedReady: Boolean(data.seed_ready),
        seedError: data.seed_error,
        seedErrorGuidance: data.seed_error_guidance,
        workspaceMode: data.workspace_mode,
        soloStartupState: data.solo_startup_state,
        soloStartupError: data.solo_startup_error,
        soloStartupPhase: data.solo_startup_phase ?? null,
        soloStartupElapsedMs: data.solo_startup_elapsed_ms ?? null,
        soloStartupTimeoutSecs: data.solo_startup_timeout_secs ?? latestState.soloStartupTimeoutSecs,
        imOrigin: data.im_origin,
        pendingServerSwitch: null,
        deepLinkError: null,
        hostLogPath: data.host_log_path,
        soloLogPath: INIT.soloLogPath,
        hostLogTail: data.host_log_tail,
        soloLogTail: data.solo_log_tail
      });
    } catch {
      errEl.textContent = "连接切换失败，请稍后重试";
      errEl.style.display = "block";
    } finally {
      submitBtn.disabled = false;
    }
  });

  document.getElementById("view-log-btn").addEventListener("click", () => {
    const box = document.getElementById("log-detail");
    const open = box.style.display === "block";
    if (open) {
      box.style.display = "none";
      return;
    }
    box.textContent = formatLogDetail(latestState);
    box.style.display = "block";
  });

  document.getElementById("retry-btn").addEventListener("click", async () => {
    const ep = retryTarget === "solo" ? INIT.soloRetry : INIT.retry;
    ctxSeq += 1;
    soloStartingSince = retryTarget === "solo" ? Date.now() : null;
    applyState({
      ...latestState,
      seedReady: retryTarget === "solo",
      seedError: null,
      seedErrorGuidance: null,
      soloStartupState: "starting",
      soloStartupError: null,
      soloStartupPhase: retryTarget === "solo" ? "preparing_runtime" : null,
      soloStartupElapsedMs: retryTarget === "solo" ? 0 : null,
      soloErrorGuidance: null,
      workspaceMode: currentMode
    });
    const seq = ctxSeq;
    try {
      const res = await fetch(ep.path, { method: ep.method });
      if (!res.ok || seq !== ctxSeq) return;
      const ctx = await res.json().catch(() => null);
      if (!ctx || seq !== ctxSeq) return;
      applyState({
        seedReady: Boolean(ctx.seed_ready),
        seedError: ctx.seed_error,
        seedErrorGuidance: ctx.seed_error_guidance,
        workspaceMode: ctx.workspace_mode,
        soloStartupState: ctx.solo_startup_state,
        soloStartupError: ctx.solo_startup_error,
        soloStartupPhase: ctx.solo_startup_phase ?? null,
        soloStartupElapsedMs: ctx.solo_startup_elapsed_ms ?? null,
        soloStartupTimeoutSecs: ctx.solo_startup_timeout_secs ?? latestState.soloStartupTimeoutSecs,
        imOrigin: ctx.im_origin,
        pendingServerSwitch: ctx.pending_server_switch ?? null,
        deepLinkError: ctx.deep_link_error ?? null,
        hostLogPath: ctx.host_log_path,
        soloLogPath: INIT.soloLogPath,
        hostLogTail: ctx.host_log_tail,
        soloLogTail: ctx.solo_log_tail
      });
    } catch {}
  });

  async function dismissDeepLinkModal() {
    if (dlBusy) return;
    dlBusy = true;
    ctxSeq += 1;
    const errEl = document.getElementById("dl-action-err");
    errEl.style.display = "none";
    renderDeepLinkModal();
    try {
      await fetch(INIT.dismissPendingServer.path, { method: INIT.dismissPendingServer.method });
    } catch {
      // Clear local modal state even if host restarted.
    } finally {
      ctxSeq += 1;
      dlBusy = false;
      applyState({ pendingServerSwitch: null, deepLinkError: null });
    }
  }

  document.getElementById("dl-dismiss-btn").addEventListener("click", () => {
    void dismissDeepLinkModal();
  });

  window.addEventListener("keydown", (ev) => {
    if (!ev || ev.key !== "Escape" || dlBusy) return;
    if (latestState.deepLinkError || (latestState.pendingServerSwitch && latestState.pendingServerSwitch.target_origin)) {
      if (typeof ev.preventDefault === "function") ev.preventDefault();
      void dismissDeepLinkModal();
    }
  });

  document.getElementById("dl-confirm-btn").addEventListener("click", async () => {
    const pending = latestState.pendingServerSwitch;
    if (dlBusy || !pending || !pending.target_origin) return;
    dlBusy = true;
    ctxSeq += 1;
    const errEl = document.getElementById("dl-action-err");
    errEl.style.display = "none";
    renderDeepLinkModal();
    const nextRoute = buildPostSwitchRoute(pending);
    try {
      const res = await fetch(INIT.switchServer.path, {
        method: INIT.switchServer.method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "remote", im_origin: pending.target_origin })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        ctxSeq += 1;
        dlBusy = false;
        errEl.textContent = data.detail || "切换服务失败，请稍后重试";
        errEl.style.display = "block";
        renderDeepLinkModal();
        return;
      }
      if (data.seed_ready) {
        window.location.replace(nextRoute);
        return;
      }
      ctxSeq += 1;
      pendingPostSeedRoute = nextRoute;
      dlBusy = false;
      applyState({
        seedReady: Boolean(data.seed_ready),
        seedError: data.seed_error,
        seedErrorGuidance: data.seed_error_guidance,
        workspaceMode: data.workspace_mode,
        soloStartupState: data.solo_startup_state,
        soloStartupError: data.solo_startup_error,
        soloStartupPhase: data.solo_startup_phase ?? null,
        soloStartupElapsedMs: data.solo_startup_elapsed_ms ?? null,
        soloStartupTimeoutSecs: data.solo_startup_timeout_secs ?? latestState.soloStartupTimeoutSecs,
        imOrigin: data.im_origin,
        pendingServerSwitch: null,
        deepLinkError: null,
        hostLogPath: data.host_log_path,
        soloLogPath: INIT.soloLogPath,
        hostLogTail: data.host_log_tail,
        soloLogTail: data.solo_log_tail
      });
    } catch {
      ctxSeq += 1;
      dlBusy = false;
      errEl.textContent = "连接切换失败，请稍后重试";
      errEl.style.display = "block";
      renderDeepLinkModal();
    }
  });

  async function refreshContext() {
    if (dlBusy) return;
    const seq = ctxSeq;
    try {
      const res = await fetch(INIT.context.path, { method: INIT.context.method, cache: "no-store" });
      if (!res.ok || dlBusy || seq !== ctxSeq) return;
      const ctx = await res.json();
      if (dlBusy || seq !== ctxSeq) return;
      if (ctx.seed_ready && (ctx.workspace_mode !== "solo" || ctx.solo_startup_state === "ready")) {
        if (pendingPostSeedRoute) {
          window.location.replace(pendingPostSeedRoute);
        } else if (ctx.workspace_mode === "remote" && INIT.workspaceMode === "solo") {
          window.location.replace("/login");
        } else {
          window.location.reload();
        }
        return;
      }
      applyState({
        seedReady: Boolean(ctx.seed_ready),
        seedError: ctx.seed_error,
        seedErrorGuidance: ctx.seed_error_guidance,
        workspaceMode: ctx.workspace_mode,
        soloStartupState: ctx.solo_startup_state,
        soloStartupError: ctx.solo_startup_error,
        soloStartupPhase: ctx.solo_startup_phase ?? null,
        soloStartupElapsedMs: ctx.solo_startup_elapsed_ms ?? null,
        soloStartupTimeoutSecs: ctx.solo_startup_timeout_secs ?? latestState.soloStartupTimeoutSecs,
        imOrigin: ctx.im_origin,
        pendingServerSwitch: ctx.pending_server_switch ?? null,
        deepLinkError: ctx.deep_link_error ?? null,
        hostLogPath: ctx.host_log_path,
        soloLogPath: INIT.soloLogPath,
        hostLogTail: ctx.host_log_tail,
        soloLogTail: ctx.solo_log_tail
      });
    } catch {}
  }

  if (INIT.contextEventName) {
    window.addEventListener(INIT.contextEventName, () => { void refreshContext(); });
  }
  window.addEventListener("focus", () => { void refreshContext(); });
  syncPolling();
"##;
