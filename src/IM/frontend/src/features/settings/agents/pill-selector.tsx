import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "../../../i18n";
import { AccessFilters, AccessHeader, AccessRow } from "./access-list";

export type ToolLockCategory = "fixed" | "feature" | "plugin";

export type PillOption = {
  name: string;
  description?: string;
  source_group?: string | null;
  enabled?: boolean | null;
  plugin_bundle?: string | null;
  plugin_title?: string | Record<string, string> | null;
  locked?: boolean;
  lockCategory?: ToolLockCategory;
};

type PillSelectorProps = {
  testId: string;
  label: string;
  labelAction?: ReactNode;
  discoveryConfirmed?: boolean;
  selected: string[];
  fixed?: string[];
  options: PillOption[];
  readOnly?: boolean;
  isLoading?: boolean;
  errorMessage?: string | null;
  onRetry?: () => void;
} & (
  | { onToggleOption: (option: PillOption, nextEnabled: boolean) => void; onChange?: (next: string[]) => void }
  | { onToggleOption?: undefined; onChange: (next: string[]) => void }
);

export function PillSelector({
  testId,
  label,
  labelAction,
  discoveryConfirmed = true,
  selected,
  fixed = [],
  options,
  isLoading = false,
  readOnly = false,
  errorMessage = null,
  onRetry,
  onChange,
  onToggleOption,
}: PillSelectorProps) {
  const {t, i18n} = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const panelId = useId();
  const [expanded, setExpanded] = useState(false);
  const [search, setSearch] = useState("");
  const [enabledOnly, setEnabledOnly] = useState(false);

  function isSelected(opt: PillOption): boolean {
    if (opt.source_group === "workspace") {
      return fixed.includes(opt.name) || opt.enabled === true;
    }
    return selected.includes(opt.name) || fixed.includes(opt.name);
  }

  const enabledCount = options.filter(isSelected).length;

  function toggle(opt: PillOption) {
    const isOn = isSelected(opt);
    if (onToggleOption) {
      onToggleOption(opt, !isOn);
      return;
    }
    if (opt.source_group === "workspace") return;
    onChange(isOn ? selected.filter((n) => n !== opt.name) : [...selected, opt.name]);
  }

  function lockMeta(opt: PillOption): { locked: boolean; lockedTag?: string } {
    const category: ToolLockCategory | undefined =
      opt.lockCategory ??
      (opt.source_group === "workspace"
        ? "plugin"
        : fixed.includes(opt.name)
          ? "fixed"
          : undefined);
    const locked = opt.locked ?? Boolean(category);
    const lockedTag =
      category === "plugin"
        ? (zh ? "插件" : "Plugin")
        : category === "feature"
          ? (zh ? "特性依赖" : "Feature")
          : category === "fixed"
            ? (zh ? "基础" : "Core")
            : undefined;
    return { locked, lockedTag };
  }

  function searchableValues(opt: PillOption, lockedTag?: string): Array<string | null | undefined> {
    const pluginTitles =
      typeof opt.plugin_title === "string"
        ? [opt.plugin_title]
        : opt.plugin_title && typeof opt.plugin_title === "object"
          ? Object.values(opt.plugin_title)
          : [];
    return [opt.name, opt.description, lockedTag, opt.plugin_bundle, ...pluginTitles];
  }

  const term = search.trim().toLocaleLowerCase();
  const visible = options.filter(opt => {
    if (enabledOnly && !isSelected(opt)) return false;
    if (!term) return true;
    const { lockedTag } = lockMeta(opt);
    return searchableValues(opt, lockedTag).some(value => value?.toLocaleLowerCase().includes(term));
  });

  return (
    <div className="im-agent-field skill-selector">
      <AccessHeader kind="tools" label={label} testId={testId} panelId={panelId} readOnly={readOnly}
        count={!discoveryConfirmed || isLoading || errorMessage ? t("agents.settings.featureUnknown")
          : t("agents.form.access.toolsCount", {enabled: enabledCount, total: options.length})}
        expanded={expanded} onToggle={() => setExpanded(!expanded)} />
      <div id={panelId} hidden={!expanded}>
        {expanded && labelAction}
        {isLoading && options.length === 0 ? (
          <p role="status">…</p>
        ) : errorMessage ? (
          <div className="grid gap-2">
            <p className="text-sm text-rose-600">{errorMessage}</p>
            {onRetry && <button type="button" className="im-btn im-btn-muted w-fit" onClick={onRetry}>{t("agents.retry")}</button>}
          </div>
        ) : expanded && (
          <>
            <AccessFilters kind="tools" search={search} onSearch={setSearch} enabledOnly={enabledOnly} onFilter={setEnabledOnly} />
            <div data-testid={testId} className="skill-results" role="group" tabIndex={0} aria-label={label}>
              {visible.length === 0 && <p role="status">{zh ? "没有匹配的工具" : "No matching tools"}</p>}
              {visible.map(opt => {
                const { locked, lockedTag } = lockMeta(opt);
                return (
                  <AccessRow key={opt.name} name={opt.name} description={opt.description}
                    enabled={isSelected(opt)} readOnly={readOnly} locked={locked} lockedTag={lockedTag}
                    onToggle={() => toggle(opt)} />
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
