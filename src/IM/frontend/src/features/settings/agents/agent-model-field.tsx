import {
  compareWorkerRuntimes,
  isCustomAcpWorkerRuntime,
} from "@nano/product-contracts/worker-runtimes";
import { fallbacksAfterPrimaryChange } from "./agent-draft-fields";
import * as Label from "@radix-ui/react-label";
import { useMemo, useState, type ComponentProps, type ReactNode } from "react";

import { i18n, useTranslation } from "../../../i18n";
import type { MainAgentRuntime, ModelOption, NodeAgentCreateRequest, WorkerRuntimeCatalogItem } from "./im-agent-config-api";
import { ModelReasoningField, effectiveReasoningModel, reasoningEffortAfterModelChange } from "./model-reasoning-field";

const BUILTIN_CLI_MAIN_RUNTIMES: readonly Exclude<MainAgentRuntime, "dsh">[] = ["codex", "claude", "antigravity"];

function availableFallbacks(models: ModelOption[], primary: string | null, taken: string[]): ModelOption[] {
  return models.filter((model) => model.name !== primary && !taken.includes(model.name));
}

function modelLabel(model: ModelOption): string {
  const provider = model.provider_display_name || model.provider;
  const name = model.display_name || model.name;
  return provider ? `${name} · ${provider}` : name;
}

/** Use the same fallback wording in the saved overview and in the model picker. */
export function defaultModelLabel(external: boolean, model: string | null) {
  if (external) return model
    ? i18n.t("agents.form.access.mainRuntimeFollowEngineDefault", { model })
    : i18n.t("agents.form.access.mainRuntimeFollowEngineDefaultPlain");
  return model || "—";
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
  const activeReasoningModels = isExternalCli ? activeModels : reasoningModels;
  const activeDefaultModel = isExternalCli ? (activeCliEntry?.default_model ?? null) : platformDefaultModel;
  const primary = effectiveReasoningModel(draft.default_model, activeDefaultModel);
  const value = isExternalCli ? [] : (draft.model_fallbacks ?? []);
  const remaining = isExternalCli ? [] : availableFallbacks(models, primary, value);

  const hasDshModels = reasoningModels.length > 0;
  const showMainRuntimeSelector = Boolean(onMainRuntimeChange) && (cliEntries.size > 0 || isExternalCli);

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

  const runtimeSelector = showMainRuntimeSelector ? (
    <div className="im-agent-field">
      <Label.Root htmlFor="main-runtime">{t("agents.form.access.mainRuntime")}</Label.Root>
      <select
        id="main-runtime"
        aria-describedby="main-runtime-help"
        data-testid="main-runtime-select"
        className="im-input"
        value={mainRuntime}
        disabled={mainRuntimeDisabled ?? disabled}
        onChange={(event) => {
          const next = event.target.value as MainAgentRuntime;
          if (next === mainRuntime) return;
          setOpen(false);
          onMainRuntimeChange?.(next);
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
      <p id="main-runtime-help" className="im-agent-field-help">
        {t("agents.form.access.mainRuntimeHelp")}
        {isExternalCli && !personal && (
          <span data-testid="external-cli-runtime-note"> {t("agents.form.access.mainRuntimeNotice")}</span>
        )}
      </p>
    </div>
  ) : null;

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
          const model = event.target.value || null;
          const effective = effectiveReasoningModel(model, activeDefaultModel);
          onChange({
            default_model: model,
            ...(isExternalCli ? {} : { model_fallbacks: fallbacksAfterPrimaryChange(value, effective) }),
            reasoning_effort: reasoningEffortAfterModelChange(activeReasoningModels, effective, draft.reasoning_effort),
          });
        }}
      >
        {isExternalCli && <option value="">{defaultModelLabel(true, activeDefaultModel)}</option>}
        {activeModels.map(model => (
          <option key={model.name} value={model.name}>
            {isExternalCli && model.name === activeDefaultModel
              ? `${modelLabel(model)} ${t("agents.form.access.modelDefaultSuffix")}`
              : modelLabel(model)}
          </option>
        ))}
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
                        {modelLabel(model)}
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
    </div>
  );
}
