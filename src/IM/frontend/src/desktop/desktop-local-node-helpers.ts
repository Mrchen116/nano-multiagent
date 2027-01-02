import type { DesktopLocalInspectResponse, DesktopWorkerProbeItem } from "@nano/product-contracts/desktop-local";
import { isCustomAcpWorkerRuntime, type WorkerRuntime } from "@nano/product-contracts/worker-runtimes";
import { DesktopApiError } from "./desktop-api";
import { localizeProxyErrorCode, sanitizeUiErrorText } from "./desktop-proxy-fields";
import { isUncertainInstantSaveError } from "../features/settings/nodes/use-instant-runtime-controller";

/** Localize local-node config save errors into safe, user-facing messages. */
export function localizeConfigSaveError(err: unknown, zh: boolean): string {
  const code = err instanceof DesktopApiError ? err.code : undefined;
  const raw = err instanceof Error ? err.message : "";
  if (code === "invalid_proxy_scheme" || raw.includes("socks://")) {
    return localizeProxyErrorCode("invalid_proxy_scheme", zh);
  }
  if (code === "invalid_proxy_credentials" || raw.includes("Proxy credentials")) {
    return localizeProxyErrorCode("invalid_proxy_credentials", zh);
  }
  if (code === "invalid_proxy_url" || raw.includes("Proxy URL")) {
    return localizeProxyErrorCode("invalid_proxy_url", zh);
  }
  if (code === "unregistered_approval_model" || raw.includes("tool_approval_model is not registered")) {
    return zh
      ? "所选安全审核模型尚未在本机注册，请先在「模型」中添加或恢复默认跟随。"
      : "The selected safety review model is not registered yet; add it in Models or reset to default.";
  }
  if (code === "invalid_env_var" || raw.includes("environment variable") || raw.includes("managed automatically")) {
    return zh
      ? "环境变量名称或取值格式不合法（请使用字母/下划线开头且不重复，代理变量请在上方代理区设置）。"
      : "Invalid or duplicate environment variable name/value.";
  }
  if (code === "invalid_worker_runtimes" || raw.includes("worker runtime")) {
    return zh
      ? "至少需要保留一个开放的后台执行引擎，请勾选至少一项后再保存。"
      : "At least one background engine must remain enabled before saving.";
  }
  if (code === "node_updating") {
    return zh
      ? "本机服务正在升级切换中，请稍候完成后再保存。"
      : "The local service is currently updating; please try again once it finishes.";
  }
  if (code === "runtime_settings_bridge_timeout") {
    return zh
      ? "本机节点热更新响应超时（未重启本机服务）。请稍候刷新状态确认是否已生效，或重新点击保存；若节点持续无响应，可手动重启本机节点。"
      : "Hot-applying local node settings timed out (local service was not restarted). Refresh shortly to check status or save again, or restart the local node manually if unresponsive.";
  }
  if (code === "restart_rolled_back" || raw.includes("rolled back")) {
    return zh
      ? "新设置重启后未能正常就绪，已自动回退至原先可用的设置与运行状态。"
      : "Restart failed under the new settings; automatically rolled back to the previous working configuration.";
  }
  const safeRaw = sanitizeUiErrorText(raw);
  return safeRaw || (zh ? "保存设置失败，已保留原可用设置。" : "Failed to apply settings; previous configuration preserved.");
}

/** Determine whether a Desktop local-node instant save failure may already have committed (timeout or dropped receipt). */
export function isUncertainDesktopSaveError(err: unknown): boolean {
  const status = err instanceof DesktopApiError ? err.status : null;
  const code = err instanceof DesktopApiError ? (err.code ?? null) : null;
  return isUncertainInstantSaveError(err, status, code);
}

/**
 * Determine whether the running Desktop native shell accepts partial `PUT /desktop/v1/local-node/config` PATCHes.
 * macOS shell protocol >= 17 and Windows shell protocol >= 18 support omitted `tool_approval_model` / `environment`.
 * When `shellProtocol` is omitted (unit tests / dev harness), assume partial PATCH is supported.
 */
export function supportsDesktopLocalPartialPatch(
  platform: string | null | undefined,
  shellProtocol: number | null | undefined,
): boolean {
  if (shellProtocol == null) return true;
  if (platform === "win32-x64") return shellProtocol >= 18;
  return shellProtocol >= 17;
}

/** Format sanitized local-node conflict or startup errors for the UI. */
export function formatLocalNodeError(
  error: { code?: string; message?: string; config_path?: string },
  zh: boolean,
): { title: string; guidance: string; configPath?: string } {
  const raw = error.message ?? "";
  if (
    error.code === "gateway_config_mismatch" ||
    raw.includes("Gateway state belongs to another config")
  ) {
    return {
      title: zh
        ? "检测到另一份配置的本地节点仍在运行，无法启动当前配置节点"
        : "Another configured local node is still running; cannot start this configuration",
      guidance: zh
        ? "为避免误停旧节点，已拒绝向其发送信号。请先停止正在运行的旧节点，或检查数据目录中的 .gateway-state.json 后再试。"
        : "Refused to signal the running process to protect it. Stop the other node first or check .gateway-state.json in the data directory, then retry.",
      configPath: error.config_path,
    };
  }
  const firstLine = sanitizeUiErrorText(raw.split(/\r?\n/, 1)[0] ?? "");
  return {
    title: zh ? "本地节点启动失败" : "Local node failed to start",
    guidance:
      firstLine ||
      (zh
        ? "请展开下方运行日志排查原因，或稍后点击「启动」重试。"
        : "Expand the logs below for details, or click Start to retry."),
  };
}

const WORKER_LABELS: Record<string, { zh: string; en: string }> = {
  dsh: { zh: "Crewden 内置引擎", en: "Crewden Built-in" },
  codex: { zh: "Codex", en: "Codex" },
  claude: { zh: "Claude Code", en: "Claude Code" },
  antigravity: { zh: "Antigravity", en: "Antigravity" },
};

/** Resolve localized display label for a Desktop local-node worker runtime. */
export function desktopWorkerLabel(
  rt: WorkerRuntime,
  probe: DesktopWorkerProbeItem | undefined,
  zh: boolean,
): string {
  const builtin = WORKER_LABELS[rt];
  if (builtin) return zh ? builtin.zh : builtin.en;
  return probe?.display_name?.trim() || (isCustomAcpWorkerRuntime(rt) ? rt.slice(4) : rt);
}

export const LOCAL_NODE_ONLINE_POLL_MS = 10_000;
export const LOCAL_NODE_IDLE_POLL_MS = 60_000;

/** Choose background polling cadence: 10s while running/online, 60s fallback while stopped/unbound/foreign. */
export function localNodePollIntervalMs(data: DesktopLocalInspectResponse | undefined): number {
  if (!data) return LOCAL_NODE_ONLINE_POLL_MS;
  if (data.ownership === "managed_online" || data.running) {
    return LOCAL_NODE_ONLINE_POLL_MS;
  }
  return LOCAL_NODE_IDLE_POLL_MS;
}

/** True when a detail mount reused a fresh status-only snapshot that still lacks workers/browser. */
export function shouldUpgradeStatusSnapshotToDetail(
  data:
    | { ownership?: string; inspectRequestHasDetail?: boolean; workers?: unknown; browser?: unknown }
    | undefined,
): boolean {
  if (!data || data.inspectRequestHasDetail !== false) return false;
  if (data.ownership !== "managed_online" && data.ownership !== "managed_stopped") return false;
  return data.workers === undefined || data.browser === undefined;
}

/** Check whether draft environment variables differ from the last saved local node snapshot. */
export function hasDesktopEnvChanged(
  saved: { key: string; value: string }[] | undefined,
  draft: { key: string; value: string }[],
): boolean {
  const savedEnv = (saved ?? [])
    .map((item) => ({ key: item.key.trim(), value: item.value }))
    .filter((item) => item.key !== "");
  const draftEnv = draft
    .map((item) => ({ key: item.key.trim(), value: item.value }))
    .filter((item) => item.key !== "" || item.value.trim() !== "");
  if (savedEnv.length !== draftEnv.length) return true;
  return savedEnv.some((item, idx) => item.key !== draftEnv[idx]?.key || item.value !== draftEnv[idx]?.value);
}
