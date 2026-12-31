import {
  compareWorkerRuntimes,
  isCustomAcpWorkerRuntime,
} from "@nano/product-contracts/worker-runtimes";
import { SetupSheet, type SetupComputer, type SetupPurpose } from "./setup-sheet";
import { fallbacksAfterPrimaryChange } from "./agent-draft-fields";
import * as Label from "@radix-ui/react-label";
import { useMemo, useState, type ComponentProps, type ReactNode } from "react";

import { i18n, useTranslation } from "../../../i18n";
import { humanizeModelLabel } from "../models/humanize-model-label";
import { consumerRuntimeDisplayName } from "../nodes/node-runtime-status";
import { RuntimeBrandTile } from "../shared/brand-logo";
import type { MainAgentRuntime, ModelOption, NodeAgentCreateRequest, WorkerRuntimeCatalogItem } from "./im-agent-config-api";
import { ModelReasoningField, effectiveReasoningModel, reasoningEffortAfterModelChange } from "./model-reasoning-field";

const BUILTIN_CLI_MAIN_RUNTIMES: readonly Exclude<MainAgentRuntime, "dsh">[] = ["codex", "claude", "antigravity"];

function availableFallbacks(models: ModelOption[], primary: string | null, taken: string[]): ModelOption[] {
  return models.filter((model) => model.name !== primary && !taken.includes(model.name));
}

function cleanModelBaseName(model: ModelOption): string {
  return humanizeModelLabel(model.display_name || model.name) || model.display_name || model.name;
}

function buildModelLabelFormatter(options: readonly ModelOption[]): (model: ModelOption) => string {
  const nameCounts = new Map<string, number>();
  const providers = new Set<string>();
  for (const item of options) {
    const base = cleanModelBaseName(item);
    nameCounts.set(base, (nameCounts.get(base) ?? 0) + 1);
    const provider = (item.provider_display_name || item.provider || "").trim();
    if (provider) providers.add(provider);
  }
  const showProviderByDefault = providers.size > 1;
  const stageOne = (model: ModelOption): string => {
    const base = cleanModelBaseName(model);
    const provider = (model.provider_display_name || model.provider || "").trim();
    if (provider && (showProviderByDefault || (nameCounts.get(base) ?? 0) > 1)) {
      return `${base} · ${provider}`;
    }
    return base;
  };
  const stageOneCounts = new Map<string, number>();
  for (const item of options) {
    const label = stageOne(item);
    stageOneCounts.set(label, (stageOneCounts.get(label) ?? 0) + 1);
  }
  return (model: ModelOption): string => {
    const label = stageOne(model);
    if ((stageOneCounts.get(label) ?? 0) > 1 && model.name.trim() && label !== model.name.trim()) {
      return `${label} (${model.name.trim()})`;
    }
    return label;
  };
}

/** Use the same fallback wording in the saved overview and in the model picker. */
export function defaultModelLabel(external: boolean, model: string | null) {
  const display = humanizeModelLabel(model) || model;
  if (external) return display
    ? i18n.t("agents.form.access.mainRuntimeFollowEngineDefault", { model: display })
    : i18n.t("agents.form.access.mainRuntimeFollowEngineDefaultPlain");
  return display || "—";
}

export function cliRuntimeLabel(runtime: Exclude<MainAgentRuntime, "dsh">, entry?: WorkerRuntimeCatalogItem): string {
  if (runtime === "codex") return "Codex CLI";
  if (runtime === "claude") return "Claude Code";
  if (runtime === "antigravity") return "Antigravity CLI";
  const displayName = entry?.display_name?.trim();
  return displayName ? `${displayName} (ACP)` : `${isCustomAcpWorkerRuntime(runtime) ? runtime.slice(4) : runtime} (ACP)`;
}

function cliModelsToModelOptions(entry: WorkerRuntimeCatalogItem | undefined, currentModel: string | null): ModelOption[] {
  const seen = new Set<string>();
  const out: ModelOption[] = [];
  for (const item of entry?.models ?? []) {
    const id = item.id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      name: id,
      display_name: item.display_name || id,
      provider: "",
      ...(item.reasoning_efforts && item.reasoning_efforts.length > 0
        ? {
            reasoning: {
              kind: "selectable" as const,
              default: item.default_reasoning_effort || item.reasoning_efforts[0]!,
              levels: item.reasoning_efforts,
            },
          }
        : {}),
    });
  }
  if (currentModel && !seen.has(currentModel)) {
    out.unshift({ name: currentModel, provider: "" });
  }
  return out;
}

type ModelDraft = Pick<NodeAgentCreateRequest, "main_runtime" | "default_model" | "model_fallbacks" | "reasoning_effort">;

interface AgentModelFieldProps {
  setupNode?: SetupComputer;
  draft: ModelDraft;
  models: ModelOption[];
  platformDefaultModel: string | null;
  reasoningModels?: ModelOption[];
  mainRuntimes?: readonly WorkerRuntimeCatalogItem[];
  personal?: boolean;
  onMainRuntimeChange?: (runtime: MainAgentRuntime) => void;
  mainRuntimeDisabled?: boolean;
  reasoning: Pick<ComponentProps<typeof ModelReasoningField>, "idPrefix" | "applyPending" | "capabilitiesKnown" | "reasoningProbed" | "lastKnownValue">;
  catalogNotice?: ReactNode;
  children?: ReactNode;
  disabled?: boolean;
  onChange: (patch: Partial<ModelDraft>) => void;
}

/** Edit the main runtime, primary model, fallback chain (DSH), and reasoning effort consistently. */
export function AgentModelField({
  draft,
  setupNode,
  models,
  platformDefaultModel,
  reasoningModels = models,
  mainRuntimes,
  personal = false,
  onMainRuntimeChange,
  mainRuntimeDisabled,
  reasoning,
  catalogNotice,
  children,
  disabled = false,
  onChange,
}: AgentModelFieldProps) {
  const { t } = useTranslation();
  const [sheet, setSheet] = useState<SetupPurpose>();
  const [open, setOpen] = useState(false);
  const mainRuntime: MainAgentRuntime = draft.main_runtime ?? "dsh";
  const isExternalCli = mainRuntime !== "dsh";

  const cliEntries = useMemo(() => {
    const byRuntime = new Map<string, WorkerRuntimeCatalogItem>();
    for (const item of mainRuntimes ?? []) {
      if (item.runtime !== "dsh") byRuntime.set(item.runtime, item);
    }
    return byRuntime;
  }, [mainRuntimes]);

  const externalMainRuntimes = useMemo(() => {
    const ids = new Set<Exclude<MainAgentRuntime, "dsh">>(BUILTIN_CLI_MAIN_RUNTIMES);
    for (const item of mainRuntimes ?? []) {
      if (item.runtime !== "dsh") ids.add(item.runtime as Exclude<MainAgentRuntime, "dsh">);
    }
    if (isExternalCli) ids.add(mainRuntime as Exclude<MainAgentRuntime, "dsh">);
    return Array.from(ids).sort(compareWorkerRuntimes);
  }, [mainRuntimes, isExternalCli, mainRuntime]);

  const activeCliEntry = isExternalCli ? cliEntries.get(mainRuntime) : undefined;
  const activeModels = useMemo(
    () => (isExternalCli ? cliModelsToModelOptions(activeCliEntry, draft.default_model) : models),
    [isExternalCli, activeCliEntry, draft.default_model, models],
  );
  const formatActiveModelLabel = useMemo(() => buildModelLabelFormatter(activeModels), [activeModels]);
  const formatFallbackModelLabel = useMemo(() => buildModelLabelFormatter(models), [models]);
  const activeReasoningModels = isExternalCli ? activeModels : reasoningModels;
  const activeDefaultModel = isExternalCli ? (activeCliEntry?.default_model ?? null) : platformDefaultModel;
  const primary = effectiveReasoningModel(draft.default_model, activeDefaultModel);
  const value = isExternalCli ? [] : (draft.model_fallbacks ?? []);
  const remaining = isExternalCli ? [] : availableFallbacks(models, primary, value);

  const hasDshModels = reasoningModels.length > 0;
  const showMainRuntimeSelector = Boolean(onMainRuntimeChange) && (!!setupNode || cliEntries.size > 0 || isExternalCli);

  function updateAt(index: number, nextId: string) {
    const next = [...value];
    next[index] = nextId;
    onChange({ model_fallbacks: next });
  }

  function removeAt(index: number) {
    onChange({ model_fallbacks: value.filter((_, itemIndex) => itemIndex !== index) });
  }

  function addFallback() {
    const nextModel = remaining[0];
    if (!nextModel) return;
    onChange({ model_fallbacks: [...value, nextModel.name] });
    setOpen(true);
  }

  const zh = i18n.language.startsWith("zh");
  const isRuntimeFieldDisabled = mainRuntimeDisabled ?? disabled;
  const selectMainRuntime = (next: MainAgentRuntime) => {
    if (next === mainRuntime || isRuntimeFieldDisabled) return;
    setOpen(false);
    onMainRuntimeChange?.(next);
  };

  const runtimeCards: Array<{
    rt: MainAgentRuntime;
    title: string;
    subtitle: string;
    cardDisabled: boolean;
    entry?: WorkerRuntimeCatalogItem;
  }> = showMainRuntimeSelector
    ? [
        {
          rt: "dsh",
          title: consumerRuntimeDisplayName("dsh", zh),
          subtitle: hasDshModels
            ? zh
              ? `${reasoningModels.length} 个云端模型已就绪`
              : `${reasoningModels.length} cloud models ready`
            : t("agents.form.access.mainRuntimeNotReady"),
          cardDisabled: !hasDshModels && mainRuntime !== "dsh",
        },
        ...externalMainRuntimes.map((rt) => {
          const entry = cliEntries.get(rt);
          const ready = entry?.ready_for_main === true;
          const cleanDef = entry?.default_model ? humanizeModelLabel(entry.default_model) : "";
          const subtitle = ready
            ? cleanDef
              ? zh
                ? `已就绪 · 默认 ${cleanDef}`
                : `Ready · default ${cleanDef}`
              : zh
                ? "本机已就绪"
                : "Ready on this node"
            : entry?.unready_reason === "acp_handshake_failed"
              ? t("agents.form.access.mainRuntimeAcpFailed")
              : entry && entry.available === false
                ? t("agents.form.access.mainRuntimeNotInstalled")
                : entry && (entry.unready_reason === "not_logged_in" || entry.auth_status === "unauthenticated")
                  ? t("agents.form.access.mainRuntimeNotLoggedIn")
                  : t("agents.form.access.mainRuntimeNotReady");
          return {
            rt,
            title: consumerRuntimeDisplayName(rt, zh, entry?.display_name),
            subtitle,
            cardDisabled: !ready && mainRuntime !== rt,
            entry,
          };
        }),
      ]
    : [];

  const runtimeSelector = showMainRuntimeSelector ? (
    <div className="im-agent-field">
      <div className="im-agent-label-row">
        <Label.Root htmlFor="main-runtime">{t("agents.form.access.mainRuntime")}</Label.Root>
        {setupNode && <button type="button" className="setup-action" disabled={isRuntimeFieldDisabled}
          onClick={() => setSheet("engines")}>{zh ? "配置引擎" : "Manage engines"}</button>}
      </div>
      <div
        className="im-runtime-card-grid"
        role="radiogroup"
        aria-label={t("agents.form.access.mainRuntime")}
        data-testid="main-runtime-card-grid"
      >
        {runtimeCards.map((card) => {
          const selected = mainRuntime === card.rt;
          const btnDisabled = isRuntimeFieldDisabled || card.cardDisabled;
          return (
            <button
              key={card.rt}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={btnDisabled}
              data-testid={`main-runtime-card-${card.rt}`}
              className={`im-runtime-choice-card${selected ? " is-selected" : ""}`}
              onClick={() => selectMainRuntime(card.rt)}
            >
              <RuntimeBrandTile
                runtime={card.rt}
                displayName={card.entry?.display_name}
                command={card.entry?.acp?.command}
                size="sm"
                muted={btnDisabled && !selected}
              />
              <span className="im-runtime-choice-copy">
                <span className="im-runtime-choice-title">{card.title}</span>
                <span className="im-runtime-choice-sub">{card.subtitle}</span>
              </span>
              {selected && (
                <span className="im-runtime-choice-check" aria-hidden="true">
                  ✓
                </span>
              )}
            </button>
          );
        })}
      </div>
      <select
        id="main-runtime"
        aria-describedby="main-runtime-help"
        data-testid="main-runtime-select"
        tabIndex={-1}
        className="im-sr-only-select"
        value={mainRuntime}
        disabled={isRuntimeFieldDisabled}
        onChange={(event) => {
          const next = event.target.value as MainAgentRuntime;
          selectMainRuntime(next);
        }}
      >
        <option value="dsh" disabled={!hasDshModels && mainRuntime !== "dsh"}>
          {t("agents.form.access.mainRuntimeDsh")}
          {!hasDshModels && mainRuntime !== "dsh" ? ` · ${t("agents.form.access.mainRuntimeNotReady")}` : ""}
        </option>
        {externalMainRuntimes.map((rt) => {
          const entry = cliEntries.get(rt);
          const ready = entry?.ready_for_main === true;
          const statusSuffix = ready
            ? ""
            : entry?.unready_reason === "acp_handshake_failed"
              ? ` · ${t("agents.form.access.mainRuntimeAcpFailed")}`
              : entry && entry.available === false
                ? ` · ${t("agents.form.access.mainRuntimeNotInstalled")}`
                : entry && (entry.unready_reason === "not_logged_in" || entry.auth_status === "unauthenticated")
                  ? ` · ${t("agents.form.access.mainRuntimeNotLoggedIn")}`
                  : ` · ${t("agents.form.access.mainRuntimeNotReady")}`;
          return (
            <option key={rt} value={rt} disabled={!ready && mainRuntime !== rt}>
              {cliRuntimeLabel(rt, entry)}
              {statusSuffix}
            </option>
          );
        })}
      </select>
      {setupNode && !hasDshModels && isExternalCli && <button type="button" className="setup-action" disabled={disabled}
        onClick={() => setSheet("models")}>{zh ? "接入模型 API" : "Connect a model API"}</button>}
      <p id="main-runtime-help" className="im-agent-field-help">
        {t("agents.form.access.mainRuntimeHelp")}
        {isExternalCli && !personal && (
          <span data-testid="external-cli-runtime-note"> {t("agents.form.access.mainRuntimeNotice")}</span>
        )}
      </p>
    </div>
  ) : null;

  function selectModel(model: string | null) {
    const effective = effectiveReasoningModel(model, activeDefaultModel);
    onChange({
      default_model: model,
      ...(isExternalCli ? {} : { model_fallbacks: fallbacksAfterPrimaryChange(value, effective) }),
      reasoning_effort: reasoningEffortAfterModelChange(activeReasoningModels, effective, draft.reasoning_effort),
    });
  }
  const selectors = (
    <div className="im-agent-field">
      <div className="im-agent-label-row">
        <Label.Root htmlFor="default-model">{t("agents.form.access.model")}</Label.Root>
        {!isExternalCli && (
          <button
            type="button"
            className="im-agent-fallback-toggle"
            aria-expanded={open}
            disabled={disabled && value.length === 0 && !open}
            onClick={() => setOpen((current) => !current)}
          >
            {open ? (
              t("agents.form.access.fallbackCollapse")
            ) : value.length === 0 ? (
              <>
                {t("agents.form.access.fallbackToggle")}{" "}
                <span className="im-agent-fallback-count">{t("agents.form.access.fallbackUnset")}</span>
              </>
            ) : (
              <>
                {t("agents.form.access.fallbackToggle")}{" "}
                <span className="im-agent-fallback-count">
                  {t("agents.form.access.fallbackCount", { count: value.length })}
                </span>
              </>
            )}
          </button>
        )}
      </div>
      <select
        id="default-model"
        className="im-input"
        value={isExternalCli ? draft.default_model ?? "" : primary ?? ""}
        disabled={disabled}
        onChange={event => {
          if (event.target.selectedOptions[0]?.dataset.setup) {
            setSheet(isExternalCli ? "engines" : "models");
            return;
          }
          selectModel(event.target.value || null);
        }}
      >
        {isExternalCli && <option value="">{defaultModelLabel(true, activeDefaultModel)}</option>}
        {!isExternalCli && !activeModels.length && <option value="" disabled>{zh ? "还没有可用模型" : "No models available"}</option>}
        {activeModels.map(model => (
          <option key={model.name} value={model.name}>
            {isExternalCli && model.name === activeDefaultModel
              ? `${formatActiveModelLabel(model)} ${t("agents.form.access.modelDefaultSuffix")}`
              : formatActiveModelLabel(model)}
          </option>
        ))}
        {setupNode && <option data-setup="true" value="__add_model__">
          {isExternalCli ? (zh ? "刷新或配置引擎…" : "Refresh or configure engine…") : (zh ? "＋ 添加或管理模型…" : "+ Add or manage models…")}
        </option>}
      </select>
      {!isExternalCli && open ? (
        <div className="im-agent-fallback-panel">
          <p className="im-agent-field-help">
            {value.length === 0
              ? t("agents.form.access.fallbackHelpEmpty")
              : remaining.length === 0
                ? t("agents.form.access.fallbackHelpFull")
                : t("agents.form.access.fallbackHelpPartial")}
          </p>
          <div className="im-agent-fallback-list">
            {value.map((modelId, index) => {
              const taken = value.filter((other) => other !== modelId);
              const options = models.filter((model) => model.name !== primary);
              return (
                <div className="im-agent-fallback-row" key={`${modelId}-${index}`}>
                  <span className="im-agent-fallback-idx">{index + 1}</span>
                  <select
                    className="im-input"
                    aria-label={t("agents.form.access.fallbackRow", { index: index + 1 })}
                    value={modelId}
                    disabled={disabled}
                    autoFocus={index === value.length - 1}
                    onChange={(event) => updateAt(index, event.target.value)}
                  >
                    {options.map((model) => (
                      <option
                        key={model.name}
                        value={model.name}
                        disabled={taken.includes(model.name) && model.name !== modelId}
                      >
                        {formatFallbackModelLabel(model)}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="im-agent-fallback-remove"
                    aria-label={t("agents.form.access.fallbackRemove")}
                    disabled={disabled}
                    onClick={() => removeAt(index)}
                  >
                    ✕
                  </button>
                </div>
              );
            })}
          </div>
          {setupNode && <button type="button" className="setup-action" disabled={disabled} onClick={() => setSheet("fallback")}>
            {zh ? "添加模型服务" : "Add model service"}
          </button>}
          {remaining.length > 0 ? (
            <button
              type="button"
              className="im-agent-fallback-add"
              disabled={disabled}
              onClick={addFallback}
            >
              {t("agents.form.access.fallbackAdd")}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
  return (
    <div className="im-settings-model-fields">
      {runtimeSelector}
      {selectors}
      {!isExternalCli ? catalogNotice : null}
      <ModelReasoningField
        {...reasoning}
        disabled={disabled}
        modelOptions={activeReasoningModels}
        selectedModel={effectiveReasoningModel(draft.default_model, activeDefaultModel)}
        value={draft.reasoning_effort}
        onChange={reasoning_effort => onChange({reasoning_effort})}
      />
      {children}
      {setupNode && sheet && <SetupSheet key={setupNode.nodeId} computer={setupNode} purpose={sheet}
        onClose={() => setSheet(undefined)}
        exclude={sheet === "fallback" ? [...value, ...(primary ? [primary] : [])] : undefined}
        onUse={isExternalCli ? undefined : sheet === "fallback" ? model => onChange({model_fallbacks:[...value, model]}) : selectModel}/>}
    </div>
  );
}
