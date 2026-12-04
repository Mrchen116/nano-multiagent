import { fallbacksAfterPrimaryChange } from "./agent-draft-fields";
import * as Label from "@radix-ui/react-label";
import { useState, type ComponentProps, type ReactNode } from "react";

import { useTranslation } from "../../../i18n";
import type { NodeAgentCreateRequest, ModelOption } from "./im-agent-config-api";
import { ModelReasoningField, effectiveReasoningModel, reasoningEffortAfterModelChange } from "./model-reasoning-field";

function availableFallbacks(models: ModelOption[], primary: string | null, taken: string[]): ModelOption[] {
  return models.filter((model) => model.name !== primary && !taken.includes(model.name));
}

function modelLabel(model: ModelOption): string {
  const provider = model.provider_display_name || model.provider;
  const name = model.display_name || model.name;
  return provider ? `${name} · ${provider}` : name;
}

type ModelDraft = Pick<NodeAgentCreateRequest, "default_model" | "model_fallbacks" | "reasoning_effort">;

interface AgentModelFieldProps {
  draft: ModelDraft;
  models: ModelOption[];
  platformDefaultModel: string | null;
  reasoningModels?: ModelOption[];
  reasoning: Pick<ComponentProps<typeof ModelReasoningField>, "idPrefix" | "applyPending" | "capabilitiesKnown" | "lastKnownValue">;
  catalogNotice?: ReactNode;
  children?: ReactNode;
  disabled?: boolean;
  onChange: (patch: Partial<ModelDraft>) => void;
}

/** Edit the primary model and keep its fallback order and reasoning effort consistent. */
export function AgentModelField({
  draft, models, platformDefaultModel, reasoningModels = models, reasoning, catalogNotice, children, disabled = false, onChange,
}: AgentModelFieldProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const primary = effectiveReasoningModel(draft.default_model, platformDefaultModel);
  const value = draft.model_fallbacks ?? [];
  const remaining = availableFallbacks(models, primary, value);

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

  const selectors = (
    <div className="im-agent-field">
      <div className="im-agent-label-row">
        <Label.Root htmlFor="default-model">{t("agents.form.access.model")}</Label.Root>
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
      </div>
      <select
        id="default-model"
        className="im-input"
        value={draft.default_model ?? ""}
        disabled={disabled}
        onChange={event => {
          const model = event.target.value || null;
          const effective = effectiveReasoningModel(model, platformDefaultModel);
          onChange({
            default_model: model,
            model_fallbacks: fallbacksAfterPrimaryChange(value, effective),
            reasoning_effort: reasoningEffortAfterModelChange(reasoningModels, effective, draft.reasoning_effort),
          });
        }}
      >
        <option value="">
          {platformDefaultModel
            ? t("agents.form.access.modelPlatformDefault", { model: platformDefaultModel })
            : t("agents.form.access.modelPlatformDefaultPlain")}
        </option>
        {models.map(model => (
          <option key={model.name} value={model.name}>
            {model.name === platformDefaultModel ? `${modelLabel(model)} ${t("agents.form.access.modelDefaultSuffix")}` : modelLabel(model)}
          </option>
        ))}
      </select>
      {open ? (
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
      {selectors}
      {catalogNotice}
      <ModelReasoningField
        {...reasoning}
        disabled={disabled}
        modelOptions={reasoningModels}
        selectedModel={effectiveReasoningModel(draft.default_model, platformDefaultModel)}
        value={draft.reasoning_effort}
        onChange={reasoning_effort => onChange({reasoning_effort})}
      />
      {children}
    </div>
  );
}
