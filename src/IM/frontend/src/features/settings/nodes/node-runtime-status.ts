import {
  isCustomAcpWorkerRuntime,
  type WorkerModelProbeStatus,
  type WorkerRuntime,
} from "@nano/product-contracts/worker-runtimes";
import { humanizeModelLabel } from "../models/humanize-model-label";

export interface EngineStatusPill {
  tone: "online" | "warn" | "offline";
  label: string;
}

/** Friendly consumer-facing display name for an execution runtime (removing raw CLI jargon). */
export function consumerRuntimeDisplayName(
  runtime: WorkerRuntime,
  zh: boolean,
  customDisplayName?: string | null,
): string {
  if (runtime === "dsh") return zh ? "Crewden 内置引擎" : "Crewden Built-in";
  if (runtime === "codex") return "Codex";
  if (runtime === "claude") return "Claude Code";
  if (runtime === "antigravity") return "Antigravity";
  const trimmed = customDisplayName?.trim();
  if (trimmed) return trimmed;
  return isCustomAcpWorkerRuntime(runtime) ? runtime.slice(4) : runtime;
}

/**
 * Full (checked, available, restartRequired, isCustom) status pill matrix.
 * Guarantees unready/uninstalled/restart-pending engines never masquerade as green active.
 */
export function resolveNodeEngineStatusPill(opts: {
  checked: boolean;
  available: boolean;
  restartRequired?: boolean;
  isCustom: boolean;
  modelCount: number;
  probeStatus?: WorkerModelProbeStatus;
  authStatus?: string | null;
  unreadyReason?: string | null;
  zh: boolean;
}): EngineStatusPill {
  const text = (cn: string, en: string) => (opts.zh ? cn : en);
  if (opts.restartRequired) {
    return {
      tone: "warn",
      label: opts.checked
        ? text("已开启 · 需重启节点", "Enabled · Restart required")
        : text("需重启节点", "Restart required"),
    };
  }
  const notLoggedIn = opts.unreadyReason === "not_logged_in" || opts.authStatus === "unauthenticated";
  if (opts.available) {
    if (notLoggedIn) {
      return {
        tone: "warn",
        label: opts.checked
          ? text("已开启 · 未登录", "Enabled · Not signed in")
          : text("未登录", "Not signed in"),
      };
    }
    if (opts.checked) {
      return {
        tone: "online",
        label: text("已启用", "Enabled"),
      };
    }
    return {
      tone: "offline",
      label: text("可开启", "Available"),
    };
  }
  if (opts.checked) {
    return {
      tone: "warn",
      label: opts.isCustom
        ? text("已开启 · 不可用", "Enabled · Unavailable")
        : text("已开启 · 未安装", "Enabled · Not installed"),
    };
  }
  return {
    tone: opts.isCustom ? "warn" : "offline",
    label: opts.isCustom ? text("待验证", "Needs verification") : text("未安装", "Not installed"),
  };
}

/** Format a human-readable default model name stripping internal `nano-<uuid>/` and `<provider>:` prefixes. */
export function formatCleanEngineDefaultModel(
  rawDefaultModel: string | null | undefined,
  explicitDisplayName?: string | null,
): string | null {
  if (!rawDefaultModel || rawDefaultModel === "default") return null;
  if (explicitDisplayName && !explicitDisplayName.includes(":")) {
    return explicitDisplayName;
  }
  const cleaned = humanizeModelLabel(explicitDisplayName || rawDefaultModel);
  return cleaned || null;
}
