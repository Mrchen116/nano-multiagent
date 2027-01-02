import {
  isCustomAcpWorkerRuntime,
  resolveRuntimeModeOption,
  type CustomAcpWorkerRuntime,
  type RuntimeModeRiskTier,
  type WorkerRuntime,
  type WorkerRuntimeCatalogItem,
} from "@nano/product-contracts/worker-runtimes";
import { ChevronDown } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { bindAnchoredPopover } from "../../chat/components/bind-anchored-popover";
import type { ModelOption } from "../agents/im-agent-config-api";
import { RuntimeBrandTile } from "../shared/brand-logo";
import {
  RiskTierIcon,
  RuntimeModePicker,
  resolveModeOptionsForRuntime,
} from "../shared/runtime-mode-picker";
import {
  consumerRuntimeDisplayName,
  formatCleanEngineDefaultModel,
  resolveNodeEngineStatusPill,
} from "./node-runtime-status";

export interface NodeRuntimeEngineRowProps {
  runtime: WorkerRuntime;
  entry: WorkerRuntimeCatalogItem | undefined;
  checked: boolean;
  isLastEnabled: boolean;
  busy: boolean;
  deleting: boolean;
  confirmingDelete: boolean;
  models: ModelOption[];
  platformDefaultModel?: string | null;
  guardrailDisplayName?: string | null;
  zh: boolean;
  onToggle: (rt: WorkerRuntime) => void;
  onChangeDefaultMode?: (rt: WorkerRuntime, mode: string | null) => void;
  onEditCustom: (entry: WorkerRuntimeCatalogItem) => void;
  onRequestDeleteCustom: (rt: CustomAcpWorkerRuntime) => void;
  onCancelDeleteCustom: () => void;
  onConfirmDeleteCustom: (rt: CustomAcpWorkerRuntime) => void;
}

/** Render one AI execution engine row with brand badge, live status pill, ACP actions, and instant switch. */
export function NodeRuntimeEngineRow({
  runtime: rt,
  entry,
  checked,
  isLastEnabled,
  busy,
  deleting,
  confirmingDelete,
  models,
  platformDefaultModel,
  guardrailDisplayName,
  zh,
  onToggle,
  onChangeDefaultMode,
  onEditCustom,
  onRequestDeleteCustom,
  onCancelDeleteCustom,
  onConfirmDeleteCustom,
}: NodeRuntimeEngineRowProps) {
  const text = (cn: string, en: string) => (zh ? cn : en);
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const modeTriggerRef = useRef<HTMLButtonElement>(null);
  const modePanelRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!modeMenuOpen || !modeTriggerRef.current) return;
    return bindAnchoredPopover(
      modePanelRef,
      modeTriggerRef.current,
      (ev) => {
        const target = ev.target;
        if (target instanceof HTMLElement && target.closest('[data-testid="elevated-mode-confirm-dialog"]')) return;
        setModeMenuOpen(false);
      },
      undefined,
      undefined,
      "below-start",
    );
  }, [modeMenuOpen]);
  const isCustom = isCustomAcpWorkerRuntime(rt);
  const available = rt === "dsh" ? true : Boolean(entry?.available);
  const isUnverifiedCustomDraft = isCustom && !available && !checked;
  const status = entry?.model_probe_status ?? (rt === "dsh" ? "ready" : "unprobed");
  const modelCount = rt === "dsh" ? Math.max(entry?.models.length ?? 0, models.length) : (entry?.models.length ?? 0);
  const defaultModel =
    rt === "dsh"
      ? (platformDefaultModel ?? entry?.default_model ?? null)
      : (entry?.default_model ?? null);

  const explicitDefaultDisplay =
    rt === "dsh" && defaultModel
      ? models.find((m) => m.name === defaultModel)?.display_name || guardrailDisplayName
      : null;
  const shownDefault = formatCleanEngineDefaultModel(defaultModel, explicitDefaultDisplay);
  const labelText = consumerRuntimeDisplayName(rt, zh, entry?.display_name);
  const notLoggedIn = entry?.unready_reason === "not_logged_in" || entry?.auth_status === "unauthenticated";
  const statusPill = resolveNodeEngineStatusPill({
    checked,
    available,
    isCustom,
    modelCount,
    probeStatus: status,
    authStatus: entry?.auth_status,
    unreadyReason: entry?.unready_reason,
    zh,
  });

  const metaLine = !available
    ? isCustom && entry?.detail
      ? entry.detail
      : checked
        ? text("已预先开启 · 本机安装对应工具后自动可用", "Pre-enabled · Activates automatically once installed")
        : text("本机尚未安装 · 安装后自动识别", "Not installed on this computer yet")
    : notLoggedIn
      ? text(
          "本机已安装但尚未登录 · 请先在本机完成登录后再用于主对话或任务执行",
          "Installed locally but not signed in yet · Sign in on this computer before using",
        )
      : status === "ready" || status === "cached"
        ? text(
            `已发现 ${modelCount} 个模型${shownDefault ? ` · 默认 ${shownDefault}` : ""}`,
            `${modelCount} models discovered${shownDefault ? ` · default ${shownDefault}` : ""}`,
          )
        : status === "unavailable"
          ? isCustom && entry?.detail
            ? entry.detail
            : text(
                "暂未探测到模型列表 · 可点右上角「刷新模型」重新检查",
                "Model list unavailable · Click Refresh models above to recheck",
              )
          : text("尚未探测模型列表（可点击右上角刷新模型）", "Models not probed yet (click Refresh models)");

  const { modes: runtimeModes, defaultMode: effectiveDefaultMode } = resolveModeOptionsForRuntime(rt, entry);
  const canEditDefaultMode = Boolean(onChangeDefaultMode && available && (runtimeModes.length > 0 || rt === "dsh"));
  const effectiveDefaultOpt = effectiveDefaultMode
    ? resolveRuntimeModeOption(rt, effectiveDefaultMode, runtimeModes)
    : null;
  const effectiveDefaultLabel = effectiveDefaultOpt
    ? effectiveDefaultOpt.name || effectiveDefaultOpt.id
    : text("引擎默认", "Default");
  const effectiveDefaultRisk: RuntimeModeRiskTier = effectiveDefaultOpt?.risk_tier ?? "balanced";
  const currentStoredNodeMode =
    isCustom
      ? (entry?.acp?.mode?.trim() || null)
      : (entry?.default_mode ?? null);
  const customCommandMeta =
    isCustom && entry?.acp
      ? `${entry.acp.command}${entry.acp.args.length ? ` ${entry.acp.args.join(" ")}` : ""}${
          entry.acp.env_keys && entry.acp.env_keys.length > 0
            ? text(` · ${entry.acp.env_keys.length} 项环境变量`, ` · ${entry.acp.env_keys.length} env vars`)
            : ""
        }`
      : null;
  const switchTitle = isLastEnabled
    ? text("至少需要保留 1 个开启的执行引擎", "Keep at least 1 execution engine enabled")
    : isUnverifiedCustomDraft
      ? text("请先点击「编辑」完成连接验证后再启用", "Click Edit to verify connection before enabling")
      : undefined;

  return (
    <div
      className={`nodes-engine-row${!checked ? " is-off" : ""}${busy ? " disabled" : ""}`}
      data-testid={`node-runtime-row-${rt}`}
    >
      <div className="nodes-engine-brand-main">
        <RuntimeBrandTile
          runtime={rt}
          displayName={entry?.display_name}
          command={entry?.acp?.command}
          muted={!checked || !available}
        />
        <div className="nodes-engine-body">
          <div className="nodes-engine-top">
            <span className="nodes-engine-name">{labelText}</span>
            <span className={`nodes-chip ${statusPill.tone}`}>{statusPill.label}</span>
            {canEditDefaultMode && (
              <span className="rt-mode-pill-wrap">
                <button
                  ref={modeTriggerRef}
                  type="button"
                  disabled={busy}
                  className={`rt-mode-pill rt-mode-pill-compact ${effectiveDefaultRisk}`}
                  data-testid={`node-default-mode-pill-${rt}`}
                  aria-haspopup="dialog"
                  aria-expanded={modeMenuOpen}
                  onClick={() => setModeMenuOpen((open) => !open)}
                >
                  <RiskTierIcon tier={effectiveDefaultRisk} size={12} />
                  <span className="rt-mode-pill-label">
                    {text(`默认：${effectiveDefaultLabel}`, `Default: ${effectiveDefaultLabel}`)}
                  </span>
                  <ChevronDown size={11} aria-hidden="true" />
                </button>
                {modeMenuOpen &&
                  createPortal(
                    <div
                      ref={modePanelRef}
                      className="rt-mode-popover"
                      role="dialog"
                      tabIndex={-1}
                      aria-label={text(`${labelText} 默认权限模式`, `${labelText} default permission mode`)}
                      data-testid={`node-default-mode-popover-${rt}`}
                    >
                      <div className="rt-mode-popover-head">
                        <span className="rt-mode-popover-title">
                          {text(`${labelText} · 电脑默认权限模式`, `${labelText} · Default permission mode`)}
                        </span>
                      </div>
                      <p className="rt-mode-popover-sub">
                        {text(
                          "所有未单独指定权限模式的该引擎助手都将自动跟随此设置。",
                          "Assistants using this engine without a per-agent override inherit this mode.",
                        )}
                      </p>
                      <RuntimeModePicker
                        scope="node"
                        runtime={rt}
                        runtimeDisplayName={labelText}
                        catalogItem={entry}
                        value={currentStoredNodeMode}
                        zh={zh}
                        disabled={busy}
                        onChange={(nextMode) => {
                          setModeMenuOpen(false);
                          onChangeDefaultMode?.(rt, nextMode);
                        }}
                      />
                    </div>,
                    document.body,
                  )}
              </span>
            )}
            {isLastEnabled && (
              <span className="node-runtime-lock-pill" data-testid={`last-enabled-lock-${rt}`}>
                {text("至少保留 1 项", "Keep at least 1")}
              </span>
            )}
          </div>
          <span className={`nodes-engine-meta${!available && isCustom && entry?.detail ? " err" : ""}`}>
            {metaLine}
          </span>
          {customCommandMeta && (
            <span className="nodes-engine-meta node-runtime-cmd-meta">{customCommandMeta}</span>
          )}
        </div>
      </div>

      <div className="nodes-engine-right">
        {isCustom && entry && (
          confirmingDelete ? (
            <>
              <button
                type="button"
                className="nodes-btn danger sm"
                disabled={busy}
                data-testid={`confirm-delete-acp-${rt}`}
                onClick={() => onConfirmDeleteCustom(rt)}
              >
                {deleting ? text("删除中…", "Deleting…") : text("确认删除", "Confirm")}
              </button>
              <button
                type="button"
                className="nodes-btn sm"
                disabled={busy}
                onClick={onCancelDeleteCustom}
              >
                {text("取消", "Cancel")}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="nodes-btn ghost sm"
                disabled={busy}
                data-testid={`edit-acp-${rt}`}
                onClick={() => onEditCustom(entry)}
              >
                {text("编辑", "Edit")}
              </button>
              <button
                type="button"
                className="nodes-btn danger-ghost sm"
                disabled={busy || isLastEnabled}
                title={isLastEnabled ? switchTitle : undefined}
                data-testid={`delete-acp-${rt}`}
                onClick={() => onRequestDeleteCustom(rt)}
              >
                {text("删除", "Delete")}
              </button>
            </>
          )
        )}
        <button
          type="button"
          role="switch"
          aria-checked={checked}
          aria-label={labelText}
          title={switchTitle}
          disabled={busy || isLastEnabled || isUnverifiedCustomDraft}
          className={`nodes-switch${checked ? " checked" : ""}`}
          onClick={() => onToggle(rt)}
        />
      </div>
    </div>
  );
}
