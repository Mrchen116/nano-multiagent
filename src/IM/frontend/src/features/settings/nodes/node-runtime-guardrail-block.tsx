import { useState } from "react";
import { SetupSheet } from "../agents/setup-sheet";
import { ShieldCheck } from "lucide-react";
import { Link } from "react-router-dom";
import { humanizeModelLabel } from "../models/humanize-model-label";

export interface NodeRuntimeGuardrailBlockProps {
  nodeId: string;
  zh: boolean;
  models: Array<{
    name: string;
    display_name?: string | null;
    provider?: string | null;
    provider_display_name?: string | null;
  }>;
  platformDefaultModel?: string | null;
  guardrailDisplayName?: string | null;
  approvalModel: string;
  approvalOutOfCatalog?: boolean;
  disabled: boolean;
  returnTo: string;
  testId?: string;
  zeroApiTestId?: string;
  addApiLinkTestId?: string;
  selectId?: string;
  allowCustomInput?: boolean;
  customModelValue?: string;
  onCustomModelChange?: (value: string) => void;
  syncPending?: boolean;
  syncNotice?: string | null;
  errorMessage?: string | null;
  onRetry?: () => void;
  onRefreshModels?: () => Promise<unknown>;
  onRecheck?: () => void;
  recheckPending?: boolean;
  onChange(value: string): void;
}

function formatReadableGuardrailModel(rawName: string, displayName?: string | null): string {
  const cleanId = humanizeModelLabel(rawName) || rawName.replace(/^nano-[0-9a-f-]{8,}\//i, "");
  const cleanDisplay = displayName ? humanizeModelLabel(displayName) : "";
  if (cleanDisplay && cleanDisplay !== cleanId) {
    return `${cleanDisplay} (${cleanId})`;
  }
  return cleanDisplay || cleanId;
}

function buildGuardrailOptionLabels(
  models: NodeRuntimeGuardrailBlockProps["models"],
): Map<string, string> {
  const baseLabels = models.map((m) => formatReadableGuardrailModel(m.name, m.display_name));
  const baseCounts = new Map<string, number>();
  for (const label of baseLabels) {
    baseCounts.set(label, (baseCounts.get(label) ?? 0) + 1);
  }
  const stageOneLabels = models.map((m, idx) => {
    const base = baseLabels[idx]!;
    const provider = (m.provider_display_name || m.provider || "").trim();
    if (provider && (baseCounts.get(base) ?? 0) > 1) {
      return `${base} · ${provider}`;
    }
    return base;
  });
  const stageOneCounts = new Map<string, number>();
  for (const label of stageOneLabels) {
    stageOneCounts.set(label, (stageOneCounts.get(label) ?? 0) + 1);
  }
  const result = new Map<string, string>();
  models.forEach((m, idx) => {
    const label = stageOneLabels[idx]!;
    if ((stageOneCounts.get(label) ?? 0) > 1 && m.name.trim() && label !== m.name.trim()) {
      result.set(m.name, `${label} (${m.name.trim()})`);
    } else {
      result.set(m.name, label);
    }
  });
  return result;
}

/** Standalone reassuring guardian card for AI safety & privacy review model selection. */
export function NodeRuntimeGuardrailBlock({
  nodeId,
  zh,
  models,
  platformDefaultModel,
  guardrailDisplayName,
  approvalModel,
  approvalOutOfCatalog = false,
  disabled,
  returnTo,
  testId = "node-guardrail-model-section",
  zeroApiTestId = "node-guardrail-zero-api-guide",
  addApiLinkTestId = "node-guardrail-add-api-link",
  selectId,
  allowCustomInput = false,
  customModelValue = "",
  onCustomModelChange,
  syncPending = false,
  syncNotice = null,
  errorMessage = null,
  onRetry,
  onRecheck,
  onRefreshModels,
  recheckPending = false,
  onChange,
}: NodeRuntimeGuardrailBlockProps) {
  const text = (cn: string, en: string) => (zh ? cn : en);
  const [adding, setAdding] = useState(false);
  const resolvedSelectId = selectId ?? `node-tool-approval-model-${nodeId}`;
  const optionLabels = buildGuardrailOptionLabels(models);

  return (
    <section
      className="nodes-card node-guardrail-card"
      data-testid={testId}
      aria-label={text("AI 安全与隐私把关", "AI safety & privacy guardrail")}
    >
      {models.length === 0 ? (
        <div className="node-guardrail-card-row" data-testid={zeroApiTestId}>
          <div className="node-guardrail-card-left">
            <span className="node-guardrail-shield warn" aria-hidden="true">
              <ShieldCheck size={20} strokeWidth={1.9} />
            </span>
            <div className="node-guardrail-copy">
              <div className="node-guardrail-title-line">
                <span className="nodes-flat-title">
                  {text("AI 安全与隐私把关", "AI safety & privacy guardrail")}
                </span>
                <span className="nodes-chip warn">{text("未配模型 API", "No model API")}</span>
              </div>
              <p className="nodes-flat-sub">
                {text(
                  "个人单用外部助手可不配模型 API；需要让助手和同事协作，或在操作电脑前多一层 AI 把关时，给节点添一个轻量模型就会自动开启。",
                  "Optional for solo external-assistant use. Add a lightweight model API anytime when collaborating with teammates or wanting extra AI checks before computer actions.",
                )}
              </p>
            </div>
          </div>
          {nodeId && (
            <Link
              className="nodes-btn sm"
              data-testid={addApiLinkTestId}
              to={`/settings/models?node=${encodeURIComponent(nodeId)}&returnTo=${encodeURIComponent(returnTo)}&purpose=guardrail`}
            >
              {text("前往「模型」添加轻量模型", "Add lightweight model")}
            </Link>
          )}
        </div>
      ) : (
        <div className="node-guardrail-card-row">
          <div className="node-guardrail-card-left">
            <span className="node-guardrail-shield" aria-hidden="true">
              <ShieldCheck size={20} strokeWidth={1.9} />
            </span>
            <div className="node-guardrail-copy">
              <div className="node-guardrail-title-line">
                <label className="nodes-flat-title" htmlFor={resolvedSelectId}>
                  {text("AI 安全与隐私把关", "AI safety & privacy guardrail")}
                </label>
                <span className="nodes-chip online">{text("守护中", "Active")}</span>
                {syncPending ? (
                  <span className="nodes-chip local" role="status" data-testid="guardrail-sync-status">
                    {text("同步中…", "Syncing…")}
                  </span>
                ) : syncNotice ? (
                  <span className="nodes-chip online" role="status" data-testid="guardrail-sync-status">
                    ✓ {syncNotice}
                  </span>
                ) : null}
              </div>
              <div className="nodes-flat-sub">
                {text(
                  "对外协作防泄密与高风险电脑操作前自动复查；推荐指定轻快模型，切换立即生效。",
                  "Automatically reviews team privacy and high-risk computer actions across all engines. Changes apply live.",
                )}
              </div>
            </div>
          </div>
          <div className="node-guardrail-control">
            <select
              id={resolvedSelectId}
              aria-label={text("安全审核模型", "Safety review model")}
              className="nodes-select node-guardrail-select"
              disabled={disabled}
              value={approvalModel}
              onChange={(event) => event.target.selectedOptions[0]?.dataset.setup ? setAdding(true) : onChange(event.target.value)}
            >
              <option value="">
                {platformDefaultModel
                  ? (() => {
                      const matched = models.find((m) => m.name === platformDefaultModel);
                      const defLabel = formatReadableGuardrailModel(
                        platformDefaultModel,
                        matched?.display_name || guardrailDisplayName,
                      );
                      return text(
                        `自动跟随默认（${defLabel}）`,
                        `Auto default (${defLabel})`,
                      );
                    })()
                  : text("自动使用节点默认模型", "Auto use node default model")}
              </option>
              {approvalOutOfCatalog && (
                <option value={approvalModel}>{formatReadableGuardrailModel(approvalModel)}</option>
              )}
              {models.map((model) => (
                <option key={model.name} value={model.name}>
                  {optionLabels.get(model.name) ?? formatReadableGuardrailModel(model.name, model.display_name)}
                </option>
              ))}
              {allowCustomInput && (
                <option value="__custom__">
                  {text("手动输入模型标识…", "Enter custom model identifier…")}
                </option>
              )}
              {nodeId && onRefreshModels && <option data-setup="true" value="__add_model__">{text("＋ 添加或管理模型…", "+ Add or manage models…")}</option>}
            </select>
            {adding && onRefreshModels && <SetupSheet key={nodeId} computer={{nodeId,name:nodeId,refresh:onRefreshModels}}
              purpose="review" onClose={() => setAdding(false)}/>}
            {allowCustomInput && approvalModel === "__custom__" && (
              <input
                className="nodes-input"
                aria-label={text("自定义安全审核模型标识", "Custom safety review model identifier")}
                placeholder="provider:model-id"
                disabled={disabled}
                value={customModelValue}
                onChange={(event) => onCustomModelChange?.(event.target.value)}
              />
            )}
          </div>
        </div>
      )}
      {errorMessage && (
        <div className="node-guardrail-error" role="alert" data-testid="guardrail-save-error">
          <span>{errorMessage}</span>
          {(onRecheck || onRetry) && (
            <div style={{ display: "inline-flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
              {onRecheck && (
                <button
                  type="button"
                  className="nodes-btn sm"
                  disabled={recheckPending}
                  data-testid="guardrail-recheck-btn"
                  onClick={onRecheck}
                >
                  {recheckPending ? text("核对中…", "Checking…") : text("重新核对", "Recheck")}
                </button>
              )}
              {onRetry && (
                <button
                  type="button"
                  className="nodes-btn sm"
                  disabled={disabled}
                  data-testid="guardrail-retry-btn"
                  onClick={onRetry}
                >
                  {text("重试", "Retry")}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
