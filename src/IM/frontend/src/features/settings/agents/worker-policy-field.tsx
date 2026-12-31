import {
  compareWorkerRuntimes,
  compatibleWorkerRuntimes,
  inheritedWorkerRuntime,
  defaultWorkerRuntimeFor,
  isCustomAcpWorkerRuntime,
  type AgentWorkerPolicy,
  type WorkerModelOption,
  type WorkerRuntime,
  type WorkerRuntimeCatalogItem,
  type WorkerRuntimeModelPolicy,
} from "@nano/product-contracts/worker-runtimes";
import { SetupSheet, type SetupComputer, type SetupPurpose } from "./setup-sheet";
import { useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "../../../i18n";
import { humanizeModelLabel } from "../models/humanize-model-label";
import { RuntimeBrandTile } from "../shared/brand-logo";
import { superWorkerRequirement } from "./execution-mode-field";
import type { ModelOption } from "./im-agent-config-api";

const RUNTIME_LABELS: Record<string, { zh: string; en: string }> = {
  dsh: { zh: "Crewden 内置引擎", en: "Crewden Built-in" },
  codex: { zh: "Codex", en: "Codex" },
  claude: { zh: "Claude Code", en: "Claude Code" },
  antigravity: { zh: "Antigravity", en: "Antigravity" },
};

export function runtimeDisplayName(
  runtime: WorkerRuntime,
  zh: boolean,
  catalog?: readonly Pick<WorkerRuntimeCatalogItem, "runtime" | "display_name">[],
): string {
  const builtin = RUNTIME_LABELS[runtime];
  if (builtin) return zh ? builtin.zh : builtin.en;
  const fromCatalog = catalog?.find((item) => item.runtime === runtime)?.display_name?.trim();
  if (fromCatalog) return fromCatalog;
  return isCustomAcpWorkerRuntime(runtime) ? runtime.slice(4) : runtime;
}

function enabledWorkers(catalog: readonly WorkerRuntimeCatalogItem[], main: WorkerRuntime) {
  return compatibleWorkerRuntimes(catalog.filter(item => item.enabled).map(item => item.runtime), main);
}

function modelsForRuntime(
  runtime: WorkerRuntime,
  entry: WorkerRuntimeCatalogItem | undefined,
  dshModelOptions: readonly ModelOption[],
  platformDefaultModel: string | null,
  agentDefaultModel: string | null = null,
): { models: WorkerModelOption[]; defaultModel: string | null; probeStatus: WorkerRuntimeCatalogItem["model_probe_status"] } {
  if (runtime === "dsh") {
    const resolvedDshDefault = agentDefaultModel || platformDefaultModel || entry?.default_model || null;
    const dshMetaByName = new Map(dshModelOptions.map((m) => [m.name, m]));
    if (entry && entry.models.length > 0) {
      return {
        models: entry.models.map((item) => {
          if (item.reasoning_efforts && item.reasoning_efforts.length > 0) return item;
          const reasoning = dshMetaByName.get(item.id)?.reasoning;
          const levels = reasoning && "levels" in reasoning ? reasoning.levels : undefined;
          const def = reasoning && "default" in reasoning ? reasoning.default : undefined;
          return {
            ...item,
            ...(levels && levels.length > 0 ? { reasoning_efforts: levels } : {}),
            ...(def ? { default_reasoning_effort: def } : {}),
          };
        }),
        defaultModel: resolvedDshDefault,
        probeStatus: entry.model_probe_status,
      };
    }
    const mapped: WorkerModelOption[] = dshModelOptions.map((m) => {
      const levels = m.reasoning && "levels" in m.reasoning ? m.reasoning.levels : undefined;
      const def = m.reasoning && "default" in m.reasoning ? m.reasoning.default : undefined;
      return {
        id: m.name,
        ...(m.display_name && m.display_name !== m.name ? { display_name: m.display_name } : {}),
        ...(m.name === resolvedDshDefault ? { is_default: true } : {}),
        ...(levels && levels.length > 0 ? { reasoning_efforts: levels } : {}),
        ...(def ? { default_reasoning_effort: def } : {}),
      };
    });
    return {
      models: mapped,
      defaultModel: resolvedDshDefault ?? mapped[0]?.id ?? null,
      probeStatus: "ready",
    };
  }
  return {
    models: entry?.models ?? [],
    defaultModel: entry?.default_model ?? null,
    probeStatus: entry?.model_probe_status ?? "unprobed",
  };
}

function preserveCompatibleEffort(
  nextEffectiveModelId: string | null,
  models: readonly WorkerModelOption[],
  previousEffort: string | null | undefined,
): string | undefined {
  const trimmed = previousEffort?.trim();
  if (!trimmed) return undefined;
  const opt = nextEffectiveModelId ? models.find((m) => m.id === nextEffectiveModelId) : undefined;
  // Clear effort when switching to a known catalog model that either lacks reasoning support or excludes the effort; preserve for unprobed/manual models.
  if (opt && (!opt.reasoning_efforts || opt.reasoning_efforts.length === 0 || !opt.reasoning_efforts.includes(trimmed))) {
    return undefined;
  }
  return trimmed;
}

/** Return configured runtimes that are no longer enabled on the node. */
export function computeRevokedRuntimes(
  policy: AgentWorkerPolicy | null | undefined,
  catalog: readonly WorkerRuntimeCatalogItem[] | undefined,
  serverRevoked?: readonly WorkerRuntime[],
  mainRuntime: WorkerRuntime = "dsh",
): WorkerRuntime[] {
  if (!policy) return [];
  // Old nodes may omit the catalog. In that case only explicit revocations and incompatibilities are known.
  const enabled = catalog ? enabledWorkers(catalog, mainRuntime)
    : compatibleWorkerRuntimes(policy.allowed_runtimes.filter(rt => !serverRevoked?.includes(rt)), mainRuntime);
  return policy.allowed_runtimes.filter(rt => !enabled.includes(rt));
}

/** Validate a draft AgentWorkerPolicy before allowing Save/Create. */
export function validateWorkerPolicyDraft(
  policy: AgentWorkerPolicy | null | undefined,
  catalog: readonly WorkerRuntimeCatalogItem[] | undefined,
  workMode: "global" | "single_thread" | undefined,
  zh: boolean,
  serverRevoked?: readonly WorkerRuntime[],
  agentDshDefaultModel?: string | null,
  mainRuntime: WorkerRuntime = "dsh",
): string | null {
  if (workMode === "single_thread") return null;
  const text = (cn: string, en: string) => (zh ? cn : en);
  if (catalog && !enabledWorkers(catalog, mainRuntime).length) return superWorkerRequirement(zh);
  if (!policy) return null;
  if (!Array.isArray(policy.allowed_runtimes) || policy.allowed_runtimes.length === 0) {
    return text("至少需要保留 1 个允许使用的执行引擎。", "At least one background engine must be enabled.");
  }
  const revoked = computeRevokedRuntimes(policy, catalog, serverRevoked, mainRuntime);
  if (revoked.length > 0) {
    const names = revoked.map((rt) => runtimeDisplayName(rt, zh, catalog)).join(zh ? "、" : ", ");
    return text(
      `以下引擎已停用或与主引擎不兼容：${names}。请先移除失效引擎后再保存。`,
      `The following engines are disabled or incompatible: ${names}. Remove them before saving.`,
    );
  }
  if (!policy.allowed_runtimes.includes(policy.default_runtime)) {
    return text("默认执行引擎必须在已勾选的引擎范围内。", "Default engine must be one of the enabled engines.");
  }
  for (const rt of policy.allowed_runtimes) {
    const mp = policy.runtime_models?.[rt];
    if (!mp) continue;
    const catalogEntry = catalog?.find((item) => item.runtime === rt);
    const runtimeDefault = rt === "dsh"
      ? (agentDshDefaultModel || catalogEntry?.default_model || null)
      : (catalogEntry?.default_model ?? null);
    const effectiveDefault = mp.default_model ?? runtimeDefault;
    const whitelist = mp.allowed_models;
    const label = runtimeDisplayName(rt, zh, catalog);
    if (whitelist !== undefined && whitelist !== null) {
      if (whitelist.length === 0) {
        return text(
          `${label} 已开启模型白名单，请至少选择 1 个允许模型。`,
          `${label} uses an allowlist; select at least one allowed model.`,
        );
      }
      if (mp.default_model && !whitelist.includes(mp.default_model)) {
        return text(
          `${label} 的默认模型「${mp.default_model}」不在允许白名单内。`,
          `${label} default model "${mp.default_model}" must be in the allowlist.`,
        );
      }
      if (!effectiveDefault || !whitelist.includes(effectiveDefault)) {
        return text(
          `${label} 的允许白名单不包含引擎默认模型，请在白名单中指定一个默认模型。`,
          `${label} allowlist excludes the engine default; pick a default model from the allowlist.`,
        );
      }
    }
    if (mp.reasoning_effort && catalogEntry && (catalogEntry.model_probe_status === "ready" || catalogEntry.model_probe_status === "cached")) {
      const targetModelOpt = effectiveDefault ? catalogEntry.models.find((m) => m.id === effectiveDefault) : undefined;
      if (targetModelOpt?.reasoning_efforts && targetModelOpt.reasoning_efforts.length > 0 && !targetModelOpt.reasoning_efforts.includes(mp.reasoning_effort)) {
        return text(
          `${label} 的推理强度「${mp.reasoning_effort}」不被当前模型支持。`,
          `${label} reasoning effort "${mp.reasoning_effort}" is not supported by the selected model.`,
        );
      }
    }
  }
  return null;
}

function cleanRuntimeModels(
  allowedRuntimes: readonly WorkerRuntime[],
  raw?: Partial<Record<WorkerRuntime, WorkerRuntimeModelPolicy>>,
): Partial<Record<WorkerRuntime, WorkerRuntimeModelPolicy>> | undefined {
  if (!raw) return undefined;
  const out: Partial<Record<WorkerRuntime, WorkerRuntimeModelPolicy>> = {};
  for (const rt of allowedRuntimes) {
    const entry = raw[rt];
    if (!entry) continue;
    const defaultModel = entry.default_model?.trim() || null;
    const allowedModels = Array.isArray(entry.allowed_models)
      ? Array.from(new Set(entry.allowed_models.map((item) => item.trim()).filter(Boolean)))
      : null;
    const reasoningEffort = entry.reasoning_effort?.trim() || null;
    if (defaultModel !== null || allowedModels !== null || reasoningEffort !== null) {
      out[rt] = {
        ...(defaultModel !== null ? { default_model: defaultModel } : {}),
        ...(allowedModels !== null ? { allowed_models: allowedModels } : {}),
        ...(reasoningEffort !== null ? { reasoning_effort: reasoningEffort } : {}),
      };
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export interface WorkerPolicyFieldProps {
  compact?: boolean;
  workMode?: "global" | "single_thread";
  mainRuntime?: WorkerRuntime;
  value: AgentWorkerPolicy | null | undefined;
  nodeCatalog?: readonly WorkerRuntimeCatalogItem[];
  dshModelOptions: readonly ModelOption[];
  platformDefaultModel: string | null;
  agentDefaultModel?: string | null;
  serverRevokedRuntimes?: readonly WorkerRuntime[];
  disabled?: boolean;
  offlineNotice?: boolean;
  onChange: (next: AgentWorkerPolicy | null) => void;
  setupNode?: SetupComputer;
  onRefreshWorkers?: () => Promise<unknown>;
  refreshing?: boolean;
  refreshError?: string | null;
}

/** Progressive-disclosure engine & model policy control for Global/PA Agent creation and settings. */
export function WorkerPolicyField({
  compact = false,
  workMode = "global",
  mainRuntime = "dsh",
  value,
  nodeCatalog,
  dshModelOptions,
  platformDefaultModel,
  agentDefaultModel = null,
  serverRevokedRuntimes,
  disabled = false,
  offlineNotice = false,
  onChange,
  setupNode,
  onRefreshWorkers,
  refreshing = false,
  refreshError = null,
}: WorkerPolicyFieldProps) {
  const { t, i18n } = useTranslation();
  const [sheet, setSheet] = useState<SetupPurpose>();
  const helpId = useId();
  const zh = i18n.language.startsWith("zh");
  const text = (cn: string, en: string) => (zh ? cn : en);

  const policy = value ?? null;
  const revokedRuntimes = useMemo(
    () => computeRevokedRuntimes(policy, nodeCatalog, serverRevokedRuntimes, mainRuntime),
    [policy, nodeCatalog, serverRevokedRuntimes, mainRuntime],
  );
  const [expanded, setExpanded] = useState(false);
  const [openDrawer, setOpenDrawer] = useState<WorkerRuntime | null>(null);

  // Auto-expand when revoked runtimes need user attention so the warning and cleanup action are immediately visible.
  useEffect(() => {
    if (revokedRuntimes.length > 0) setExpanded(true);
  }, [revokedRuntimes.length]);

  if (workMode === "single_thread") return null;

  const nodeEnabledRuntimes = enabledWorkers(nodeCatalog ?? [], mainRuntime);
  const inheritedDefault = inheritedWorkerRuntime(nodeEnabledRuntimes, mainRuntime);
  const effectiveAllowed = policy?.allowed_runtimes ?? nodeEnabledRuntimes;
  const effectiveDefault = policy?.default_runtime ?? inheritedDefault;
  const noCandidates = !!nodeCatalog && !inheritedDefault;
  const noDefaultLabel = noCandidates
    ? text("没有兼容的后台引擎", "No compatible background engines")
    : text("节点尚未上报后台引擎", "Background engines not reported by node");

  // Show node-enabled runtimes plus any revoked runtimes currently referenced by the saved policy.
  const visibleRuntimes: WorkerRuntime[] = Array.from(
    new Set<WorkerRuntime>([...nodeEnabledRuntimes, ...(policy?.allowed_runtimes ?? [])]),
  )
    .sort(compareWorkerRuntimes);

  const effectiveAgentDshDefault = agentDefaultModel || platformDefaultModel;
  const validationError = validateWorkerPolicyDraft(
    policy,
    nodeCatalog,
    workMode,
    zh,
    serverRevokedRuntimes,
    effectiveAgentDshDefault,
    mainRuntime,
  );
  const hasModelOverrides = Boolean(policy?.runtime_models && Object.keys(policy.runtime_models).length > 0);

  function ensureExplicitPolicy(): AgentWorkerPolicy | undefined {
    return policy ?? (inheritedDefault ? {
      allowed_runtimes: nodeEnabledRuntimes,
      default_runtime: inheritedDefault,
    } : undefined);
  }

  function updatePolicy(next: AgentWorkerPolicy | null) {
    if (!next) {
      onChange(null);
      return;
    }
    const ordered = Array.from(new Set(next.allowed_runtimes)).sort(compareWorkerRuntimes);
    const runtimeModels = cleanRuntimeModels(ordered, next.runtime_models);
    onChange({
      allowed_runtimes: ordered,
      default_runtime: next.default_runtime,
      ...(runtimeModels ? { runtime_models: runtimeModels } : {}),
    });
  }

  function handleToggleRuntime(runtime: WorkerRuntime) {
    const base = ensureExplicitPolicy();
    if (!base) return;
    const currentlyIncluded = base.allowed_runtimes.includes(runtime);
    const nextAllowed = currentlyIncluded
      ? base.allowed_runtimes.filter((item) => item !== runtime)
      : Array.from(new Set<WorkerRuntime>([...base.allowed_runtimes, runtime])).sort(compareWorkerRuntimes);
    const nextDefault = nextAllowed.includes(base.default_runtime)
      ? base.default_runtime
      : nextAllowed.length > 0
        ? defaultWorkerRuntimeFor(nextAllowed)
        : base.default_runtime;
    if (currentlyIncluded && openDrawer === runtime) setOpenDrawer(null);
    updatePolicy({
      ...base,
      allowed_runtimes: nextAllowed,
      default_runtime: nextDefault,
    });
  }

  function handleSetDefaultRuntime(runtime: WorkerRuntime) {
    const base = ensureExplicitPolicy();
    if (!base) return;
    if (!base.allowed_runtimes.includes(runtime)) return;
    updatePolicy({ ...base, default_runtime: runtime });
  }

  function handleRemoveRevoked() {
    if (!policy) return;
    const revokedSet = new Set(revokedRuntimes);
    const remaining = policy.allowed_runtimes.filter((rt) => !revokedSet.has(rt));
    if (!remaining.length) return;
    const nextDefault = remaining.includes(policy.default_runtime)
      ? policy.default_runtime
      : defaultWorkerRuntimeFor(remaining);
    updatePolicy({
      allowed_runtimes: remaining,
      default_runtime: nextDefault,
      runtime_models: policy.runtime_models,
    });
  }

  function updateRuntimeModelPolicy(runtime: WorkerRuntime, nextEntry: WorkerRuntimeModelPolicy | null) {
    const base = ensureExplicitPolicy();
    if (!base) return;
    const nextModels = { ...(base.runtime_models ?? {}) };
    if (!nextEntry) {
      delete nextModels[runtime];
    } else {
      nextModels[runtime] = nextEntry;
    }
    updatePolicy({
      ...base,
      runtime_models: nextModels,
    });
  }

  const help = (
    <p className="im-agent-field-help" id={helpId}>{t("agents.form.access.backgroundRuntimeHelp")}</p>
  );
  if (compact && !expanded && !policy && !offlineNotice && !validationError && !revokedRuntimes.length) {
    return (
      <div className="im-worker-policy-root">
        <button type="button" className="agent-worker-default" data-testid="worker-policy-field"
          aria-expanded={false} aria-describedby={helpId} onClick={() => setExpanded(true)}>
          <strong>{text("后台任务", "Background tasks")}</strong>
          <span>{text("跟随节点默认", "Node defaults")} · {effectiveDefault
            ? runtimeDisplayName(effectiveDefault, zh, nodeCatalog) + " · " + text(effectiveAllowed.length + " 个引擎", effectiveAllowed.length + " enabled")
            : noDefaultLabel}</span>
          <span>{text("自定义", "Customize")}</span>
        </button>
        {help}
      </div>
    );
  }
  const otherEngines = effectiveAllowed.filter(rt => rt !== effectiveDefault)
    .map(rt => runtimeDisplayName(rt, zh, nodeCatalog)).join(zh ? "、" : ", ");

  return (
    <div className="im-worker-policy-root" data-testid="worker-policy-field">
      <span className="im-worker-policy-label">
        {text("后台执行引擎与模型", "Background execution engines & models")}
      </span>
      {help}

      <div className={`im-worker-summary-bar${revokedRuntimes.length > 0 || validationError ? " has-warning" : ""}`}>
        <div className="im-worker-summary-main">
          <div className="im-worker-summary-headline">
            <span className={`im-worker-chip ${policy ? "accent" : "ok"}`}>
              {policy ? text("已自定义", "Customized") : text("跟随节点默认", "Inheriting node defaults")}
            </span>
            {revokedRuntimes.length > 0 && (
              <span className="im-worker-chip warn">
                {text(`${revokedRuntimes.length} 项已失效`, `${revokedRuntimes.length} unavailable`)}
              </span>
            )}
            {hasModelOverrides && (
              <span className="im-worker-chip muted">{text("含模型自定义", "Model overrides")}</span>
            )}
          </div>
          <div className="im-worker-summary-meta">
            {effectiveDefault ? text(
              `默认引擎：${runtimeDisplayName(effectiveDefault, zh, nodeCatalog)} · 共 ${effectiveAllowed.length} 个引擎`,
              `Default: ${runtimeDisplayName(effectiveDefault, zh, nodeCatalog)} · ${effectiveAllowed.length} enabled`,
            ) : noDefaultLabel}
            {otherEngines && text(` · 其他：${otherEngines}`, ` · Others: ${otherEngines}`)}
          </div>
        </div>
        <button
          type="button"
          className="im-worker-btn"
          aria-expanded={expanded}
          aria-describedby={helpId}
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded
            ? text("收起", "Collapse")
            : text("自定义引擎与模型", "Customize engines & models")}
        </button>
      </div>

      {offlineNotice && (
        <div className="im-worker-alert warn" role="status" style={{ marginTop: 8 }}>
          <span>
            {text(
              "当前节点离线，仅展示上次同步的引擎策略摘要；节点恢复在线后方可修改或刷新可用模型。",
              "Node is offline. Showing last known engine summary; reconnect the node to edit or refresh models.",
            )}
          </span>
        </div>
      )}

      {expanded && (
        <div className="im-worker-editor-panel" data-testid="worker-policy-editor">
          <div className="im-worker-editor-toolbar">
            <span className="im-worker-toolbar-note">
              {policy
                ? text("当前已锁定为下方勾选的引擎子集（节点后续新增引擎不会自动加入）", "Locked to the selected subset below")
                : text("当前自动跟随节点开放的兼容引擎；勾选任意项或配置模型后将切换为自定义", "Following compatible node-enabled engines; edit any item to customize")}
            </span>
            <div className="im-worker-toolbar-actions">
              {policy && (
                <button
                  type="button"
                  className="im-worker-btn link"
                  disabled={disabled}
                  onClick={() => {
                    setOpenDrawer(null);
                    onChange(null);
                  }}
                >
                  {text("恢复跟随节点默认", "Reset to node defaults")}
                </button>
              )}
              {setupNode && !offlineNotice && <>
                <button type="button" className="im-worker-btn link" disabled={disabled} onClick={() => setSheet("engines")}>
                  {text("配置引擎", "Manage engines")}
                </button>
                {mainRuntime === "dsh" && <button type="button" className="im-worker-btn link" disabled={disabled} onClick={() => setSheet("worker")}>
                  {text("添加模型", "Add model")}
                </button>}
                {sheet && <SetupSheet key={setupNode.nodeId} computer={setupNode} purpose={sheet} onClose={() => setSheet(undefined)}/>}
              </>}
              {onRefreshWorkers && (
                <button
                  type="button"
                  className="im-worker-btn"
                  disabled={disabled || refreshing}
                  onClick={() => void onRefreshWorkers()}
                >
                  {refreshing
                    ? text("正在刷新模型…", "Refreshing models…")
                    : text("刷新节点引擎与模型", "Refresh node engines & models")}
                </button>
              )}
            </div>
          </div>

          {refreshError && (
            <div className="im-worker-alert err" role="alert" style={{ margin: "10px 14px 0" }}>
              <span>{refreshError}</span>
            </div>
          )}

          {revokedRuntimes.length > 0 && (
            <div className="im-worker-alert warn" role="alert" style={{ margin: "10px 14px 0" }}>
              <span>
                {text(
                  `已停用或不兼容：${revokedRuntimes.map((rt) => runtimeDisplayName(rt, zh, nodeCatalog)).join("、")}。请保留至少一个兼容引擎，移除失效项或恢复跟随节点默认。`,
                  `${revokedRuntimes.map((rt) => runtimeDisplayName(rt, zh, nodeCatalog)).join(", ")} disabled on node or incompatible with the main engine. Keep a compatible engine and remove invalid entries, or reset to node defaults.`,
                )}
              </span>
              <button
                type="button"
                className="im-worker-btn"
                disabled={disabled || revokedRuntimes.length === effectiveAllowed.length}
                onClick={handleRemoveRevoked}
              >
                {text("移除失效引擎", "Remove invalid engines")}
              </button>
            </div>
          )}

          <div className="im-worker-list">
            {visibleRuntimes.map((rt) => {
              const catalogEntry = nodeCatalog?.find((item) => item.runtime === rt);
              const isRevoked = revokedRuntimes.includes(rt);
              const isChecked = effectiveAllowed.includes(rt);
              const isDefault = isChecked && effectiveDefault === rt;
              const isOfflineStale = offlineNotice && !catalogEntry && rt !== "dsh";
              const isAvailable = rt === "dsh" ? true : Boolean(catalogEntry?.available);
              const { models, defaultModel: catalogDefaultModel, probeStatus } = modelsForRuntime(
                rt,
                catalogEntry,
                dshModelOptions,
                platformDefaultModel,
                agentDefaultModel,
              );
              const modelPolicy = policy?.runtime_models?.[rt];
              const isRestricted = Array.isArray(modelPolicy?.allowed_models);
              const drawerOpen = openDrawer === rt && isChecked && !isRevoked;
              const effectiveSelectedModelId = modelPolicy?.default_model || catalogDefaultModel || null;
              const selectedModelOpt = effectiveSelectedModelId
                ? models.find((m) => m.id === effectiveSelectedModelId)
                : undefined;
              const supportedEfforts = selectedModelOpt?.reasoning_efforts ?? [];
              const savedEffort = modelPolicy?.reasoning_effort ?? "";

              const isCustomAcp = isCustomAcpWorkerRuntime(rt);
              const customDetail = isCustomAcp ? catalogEntry?.detail?.trim() : "";
              const shownCatalogDefault = catalogDefaultModel
                ? humanizeModelLabel(catalogDefaultModel) || catalogDefaultModel
                : null;
              const modelSummaryLine = isRevoked
                ? text("该引擎已停用或与主引擎不兼容", "Disabled or incompatible with the main engine")
                : isOfflineStale
                  ? text("节点离线，恢复在线后同步本机探测与可用模型", "Node offline; status syncs once reconnected")
                  : !isAvailable
                    ? customDetail || text("本机尚未检测到该引擎 CLI，安装并刷新后可用", "CLI not found on this node")
                    : !isChecked
                      ? (probeStatus === "ready" || probeStatus === "cached"
                          ? text(`未启用（已发现 ${models.length} 个可用模型）`, `Disabled (${models.length} models available)`)
                          : text("未启用", "Disabled"))
                      : probeStatus === "ready" || probeStatus === "cached"
                        ? text(
                            `已发现 ${models.length} 个可用模型${shownCatalogDefault ? ` · 引擎默认 ${shownCatalogDefault}` : ""}${savedEffort ? ` · 推理强度 ${savedEffort}` : ""}${isRestricted ? ` · 已收紧至 ${modelPolicy!.allowed_models!.length} 个` : ""}`,
                            `${models.length} models available${shownCatalogDefault ? ` · default ${shownCatalogDefault}` : ""}${savedEffort ? ` · effort ${savedEffort}` : ""}${isRestricted ? ` · allowlist (${modelPolicy!.allowed_models!.length})` : ""}`,
                          )
                        : customDetail
                          ? `${customDetail}${savedEffort ? text(` · 推理强度 ${savedEffort}`, ` · effort ${savedEffort}`) : ""}`
                          : text(
                              `暂无法列出模型（常规任务仍可使用引擎默认模型）${savedEffort ? ` · 推理强度 ${savedEffort}` : ""}`,
                              `Model list unavailable (routine tasks still use engine default)${savedEffort ? ` · effort ${savedEffort}` : ""}`,
                            );

              const effectiveWhitelist = modelPolicy?.allowed_models ?? [];
              const whitelistExcludesRuntimeDefault =
                isRestricted && (!catalogDefaultModel || !effectiveWhitelist.includes(catalogDefaultModel));
              const hasDiscoveredModels = models.length > 0;
              const staleSavedDefault =
                modelPolicy?.default_model && !models.some((m) => m.id === modelPolicy.default_model)
                  ? modelPolicy.default_model
                  : null;
              const savedDefaultOutsideOptions =
                modelPolicy?.default_model &&
                (isRestricted
                  ? !effectiveWhitelist.includes(modelPolicy.default_model)
                  : !models.some((m) => m.id === modelPolicy.default_model))
                  ? modelPolicy.default_model
                  : null;
              const selectableDefaultOptions: Array<{ id: string; display_name?: string; stale?: boolean; outsideAllowlist?: boolean }> = isRestricted
                ? [
                    ...(savedDefaultOutsideOptions
                      ? [{
                          id: savedDefaultOutsideOptions,
                          stale: !models.some((m) => m.id === savedDefaultOutsideOptions),
                          outsideAllowlist: models.some((m) => m.id === savedDefaultOutsideOptions),
                        }]
                      : []),
                    ...effectiveWhitelist.map((id) => {
                      const match = models.find((m) => m.id === id);
                      return { id, display_name: match?.display_name, stale: !match };
                    }),
                  ]
                : [
                    ...(savedDefaultOutsideOptions ? [{ id: savedDefaultOutsideOptions, stale: true }] : []),
                    ...models,
                  ];
              const unavailableReason = isOfflineStale || offlineNotice
                ? text(
                    "节点当前离线，暂无法获取可用模型列表；常规任务将继续使用引擎默认模型。",
                    "This computer is offline, so available models cannot be loaded. Routine tasks will still use the engine default.",
                  )
                : !isAvailable
                  ? customDetail || text(
                      "当前运行中的节点进程尚未检测到该引擎 CLI，安装或重启节点后刷新即可选择模型。",
                      "The running node process has not detected this CLI yet. Install it or restart the node, then refresh.",
                    )
                  : probeStatus === "unavailable"
                    ? customDetail || text(
                        "暂无法从该引擎获取模型列表（请确认 CLI 已登录可用后重试）；常规任务仍可使用引擎默认模型。",
                        "Unable to load models from this engine (verify the CLI is signed in and retry). Routine tasks still use the engine default.",
                      )
                    : text(
                        "尚未探测到该引擎的可用模型列表，点击刷新后即可选择模型；常规任务将继续使用引擎默认模型。",
                        "Models have not been probed yet. Refresh to choose from available models; routine tasks still use the engine default.",
                      );

              return (
                <div
                  key={rt}
                  className={`im-worker-row${isRevoked ? " invalid" : !isChecked ? " unchecked" : ""}`}
                  data-testid={`worker-row-${rt}`}
                >
                  <div className="im-worker-row-top">
                    <label className="im-worker-row-left">
                      <input
                        type="checkbox"
                        checked={isChecked}
                        disabled={disabled || (isChecked && effectiveAllowed.length <= 1)}
                        aria-label={runtimeDisplayName(rt, zh, nodeCatalog)}
                        onChange={() => handleToggleRuntime(rt)}
                      />
                      <RuntimeBrandTile
                        runtime={rt}
                        displayName={catalogEntry?.display_name}
                        command={catalogEntry?.acp?.command}
                        size="xs"
                        muted={!isChecked || !isAvailable}
                      />
                      <div className="im-worker-row-meta">
                        <div className="im-worker-row-title-line">
                          <span className="im-worker-row-title">{runtimeDisplayName(rt, zh, nodeCatalog)}</span>
                          <span className={`im-worker-chip ${isRevoked ? "err" : isOfflineStale ? "muted" : isAvailable ? "ok" : "warn"}`}>
                            {isRevoked
                              ? text("已失效", "Unavailable")
                              : isOfflineStale
                                ? text("节点离线", "Offline")
                                : isAvailable
                                  ? text("可用", "Ready")
                                  : isCustomAcpWorkerRuntime(rt)
                                    ? text("不可用", "Unavailable")
                                    : text("未安装", "Not installed")}
                          </span>
                        </div>
                        <span className="im-worker-row-sub">{modelSummaryLine}</span>
                      </div>
                    </label>

                    <div className="im-worker-row-actions">
                      {isChecked && !isRevoked && (
                        <>
                          <button
                            type="button"
                            className={`im-worker-default-pill${isDefault ? " active" : ""}`}
                            disabled={disabled || effectiveAllowed.length <= 1}
                            aria-pressed={isDefault}
                            onClick={() => handleSetDefaultRuntime(rt)}
                          >
                            {isDefault ? text("默认引擎", "Default") : text("设为默认", "Set default")}
                          </button>
                          <button
                            type="button"
                            className="im-worker-btn link"
                            disabled={disabled}
                            aria-expanded={drawerOpen}
                            onClick={() => setOpenDrawer(drawerOpen ? null : rt)}
                          >
                            {drawerOpen ? text("收起模型 ▴", "Hide models ▴") : text("配置模型 ▾", "Models ▾")}
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {drawerOpen && (
                    <div className="im-worker-model-drawer" data-testid={`worker-model-drawer-${rt}`}>
                      <div className="im-worker-drawer-field">
                        <label htmlFor={`worker-default-model-${rt}`}>
                          {text("该引擎默认模型覆盖", "Default model override for this engine")}
                        </label>
                        {hasDiscoveredModels && selectableDefaultOptions.length > 0 ? (
                          <select
                            id={`worker-default-model-${rt}`}
                            className="im-input"
                            disabled={disabled}
                            value={modelPolicy?.default_model ?? ""}
                            onChange={(event) => {
                              const nextVal = event.target.value || null;
                              const nextEffort = preserveCompatibleEffort(
                                nextVal || catalogDefaultModel,
                                models,
                                modelPolicy?.reasoning_effort,
                              );
                              updateRuntimeModelPolicy(rt, {
                                ...(nextVal ? { default_model: nextVal } : {}),
                                ...(isRestricted ? { allowed_models: effectiveWhitelist } : {}),
                                ...(nextEffort ? { reasoning_effort: nextEffort } : {}),
                              });
                            }}
                          >
                            {!whitelistExcludesRuntimeDefault && (
                              <option value="">
                                {shownCatalogDefault
                                  ? text(`跟随引擎默认（${shownCatalogDefault}）`, `Follow engine default (${shownCatalogDefault})`)
                                  : text("跟随引擎默认（不显式传参）", "Follow engine default (omit parameter)")}
                              </option>
                            )}
                            {selectableDefaultOptions.map((opt) => (
                              <option key={opt.id} value={opt.id}>
                                {opt.stale
                                  ? text(`已保存：${opt.id}（不在当前可用列表中）`, `Saved: ${opt.id} (not in current catalog)`)
                                  : opt.outsideAllowlist
                                    ? text(`已保存：${opt.id}（不在当前白名单内）`, `Saved: ${opt.id} (outside allowlist)`)
                                    : opt.display_name && opt.display_name !== opt.id
                                      ? `${opt.display_name} (${opt.id})`
                                      : opt.id}
                              </option>
                            ))}
                          </select>
                        ) : hasDiscoveredModels && isRestricted ? (
                          <p className="im-agent-field-help" style={{ margin: 0 }}>
                            {text(
                              "请先在下方白名单勾选至少 1 个允许模型，随后可在此指定默认模型。",
                              "Select at least one allowed model below first to choose a default model.",
                            )}
                          </p>
                        ) : (
                          <div className="im-worker-unavailable-box" data-testid={`worker-model-unavailable-${rt}`}>
                            <p className="im-agent-field-help" style={{ margin: 0 }}>
                              {unavailableReason}
                            </p>
                            {!offlineNotice && onRefreshWorkers && (
                              <button
                                type="button"
                                className="im-worker-btn"
                                disabled={disabled || refreshing}
                                onClick={() => void onRefreshWorkers()}
                                style={{ marginTop: 6 }}
                              >
                                {refreshing
                                  ? text("刷新中…", "Refreshing…")
                                  : text("刷新可用模型", "Refresh available models")}
                              </button>
                            )}
                            {staleSavedDefault && (
                              <div
                                className="im-worker-stale-default"
                                data-testid={`worker-stale-default-${rt}`}
                                style={{ marginTop: 8, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}
                              >
                                <span className="im-worker-chip warn">
                                  {text(
                                    `已保存：${staleSavedDefault}（不在当前可用列表中）`,
                                    `Saved: ${staleSavedDefault} (not in current catalog)`,
                                  )}
                                </span>
                                <button
                                  type="button"
                                  className="im-worker-btn link"
                                  disabled={disabled}
                                  onClick={() => {
                                    const nextEntry: WorkerRuntimeModelPolicy = {
                                      ...(isRestricted ? { allowed_models: effectiveWhitelist } : {}),
                                      ...(modelPolicy?.reasoning_effort ? { reasoning_effort: modelPolicy.reasoning_effort } : {}),
                                    };
                                    updateRuntimeModelPolicy(
                                      rt,
                                      Object.keys(nextEntry).length > 0 ? nextEntry : null,
                                    );
                                  }}
                                >
                                  {text("恢复跟随引擎默认", "Reset to engine default")}
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </div>

                      {(supportedEfforts.length > 0 || Boolean(savedEffort)) && (
                        <div className="im-worker-drawer-field">
                          <label htmlFor={`worker-reasoning-effort-${rt}`}>
                            {text("默认推理强度", "Default reasoning effort")}
                          </label>
                          <select
                            id={`worker-reasoning-effort-${rt}`}
                            className="im-input"
                            disabled={disabled}
                            value={savedEffort}
                            onChange={(event) => {
                              const nextEffort = event.target.value || null;
                              const nextEntry: WorkerRuntimeModelPolicy = {
                                ...(modelPolicy?.default_model ? { default_model: modelPolicy.default_model } : {}),
                                ...(isRestricted ? { allowed_models: effectiveWhitelist } : {}),
                                ...(nextEffort ? { reasoning_effort: nextEffort } : {}),
                              };
                              updateRuntimeModelPolicy(
                                rt,
                                Object.keys(nextEntry).length > 0 ? nextEntry : null,
                              );
                            }}
                          >
                            <option value="">
                              {selectedModelOpt?.default_reasoning_effort
                                ? text(
                                    `跟随模型默认（${selectedModelOpt.default_reasoning_effort}）`,
                                    `Follow model default (${selectedModelOpt.default_reasoning_effort})`,
                                  )
                                : text("跟随模型默认（不显式传参）", "Follow model default (omit parameter)")}
                            </option>
                            {savedEffort && !supportedEfforts.includes(savedEffort) && (
                              <option value={savedEffort}>{savedEffort}</option>
                            )}
                            {supportedEfforts.map((level) => (
                              <option key={level} value={level}>
                                {level}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      <div className="im-worker-drawer-field">
                        <span className="im-worker-drawer-sublabel">
                          {text("允许助手调用的模型范围", "Allowed models for this engine")}
                        </span>
                        <div className="im-worker-mode-radios" role="radiogroup" aria-label={text("允许模型范围", "Allowed models scope")}>
                          <label>
                            <input
                              type="radio"
                              name={`worker-model-mode-${rt}`}
                              checked={!isRestricted}
                              disabled={disabled}
                              onChange={() => {
                                const nextEntry: WorkerRuntimeModelPolicy = {
                                  ...(modelPolicy?.default_model ? { default_model: modelPolicy.default_model } : {}),
                                  ...(modelPolicy?.reasoning_effort ? { reasoning_effort: modelPolicy.reasoning_effort } : {}),
                                };
                                updateRuntimeModelPolicy(
                                  rt,
                                  Object.keys(nextEntry).length > 0 ? nextEntry : null,
                                );
                              }}
                            />
                            <span>{text("开放该引擎全部可用模型（默认）", "Allow all available models (default)")}</span>
                          </label>
                          <label>
                            <input
                              type="radio"
                              name={`worker-model-mode-${rt}`}
                              checked={isRestricted}
                              disabled={disabled || (!hasDiscoveredModels && !isRestricted)}
                              onChange={() => {
                                const initialList =
                                  models.length > 0
                                    ? [catalogDefaultModel && models.some((m) => m.id === catalogDefaultModel) ? catalogDefaultModel : models[0]!.id]
                                    : [];
                                const nextDefault =
                                  modelPolicy?.default_model && initialList.includes(modelPolicy.default_model)
                                    ? modelPolicy.default_model
                                    : catalogDefaultModel && initialList.includes(catalogDefaultModel)
                                      ? undefined
                                      : initialList[0];
                                const nextEffort = preserveCompatibleEffort(
                                  nextDefault || catalogDefaultModel,
                                  models,
                                  modelPolicy?.reasoning_effort,
                                );
                                updateRuntimeModelPolicy(rt, {
                                  ...(nextDefault ? { default_model: nextDefault } : {}),
                                  allowed_models: initialList,
                                  ...(nextEffort ? { reasoning_effort: nextEffort } : {}),
                                });
                              }}
                            />
                            <span>{text("收紧为指定白名单", "Restrict to allowlist")}</span>
                          </label>
                        </div>
                        {!hasDiscoveredModels && !isRestricted && (
                          <p className="im-agent-field-help" style={{ margin: "4px 0 0" }}>
                            {text(
                              "获取可用模型列表后即可收紧为指定白名单。",
                              "Refresh available models first to restrict this engine to an allowlist.",
                            )}
                          </p>
                        )}

                        {isRestricted && (
                          <div className="im-worker-whitelist-box">
                            {models.length > 0 && (
                              <div className="im-worker-whitelist-checks">
                                {models.map((opt) => {
                                  const checked = effectiveWhitelist.includes(opt.id);
                                  return (
                                    <label key={opt.id} className="im-worker-whitelist-item">
                                      <input
                                        type="checkbox"
                                        checked={checked}
                                        disabled={disabled}
                                        onChange={() => {
                                          const nextList = checked
                                            ? effectiveWhitelist.filter((id) => id !== opt.id)
                                            : [...effectiveWhitelist, opt.id];
                                          let nextDefault = modelPolicy?.default_model ?? undefined;
                                          if (nextDefault && !nextList.includes(nextDefault)) {
                                            nextDefault = nextList[0];
                                          }
                                          if (!nextDefault && (!catalogDefaultModel || !nextList.includes(catalogDefaultModel))) {
                                            nextDefault = nextList[0];
                                          }
                                          const nextEffort = preserveCompatibleEffort(
                                            nextDefault || catalogDefaultModel,
                                            models,
                                            modelPolicy?.reasoning_effort,
                                          );
                                          updateRuntimeModelPolicy(rt, {
                                            ...(nextDefault ? { default_model: nextDefault } : {}),
                                            allowed_models: nextList,
                                            ...(nextEffort ? { reasoning_effort: nextEffort } : {}),
                                          });
                                        }}
                                      />
                                      <span>
                                        {opt.display_name && opt.display_name !== opt.id
                                          ? `${opt.display_name} (${opt.id})`
                                          : opt.id}
                                      </span>
                                    </label>
                                  );
                                })}
                              </div>
                            )}

                            {/* Historical saved models no longer in the discovered catalog can still be inspected and removed. */}
                            {effectiveWhitelist.some((id) => !models.some((m) => m.id === id)) && (
                              <div className="im-worker-custom-chips">
                                {effectiveWhitelist
                                  .filter((id) => !models.some((m) => m.id === id))
                                  .map((customId) => (
                                    <span key={customId} className="im-worker-chip warn">
                                      <code>{customId}</code>
                                      <span>{text("（不在当前列表）", "(not in catalog)")}</span>
                                      <button
                                        type="button"
                                        aria-label={text(`移除 ${customId}`, `Remove ${customId}`)}
                                        disabled={disabled}
                                        onClick={() => {
                                          const nextList = effectiveWhitelist.filter((id) => id !== customId);
                                          let nextDefault = modelPolicy?.default_model ?? undefined;
                                          if (nextDefault && !nextList.includes(nextDefault)) nextDefault = nextList[0];
                                          if (!nextDefault && (!catalogDefaultModel || !nextList.includes(catalogDefaultModel))) {
                                            nextDefault = nextList[0];
                                          }
                                          const nextEffort = preserveCompatibleEffort(
                                            nextDefault || catalogDefaultModel,
                                            models,
                                            modelPolicy?.reasoning_effort,
                                          );
                                          updateRuntimeModelPolicy(rt, {
                                            ...(nextDefault ? { default_model: nextDefault } : {}),
                                            allowed_models: nextList,
                                            ...(nextEffort ? { reasoning_effort: nextEffort } : {}),
                                          });
                                        }}
                                      >
                                        ×
                                      </button>
                                    </span>
                                  ))}
                              </div>
                            )}

                            {!hasDiscoveredModels && (
                              <p className="im-agent-field-help" style={{ margin: 0 }}>
                                {text(
                                  "当前暂无可用模型列表，可先刷新模型或切回「开放该引擎全部可用模型」。",
                                  "No discovered models available yet. Refresh models or switch back to allowing all available models.",
                                )}
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {validationError && (noCandidates || !expanded || !revokedRuntimes.length) && (
        <p className="im-agent-field-error" role="alert" style={{ marginTop: 8 }}>
          {validationError}
        </p>
      )}
    </div>
  );
}
