import { useId, useState } from "react";
import "./skill-source-selector.css";

import { useTranslation } from "../../../i18n";
import { AgentAllowlistOption } from "./im-agent-config-api";

type SelectionMode = "explicit_denylist";
type SourceKey = "workspace" | "global" | "compatibility";

function normalizePath(value: string | null | undefined) {
  return (value ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
}

function skillSourceKey(option: AgentAllowlistOption, workspaceRoot: string): SourceKey {
  if (option.source_group) return option.source_group;
  const location = normalizePath(option.location);
  const root = normalizePath(workspaceRoot);
  if (root && location.startsWith(`${root}/`)) return "workspace";
  if (option.default_on === true || location.includes("/.agents/skills/") || location.includes("/.nanoassistant/builtin-skills/") || location.includes("/.nanoassistant/skills/")) return "global";
  return "compatibility";
}

interface SkillSourceSelectorProps {
  testId: string;
  label: string;
  selected: string[];
  selectionMode: SelectionMode;
  options: AgentAllowlistOption[];
  discoveryConfirmed?: boolean;
  workspaceRoot?: string | null;
  readOnly?: boolean;
  isLoading?: boolean;
  errorMessage?: string | null;
  onRetry?: () => void;
  onChange: (next: string[], mode: "explicit_denylist") => void;
}

export function SkillSourceSelector({
  testId,
  label,
  selected,
  options,
  discoveryConfirmed = true,
  workspaceRoot = "",
  isLoading = false,
  readOnly = false,
  errorMessage = null,
  onRetry,
  onChange
}: SkillSourceSelectorProps) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const panelId = useId();
  const [expanded, setExpanded] = useState(false);
  const [search, setSearch] = useState("");
  const [source, setSource] = useState("all");
  const [enabledOnly, setEnabledOnly] = useState(false);
  const disabled = selected;
  const isUnknown = (option: AgentAllowlistOption) => readOnly && option.enabled === null;
  const enabled = new Set(options.filter(option => !isUnknown(option) && !disabled.includes(option.name)).map(option => option.name));
  const term = search.trim().toLocaleLowerCase();
  const sources = [
    { key: "workspace", label: t("agents.form.access.skillsLocal") },
    { key: "global", label: t("agents.form.access.skillsGlobal") },
    { key: "compatibility", label: t("agents.form.access.skillsCompatibility") },
  ];
  const groups = sources.filter(group => source === "all" || source === group.key).map(group => ({
    ...group,
    options: options.filter(option => skillSourceKey(option, workspaceRoot ?? "") === group.key &&
      (!enabledOnly || enabled.has(option.name)) &&
      (!term || [option.name, option.description].some(value => value?.toLocaleLowerCase().includes(term)))),
  })).filter(group => group.options.length > 0);

  function toggle(name: string) {
    onChange(disabled.includes(name) ? disabled.filter(item => item !== name) : [...disabled, name], "explicit_denylist");
  }

  function toggleGroup(names: string[], allSelected: boolean) {
    const groupNames = new Set(names);
    onChange(allSelected ? Array.from(new Set([...disabled, ...names])) : disabled.filter(name => !groupNames.has(name)), "explicit_denylist");
  }

  return (
    <div className="im-agent-field skill-selector">
      <div className="flex flex-wrap items-center gap-x-3">
        <strong className="text-sm">{label}</strong>
        <span className="text-xs text-slate-500" data-testid={`${testId}-mode`} aria-live="polite">
          {!discoveryConfirmed || options.some(isUnknown) || isLoading || errorMessage
            ? t("agents.settings.featureUnknown")
            : zh ? `已启用 ${enabled.size} 项` : `${enabled.size} enabled`}
        </span>
        {options.length > 0 && !errorMessage && (
          <button type="button" aria-expanded={expanded} aria-controls={panelId} className="skill-manage"
            onClick={() => setExpanded(!expanded)}>
            {expanded ? (zh ? "收起" : "Collapse") : readOnly ? (zh ? "查看技能" : "View skills") : (zh ? "管理技能" : "Manage skills")}
            <span aria-hidden="true">⌄</span>
          </button>
        )}
      </div>
      {isLoading && options.length === 0 ? (
        <p className="text-sm text-slate-500">...</p>
      ) : errorMessage ? (
        <div className="grid gap-2">
          <p className="text-sm text-rose-600">{errorMessage}</p>
          {onRetry ? (
            <button type="button" className="im-btn im-btn-muted w-fit" onClick={onRetry}>{t("agents.retry")}</button>
          ) : null}
        </div>
      ) : options.length > 0 && (
        <div id={panelId} hidden={!expanded}>
          {expanded && <>
            {!readOnly && <p className="my-2 text-xs leading-5 text-slate-500">
              {zh ? "新技能默认启用。这里的修改会随助手设置一起保存。" : "New skills are enabled by default. Changes are saved with the assistant’s settings."}
            </p>}
            <div className="skill-filters">
              <input className="im-input" type="search"
                aria-label={zh ? "搜索技能" : "Search skills"} placeholder={zh ? "搜索技能名称或描述" : "Search by skill name or description"}
                value={search} onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }}
                onChange={event => setSearch(event.target.value)} />
              <select className="im-input" aria-label={zh ? "技能来源" : "Skill source"} value={source}
                onChange={event => setSource(event.target.value)}>
                <option value="all">{zh ? "全部来源" : "All sources"}</option>
                {sources.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
              </select>
              <button type="button" aria-pressed={enabledOnly} onClick={() => setEnabledOnly(!enabledOnly)}>
                {zh ? "只看已启用" : "Enabled only"}
              </button>
            </div>
            <div data-testid={testId} className="skill-results" role="group" tabIndex={0} aria-label={label}>
              {groups.length === 0 && <p role="status" className="py-4 text-sm text-slate-500">{zh ? "没有匹配的技能" : "No matching skills"}</p>}
              {groups.map((group) => {
                const selectedCount = group.options.filter((option) => enabled.has(option.name)).length;
                const unknown = group.options.some(isUnknown);
                const countLabel = unknown ? "—" : selectedCount;
                const allSelected = !unknown && selectedCount === group.options.length;
                const partiallySelected = selectedCount > 0 && !allSelected;
                const actionLabel = allSelected
                  ? t("agents.form.access.skillsGroupClear")
                  : partiallySelected
                    ? t("agents.form.access.skillsGroupComplete")
                    : t("agents.form.access.skillsGroupSelect");
                return (
                  <div key={group.key} className="grid gap-[6px]">
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                      <div className="flex items-baseline gap-2 text-[11px] text-slate-500">
                        <span className="font-semibold uppercase tracking-[0.08em]">{group.label}</span>
                        <span className="font-mono">{countLabel}/{group.options.length}</span>
                      </div>
                      {!term && !enabledOnly && <button
                        type="button"
                        role="checkbox"
                        aria-checked={unknown || partiallySelected ? "mixed" : allSelected}
                        aria-label={`${group.label}: ${countLabel}/${group.options.length}, ${actionLabel}`}
                        disabled={readOnly}
                        data-skill-group={group.key}
                        data-state={allSelected ? "all" : partiallySelected ? "partial" : "none"}
                        onClick={() => toggleGroup(group.options.map((option) => option.name), allSelected)}
                        className="inline-flex min-h-9 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[11px] font-semibold text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
                      >
                        <span
                          aria-hidden="true"
                          className={
                            "grid h-[15px] w-[15px] place-items-center rounded border text-[10px] leading-none " +
                            (!unknown && selectedCount > 0
                              ? "border-[var(--im-accent)] bg-[var(--im-accent)] text-white"
                              : "border-slate-400 bg-white")
                          }
                        >
                          {allSelected ? "✓" : partiallySelected ? "−" : ""}
                        </span>
                        <span aria-hidden="true">{actionLabel}</span>
                      </button>}
                    </div>
                    {group.options.map((opt, index) => {
                      const descriptionId = `${panelId}-${group.key}-${index}`;
                      return (
                        <div className="skill-row" key={opt.location ?? opt.name}>
                          <div className="min-w-0">
                            <strong>{opt.name}</strong>
                            {opt.description && <p id={descriptionId}>{opt.description}</p>}
                          </div>
                          {isUnknown(opt) ? <span>{t("agents.settings.featureUnknown")}</span> : (
                            <button type="button" disabled={readOnly} data-pill-name={opt.name} aria-label={opt.name}
                              aria-describedby={opt.description ? descriptionId : undefined}
                              aria-pressed={enabled.has(opt.name)} onClick={() => toggle(opt.name)} className="skill-toggle">
                              <span aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </>}
        </div>
      )}
    </div>
  );
}
