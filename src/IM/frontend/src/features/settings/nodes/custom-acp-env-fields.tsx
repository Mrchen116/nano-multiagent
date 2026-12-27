import type {
  AcpDraftProbeOutcome,
  CustomAcpWorkerProbeResult,
} from "@nano/product-contracts/worker-runtimes";

export interface ExistingEnvRow {
  key: string;
  overwriteValue: string;
  markedDelete: boolean;
}

export interface NewEnvRow {
  id: string;
  key: string;
  value: string;
}

function probeFailureHeadline(
  outcome: CustomAcpWorkerProbeResult["outcome"],
  text: (cn: string, en: string) => string,
): string {
  if (outcome === "not_found") return text("未找到可执行命令", "Executable command not found");
  if (outcome === "auth_required") return text("引擎尚未完成登录认证", "Engine authentication required");
  if (outcome === "timeout") return text("连接探测超时", "Connection probe timed out");
  return text("ACP v1 握手失败", "ACP v1 handshake failed");
}

interface AcpTopBannersProps {
  probing: boolean;
  probeFailed: boolean;
  probeResult: CustomAcpWorkerProbeResult | null;
  canSaveDraftWithoutProbe: boolean;
  topErrorText: string | null;
  isEdit: boolean;
  launchDirty: boolean;
  busy: boolean;
  text: (cn: string, en: string) => string;
  onSaveDraft: (outcome: AcpDraftProbeOutcome, detail: string) => void;
}

export function AcpTopBanners({
  probing,
  probeFailed,
  probeResult,
  canSaveDraftWithoutProbe,
  topErrorText,
  isEdit,
  launchDirty,
  busy,
  text,
  onSaveDraft,
}: AcpTopBannersProps) {
  return (
    <>
      {probing && (
        <div className="acp-banner probing" role="status" data-testid="acp-probe-loading">
          <div className="acp-banner-head">
            <span>
              <span className="acp-spinner" aria-hidden="true" />
              {text("正在执行零 Token 连接探测…", "Running zero-token connection probe…")}
            </span>
          </div>
          <div className="acp-banner-sub">
            {text(
              "仅执行 ACP v1 握手并读取模型与运行模式，不消耗模型额度、不写入配置。",
              "Performs an ACP v1 handshake to discover models and modes without consuming tokens or saving changes.",
            )}
          </div>
        </div>
      )}

      {!probing && probeFailed && probeResult && (
        <div
          className={`acp-banner ${probeResult.outcome === "auth_required" || probeResult.outcome === "timeout" ? "warn" : "error"}`}
          role="alert"
          data-testid="acp-probe-failure-banner"
        >
          <div className="acp-banner-head">
            <span>{probeFailureHeadline(probeResult.outcome, text)}</span>
          </div>
          <div className="acp-banner-sub">{probeResult.detail}</div>
          {canSaveDraftWithoutProbe && (
            <div className="acp-banner-actions">
              <button
                type="button"
                className="acp-modal-btn secondary compact"
                data-testid="acp-save-draft-btn"
                disabled={busy}
                onClick={() =>
                  onSaveDraft(
                    probeResult.outcome as AcpDraftProbeOutcome,
                    probeResult.detail,
                  )
                }
              >
                {text("暂不验证，先保存配置", "Save configuration without verifying")}
              </button>
            </div>
          )}
        </div>
      )}

      {!probing && topErrorText && (
        <div className="acp-banner error" role="alert" data-testid="acp-modal-error-banner">
          <div className="acp-banner-sub">{topErrorText}</div>
        </div>
      )}

      {!probing && isEdit && launchDirty && (
        <div className="acp-banner warn" role="status" data-testid="acp-edit-dirty-banner">
          <div className="acp-banner-sub">
            {text(
              "启动命令、参数或环境变量已修改，建议先点击左下角「重新探测」刷新可用模型与运行模式。",
              "Launch command, arguments, or environment variables changed. Click Re-probe below to refresh models and modes.",
            )}
          </div>
        </div>
      )}

      {!probing && isEdit && probeResult?.available && !launchDirty && (
        <div className="acp-banner success" role="status" data-testid="acp-edit-probe-receipt">
          <div className="acp-banner-head">
            <span>{text("重新探测通过", "Re-probe succeeded")}</span>
            <span>
              {probeResult.models.length > 0
                ? text(`发现 ${probeResult.models.length} 个模型`, `${probeResult.models.length} models`)
                : text("使用引擎默认模型", "Engine default model")}
            </span>
          </div>
          {probeResult.resolved_path && (
            <div className="acp-banner-path">{probeResult.resolved_path}</div>
          )}
        </div>
      )}
    </>
  );
}

interface AcpLaunchFieldsProps {
  displayName: string;
  command: string;
  argsText: string;
  busy: boolean;
  text: (cn: string, en: string) => string;
  showSlugEditor?: boolean;
  trimmedSlug?: string;
  slug?: string;
  slugEditorOpen?: boolean;
  onDisplayNameChange: (value: string) => void;
  onToggleSlugEditor?: () => void;
  onSlugChange?: (value: string) => void;
  onCommandChange: (value: string) => void;
  onArgsChange: (value: string) => void;
}

export function AcpLaunchFields({
  displayName,
  command,
  argsText,
  busy,
  text,
  showSlugEditor = false,
  trimmedSlug = "",
  slug = "",
  slugEditorOpen = false,
  onDisplayNameChange,
  onToggleSlugEditor,
  onSlugChange,
  onCommandChange,
  onArgsChange,
}: AcpLaunchFieldsProps) {
  return (
    <>
      <div className="acp-modal-field">
        <label htmlFor="acp-worker-display-name">{text("显示名称", "Display name")}</label>
        <input
          id="acp-worker-display-name"
          className="acp-modal-input"
          type="text"
          value={displayName}
          placeholder={text("例如：OpenCode、Kimi CLI", "e.g. OpenCode, Kimi CLI")}
          disabled={busy}
          onChange={(e) => onDisplayNameChange(e.target.value)}
        />
        {showSlugEditor && (
          <>
            <div className="acp-slug-inline">
              <span>
                {text("引擎标识：", "Engine ID: ")}{" "}
                <code className="acp-slug-code" data-testid="acp-slug-preview">
                  acp:{trimmedSlug || "..."}
                </code>
              </span>
              <button
                type="button"
                className="acp-inline-link"
                data-testid="acp-toggle-slug-btn"
                disabled={busy}
                onClick={onToggleSlugEditor}
              >
                {slugEditorOpen ? text("收起标识编辑", "Hide ID editor") : text("修改标识", "Edit ID")}
              </button>
            </div>
            {slugEditorOpen && (
              <>
                <div className="acp-slug-editor">
                  <span className="acp-slug-prefix" aria-hidden="true">
                    acp:
                  </span>
                  <input
                    id="acp-worker-slug"
                    className="acp-modal-input acp-modal-mono"
                    type="text"
                    value={slug}
                    placeholder="opencode"
                    disabled={busy}
                    onChange={(e) => onSlugChange?.(e.target.value)}
                  />
                </div>
                <span className="acp-modal-hint">
                  {text(
                    "仅支持小写字母、数字、点、下划线和连字符，创建后不可修改。",
                    "Lowercase letters, digits, ., _, - only. Immutable after creation.",
                  )}
                </span>
              </>
            )}
          </>
        )}
      </div>

      <div className="acp-modal-field">
        <label htmlFor="acp-worker-command">{text("可执行命令", "Executable command")}</label>
        <input
          id="acp-worker-command"
          className="acp-modal-input acp-modal-mono"
          type="text"
          value={command}
          placeholder={text("例如：opencode 或 /usr/local/bin/my-acp", "e.g. opencode or /usr/local/bin/my-acp")}
          disabled={busy}
          onChange={(e) => onCommandChange(e.target.value)}
        />
      </div>

      <div className="acp-modal-field">
        <label htmlFor="acp-worker-args">{text("启动参数（每行一个参数）", "Launch arguments (one per line)")}</label>
        <textarea
          id="acp-worker-args"
          className="acp-modal-textarea acp-modal-mono"
          rows={3}
          value={argsText}
          placeholder={"acp\n--workspace-dir"}
          disabled={busy}
          onChange={(e) => onArgsChange(e.target.value)}
        />
        <span className="acp-modal-hint">
          {text(
            "每行按字面量作为独立参数传递，包含空格的参数无需加引号；空行会自动忽略。",
            "Each non-empty line is passed verbatim as one argument (spaces are preserved without shell splitting).",
          )}
        </span>
      </div>
    </>
  );
}

interface AcpEnvSectionProps {
  existingEnvRows: readonly ExistingEnvRow[];
  newEnvRows: readonly NewEnvRow[];
  busy: boolean;
  text: (cn: string, en: string) => string;
  onAddNewEnvRow: () => void;
  onExistingValueChange: (index: number, value: string) => void;
  onToggleExistingDelete: (index: number) => void;
  onNewKeyChange: (index: number, key: string) => void;
  onNewValueChange: (index: number, value: string) => void;
  onRemoveNewRow: (index: number) => void;
}

export function AcpEnvSection({
  existingEnvRows,
  newEnvRows,
  busy,
  text,
  onAddNewEnvRow,
  onExistingValueChange,
  onToggleExistingDelete,
  onNewKeyChange,
  onNewValueChange,
  onRemoveNewRow,
}: AcpEnvSectionProps) {
  return (
    <div className="acp-modal-field">
      <div className="acp-modal-env-head">
        <label>{text("专属环境变量（仅注入该引擎进程）", "Engine-scoped environment variables")}</label>
        <button
          type="button"
          className="acp-modal-link-btn"
          disabled={busy}
          onClick={onAddNewEnvRow}
        >
          {text("+ 添加环境变量", "+ Add env var")}
        </button>
      </div>
      <span className="acp-modal-hint">
        {text(
          "仅保存在本机受保护的密文文件中，不回显明文且不会注入其他引擎。",
          "Stored in a protected local secrets file on this node. Values are never echoed back or shared with other engines.",
        )}
      </span>
      <div className="acp-modal-callout neutral" data-testid="acp-env-guardrail-note">
        {text(
          "提示：这里的环境变量只供这个 ACP 引擎自己使用，不会用于平台的安全把关；想给电脑开启 AI 安全把关，请在「模型」页添加一个轻量模型 API。",
          "Note: these environment variables are private to this ACP engine and are not used for platform safety review. To enable AI safety review on this computer, add a lightweight model API under Models.",
        )}
      </div>

      {existingEnvRows.length > 0 && (
        <div className="acp-modal-env-list" data-testid="acp-existing-env-list">
          {existingEnvRows.map((row, idx) => (
            <div
              key={row.key}
              className={`acp-modal-env-row${row.markedDelete ? " marked-delete" : ""}`}
              data-testid={`acp-existing-env-${row.key}`}
            >
              <div className="acp-modal-env-key-cell">
                <code className="acp-modal-env-key">{row.key}</code>
                <span className="acp-modal-env-badge">
                  {row.markedDelete
                    ? text("保存后删除", "Will delete")
                    : text("已配置（已隐藏）", "Configured (hidden)")}
                </span>
              </div>
              <input
                type="password"
                className="acp-modal-input acp-modal-env-value"
                aria-label={text(`覆盖 ${row.key} 的值`, `Overwrite value for ${row.key}`)}
                placeholder={text("留空保持不变，输入新值以覆盖", "Leave blank to keep, or enter new value")}
                value={row.overwriteValue}
                disabled={busy || row.markedDelete}
                onChange={(e) => onExistingValueChange(idx, e.target.value)}
              />
              <button
                type="button"
                className="acp-modal-env-action"
                disabled={busy}
                onClick={() => onToggleExistingDelete(idx)}
              >
                {row.markedDelete ? text("撤销", "Undo") : text("删除", "Remove")}
              </button>
            </div>
          ))}
        </div>
      )}

      {newEnvRows.length > 0 && (
        <div className="acp-modal-env-list" data-testid="acp-new-env-list">
          {newEnvRows.map((row, idx) => (
            <div key={row.id} className="acp-modal-env-row new-row">
              <input
                type="text"
                className="acp-modal-input acp-modal-mono acp-modal-env-key-input"
                aria-label={text("环境变量名", "Env var name")}
                placeholder="API_KEY"
                value={row.key}
                disabled={busy}
                onChange={(e) => onNewKeyChange(idx, e.target.value)}
              />
              <input
                type="password"
                className="acp-modal-input acp-modal-env-value"
                aria-label={text("环境变量值", "Env var value")}
                placeholder={text("变量值（密文存储）", "Secret value")}
                value={row.value}
                disabled={busy}
                onChange={(e) => onNewValueChange(idx, e.target.value)}
              />
              <button
                type="button"
                className="acp-modal-env-action"
                disabled={busy}
                onClick={() => onRemoveNewRow(idx)}
              >
                {text("移除", "Remove")}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
