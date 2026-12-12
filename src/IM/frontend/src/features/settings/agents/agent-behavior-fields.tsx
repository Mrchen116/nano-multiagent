import { CircleHelp } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { bindAnchoredPopover } from "../../chat/components/bind-anchored-popover";
import * as Label from "@radix-ui/react-label";
import { useSoloWorkspaceState } from "../../../desktop/solo-mode";
import { useTranslation } from "../../../i18n";
import type { AgentConfig, AgentFeature } from "./im-agent-config-api";

interface FeatureFieldProps {
  features: AgentFeature[];
  enabled: Record<string, boolean>;
  capabilitiesKnown?: boolean;
  unknownFeatures?: string[];
  personal?: boolean;
  readOnly?: boolean;
  onToggle: (key: string, enabled: boolean) => void;
}

function PlanningHelp({personal}: {personal?: boolean}) {
  const { t } = useTranslation();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const [open, setOpen] = useState<"hover" | "pinned" | null>(null);

  useLayoutEffect(() => {
    if (!open || !trigger.current) return;
    const unbind = bindAnchoredPopover(panel, trigger.current, () => setOpen(null));
    return () => {
      window.clearTimeout(timer.current);
      unbind();
    };
  }, [open]);

  function leave() {
    if (open === "hover") timer.current = window.setTimeout(() => setOpen(null), 200);
  }

  return <>
    <button type="button" ref={trigger} className="signature-help-trigger planning-help-trigger"
      aria-label={t("feature.proactive_planning.about")} aria-expanded={!!open}
      aria-describedby={open ? id : undefined}
      onMouseEnter={() => { window.clearTimeout(timer.current); setOpen(current => current ?? "hover"); }}
      onMouseLeave={leave} onBlur={() => setOpen(null)}
      onClick={() => setOpen(current => current === "pinned" ? null : "pinned")}>
      <CircleHelp size={15} aria-hidden="true" />
    </button>
    {open && createPortal(
      <div ref={panel} id={id} role="tooltip" className="signature-info planning-info"
        onMouseEnter={() => window.clearTimeout(timer.current)} onMouseLeave={leave}>
        <p>{t("feature.proactive_planning.schedule")}</p>
        <p>{t(personal ? "feature.proactive_planning.personalDelivery" : "feature.proactive_planning.globalDelivery")}</p>
        <p>{t("feature.proactive_planning.whenOff")}</p>
      </div>, document.body)}
  </>;
}

export function AgentFeatureField({
  features, enabled, capabilitiesKnown = true, unknownFeatures = [], personal, readOnly, onToggle,
}: FeatureFieldProps) {
  const { t } = useTranslation();
  if (capabilitiesKnown && features.length === 0) return null;
  return (
    <div data-testid="features-section" className="im-agent-field">
      <span className="agent-feature-label text-[13px] font-semibold text-slate-900">{t("agents.form.behavior.features")}</span>
      {features.length === 0 ? (
        <p className="im-agent-field-help">{t("agents.settings.featureUnknown")}</p>
      ) : (
        <div className="im-settings-features">
          {features.map((feature) => {
            const { key } = feature;
            const id = `feature-${key}`;
            const unknown = unknownFeatures.includes(key);
            const checked = enabled[key] ?? feature.default_on;
            const unavailable = capabilitiesKnown && feature.available === false;
            const help = key === "proactive_planning" && !personal ? "feature.proactive_planning.globalHelp" : feature.help_i18n;
            return (
              <div key={key} className="im-settings-feature">
                <input
                  id={id}
                  type="checkbox"
                  data-feature-key={key}
                  aria-labelledby={`${id}-label`}
                  aria-describedby={unknown ? `${id}-help ${id}-state` : `${id}-help`}
                  disabled={readOnly || (unavailable && !checked)}
                  ref={input => { if (input) input.indeterminate = unknown; }}
                  checked={checked}
                  className="im-feature-checkbox mt-[2px] shrink-0"
                  onChange={event => onToggle(key, event.target.checked)}
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-1">
                    <label htmlFor={id} id={`${id}-label`} className="im-settings-feature-name">{t(feature.label_i18n, key)}</label>
                    {key === "proactive_planning" && <PlanningHelp personal={personal} />}
                  </div>
                  <p id={`${id}-help`} className="im-settings-feature-help">{t(help, "")}</p>
                  {key === "dreaming" && feature.missing_tools?.length ? (
                    <p className="im-settings-feature-help">{t("feature.dreaming.unavailable", {tools: feature.missing_tools.join(", ")})}</p>
                  ) : unavailable ? (
                    <p className="im-settings-feature-help" data-feature-unavailable={key}>{t("feature.unavailable")}</p>
                  ) : null}
                  {unknown && <p id={`${id}-state`} className="im-settings-feature-state">{t("agents.settings.featureUnknown")}</p>}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

type CollaborationScope = AgentConfig["collaboration_scope"];

interface ScopeFieldProps {
  value: CollaborationScope;
  savedScope?: CollaborationScope;
  workMode?: AgentConfig["work_mode"];
  personal?: boolean;
  mainRuntime?: import("@nano/product-contracts/worker-runtimes").MainAgentRuntime;
  readOnly?: boolean;
  onChange: (scope: CollaborationScope) => void;
}

export function CollaborationScopeField({ value, savedScope, personal, workMode, mainRuntime = "dsh", readOnly, onChange }: ScopeFieldProps) {
  const { t } = useTranslation();
  const { isSoloPersonalOnly } = useSoloWorkspaceState();
  if (isSoloPersonalOnly) return null;
  const single = workMode === "single_thread";
  const help = {
    team: personal ? "agents.form.behavior.teamPaHelp"
      : single ? "agents.form.behavior.teamSingleHelp" : "agents.form.behavior.teamHelp",
    project: single ? "agents.form.behavior.projectSingleHelp" : "agents.form.behavior.projectHelp",
    owner_only: personal ? "agents.form.behavior.ownerOnlyPaHelp" : "agents.form.behavior.ownerOnlyHelp",
  };
  return (
    <div className="im-agent-field">
      <Label.Root htmlFor="collaboration-scope">{t("agents.form.behavior.scope")}</Label.Root>
      <select
        disabled={readOnly}
        id="collaboration-scope"
        className="im-input"
        value={personal && value === "project" ? "team" : value}
        onChange={event => {
          const scope = event.target.value;
          onChange(scope === "owner_only" || (scope === "project" && !personal) ? scope : "team");
        }}
      >
        <option value="team">{t("agents.form.behavior.team")}</option>
        {!personal && <option value="project">{t("agents.form.behavior.project")}</option>}
        <option value="owner_only">{t("agents.form.behavior.ownerOnly")}</option>
      </select>
      <p className="im-settings-feature-help">{t(help[value] ?? help.team)}</p>
      {personal && mainRuntime !== "dsh" && (
        <p
          role="note"
          data-testid="pa-external-cli-risk-notice"
          className="mt-1 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-[12px] leading-[1.5] text-amber-900"
        >
          {t("agents.form.behavior.paExternalCliRiskNotice")}
        </p>
      )}
      {savedScope && savedScope !== "owner_only" && value === "owner_only" && (
        <p className="im-settings-feature-help" role="status">{t("agents.form.behavior.tightenScopeNotice")}</p>
      )}
      {savedScope === "team" && value === "project" && (
        <p className="im-settings-feature-help" role="status">{t("agents.form.behavior.tightenToProjectNotice")}</p>
      )}
    </div>
  );
}
