import { useCredentialProtection } from "../../node-secrets";
import type {
  AcpDraftProbeOutcome,
  CustomAcpModeOption,
  CustomAcpWorkerProbeInput,
  CustomAcpWorkerProbeResult,
  CustomAcpWorkerRuntime,
  CustomAcpWorkerUpsertInput,
  WorkerRuntimeCatalogItem,
} from "@nano/product-contracts/worker-runtimes";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { useDesktopUnsavedForm } from "../../../desktop/use-desktop-unsaved-form";
import { useTranslation } from "../../../i18n";
import { isImeComposing } from "../../chat/ime-guard";
import {
  ACP_BRAND_PRESETS,
  AcpBrandPresetGallery,
  CUSTOM_ACP_PRESET_ID,
  deriveUniquePresetSlug,
  isAbortError,
  pickInitialAcpPresetId,
  slugifyDisplayName,
} from "./acp-brand-presets";
import {
  AcpEnvSection,
  AcpLaunchFields,
  AcpTopBanners,
  hasCustomAcpModalUnsavedState,
  validateAcpConnectionFields,
  type ExistingEnvRow,
  type NewEnvRow,
} from "./custom-acp-env-fields";
import { AcpCreateModeStep, AcpEditModeField } from "./custom-acp-mode-controls";
import "./custom-acp-worker-modal.css";

export type EditableCustomAcpItem = Pick<
  WorkerRuntimeCatalogItem,
  "runtime" | "display_name" | "acp"
> &
  Partial<Pick<WorkerRuntimeCatalogItem, "available" | "detail" | "models" | "default_model" | "resolved_path">>;

export interface CustomAcpWorkerModalProps {
  nodeId?: string;
  open: boolean;
  editingItem?: EditableCustomAcpItem | null;
  existingIds: readonly string[];
  submitting: boolean;
  errorMessage: string | null;
  onClearError?: () => void;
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
  nodeId,
  open,
  editingItem,
  existingIds,
  submitting,
  errorMessage,
  onClearError,
  onClose,
  onProbe,
  onSubmit,
}: CustomAcpWorkerModalProps) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const text = (cn: string, en: string) => (zh ? cn : en);
  const protection=useCredentialProtection(open ? nodeId : undefined,'acp');
  const titleId = useId();
  const isEdit = Boolean(editingItem);
  const targetRuntimeKey = editingItem?.runtime ?? "__create__";

  const [createStep, setCreateStep] = useState<1 | 2>(1);
  const [selectedPresetId, setSelectedPresetId] = useState<string>(CUSTOM_ACP_PRESET_ID);
  const [advancedFieldsOpen, setAdvancedFieldsOpen] = useState(false);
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
      const initialPresetId = pickInitialAcpPresetId(existingIds);
      const initialPreset = ACP_BRAND_PRESETS.find((p) => p.id === initialPresetId);
      setSelectedPresetId(initialPreset ? initialPreset.id : CUSTOM_ACP_PRESET_ID);
      setAdvancedFieldsOpen(!initialPreset);
      setDisplayName(initialPreset ? initialPreset.name : "");
      setSlug(initialPreset ? deriveUniquePresetSlug(initialPreset.id, existingIds) : "");
      setSlugTouched(false);
      setSlugEditorOpen(false);
      setCommand(initialPreset ? initialPreset.command : "");
      setArgsText(initialPreset ? initialPreset.args.join("\n") : "");
      setMode("");
      setExistingEnvRows([]);
      setNewEnvRows([]);
      setInitialLaunchSnapshot({ command: "", argsText: "" });
      setAvailableModes([]);
      setDefaultMode(null);
    }
  }, [open, targetRuntimeKey, editingItem, existingIds]);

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

  useDesktopUnsavedForm(hasCustomAcpModalUnsavedState({
    open, isEdit, submitting, probing, launchDirty, envHasChanges, displayName,
    initialDisplayName: editingItem ? (editingItem.display_name ?? (editingItem.runtime.startsWith("acp:") ? editingItem.runtime.slice(4) : editingItem.runtime)) : "",
    slug, command, argsText, mode, initialMode: editingItem?.acp?.mode ?? "", createStep, hasProbeResult: Boolean(probeResult),
  }));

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

  function clearErrors() {
    setLocalError(null);
    setSaveFailureDetail(null);
    onClearError?.();
  }

  function handleDisplayNameChange(next: string) {
    setDisplayName(next);
    if (!isEdit && !slugTouched) {
      setSlug(slugifyDisplayName(next));
    }
    clearErrors();
  }

  function handleAddNewEnvRow() {
    setNewEnvRows((prev) => [
      ...prev,
      { id: `env-${Date.now()}-${prev.length}`, key: "", value: "" },
    ]);
    clearErrors();
  }

  function collectValidatedConnectionFields() {
    const res = validateAcpConnectionFields({
      isEdit,
      displayName,
      runtimeIdCandidate,
      existingIds,
      command,
      argsText,
      existingEnvRows,
      newEnvRows,
      text,
    });
    if ("error" in res) {
      setLocalError(res.error);
      return null;
    }
    return res.value;
  }

  async function runProbe(options: { advanceToStep2: boolean }) {
    clearErrors();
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
    clearErrors();
    const validated = collectValidatedConnectionFields();
    if (!validated) return;

    const isSkipProbe = Boolean(opts?.skipProbe);
    const initialDisplayName = editingItem
      ? editingItem.display_name ?? (editingItem.runtime.startsWith("acp:") ? editingItem.runtime.slice(4) : editingItem.runtime)
      : "";
    const isDisplayNameOnlyEdit = Boolean(
      isEdit &&
        editingItem?.acp &&
        validated.displayName !== initialDisplayName &&
        validated.command === editingItem.acp.command &&
        validated.args.length === (editingItem.acp.args?.length ?? 0) &&
        validated.args.every((arg, index) => arg === editingItem.acp!.args[index]) &&
        (trimmedMode || null) === (editingItem.acp.mode ?? null) &&
        validated.envUpdates.length === 0,
    );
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
      if (!catalogItem || catalogItem.available === true || isSkipProbe || isDisplayNameOnlyEdit) {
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
          text("实时探测未通过，请修正后重试。", "Live verification did not pass. Please adjust and retry."),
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

  function renderEnvSection() {
    return (
      <>
      {protection === "legacy" && (newEnvRows.length > 0 || existingEnvRows.length > 0) && (
        <p className="text-xs text-slate-600">{t("app.legacyNodeConnection")}</p>
      )}
      <AcpEnvSection
        existingEnvRows={existingEnvRows}
        newEnvRows={newEnvRows}
        busy={busy}
        text={text}
        onAddNewEnvRow={handleAddNewEnvRow}
        onExistingValueChange={(idx, value) => {
          setExistingEnvRows((prev) =>
            prev.map((item, i) => (i === idx ? { ...item, overwriteValue: value } : item)),
          );
          clearErrors();
        }}
        onToggleExistingDelete={(idx) => {
          setExistingEnvRows((prev) =>
            prev.map((item, i) =>
              i === idx ? { ...item, markedDelete: !item.markedDelete, overwriteValue: "" } : item,
            ),
          );
          clearErrors();
        }}
        onNewKeyChange={(idx, key) => {
          setNewEnvRows((prev) => prev.map((item, i) => (i === idx ? { ...item, key } : item)));
          clearErrors();
        }}
        onNewValueChange={(idx, value) => {
          setNewEnvRows((prev) => prev.map((item, i) => (i === idx ? { ...item, value } : item)));
          clearErrors();
        }}
        onRemoveNewRow={(idx) => {
          setNewEnvRows((prev) => prev.filter((_, i) => i !== idx));
          clearErrors();
        }}
      />
      </>
    );
  }

  function handleSelectPreset(presetId: string) {
    setSelectedPresetId(presetId);
    clearErrors();
    setProbeResult(null);
    if (presetId === CUSTOM_ACP_PRESET_ID) {
      setAdvancedFieldsOpen(true);
      setDisplayName("");
      setSlug("");
      setSlugTouched(false);
      setSlugEditorOpen(false);
      setCommand("");
      setArgsText("");
      return;
    }
    const preset = ACP_BRAND_PRESETS.find((item) => item.id === presetId);
    if (!preset) return;
    setAdvancedFieldsOpen(false);
    setDisplayName(preset.name);
    setSlug(deriveUniquePresetSlug(preset.id, existingIds));
    setSlugTouched(false);
    setSlugEditorOpen(false);
    setCommand(preset.command);
    setArgsText(preset.args.join("\n"));
  }

  function renderCreateStep1() {
    const showLaunchFields = selectedPresetId === CUSTOM_ACP_PRESET_ID || advancedFieldsOpen || Boolean(localError);
    return (
      <>
        <AcpBrandPresetGallery
          selectedPresetId={selectedPresetId}
          existingIds={existingIds}
          command={command}
          argsText={argsText}
          advancedOpen={showLaunchFields}
          busy={busy}
          text={text}
          onSelectPreset={handleSelectPreset}
          onToggleAdvanced={() => setAdvancedFieldsOpen((prev) => !prev)}
        />
        {showLaunchFields && (
          <>
            <AcpLaunchFields
              displayName={displayName}
              command={command}
              argsText={argsText}
              busy={busy}
              text={text}
              showSlugEditor
              trimmedSlug={trimmedSlug}
              slug={slug}
              slugEditorOpen={slugEditorOpen}
              onDisplayNameChange={handleDisplayNameChange}
              onToggleSlugEditor={() => setSlugEditorOpen((prev) => !prev)}
              onSlugChange={(value) => {
                setSlugTouched(true);
                setSlug(value);
                clearErrors();
              }}
              onCommandChange={(value) => {
                setCommand(value);
                clearErrors();
              }}
              onArgsChange={(value) => {
                setArgsText(value);
                clearErrors();
              }}
            />
            {renderEnvSection()}
          </>
        )}
      </>
    );
  }

  function renderCreateStep2() {
    return (
      <AcpCreateModeStep
        displayName={displayName}
        runtimeIdCandidate={runtimeIdCandidate}
        probeResult={probeResult}
        availableModes={availableModes}
        defaultMode={defaultMode}
        mode={mode}
        trimmedMode={trimmedMode}
        hasDiscoveredModes={hasDiscoveredModes}
        looksLikeCliFlag={looksLikeCliFlag}
        busy={busy}
        text={text}
        onSelectMode={(value) => {
          setMode(value);
          clearErrors();
        }}
        onManualModeChange={(value) => {
          setMode(value);
          clearErrors();
        }}
      />
    );
  }

  function renderEditModeField() {
    return (
      <AcpEditModeField
        availableModes={availableModes}
        defaultMode={defaultMode}
        mode={mode}
        trimmedMode={trimmedMode}
        hasDiscoveredModes={hasDiscoveredModes}
        isInvalidSavedMode={isInvalidSavedMode}
        looksLikeCliFlag={looksLikeCliFlag}
        modeMenuOpen={modeMenuOpen}
        dropdownRef={dropdownRef}
        busy={busy}
        text={text}
        onToggleMenu={() => setModeMenuOpen((prev) => !prev)}
        onPickMode={(value) => {
          setMode(value);
          setModeMenuOpen(false);
          clearErrors();
        }}
        onManualModeChange={(value) => {
          setMode(value);
          clearErrors();
        }}
      />
    );
  }

  function renderEditSinglePage() {
    return (
      <>
        <AcpLaunchFields
          displayName={displayName}
          command={command}
          argsText={argsText}
          busy={busy}
          text={text}
          onDisplayNameChange={handleDisplayNameChange}
          onCommandChange={(value) => {
            setCommand(value);
            clearErrors();
          }}
          onArgsChange={(value) => {
            setArgsText(value);
            clearErrors();
          }}
        />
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
                  ? text("编辑外部 AI 引擎", "Edit external AI engine")
                  : text("连接其他 AI 引擎", "Connect external AI engine")}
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
                    "点选本机已安装的工具即可一键探测接入，或选择自定义工具配置本地 ACP 命令；免重启生效。",
                    "Pick an installed tool to probe and connect in one click, or configure a custom local ACP command.",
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
            <AcpTopBanners
              probing={probing}
              probeFailed={probeFailed}
              probeResult={probeResult}
              canSaveDraftWithoutProbe={canSaveDraftWithoutProbe}
              canSaveDraftOnError={!isEdit && createStep === 2 && Boolean(topErrorText)}
              topErrorText={topErrorText}
              isEdit={isEdit}
              launchDirty={launchDirty}
              busy={busy}
              text={text}
              onSaveDraft={(draftOutcome, draftDetail) =>
                void submitPayload({ skipProbe: true, draftOutcome, draftDetail })
              }
            />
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
                    clearErrors();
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
