import { Link } from "react-router-dom";

export interface NodeRuntimeGuardrailBlockProps {
  nodeId: string;
  zh: boolean;
  models: Array<{ name: string; display_name?: string | null }>;
  platformDefaultModel?: string | null;
  guardrailDisplayName?: string | null;
  approvalModel: string;
  approvalOutOfCatalog: boolean;
  disabled: boolean;
  returnTo: string;
  onChange(value: string): void;
}

/** Shared flat safety-review model selector & zero-API guidance inside node execution settings. */
export function NodeRuntimeGuardrailBlock({
  nodeId,
  zh,
  models,
  platformDefaultModel,
  guardrailDisplayName,
  approvalModel,
  approvalOutOfCatalog,
  disabled,
  returnTo,
  onChange,
}: NodeRuntimeGuardrailBlockProps) {
  const text = (cn: string, en: string) => (zh ? cn : en);

  return (
    <div className="nodes-guardrail-block" data-testid="node-guardrail-model-section">
      {models.length === 0 ? (
        <div className="nodes-zero-api" data-testid="node-guardrail-zero-api-guide">
          <div>
            <strong>{text("尚未开启 AI 安全把关（未配模型 API）", "AI safety review is off (no model API)")}</strong>
            <p>
              {text(
                "个人单用外部助手可不配模型 API；需要让助手和同事协作，或在操作电脑前多一层 AI 把关时，给节点添一个轻量模型 API 就会自动开启。",
                "Optional for solo external-assistant use. Add a lightweight model API anytime when collaborating with teammates or wanting extra AI checks before computer actions.",
              )}
            </p>
          </div>
          <Link
            className="nodes-btn sm"
            data-testid="node-guardrail-add-api-link"
            to={`/settings/models?node=${encodeURIComponent(nodeId)}&returnTo=${encodeURIComponent(returnTo)}&purpose=guardrail`}
          >
            {text("前往「模型」添加轻量模型 API", "Add a lightweight model API under Models")}
          </Link>
        </div>
      ) : (
        <div className="nodes-guardrail-row">
          <div className="nodes-guardrail-copy">
            <label className="nodes-flat-title" htmlFor={`node-tool-approval-model-${nodeId}`}>
              {text("安全审核模型", "Safety review model")}
            </label>
            <div className="nodes-flat-sub">
              {text(
                "覆盖个人助手入站防注入/出站防泄密、电脑操作审核与内置引擎工具审批；可指定专用轻量模型，或切回默认以释放原模型。",
                "Covers PA inbound/outbound privacy checks, computer-use review, and built-in tool approvals across all engines.",
              )}
            </div>
          </div>
          <div className="nodes-guardrail-control">
            <select
              id={`node-tool-approval-model-${nodeId}`}
              className="nodes-select"
              disabled={disabled}
              value={approvalModel}
              onChange={(event) => onChange(event.target.value)}
            >
              <option value="">
                {platformDefaultModel
                  ? (() => {
                      const defLabel =
                        models.find((m) => m.name === platformDefaultModel)?.display_name ||
                        guardrailDisplayName ||
                        platformDefaultModel.replace(/^nano-[0-9a-f-]{8,}\//i, "");
                      return text(
                        `自动使用默认模型（外部引擎用 ${defLabel}，内置引擎跟随各自模型）`,
                        `Auto default (${defLabel} for external engines; own model for built-in)`,
                      );
                    })()
                  : text("自动使用节点默认模型（默认）", "Auto use node default model (default)")}
              </option>
              {approvalOutOfCatalog && (
                <option value={approvalModel}>{approvalModel.replace(/^nano-[0-9a-f-]{8,}\//i, "")}</option>
              )}
              {models.map((model) => {
                const cleanName = model.name.replace(/^nano-[0-9a-f-]{8,}\//i, "");
                const label =
                  model.display_name && model.display_name !== cleanName
                    ? `${model.display_name} (${cleanName})`
                    : model.display_name || cleanName;
                return (
                  <option key={model.name} value={model.name}>
                    {label}
                  </option>
                );
              })}
            </select>
          </div>
        </div>
      )}
    </div>
  );
}
