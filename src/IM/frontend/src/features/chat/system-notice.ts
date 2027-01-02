import type { TFunction } from "i18next";

import type { SystemNotice } from "./chat-types";

const KNOWN_FAILURE_CATEGORIES = new Set([
  "model_unavailable",
  "auth_failed",
  "rate_limited",
  "cli_auth_required",
  "cli_rate_limited",
  "context_overflow",
  "network_error",
  "execution_failed",
]);

/** Return the localized user-facing reason label for an agent failure category. */
export function failureCategoryLabel(t: TFunction, category: string | null | undefined): string {
  const key = category && KNOWN_FAILURE_CATEGORIES.has(category) ? category : "execution_failed";
  return t(`chat.messagePane.agentHealth.category.${key}`);
}

/** Format a recognized notice using browser locale; null keeps stored-text fallback. */
export function formatSystemNotice(
  t: TFunction,
  notice: SystemNotice | null | undefined,
  isDirectChat: boolean,
): string | null {
  if (notice?.kind === "agent_permission_mode_changed") {
    const rtName =
      (typeof notice.runtime_display_name === "string" && notice.runtime_display_name.trim())
      || (typeof notice.runtime === "string" && notice.runtime.trim())
      || "";
    const modeLabel =
      (typeof notice.runtime_mode_label === "string" && notice.runtime_mode_label.trim())
      || (typeof notice.runtime_mode === "string" && notice.runtime_mode.trim())
      || "";
    if (!modeLabel) return null;
    const isEn = t("common.cancel").toLowerCase() === "cancel";
    const isNextTurn = notice.mode_apply_timing === "next_turn";
    const combined = rtName ? `${rtName} · ${modeLabel}` : modeLabel;
    if (isEn) {
      return isNextTurn
        ? `Permission mode switched to "${combined}" (takes effect next turn)`
        : `Permission mode switched to "${combined}"`;
    }
    return isNextTurn
      ? `权限模式已切换为「${combined}」（当前轮次结束后生效）`
      : `权限模式已切换为「${combined}」`;
  }
  if (notice?.kind === "agent_processing_failed") {
    const agent = (typeof notice.agent_display_name === "string" && notice.agent_display_name.trim())
      || (typeof notice.agent_id === "string" && notice.agent_id.trim())
      || "";
    if (!agent) return null;
    const reason = notice.retry_state === "recovered" ? t("chat.messagePane.failureNotice.retryDone")
      : notice.retry_state === "retrying" ? t("chat.messagePane.failureNotice.retrying")
      : notice.retry_interrupted ? t("chat.messagePane.failureNotice.interrupted")
      : failureCategoryLabel(t, notice.failure_category);
    return isDirectChat ? reason : t("chat.messagePane.failureNotice.preview", { agent, reason });
  }
  if (
    notice?.kind !== "self_evolution_review" ||
    typeof notice.source_agent_id !== "string" ||
    typeof notice.source_agent_display_name !== "string" ||
    !notice.source_agent_id.trim() ||
    !notice.source_agent_display_name.trim() ||
    !Array.isArray(notice.updated_targets) ||
    notice.updated_targets.length < 1 ||
    notice.updated_targets.length > 2
  ) {
    return null;
  }
  const targets = new Set(notice.updated_targets);
  if (
    targets.size !== notice.updated_targets.length ||
    [...targets].some((target) => target !== "skills" && target !== "memory")
  ) {
    return null;
  }
  const variant = targets.size === 2
    ? "both"
    : targets.has("skills")
      ? "skills"
      : "memory";
  const chatKind = isDirectChat ? "direct" : "group";
  return t(`chat.messagePane.systemNotice.${chatKind}.${variant}`, {
    agent: notice.source_agent_display_name,
  });
}
