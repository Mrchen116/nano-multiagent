import type {
  CustomAcpModeOption,
  CustomAcpWorkerProbeResult,
} from "@nano/product-contracts/worker-runtimes";
import type { RefObject } from "react";

export function formatModeLabel(modeId: string, modes: readonly CustomAcpModeOption[]): string {
  const matched = modes.find((m) => m.id === modeId);
  if (matched?.name && matched.name !== matched.id) {
    return `${matched.name} (${matched.id})`;
  }
  return modeId;
}

interface NoModesFallbackProps {
  mode: string;
  autoOpenDetails: boolean;
  looksLikeCliFlag: boolean;
  busy: boolean;
  text: (cn: string, en: string) => string;
  onModeChange: (value: string) => void;
}

export function AcpNoModesFallback({
  mode,
  autoOpenDetails,
  looksLikeCliFlag,
  busy,
  text,
  onModeChange,
}: NoModesFallbackProps) {
  return (
    <div className="acp-no-modes-box" data-testid="acp-no-modes-box">
      <div>
        {text(
          "该引擎当前未声明可选运行模式，派工与对话时将使用引擎默认设置。",
          "This engine did not report selectable running modes. Its built-in default mode will be used.",
        )}
      </div>
      <details className="acp-advanced-details" open={autoOpenDetails || undefined}>
        <summary>
          {text(
            "高级：手动指定模式 ID（仅当引擎文档明确要求时填写）",
            "Advanced: manual mode ID override (only if required by engine docs)",
          )}
        </summary>
        <div className="acp-advanced-inner">
          <input
            id="acp-worker-mode-manual"
            className={`acp-modal-input acp-modal-mono${looksLikeCliFlag ? " field-error" : ""}`}
            type="text"
            value={mode}
            placeholder={text("留空使用引擎默认", "Leave empty for engine default")}
            disabled={busy}
            onChange={(e) => onModeChange(e.target.value)}
          />
          {looksLikeCliFlag && (
            <div className="acp-flag-warn" role="alert" data-testid="acp-mode-flag-warning">
              {text(
                "检测到以 `-` 开头的值，这通常是命令行启动参数（CLI flag），应填写在「启动参数」中而非运行模式。",
                "Values starting with `-` look like CLI flags and belong in Launch arguments rather than Running Mode.",
              )}
            </div>
          )}
        </div>
      </details>
    </div>
  );
}

interface AcpCreateModeStepProps {
  displayName: string;
  runtimeIdCandidate: string;
  probeResult: CustomAcpWorkerProbeResult | null;
  availableModes: readonly CustomAcpModeOption[];
  defaultMode: string | null;
  mode: string;
  trimmedMode: string;
  hasDiscoveredModes: boolean;
  looksLikeCliFlag: boolean;
  busy: boolean;
  text: (cn: string, en: string) => string;
  onSelectMode: (value: string) => void;
  onManualModeChange: (value: string) => void;
}

export function AcpCreateModeStep({
  displayName,
  runtimeIdCandidate,
  probeResult,
  availableModes,
  defaultMode,
  mode,
  trimmedMode,
  hasDiscoveredModes,
  looksLikeCliFlag,
  busy,
  text,
  onSelectMode,
  onManualModeChange,
}: AcpCreateModeStepProps) {
  const modelCount = probeResult?.models.length ?? 0;
  const defaultModelLabel = probeResult?.default_model;
  return (
    <>
      <div className="acp-banner success" data-testid="acp-probe-receipt">
        <div className="acp-banner-head">
          <span>
            {text(
              `已连接 · ${displayName.trim() || runtimeIdCandidate}`,
              `Connected · ${displayName.trim() || runtimeIdCandidate}`,
            )}
          </span>
          <span>
            {modelCount > 0
              ? text(`发现 ${modelCount} 个模型`, `${modelCount} models discovered`)
              : text("未上报模型列表（使用默认）", "Default model")}
          </span>
        </div>
        <div className="acp-banner-sub">
          {defaultModelLabel
            ? text(`默认模型：${defaultModelLabel}`, `Default model: ${defaultModelLabel}`)
            : probeResult?.detail || text("ACP v1 握手成功", "ACP v1 handshake succeeded")}
        </div>
        {probeResult?.resolved_path && (
          <div className="acp-banner-path">{probeResult.resolved_path}</div>
        )}
      </div>

      <div className="acp-mode-section">
        <div className="acp-mode-section-head">
          <span className="acp-mode-section-title">{text("运行模式（ACP Mode）", "Running mode (ACP Mode)")}</span>
          {hasDiscoveredModes && (
            <span className="acp-modal-hint">
              {text("来自本次引擎实时上报", "Reported live by engine")}
            </span>
          )}
        </div>

        {hasDiscoveredModes ? (
          <div
            className="acp-mode-list"
            role="radiogroup"
            aria-label={text("运行模式", "Running mode")}
            data-testid="acp-mode-radio-group"
          >
            <label className={`acp-mode-card${trimmedMode === "" ? " selected" : ""}`}>
              <input
                type="radio"
                name="acp-create-mode"
                checked={trimmedMode === ""}
                disabled={busy}
                onChange={() => onSelectMode("")}
              />
              <div className="acp-mode-card-body">
                <div className="acp-mode-card-top">
                  <span className="acp-mode-card-name">{text("跟随引擎默认", "Follow engine default")}</span>
                  {defaultMode && (
                    <span className="acp-mode-default-badge">
                      {text(
                        `当前默认: ${formatModeLabel(defaultMode, availableModes)}`,
                        `Default: ${formatModeLabel(defaultMode, availableModes)}`,
                      )}
                    </span>
                  )}
                </div>
                <span className="acp-mode-card-desc">
                  {text(
                    "不强制覆盖会话模式，每次启动沿用该引擎自身默认设置。",
                    "Do not override the session mode; use the engine's own default each launch.",
                  )}
                </span>
              </div>
            </label>

            {availableModes.map((option) => {
              const selected = trimmedMode === option.id;
              const hasDistinctName = Boolean(option.name && option.name !== option.id);
              const isDefault = defaultMode === option.id;
              const compact = !option.description;
              return (
                <label
                  key={option.id}
                  className={`acp-mode-card${selected ? " selected" : ""}${compact ? " compact" : ""}`}
                  data-testid={`acp-mode-card-${option.id}`}
                >
                  <input
                    type="radio"
                    name="acp-create-mode"
                    checked={selected}
                    disabled={busy}
                    onChange={() => onSelectMode(option.id)}
                  />
                  <div className="acp-mode-card-body">
                    <div className="acp-mode-card-top">
                      {hasDistinctName ? (
                        <>
                          <span className="acp-mode-card-name">{option.name}</span>
                          <code className="acp-mode-card-id">{option.id}</code>
                        </>
                      ) : (
                        <code className="acp-mode-card-id primary-only">{option.id}</code>
                      )}
                      {isDefault && (
                        <span className="acp-mode-default-badge">{text("引擎默认", "Default")}</span>
                      )}
                    </div>
                    {option.description && (
                      <span className="acp-mode-card-desc">{option.description}</span>
                    )}
                  </div>
                </label>
              );
            })}
          </div>
        ) : (
          <AcpNoModesFallback
            mode={mode}
            autoOpenDetails={false}
            looksLikeCliFlag={looksLikeCliFlag}
            busy={busy}
            text={text}
            onModeChange={onManualModeChange}
          />
        )}

        <div className="acp-modal-callout info" data-testid="acp-mode-auto-hint">
          {text(
            "权限模式小建议：外部引擎各自负责本机的工具确认，Crewden 不会再多弹一层重复审批。为了既安全又顺手，可按需选择类似 auto / 自动审批类的权限模式，或保持跟随引擎默认。",
            "Permission mode tip: external engines manage their own local tool approvals without an extra duplicate prompt from Crewden. Choose an auto / approval-assist mode if offered, or keep engine default.",
          )}
        </div>
      </div>
    </>
  );
}

interface AcpEditModeFieldProps {
  availableModes: readonly CustomAcpModeOption[];
  defaultMode: string | null;
  mode: string;
  trimmedMode: string;
  hasDiscoveredModes: boolean;
  isInvalidSavedMode: boolean;
  looksLikeCliFlag: boolean;
  modeMenuOpen: boolean;
  dropdownRef: RefObject<HTMLDivElement | null>;
  busy: boolean;
  text: (cn: string, en: string) => string;
  onToggleMenu: () => void;
  onPickMode: (value: string) => void;
  onManualModeChange: (value: string) => void;
}

export function AcpEditModeField({
  availableModes,
  defaultMode,
  mode,
  trimmedMode,
  hasDiscoveredModes,
  isInvalidSavedMode,
  looksLikeCliFlag,
  modeMenuOpen,
  dropdownRef,
  busy,
  text,
  onToggleMenu,
  onPickMode,
  onManualModeChange,
}: AcpEditModeFieldProps) {
  const selectedOption = availableModes.find((m) => m.id === trimmedMode);
  return (
    <div className="acp-modal-field">
      <div className="acp-mode-section-head">
        <label>{text("运行模式（ACP Mode）", "Running mode (ACP Mode)")}</label>
        {hasDiscoveredModes && (
          <span className="acp-modal-hint">
            {text("来自最近一次引擎探测", "From latest engine probe")}
          </span>
        )}
      </div>

      {hasDiscoveredModes ? (
        <div className="acp-mode-dropdown" ref={dropdownRef} data-testid="acp-mode-dropdown">
          <button
            type="button"
            className={`acp-mode-trigger${modeMenuOpen ? " open" : ""}${isInvalidSavedMode ? " invalid" : ""}`}
            aria-haspopup="listbox"
            aria-expanded={modeMenuOpen}
            disabled={busy}
            data-testid="acp-mode-dropdown-trigger"
            onClick={onToggleMenu}
          >
            <div className="acp-mode-trigger-main">
              {isInvalidSavedMode ? (
                <>
                  <div className="acp-mode-trigger-top">
                    <span className="acp-mode-invalid-title">
                      {text(`当前配置「${trimmedMode}」不受支持`, `Configured mode "${trimmedMode}" is unsupported`)}
                    </span>
                  </div>
                  <span className="acp-mode-trigger-desc">
                    {text("请点击重新选择合法模式或切换为跟随引擎默认", "Select a supported mode below or follow engine default")}
                  </span>
                </>
              ) : trimmedMode === "" ? (
                <>
                  <div className="acp-mode-trigger-top">
                    <span className="acp-mode-card-name">{text("跟随引擎默认", "Follow engine default")}</span>
                    {defaultMode && (
                      <span className="acp-mode-default-badge">
                        {text(
                          `当前默认: ${formatModeLabel(defaultMode, availableModes)}`,
                          `Default: ${formatModeLabel(defaultMode, availableModes)}`,
                        )}
                      </span>
                    )}
                  </div>
                  <span className="acp-mode-trigger-desc">
                    {text("不强制覆盖，每次启动沿用引擎默认设置", "Use engine default on every launch")}
                  </span>
                </>
              ) : (
                <>
                  <div className="acp-mode-trigger-top">
                    {selectedOption?.name && selectedOption.name !== selectedOption.id ? (
                      <>
                        <span className="acp-mode-card-name">{selectedOption.name}</span>
                        <code className="acp-mode-card-id">{selectedOption.id}</code>
                      </>
                    ) : (
                      <code className="acp-mode-card-id primary-only">{trimmedMode}</code>
                    )}
                    {defaultMode === trimmedMode && (
                      <span className="acp-mode-default-badge">{text("引擎默认", "Default")}</span>
                    )}
                  </div>
                  {selectedOption?.description && (
                    <span className="acp-mode-trigger-desc">{selectedOption.description}</span>
                  )}
                </>
              )}
            </div>
            <span className="acp-mode-chevron" aria-hidden="true">
              {modeMenuOpen ? "▲" : "▼"}
            </span>
          </button>

          {modeMenuOpen && (
            <div className="acp-mode-menu" role="listbox" data-testid="acp-mode-dropdown-menu">
              <button
                type="button"
                role="option"
                aria-selected={trimmedMode === ""}
                className={`acp-mode-option${trimmedMode === "" ? " selected" : ""}`}
                data-testid="acp-mode-option-default"
                onClick={() => onPickMode("")}
              >
                <div className="acp-mode-card-body">
                  <div className="acp-mode-card-top">
                    <span className="acp-mode-card-name">{text("跟随引擎默认", "Follow engine default")}</span>
                    {defaultMode && (
                      <span className="acp-mode-default-badge">
                        {text(
                          `当前默认: ${formatModeLabel(defaultMode, availableModes)}`,
                          `Default: ${formatModeLabel(defaultMode, availableModes)}`,
                        )}
                      </span>
                    )}
                  </div>
                  <span className="acp-mode-card-desc">
                    {text("不强制覆盖会话模式，沿用引擎自身默认设置。", "Do not override session mode.")}
                  </span>
                </div>
                {trimmedMode === "" && <span className="acp-mode-option-check">✓</span>}
              </button>

              {availableModes.map((option) => {
                const selected = trimmedMode === option.id;
                const hasDistinctName = Boolean(option.name && option.name !== option.id);
                const isDefault = defaultMode === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className={`acp-mode-option${selected ? " selected" : ""}`}
                    data-testid={`acp-mode-option-${option.id}`}
                    onClick={() => onPickMode(option.id)}
                  >
                    <div className="acp-mode-card-body">
                      <div className="acp-mode-card-top">
                        {hasDistinctName ? (
                          <>
                            <span className="acp-mode-card-name">{option.name}</span>
                            <code className="acp-mode-card-id">{option.id}</code>
                          </>
                        ) : (
                          <code className="acp-mode-card-id primary-only">{option.id}</code>
                        )}
                        {isDefault && (
                          <span className="acp-mode-default-badge">{text("引擎默认", "Default")}</span>
                        )}
                      </div>
                      {option.description && (
                        <span className="acp-mode-card-desc">{option.description}</span>
                      )}
                    </div>
                    {selected && <span className="acp-mode-option-check">✓</span>}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <AcpNoModesFallback
          mode={mode}
          autoOpenDetails={Boolean(trimmedMode)}
          looksLikeCliFlag={looksLikeCliFlag}
          busy={busy}
          text={text}
          onModeChange={onManualModeChange}
        />
      )}
      <div className="acp-modal-callout info" data-testid="acp-mode-auto-hint">
        {text(
          "权限模式小建议：外部引擎各自负责本机的工具确认，Crewden 不会再多弹一层重复审批。为了既安全又顺手，可按需选择类似 auto / 自动审批类的权限模式，或保持跟随引擎默认。",
          "Permission mode tip: external engines manage their own local tool approvals without an extra duplicate prompt from Crewden. Choose an auto / approval-assist mode if offered, or keep engine default.",
        )}
      </div>
    </div>
  );
}
