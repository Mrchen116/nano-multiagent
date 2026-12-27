import { ChevronDown, Lock } from "lucide-react";
import { useId, type ReactNode } from "react";
import { useTranslation } from "../../../i18n";
import "./skill-source-selector.css";

type Kind = "skills" | "tools";

/** The two lists share presentation, while their enablement rules stay with their callers. */
export function AccessHeader({kind, label, testId, panelId, count, readOnly, expanded, onToggle}: {
  kind: Kind; label: string; testId: string; panelId: string; count: string;
  readOnly: boolean; expanded: boolean; onToggle(): void;
}) {
  const zh = useTranslation().i18n.language.startsWith("zh");
  const manage = kind === "skills"
    ? readOnly ? (zh ? "查看技能" : "View skills") : (zh ? "管理技能" : "Manage skills")
    : readOnly ? (zh ? "查看工具" : "View tools") : (zh ? "管理工具" : "Manage tools");
  return <div className="access-heading">
    <strong>{label}</strong>
    <span data-testid={testId + (kind === "skills" ? "-mode" : "-count")} aria-live="polite">{count}</span>
    <button type="button" data-testid={testId + "-toggle"} aria-expanded={expanded} aria-controls={panelId}
      className="skill-manage" onClick={onToggle}>
      {expanded ? (zh ? "收起" : "Collapse") : manage}
      <ChevronDown size={15} aria-hidden />
    </button>
  </div>;
}

export function AccessFilters({kind, search, onSearch, enabledOnly, onFilter, children}: {
  kind: Kind; search: string; onSearch(value:string): void;
  enabledOnly: boolean; onFilter(value:boolean): void; children?: ReactNode;
}) {
  const zh = useTranslation().i18n.language.startsWith("zh");
  const skills = kind === "skills";
  return <div className="skill-filters">
    <input className="im-input" type="search"
      aria-label={skills ? (zh ? "搜索技能" : "Search skills") : (zh ? "搜索工具" : "Search tools")}
      placeholder={skills ? (zh ? "搜索技能名称或描述" : "Search by skill name or description")
        : (zh ? "搜索工具名称或描述" : "Search by tool name or description")}
      value={search} onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }}
      onChange={event => onSearch(event.target.value)} />
    {children}
    <button type="button" aria-pressed={enabledOnly} onClick={() => onFilter(!enabledOnly)}>
      {zh ? "只看已启用" : "Enabled only"}
    </button>
  </div>;
}

export function AccessRow({name, description, enabled, readOnly, locked = false, lockedTag, onToggle}: {
  name: string; description?: string; enabled: boolean | null; readOnly: boolean; locked?: boolean; lockedTag?: string; onToggle(): void;
}) {
  const id = useId();
  const { t } = useTranslation();
  return <div className="skill-row">
    <div className="min-w-0">
      <div className="skill-row-title">
        <strong>{name}</strong>
        {lockedTag && (
          <span className={`skill-lock-tag${enabled === false ? " is-muted" : ""}`}>
            <Lock size={10} aria-hidden="true" />
            <span>{lockedTag}</span>
          </span>
        )}
      </div>
      {description && <p id={id}>{description}</p>}
    </div>
    {enabled === null ? <span>{t("agents.settings.featureUnknown")}</span> : (
      <button type="button" disabled={readOnly} data-pill-name={name} data-locked={locked ? "true" : undefined} aria-label={name}
        aria-describedby={description ? id : undefined} aria-pressed={enabled} onClick={onToggle} className="skill-toggle">
        <span aria-hidden="true">
          {locked && <Lock size={9} className="skill-toggle-lock" aria-hidden="true" />}
        </span>
      </button>
    )}
  </div>;
}
