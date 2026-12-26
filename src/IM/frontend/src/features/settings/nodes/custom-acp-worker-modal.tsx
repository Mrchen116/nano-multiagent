import {
  isCustomAcpWorkerRuntime,
  type AcpDraftProbeOutcome,
  type CustomAcpEnvUpdate,
  type CustomAcpModeOption,
  type CustomAcpWorkerProbeInput,
  type CustomAcpWorkerProbeResult,
  type CustomAcpWorkerRuntime,
  type CustomAcpWorkerUpsertInput,
  type WorkerRuntimeCatalogItem,
} from "@nano/product-contracts/worker-runtimes";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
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

function parseLiteralArgs(argsText: string): string[] {
  return argsText.split(/\r?\n/).filter((line) => line.length > 0);
}

function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  return (error as { name?: string }).name === "AbortError";
}

function formatModeLabel(modeId: string, modes: readonly CustomAcpModeOption[]): string {
  const matched = modes.find((m) => m.id === modeId);
  if (matched?.name && matched.name !== matched.id) {
    return `${matched.name} (${matched.id})`;
  }
  return modeId;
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

export type EditableCustomAcpItem = Pick<
  WorkerRuntimeCatalogItem,
  "runtime" | "display_name" | "acp"
> &
  Partial<Pick<WorkerRuntimeCatalogItem, "available" | "detail" | "models" | "default_model" | "resolved_path">>;

export interface CustomAcpWorkerModalProps {
  open: boolean;
  editingItem?: EditableCustomAcpItem | null;
  existingIds: readonly string[];
  submitting: boolean;
  errorMessage: string | null;
  onClose: () => void;
  onProbe?: (
    payload: CustomAcpWorkerProbeInput,
    signal?: AbortSignal,
  ) => Promise<CustomAcpWorkerProbeResult>;
  onSubmit: (
    runtimeId: CustomAcpWorkerRuntime,
    payload: CustomAcpWorkerUpsertInput,
  ) => Promise<WorkerRuntimeCatalogItem | void>;
}

/** Shared create (2-stage connect -> mode discovery) and edit (single-page + rich mode dropdown) modal for custom ACP v1 engines. */
export function CustomAcpWorkerModal({
  open,
  editingItem,
  existingIds,
  submitting,
  errorMessage,
  onClose,
  onProbe,
  onSubmit,
}: CustomAcpWorkerModalProps) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const text = (cn: string, en: string) => (zh ? cn : en);
  const titleId = useId();
  const isEdit = Boolean(editingItem);
  const targetRuntimeKey = editingItem?.runtime ?? "__create__";

  const [createStep, setCreateStep] = useState<1 | 2>(1);
  const [displayName, setDisplayName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [slugEditorOpen, setSlugEditorOpen] = useState(false);
  const [command, setCommand] = useState("");
  const [argsText, setArgsText] = useState("");
  const [mode, setMode] = useState("");
  const [existingEnvRows, setExistingEnvRows] = useState<ExistingEnvRow[]>([]);
  const [newEnvRows, setNewEnvRows] = useState<NewEnvRow[]>([]);

  const [initialLaunchSnapshot, setInitialLaunchSnapshot] = useState<{
    command: string;
    argsText: string;
  }>({ command: "", argsText: "" });

  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<CustomAcpWorkerProbeResult | null>(null);
  const [availableModes, setAvailableModes] = useState<CustomAcpModeOption[]>([]);
  const [defaultMode, setDefaultMode] = useState<string | null>(null);
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [saveFailureDetail, setSaveFailureDetail] = useState<string | null>(null);

  const wasOpenRef = useRef(false);
  const prevTargetRuntimeRef = useRef<string | null>(null);
  const probeGenRef = useRef(0);
  const probeAbortRef = useRef<AbortController | null>(null);
  const dropdownRef = useRef<HTMLDivElement | null>(null);

  function cancelInFlightProbe() {
    probeGenRef.current += 1;
    probeAbortRef.current?.abort();
    probeAbortRef.current = null;
    setProbing(false);
  }

  useEffect(() => {
    if (!open) {
      if (wasOpenRef.current) {
        cancelInFlightProbe();
      }
      wasOpenRef.current = false;
      prevTargetRuntimeRef.current = null;
      return;
    }

    const risingEdge = !wasOpenRef.current;
    const targetChanged = prevTargetRuntimeRef.current !== targetRuntimeKey;
    wasOpenRef.current = true;
    prevTargetRuntimeRef.current = targetRuntimeKey;

    if (!risingEdge && !targetChanged) return;

    cancelInFlightProbe();
    setCreateStep(1);
    setModeMenuOpen(false);
    setProbeResult(null);
    setLocalError(null);
    setSaveFailureDetail(null);

    if (editingItem) {
      const nextCommand = editingItem.acp?.command ?? "";
      const nextArgs = (editingItem.acp?.args ?? []).join("\n");
      setDisplayName(editingItem.display_name ?? editingItem.runtime.slice(4));
      setSlug(editingItem.runtime.startsWith("acp:") ? editingItem.runtime.slice(4) : editingItem.runtime);
      setSlugTouched(true);
      setSlugEditorOpen(false);
      setCommand(nextCommand);
      setArgsText(nextArgs);
      setMode(editingItem.acp?.mode ?? "");
      setExistingEnvRows(
        (editingItem.acp?.env_keys ?? []).map((key) => ({
          key,
          overwriteValue: "",
          markedDelete: false,
        })),
      );
      setNewEnvRows([]);
      setInitialLaunchSnapshot({ command: nextCommand, argsText: nextArgs });
      setAvailableModes(editingItem.acp?.available_modes ?? []);
      setDefaultMode(editingItem.acp?.default_mode ?? null);
    } else {
      setDisplayName("");
      setSlug("");
      setSlugTouched(false);
      setSlugEditorOpen(false);
      setCommand("");
      setArgsText("");
      setMode("");
      setExistingEnvRows([]);
      setNewEnvRows([]);
      setInitialLaunchSnapshot({ command: "", argsText: "" });
      setAvailableModes([]);
      setDefaultMode(null);
    }
  }, [open, targetRuntimeKey, editingItem]);

  useEffect(() => {
    return () => {
      probeAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (isImeComposing(event)) return;
      if (event.key === "Escape") {
        if (modeMenuOpen) {
          event.stopPropagation();
          setModeMenuOpen(false);
          return;
        }
        if (!submitting) {
          cancelInFlightProbe();
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, submitting, modeMenuOpen, onClose]);

  useEffect(() => {
    if (!modeMenuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setModeMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [modeMenuOpen]);

  const envHasChanges = useMemo(() => {
    if (existingEnvRows.some((row) => row.markedDelete || row.overwriteValue.length > 0)) return true;
    return newEnvRows.some((row) => row.key.trim().length > 0 || row.value.length > 0);
  }, [existingEnvRows, newEnvRows]);

  const launchDirty =
    isEdit &&
    (command.trim() !== initialLaunchSnapshot.command.trim() ||
      argsText !== initialLaunchSnapshot.argsText ||
      envHasChanges);

  if (!open) return null;

  const busy = submitting || probing;
  const trimmedSlug = slug.trim().toLowerCase();
  const runtimeIdCandidate = `acp:${trimmedSlug}`;
  const trimmedMode = mode.trim();
  const hasDiscoveredModes = availableModes.length > 0;
  const isInvalidSavedMode = Boolean(
    trimmedMode && hasDiscoveredModes && !availableModes.some((item) => item.id === trimmedMode),
  );
  const looksLikeCliFlag = trimmedMode.startsWith("-");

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

  function collectValidatedConnectionFields(): {
    displayName: string;
    runtimeId: CustomAcpWorkerRuntime;
    command: string;
    args: string[];
    envUpdates: CustomAcpEnvUpdate[];
  } | null {
    const trimmedName = displayName.trim();
    if (!trimmedName) {
      setLocalError(text("请填写引擎显示名称。", "Please enter a display name."));
      return null;
    }
    if (!isCustomAcpWorkerRuntime(runtimeIdCandidate)) {
      setLocalError(
        text(
          "引擎标识仅支持小写字母、数字、点、下划线和连字符（长度 1–64，以字母或数字开头）。",
          "Engine ID slug must start with a-z or 0-9 and contain only a-z, 0-9, ., _, - (max 64 chars).",
        ),
      );
      return null;
    }
    if (!isEdit && existingIds.includes(runtimeIdCandidate)) {
      setLocalError(
        text(
          `该节点已存在标识为 ${runtimeIdCandidate} 的引擎，请换一个标识或直接编辑已有条目。`,
          `An engine with ID ${runtimeIdCandidate} already exists on this node.`,
        ),
      );
      return null;
    }
    const trimmedCommand = command.trim();
    if (!trimmedCommand) {
      setLocalError(text("请填写本地可执行命令或绝对路径。", "Please enter the local command or executable path."));
      return null;
    }

    const args = parseLiteralArgs(argsText);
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
        return null;
      }
      if (seenKeys.has(k)) {
        setLocalError(
          text(
            `环境变量「${k}」重复，请在上方已有条目中修改或移除重复项。`,
            `Duplicate environment variable "${k}".`,
          ),
        );
        return null;
      }
      seenKeys.add(k);
      envUpdates.push({ key: k, value: row.value });
    }

    return {
      displayName: trimmedName,
      runtimeId: runtimeIdCandidate as CustomAcpWorkerRuntime,
      command: trimmedCommand,
      args,
      envUpdates,
    };
  }

  async function runProbe(options: { advanceToStep2: boolean }) {
    setLocalError(null);
    setSaveFailureDetail(null);
    const validated = collectValidatedConnectionFields();
    if (!validated) return;
    if (!onProbe) {
      if (options.advanceToStep2) setCreateStep(2);
      return;
    }

    cancelInFlightProbe();
    const generation = probeGenRef.current;
    const controller = new AbortController();
    probeAbortRef.current = controller;
    setProbing(true);

    try {
      const result = await onProbe(
        {
          ...(isEdit && editingItem ? { runtime_id: editingItem.runtime as CustomAcpWorkerRuntime } : {}),
          command: validated.command,
          args: validated.args,
          mode: null,
          ...(validated.envUpdates.length > 0 ? { env_updates: validated.envUpdates } : {}),
        },
        controller.signal,
      );
      if (probeGenRef.current !== generation) return;
      setProbeResult(result);
      setAvailableModes(result.available_modes ?? []);
      setDefaultMode(result.default_mode ?? null);
      if (result.available && options.advanceToStep2) {
        setCreateStep(2);
      }
      if (isEdit && result.available) {
        setInitialLaunchSnapshot({ command: validated.command, argsText });
      }
    } catch (error) {
      if (probeGenRef.current !== generation || isAbortError(error)) return;
      setProbeResult(null);
      setLocalError(
        error instanceof Error && error.message
          ? error.message
          : text("连接探测失败，请检查节点状态或配置后重试。", "Connection probe failed. Check your settings and retry."),
      );
    } finally {
      if (probeGenRef.current === generation) {
        probeAbortRef.current = null;
        setProbing(false);
      }
    }
  }

  async function submitPayload(opts?: { skipProbe?: boolean; draftOutcome?: AcpDraftProbeOutcome; draftDetail?: string }) {
    setLocalError(null);
    setSaveFailureDetail(null);
    const validated = collectValidatedConnectionFields();
    if (!validated) return;

    const isSkipProbe = Boolean(opts?.skipProbe);
    const payload: CustomAcpWorkerUpsertInput = {
      display_name: validated.displayName,
      command: validated.command,
      args: validated.args,
      mode: isSkipProbe ? null : trimmedMode ? trimmedMode : null,
      ...(validated.envUpdates.length > 0 ? { env_updates: validated.envUpdates } : {}),
      ...(isSkipProbe
        ? {
            enable: false,
            skip_probe: true,
            ...(opts?.draftOutcome ? { draft_probe_outcome: opts.draftOutcome } : {}),
            ...(opts?.draftDetail ? { draft_probe_detail: opts.draftDetail.slice(0, 300) } : {}),
          }
        : !isEdit
          ? { enable: true }
          : {}),
    };

    try {
      const catalogItem = await onSubmit(validated.runtimeId, payload);
      if (!catalogItem || catalogItem.available === true || isSkipProbe) {
        cancelInFlightProbe();
        onClose();
        return;
      }
      // Stay open when save-time probe reports unavailable so the user can fix in place.
      if (catalogItem.acp?.available_modes && catalogItem.acp.available_modes.length > 0) {
        setAvailableModes(catalogItem.acp.available_modes);
      }
      if (catalogItem.acp?.default_mode !== undefined) {
        setDefaultMode(catalogItem.acp.default_mode ?? null);
      }
      setSaveFailureDetail(
        catalogItem.detail ||
          text("引擎配置已保存，但实时探测未通过，请修正后重试。", "Saved, but live verification did not pass. Please adjust and retry."),
      );
    } catch {
      // Parent passes errorMessage prop so draft stays intact.
    }
  }

  function handleFormSubmit(event: FormEvent) {
    event.preventDefault();
    if (!isEdit && createStep === 1) {
      void runProbe({ advanceToStep2: true });
      return;
    }
    void submitPayload();
  }

  function handleCloseClick() {
    if (submitting) return;
    cancelInFlightProbe();
    onClose();
  }

  const probeFailed = Boolean(probeResult && !probeResult.available);
  const canSaveDraftWithoutProbe = Boolean(
    !isEdit &&
      createStep === 1 &&
      probeResult &&
      (probeResult.outcome === "auth_required" || probeResult.outcome === "timeout"),
  );
  const topErrorText = localError || saveFailureDetail || errorMessage;

  function probeFailureHeadline(outcome: CustomAcpWorkerProbeResult["outcome"]): string {
    if (outcome === "not_found") return text("未找到可执行命令", "Executable command not found");
    if (outcome === "auth_required") return text("引擎尚未完成登录认证", "Engine authentication required");
    if (outcome === "timeout") return text("连接探测超时", "Connection probe timed out");
    return text("ACP v1 握手失败", "ACP v1 handshake failed");
  }

  function renderEnvSection() {
    return (
      <div className="acp-modal-field">
        <div className="acp-modal-env-head">
          <label>{text("专属环境变量（仅注入该引擎进程）", "Engine-scoped environment variables")}</label>
          <button
            type="button"
            className="acp-modal-link-btn"
            disabled={busy}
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
                  disabled={busy}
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
                  disabled={busy}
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
                  disabled={busy}
                  onChange={(e) => {
                    const value = e.target.value;
                    setNewEnvRows((prev) =>
                      prev.map((item, i) => (i === idx ? { ...item, value } : item)),
                    );
                    setLocalError(null);
                  }}
                />
                <button
                  type="button"
                  className="acp-modal-env-action"
                  disabled={busy}
                  onClick={() => setNewEnvRows((prev) => prev.filter((_, i) => i !== idx))}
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

  function renderNoModesFallback(autoOpenDetails: boolean) {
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
              onChange={(e) => {
                setMode(e.target.value);
                setLocalError(null);
              }}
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

  function renderTopBanners() {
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
              <span>{probeFailureHeadline(probeResult.outcome)}</span>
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
                    void submitPayload({
                      skipProbe: true,
                      draftOutcome: probeResult.outcome as AcpDraftProbeOutcome,
                      draftDetail: probeResult.detail,
                    })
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

  function renderCreateStep1() {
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
            onChange={(e) => handleDisplayNameChange(e.target.value)}
          />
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
              onClick={() => setSlugEditorOpen((prev) => !prev)}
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
                  onChange={(e) => {
                    setSlugTouched(true);
                    setSlug(e.target.value);
                    setLocalError(null);
                  }}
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
            disabled={busy}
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

        {renderEnvSection()}
      </>
    );
  }

  function renderCreateStep2() {
    const modelCount = probeResult?.models.length ?? 0;
    const defaultModelLabel = probeResult?.default_model;
    return (
      <>
        <div className="acp-banner success" data-testid="acp-probe-receipt">
          <div className="acp-banner-head">
            <span>
              {text(`已连接 · ${displayName.trim() || runtimeIdCandidate}`, `Connected · ${displayName.trim() || runtimeIdCandidate}`)}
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
                  onChange={() => setMode("")}
                />
                <div className="acp-mode-card-body">
                  <div className="acp-mode-card-top">
                    <span className="acp-mode-card-name">{text("跟随引擎默认", "Follow engine default")}</span>
                    {defaultMode && (
                      <span className="acp-mode-default-badge">
                        {text(`当前默认: ${formatModeLabel(defaultMode, availableModes)}`, `Default: ${formatModeLabel(defaultMode, availableModes)}`)}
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
                      onChange={() => setMode(option.id)}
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
            renderNoModesFallback(false)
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

  function renderEditModeField() {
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
              onClick={() => setModeMenuOpen((prev) => !prev)}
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
                          {text(`当前默认: ${formatModeLabel(defaultMode, availableModes)}`, `Default: ${formatModeLabel(defaultMode, availableModes)}`)}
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
                  onClick={() => {
                    setMode("");
                    setModeMenuOpen(false);
                    setSaveFailureDetail(null);
                  }}
                >
                  <div className="acp-mode-card-body">
                    <div className="acp-mode-card-top">
                      <span className="acp-mode-card-name">{text("跟随引擎默认", "Follow engine default")}</span>
                      {defaultMode && (
                        <span className="acp-mode-default-badge">
                          {text(`当前默认: ${formatModeLabel(defaultMode, availableModes)}`, `Default: ${formatModeLabel(defaultMode, availableModes)}`)}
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
                      onClick={() => {
                        setMode(option.id);
                        setModeMenuOpen(false);
                        setSaveFailureDetail(null);
                      }}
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
          renderNoModesFallback(Boolean(trimmedMode))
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

  function renderEditSinglePage() {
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
            onChange={(e) => handleDisplayNameChange(e.target.value)}
          />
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
            disabled={busy}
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

        {renderEditModeField()}

        {renderEnvSection()}
      </>
    );
  }

  return (
    <div
      className="acp-modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !submitting) {
          cancelInFlightProbe();
          onClose();
        }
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
            <div className="acp-modal-title-row">
              <h3 id={titleId} className="acp-modal-title">
                {isEdit
                  ? text("编辑本地 ACP 引擎", "Edit local ACP engine")
                  : text("添加本地 ACP 引擎", "Add local ACP engine")}
              </h3>
              {isEdit && editingItem && (
                <code className="acp-modal-readonly-id" data-testid="acp-worker-readonly-id">
                  {editingItem.runtime}
                </code>
              )}
            </div>
            <p className="acp-modal-subtitle">
              {isEdit
                ? text(
                    "修改名称或切换运行模式可直接保存；变更启动配置后可点击左下角「重新探测」刷新模型与模式能力。",
                    "Rename or switch running mode and save directly; click Re-probe after changing launch settings.",
                  )
                : text(
                    "先测试本机 ACP v1（stdio）引擎连接并读取可用模式，再确认启用；免重启生效。",
                    "Test the local ACP v1 (stdio) connection and discover modes first, then enable without restarting.",
                  )}
            </p>
          </div>
          <button
            type="button"
            className="acp-modal-close"
            aria-label={text("关闭弹窗", "Close dialog")}
            disabled={submitting}
            onClick={handleCloseClick}
          >
            ✕
          </button>
        </div>

        {!isEdit && (
          <div className="acp-stepper" data-testid="acp-create-stepper">
            <span className={`acp-step-item${createStep === 1 ? " active" : " done"}`}>
              <span className="acp-step-num">{createStep === 2 ? "✓" : "1"}</span>
              {text("连接引擎", "Connect engine")}
            </span>
            <span className="acp-step-sep" aria-hidden="true" />
            <span className={`acp-step-item${createStep === 2 ? " active" : ""}`}>
              <span className="acp-step-num">2</span>
              {text("能力回执与模式", "Capabilities & mode")}
            </span>
          </div>
        )}

        <form className="acp-modal-form" onSubmit={handleFormSubmit}>
          <div className="acp-modal-body">
            {renderTopBanners()}
            {isEdit
              ? renderEditSinglePage()
              : createStep === 1
                ? renderCreateStep1()
                : renderCreateStep2()}
          </div>

          <div className="acp-modal-footer">
            <div className="acp-footer-left">
              {!isEdit && createStep === 2 && (
                <button
                  type="button"
                  className="acp-modal-btn ghost"
                  data-testid="acp-step-back-btn"
                  disabled={busy}
                  onClick={() => {
                    setCreateStep(1);
                    setSaveFailureDetail(null);
                  }}
                >
                  {text("← 上一步修改连接", "← Back to connection")}
                </button>
              )}
              {isEdit && onProbe && (
                <button
                  type="button"
                  className="acp-modal-btn secondary"
                  data-testid="acp-reprobe-btn"
                  disabled={busy}
                  onClick={() => void runProbe({ advanceToStep2: false })}
                >
                  {probing ? text("探测中…", "Probing…") : text("重新探测", "Re-probe")}
                </button>
              )}
            </div>

            <div className="acp-footer-right">
              <button
                type="button"
                className="acp-modal-btn secondary"
                disabled={submitting}
                onClick={handleCloseClick}
              >
                {text("取消", "Cancel")}
              </button>
              {!isEdit && createStep === 1 ? (
                <button
                  type="submit"
                  className="acp-modal-btn primary"
                  data-testid="acp-probe-connect-btn"
                  disabled={busy}
                >
                  {probing ? text("探测中…", "Probing…") : text("测试并连接", "Test & connect")}
                </button>
              ) : (
                <button
                  type="submit"
                  className="acp-modal-btn primary"
                  data-testid="acp-modal-submit"
                  disabled={busy}
                >
                  {submitting
                    ? text("保存并探测中…", "Saving & probing…")
                    : isEdit
                      ? text("保存修改", "Save changes")
                      : text("保存并启用", "Save & enable")}
                </button>
              )}
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
