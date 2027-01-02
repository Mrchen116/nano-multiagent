import * as Dialog from "@radix-ui/react-dialog";
import {
  CLAUDE_MODE_PRESETS,
  CODEX_MODE_PRESETS,
  DSH_MODE_PRESETS,
  defaultModeForBuiltinRuntime,
  inferRuntimeModeRiskTier,
  resolveRuntimeModeOption,
  type RuntimeModeOption,
  type RuntimeModeRiskTier,
  type WorkerRuntime,
  type WorkerRuntimeCatalogItem,
} from "@nano/product-contracts/worker-runtimes";
import { Shield, ShieldAlert, ShieldCheck } from "lucide-react";
import { useState } from "react";
import "./runtime-mode-picker.css";

/** Resolve selectable permission modes for any engine from live node catalog or built-in presets. */
export function resolveModeOptionsForRuntime(
  runtime: WorkerRuntime,
  catalogItem?: Pick<WorkerRuntimeCatalogItem, "available_modes" | "default_mode" | "acp">,
): { modes: readonly RuntimeModeOption[]; defaultMode: string | null } {
  const fromCatalog = catalogItem?.available_modes?.length
    ? catalogItem.available_modes
    : catalogItem?.acp?.available_modes?.length
      ? catalogItem.acp.available_modes
      : null;
  const modes: readonly RuntimeModeOption[] = fromCatalog
    ? fromCatalog
    : runtime === "dsh"
      ? DSH_MODE_PRESETS
      : runtime === "claude"
        ? CLAUDE_MODE_PRESETS
        : runtime === "codex"
          ? CODEX_MODE_PRESETS
          : [];
  const defaultMode =
    catalogItem?.default_mode
    ?? catalogItem?.acp?.mode
    ?? catalogItem?.acp?.default_mode
    ?? defaultModeForBuiltinRuntime(runtime);
  return { modes, defaultMode };
}

export function riskTierLabel(tier: RuntimeModeRiskTier, zh: boolean): string {
  switch (tier) {
    case "conservative":
      return zh ? "保守" : "Conservative";
    case "elevated":
      return zh ? "高权限" : "Elevated";
    default:
      return zh ? "平衡" : "Balanced";
  }
}

export function RiskTierIcon({ tier, size = 13 }: { tier: RuntimeModeRiskTier; size?: number }) {
  if (tier === "elevated") return <ShieldAlert size={size} aria-hidden="true" />;
  if (tier === "conservative") return <ShieldCheck size={size} aria-hidden="true" />;
  return <Shield size={size} aria-hidden="true" />;
}

export interface ElevatedModeConfirmDialogProps {
  open: boolean;
  zh: boolean;
  targetLabel: string;
  targetId: string;
  runtimeLabel: string;
  runtime?: WorkerRuntime;
  agentDisplayName?: string;
  collaborationScope?: "team" | "project" | "owner_only";
  scope: "node" | "agent";
  onCancel: () => void;
  onConfirm: () => void;
}

/** Confirmation dialog shown ONLY when escalating into an elevated permission tier. */
export function ElevatedModeConfirmDialog({
  open,
  zh,
  targetLabel,
  targetId,
  runtimeLabel,
  runtime,
  agentDisplayName,
  collaborationScope,
  scope,
  onCancel,
  onConfirm,
}: ElevatedModeConfirmDialogProps) {
  const isShared = scope === "agent" && collaborationScope && collaborationScope !== "owner_only";
  const showRawId = runtime !== "dsh" && targetLabel !== targetId;
  const displayMode = showRawId ? `${targetLabel} (${targetId})` : targetLabel;
  const agentTargetName = agentDisplayName?.trim()
    ? zh
      ? `助手「${agentDisplayName.trim()}」（${runtimeLabel}）`
      : `assistant "${agentDisplayName.trim()}" (${runtimeLabel})`
    : zh
      ? `当前助手（${runtimeLabel}）`
      : `this assistant (${runtimeLabel})`;
  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next) onCancel(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="rt-mode-confirm-backdrop" />
        <Dialog.Content className="chat-modal rt-mode-confirm-modal" data-testid="elevated-mode-confirm-dialog">
          <header className="chat-modal-header">
            <Dialog.Title>
              {zh ? "确认切换至高权限模式" : "Confirm elevated permission mode"}
            </Dialog.Title>
            <Dialog.Description>
              {scope === "node"
                ? zh
                  ? `即将把此电脑「${runtimeLabel}」的默认权限模式设为「${displayMode}」，所有跟随电脑默认的该引擎助手都会受影响。`
                  : `This sets the default permission mode for "${runtimeLabel}" on this computer to "${displayMode}", affecting all inheriting assistants.`
                : zh
                  ? `即将把${agentTargetName}切换至「${displayMode}」。切至高权限后，本助手在本机工作区执行常规文件修改与命令将不再逐次弹窗确认。`
                  : `Switching ${agentTargetName} to "${displayMode}" lets it run local workspace edits and commands without per-action prompts.`}
            </Dialog.Description>
          </header>
          <div className="chat-modal-body">
            {isShared && (
              <div className="rt-mode-confirm-warn" data-testid="elevated-mode-shared-warning">
                {collaborationScope === "team"
                  ? zh
                    ? "注意：该助手当前对团队成员公开协作。高权限模式仅放宽本机工具确认，但团队成员发起的请求仍可能触发本机文件与命令操作，请确认工作区范围安全。"
                    : "Heads up: this assistant is shared with team members. Confirm the workspace boundary before enabling elevated local tool autonomy."
                  : zh
                    ? "注意：该助手当前为项目级共享，项目群内成员均可与其协作。请确认其工作区范围后再开启高权限模式。"
                    : "Heads up: this assistant is shared in project groups. Confirm its workspace boundary before enabling elevated mode."}
              </div>
            )}
            <div className="rt-mode-confirm-safety">
              {zh
                ? "产品安全红线保持独立生效：个人助手入站/出站防泄密审核、外部事件写拦截、无人值守保护、凭据/动态 MCP 边界与电脑操作审核不受此设置放宽。"
                : "Product safety redlines remain independent: PA inbound/outbound review, external-event write blocks, unattended guards, credentials/MCP, and computer_use review stay enforced."}
            </div>
          </div>
          <footer className="chat-modal-footer">
            <button
              type="button"
              className="chat-modal-btn-ghost"
              data-testid="elevated-mode-cancel"
              onClick={onCancel}
            >
              {zh ? "取消" : "Cancel"}
            </button>
            <button
              type="button"
              className="chat-modal-btn-primary"
              data-testid="elevated-mode-confirm"
              onClick={onConfirm}
            >
              {zh ? "确认切换" : "Switch mode"}
            </button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export interface RuntimeModePickerProps {
  scope: "node" | "agent";
  runtime: WorkerRuntime;
  runtimeDisplayName: string;
  agentDisplayName?: string;
  catalogItem?: Pick<WorkerRuntimeCatalogItem, "available_modes" | "default_mode" | "acp">;
  /** Explicit saved mode ID, or null when inheriting computer/engine default. */
  value: string | null;
  /** Optional legacy approval_mode stored on an older DSH agent (`cc` / `codex` / null). */
  legacyApprovalMode?: "cc" | "codex" | null;
  collaborationScope?: "team" | "project" | "owner_only";
  zh: boolean;
  disabled?: boolean;
  /** Confirm escalation to elevated tier before invoking onChange. Defaults to true. */
  confirmEscalation?: boolean;
  onChange: (nextMode: string | null) => void;
}

/** Unified permission mode selector shared by Node engine rows, Agent Create/Settings, and Chat quick-switch. */
export function RuntimeModePicker({
  scope,
  runtime,
  runtimeDisplayName,
  agentDisplayName,
  catalogItem,
  value,
  legacyApprovalMode,
  collaborationScope,
  zh,
  disabled = false,
  confirmEscalation = true,
  onChange,
}: RuntimeModePickerProps) {
  const { modes, defaultMode } = resolveModeOptionsForRuntime(runtime, catalogItem);
  const [pendingConfirm, setPendingConfirm] = useState<{ mode: string | null; option: RuntimeModeOption } | null>(null);

  const effectiveCurrentId = value ?? defaultMode;
  const effectiveCurrentOpt = effectiveCurrentId
    ? resolveRuntimeModeOption(runtime, effectiveCurrentId, modes)
    : null;
  const currentRisk: RuntimeModeRiskTier = effectiveCurrentOpt?.risk_tier ?? "balanced";

  const inheritedOption = defaultMode ? resolveRuntimeModeOption(runtime, defaultMode, modes) : null;
  const inheritedLabel = inheritedOption
    ? inheritedOption.name && inheritedOption.name !== inheritedOption.id
      ? `${inheritedOption.name}`
      : inheritedOption.id
    : zh
      ? "引擎内置默认"
      : "Engine built-in default";

  function handleSelect(nextMode: string | null) {
    if (disabled || nextMode === value) return;
    const nextEffectiveId = nextMode ?? defaultMode;
    const nextOpt = nextEffectiveId ? resolveRuntimeModeOption(runtime, nextEffectiveId, modes) : null;
    const nextRisk: RuntimeModeRiskTier = nextOpt?.risk_tier ?? (nextEffectiveId ? inferRuntimeModeRiskTier(nextEffectiveId) : "balanced");

    if (confirmEscalation && nextRisk === "elevated" && currentRisk !== "elevated" && nextOpt) {
      setPendingConfirm({ mode: nextMode, option: nextOpt });
      return;
    }
    onChange(nextMode);
  }

  return (
    <div className="rt-mode-field" data-testid={`runtime-mode-picker-${scope}-${runtime}`}>
      {scope === "agent" && legacyApprovalMode === "cc" && value === null && (
        <div className="rt-mode-legacy-note" data-testid="runtime-mode-legacy-note">
          {zh
            ? "当前助手沿用旧版配置（历史兼容模式）。选择下方任意权限模式后将切换为统一权限体系。"
            : "This assistant still uses a legacy approval setting. Pick any permission mode below to adopt the unified mode system."}
        </div>
      )}

      <div
        className="rt-mode-options"
        role="radiogroup"
        aria-label={zh ? "权限模式" : "Permission mode"}
      >
        <button
          type="button"
          role="radio"
          aria-checked={value === null}
          disabled={disabled}
          data-testid={`runtime-mode-opt-inherit`}
          className={`rt-mode-option${value === null ? " is-selected" : ""}${inheritedOption?.risk_tier === "elevated" ? " is-elevated" : ""}`}
          onClick={() => handleSelect(null)}
        >
          <span className="rt-mode-radio-dot" aria-hidden="true" />
          <span className="rt-mode-option-body">
            <span className="rt-mode-option-top">
              <span className="rt-mode-option-name">
                {scope === "node"
                  ? zh ? "跟随引擎内置默认" : "Follow engine default"
                  : zh ? `跟随电脑默认（${inheritedLabel}）` : `Follow computer default (${inheritedLabel})`}
              </span>
              {inheritedOption?.risk_tier && (
                <span className={`rt-mode-tier-badge ${inheritedOption.risk_tier}`}>
                  {riskTierLabel(inheritedOption.risk_tier, zh)}
                </span>
              )}
            </span>
            <span className="rt-mode-option-desc">
              {scope === "node"
                ? zh
                  ? `使用 ${runtimeDisplayName} 的安全默认权限模式（${inheritedLabel}）。`
                  : `Use the safe built-in default for ${runtimeDisplayName} (${inheritedLabel}).`
                : zh
                  ? "跟随此电脑该引擎的默认权限模式；修改电脑默认时自动同步。"
                  : "Inherits this computer's default mode for this engine and updates with it."}
            </span>
          </span>
        </button>

        {modes.map((option) => {
          const tier: RuntimeModeRiskTier = option.risk_tier ?? inferRuntimeModeRiskTier(option.id);
          const selected = value === option.id;
          const showIdCode = runtime !== "dsh" && Boolean(option.name && option.name !== option.id);
          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={disabled}
              data-testid={`runtime-mode-opt-${option.id}`}
              className={`rt-mode-option${selected ? " is-selected" : ""}${tier === "elevated" ? " is-elevated" : ""}`}
              onClick={() => handleSelect(option.id)}
            >
              <span className="rt-mode-radio-dot" aria-hidden="true" />
              <span className="rt-mode-option-body">
                <span className="rt-mode-option-top">
                  <span className="rt-mode-option-name">{option.name || option.id}</span>
                  {showIdCode && <code className="rt-mode-option-id">{option.id}</code>}
                  <span className={`rt-mode-tier-badge ${tier}`}>{riskTierLabel(tier, zh)}</span>
                </span>
                {option.description && (
                  <span className="rt-mode-option-desc">{option.description}</span>
                )}
              </span>
            </button>
          );
        })}

        {modes.length === 0 && (
          <p className="rt-mode-field-hint">
            {zh
              ? "该引擎暂未上报可选权限模式，刷新模型目录后如支持将自动显示。"
              : "This engine has not reported selectable permission modes yet. Refresh models to re-probe."}
          </p>
        )}
      </div>

      {pendingConfirm && (
        <ElevatedModeConfirmDialog
          open
          zh={zh}
          targetLabel={pendingConfirm.option.name || pendingConfirm.option.id}
          targetId={pendingConfirm.option.id}
          runtimeLabel={runtimeDisplayName}
          runtime={runtime}
          agentDisplayName={agentDisplayName}
          collaborationScope={collaborationScope}
          scope={scope}
          onCancel={() => setPendingConfirm(null)}
          onConfirm={() => {
            const chosen = pendingConfirm.mode;
            setPendingConfirm(null);
            onChange(chosen);
          }}
        />
      )}
    </div>
  );
}
