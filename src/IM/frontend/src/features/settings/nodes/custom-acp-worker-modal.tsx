import {
  isCustomAcpWorkerRuntime,
  type CustomAcpEnvUpdate,
  type CustomAcpWorkerRuntime,
  type CustomAcpWorkerUpsertInput,
  type WorkerRuntimeCatalogItem,
} from "@nano/product-contracts/worker-runtimes";
import { useEffect, useId, useState, type FormEvent } from "react";
import { useTranslation } from "../../../i18n";
import { isImeComposing } from "../../chat/ime-guard";
import "./custom-acp-worker-modal.css";

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

function slugifyDisplayName(raw: string): string {
  const ascii = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/-+$/, "");
  return ascii.slice(0, 64);
}

interface ExistingEnvRow {
  key: string;
  overwriteValue: string;
  markedDelete: boolean;
}

interface NewEnvRow {
  id: string;
  key: string;
  value: string;
}

export interface CustomAcpWorkerModalProps {
  open: boolean;
  editingItem?: Pick<WorkerRuntimeCatalogItem, "runtime" | "display_name" | "acp"> | null;
  existingIds: readonly string[];
  submitting: boolean;
  errorMessage: string | null;
  onClose: () => void;
  onSubmit: (runtimeId: CustomAcpWorkerRuntime, payload: CustomAcpWorkerUpsertInput) => Promise<void>;
}

/** Shared create/edit modal for local custom ACP v1 worker runtimes (Web node drawer & Desktop local card). */
export function CustomAcpWorkerModal({
  open,
  editingItem,
  existingIds,
  submitting,
  errorMessage,
  onClose,
  onSubmit,
}: CustomAcpWorkerModalProps) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const text = (cn: string, en: string) => (zh ? cn : en);
  const titleId = useId();
  const isEdit = Boolean(editingItem);

  const [displayName, setDisplayName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [command, setCommand] = useState("");
  const [argsText, setArgsText] = useState("");
  const [mode, setMode] = useState("");
  const [existingEnvRows, setExistingEnvRows] = useState<ExistingEnvRow[]>([]);
  const [newEnvRows, setNewEnvRows] = useState<NewEnvRow[]>([]);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    if (editingItem) {
      setDisplayName(editingItem.display_name ?? editingItem.runtime.slice(4));
      setSlug(editingItem.runtime.startsWith("acp:") ? editingItem.runtime.slice(4) : editingItem.runtime);
      setSlugTouched(true);
      setCommand(editingItem.acp?.command ?? "");
      setArgsText((editingItem.acp?.args ?? []).join("\n"));
      setMode(editingItem.acp?.mode ?? "");
      setExistingEnvRows(
        (editingItem.acp?.env_keys ?? []).map((key) => ({
          key,
          overwriteValue: "",
          markedDelete: false,
        })),
      );
      setNewEnvRows([]);
    } else {
      setDisplayName("");
      setSlug("");
      setSlugTouched(false);
      setCommand("");
      setArgsText("");
      setMode("");
      setExistingEnvRows([]);
      setNewEnvRows([]);
    }
    setLocalError(null);
  }, [open, editingItem]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (isImeComposing(event)) return;
      if (event.key === "Escape" && !submitting) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, submitting, onClose]);

  if (!open) return null;

  const trimmedSlug = slug.trim().toLowerCase();
  const runtimeIdCandidate = `acp:${trimmedSlug}`;

  function handleDisplayNameChange(next: string) {
    setDisplayName(next);
    if (!isEdit && !slugTouched) {
      setSlug(slugifyDisplayName(next));
    }
    setLocalError(null);
  }

  function handleAddNewEnvRow() {
    setNewEnvRows((prev) => [
      ...prev,
      { id: `env-${Date.now()}-${prev.length}`, key: "", value: "" },
    ]);
    setLocalError(null);
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setLocalError(null);

    const trimmedName = displayName.trim();
    if (!trimmedName) {
      setLocalError(text("请填写引擎显示名称。", "Please enter a display name."));
      return;
    }
    if (!isCustomAcpWorkerRuntime(runtimeIdCandidate)) {
      setLocalError(
        text(
          "引擎标识仅支持小写字母、数字、点、下划线和连字符（长度 1–64，以字母或数字开头）。",
          "Engine ID slug must start with a-z or 0-9 and contain only a-z, 0-9, ., _, - (max 64 chars).",
        ),
      );
      return;
    }
    if (!isEdit && existingIds.includes(runtimeIdCandidate)) {
      setLocalError(
        text(
          `该节点已存在标识为 ${runtimeIdCandidate} 的引擎，请换一个标识或直接编辑已有条目。`,
          `An engine with ID ${runtimeIdCandidate} already exists on this node.`,
        ),
      );
      return;
    }
    const trimmedCommand = command.trim();
    if (!trimmedCommand) {
      setLocalError(text("请填写本地可执行命令或绝对路径。", "Please enter the local command or executable path."));
      return;
    }

    // Preserve literal line-per-argument semantics: never split on spaces!
    const args = argsText
      .split(/\r?\n/)
      .filter((line) => line.length > 0);

    const envUpdates: CustomAcpEnvUpdate[] = [];
    const seenKeys = new Set<string>();
    for (const row of existingEnvRows) {
      seenKeys.add(row.key);
      if (row.markedDelete) {
        envUpdates.push({ key: row.key, value: null });
      } else if (row.overwriteValue.length > 0) {
        envUpdates.push({ key: row.key, value: row.overwriteValue });
      }
    }
    for (const row of newEnvRows) {
      const k = row.key.trim();
      if (!k && !row.value) continue;
      if (!k || !ENV_KEY_PATTERN.test(k)) {
        setLocalError(
          text(
            `环境变量名「${k || "空"}」不合法（需以字母或下划线开头，仅含字母、数字和下划线）。`,
            `Invalid environment variable name "${k || "(empty)"}".`,
          ),
        );
        return;
      }
      if (seenKeys.has(k)) {
        setLocalError(
          text(
            `环境变量「${k}」重复，请在上方已有条目中修改或移除重复项。`,
            `Duplicate environment variable "${k}".`,
          ),
        );
        return;
      }
      seenKeys.add(k);
      envUpdates.push({ key: k, value: row.value });
    }

    const trimmedMode = mode.trim();
    const payload: CustomAcpWorkerUpsertInput = {
      display_name: trimmedName,
      command: trimmedCommand,
      args,
      mode: trimmedMode ? trimmedMode : null,
      ...(envUpdates.length > 0 ? { env_updates: envUpdates } : {}),
      ...(!isEdit ? { enable: true } : {}),
    };

    try {
      await onSubmit(runtimeIdCandidate as CustomAcpWorkerRuntime, payload);
    } catch {
      // Parent passes errorMessage prop so draft stays intact.
    }
  }

  const displayedError = localError || errorMessage;

  return (
    <div
      className="acp-modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !submitting) onClose();
      }}
    >
      <div
        className="acp-modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="custom-acp-worker-modal"
      >
        <div className="acp-modal-header">
          <div>
            <h3 id={titleId} className="acp-modal-title">
              {isEdit
                ? text("编辑本地 ACP 引擎", "Edit local ACP engine")
                : text("添加本地 ACP 引擎", "Add local ACP engine")}
            </h3>
            <p className="acp-modal-subtitle">
              {text(
                "接入本机已安装的 ACP v1（stdio）引擎；保存后即时探测可用性并免重启生效。",
                "Connect a locally installed ACP v1 (stdio) engine. Probed immediately and applied without restarting.",
              )}
            </p>
          </div>
          <button
            type="button"
            className="acp-modal-close"
            aria-label={text("关闭弹窗", "Close dialog")}
            disabled={submitting}
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        <form className="acp-modal-form" onSubmit={(e) => void handleSubmit(e)}>
          <div className="acp-modal-body">
          <div className="acp-modal-field">
            <label htmlFor="acp-worker-display-name">{text("显示名称", "Display name")}</label>
            <input
              id="acp-worker-display-name"
              className="acp-modal-input"
              type="text"
              value={displayName}
              placeholder={text("例如：OpenCode、Kimi CLI", "e.g. OpenCode, Kimi CLI")}
              disabled={submitting}
              onChange={(e) => handleDisplayNameChange(e.target.value)}
            />
          </div>

          <div className="acp-modal-field">
            <label htmlFor="acp-worker-slug">{text("引擎标识", "Engine ID")}</label>
            {isEdit ? (
              <div className="acp-modal-readonly-id" data-testid="acp-worker-readonly-id">
                {editingItem!.runtime}
              </div>
            ) : (
              <div className="acp-modal-slug-row">
                <span className="acp-modal-slug-prefix" aria-hidden="true">
                  acp:
                </span>
                <input
                  id="acp-worker-slug"
                  className="acp-modal-input acp-modal-slug-input"
                  type="text"
                  value={slug}
                  placeholder="opencode"
                  disabled={submitting}
                  onChange={(e) => {
                    setSlugTouched(true);
                    setSlug(e.target.value);
                    setLocalError(null);
                  }}
                />
              </div>
            )}
            <span className="acp-modal-hint">
              {text(
                "仅支持小写字母、数字、点、下划线和连字符，创建后不可修改。",
                "Lowercase letters, digits, ., _, - only. Immutable after creation.",
              )}
            </span>
          </div>

          <div className="acp-modal-field">
            <label htmlFor="acp-worker-command">{text("可执行命令", "Executable command")}</label>
            <input
              id="acp-worker-command"
              className="acp-modal-input acp-modal-mono"
              type="text"
              value={command}
              placeholder={text("例如：opencode 或 /usr/local/bin/my-acp", "e.g. opencode or /usr/local/bin/my-acp")}
              disabled={submitting}
              onChange={(e) => {
                setCommand(e.target.value);
                setLocalError(null);
              }}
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
              disabled={submitting}
              onChange={(e) => {
                setArgsText(e.target.value);
                setLocalError(null);
              }}
            />
            <span className="acp-modal-hint">
              {text(
                "每行按字面量作为独立参数传递，包含空格的参数无需加引号；空行会自动忽略。",
                "Each non-empty line is passed verbatim as one argument (spaces are preserved without shell splitting).",
              )}
            </span>
          </div>

          <div className="acp-modal-field">
            <label htmlFor="acp-worker-mode">
              {text("可选模式（Mode，留空使用引擎默认）", "Optional mode (leave empty for engine default)")}
            </label>
            <input
              id="acp-worker-mode"
              className="acp-modal-input acp-modal-mono"
              type="text"
              value={mode}
              placeholder={text("例如：auto（留空表示保持该引擎默认模式）", "e.g. auto (leave empty for target default mode)")}
              disabled={submitting}
              onChange={(e) => {
                setMode(e.target.value);
                setLocalError(null);
              }}
            />
            <div className="acp-modal-callout info" data-testid="acp-mode-auto-hint">
              {text(
                "权限模式建议：外部引擎各自管理单机工具权限，Crewden 不在其上叠加第二层工具审批。为兼顾安全与流畅体验，建议按目标引擎文档填写类似 auto /「帮我审批」的权限模式（不同引擎名称可能不同，留空则沿用其默认模式）。",
                "Permission mode tip: external engines manage their own single-machine tool permissions without a second host tool gate. For the best balance of safety and smoothness, consider setting an auto / approval-assist mode supported by your engine (leave empty for default).",
              )}
            </div>
          </div>

          <div className="acp-modal-field">
            <div className="acp-modal-env-head">
              <label>{text("专属环境变量（仅注入该引擎进程）", "Engine-scoped environment variables")}</label>
              <button
                type="button"
                className="acp-modal-link-btn"
                disabled={submitting}
                onClick={handleAddNewEnvRow}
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
                "边界说明：此处环境变量仅供该 ACP 引擎子进程私用，不会作为平台级独立 AI 安全审核（LLM Gate）的凭据；如需为该电脑开启独立安全审核，请在「模型」页添加轻量 LLM API。",
                "Boundary: these environment variables are private to this ACP engine subprocess and are never used as platform LLM Gate credentials. To enable independent AI safety review on this computer, add a lightweight LLM API under Models.",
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
                      disabled={submitting || row.markedDelete}
                      onChange={(e) => {
                        const value = e.target.value;
                        setExistingEnvRows((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, overwriteValue: value } : item)),
                        );
                      }}
                    />
                    <button
                      type="button"
                      className="acp-modal-env-action"
                      disabled={submitting}
                      onClick={() => {
                        setExistingEnvRows((prev) =>
                          prev.map((item, i) =>
                            i === idx
                              ? { ...item, markedDelete: !item.markedDelete, overwriteValue: "" }
                              : item,
                          ),
                        );
                      }}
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
                      disabled={submitting}
                      onChange={(e) => {
                        const key = e.target.value;
                        setNewEnvRows((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, key } : item)),
                        );
                        setLocalError(null);
                      }}
                    />
                    <input
                      type="password"
                      className="acp-modal-input acp-modal-env-value"
                      aria-label={text("环境变量值", "Env var value")}
                      placeholder={text("变量值（密文存储）", "Secret value")}
                      value={row.value}
                      disabled={submitting}
                      onChange={(e) => {
                        const value = e.target.value;
                        setNewEnvRows((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, value } : item)),
                        );
                      }}
                    />
                    <button
                      type="button"
                      className="acp-modal-env-action"
                      disabled={submitting}
                      onClick={() => {
                        setNewEnvRows((prev) => prev.filter((_, i) => i !== idx));
                      }}
                    >
                      {text("移除", "Remove")}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {displayedError && (
            <p className="acp-modal-error" role="alert" data-testid="acp-modal-error">
              {displayedError}
            </p>
          )}
          </div>

          <div className="acp-modal-footer">
            <button
              type="button"
              className="acp-modal-btn secondary"
              disabled={submitting}
              onClick={onClose}
            >
              {text("取消", "Cancel")}
            </button>
            <button
              type="submit"
              className="acp-modal-btn primary"
              disabled={submitting}
              data-testid="acp-modal-submit"
            >
              {submitting
                ? text("保存并探测中…", "Saving & probing…")
                : isEdit
                  ? text("保存更改", "Save changes")
                  : text("保存并探测", "Save & probe")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
