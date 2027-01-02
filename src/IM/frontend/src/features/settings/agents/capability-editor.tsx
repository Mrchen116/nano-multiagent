import "./capability-editor.css";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  changeCapability,
  definitionsForRole,
  effectiveCapabilityFeatures,
  effectiveSelectedTools,
  fixedTools,
  isComputerUseSkillActive,
  sanitizeStaticToolAllowlist,
  skillSelected,
  type CapabilityAction,
  type CapabilityBlock,
  type CapabilityCatalog,
  type CapabilityDraft,
  type PluginToolCatalogEntry,
} from "@nano/product-contracts/capabilities";
import { useTranslation } from "../../../i18n";
import { getAgentCapabilityUsage, type AgentAllowlistOption, type CapabilitySnapshot, type PluginText } from "./im-agent-config-api";

export function localizePluginText(text: PluginText | null | undefined, language: string): string | undefined {
  if (!text) return undefined;
  if (typeof text === "string") return text.trim() || undefined;
  const candidate = text[language] ?? text[language.split("-")[0]!] ?? text.en ?? Object.values(text)[0];
  return candidate?.trim() || undefined;
}

export function capabilityCatalog(
  caps: CapabilitySnapshot | undefined,
  mode?: string,
  personal = false,
  draft?: (CapabilityDraft & {execution_mode?: "native" | "super"}) | null,
  language = "zh",
): CapabilityCatalog & { fixed_tools: string[] } {
  const role = personal ? "personal" : "root";
  const effectiveMode = personal ? "global" : (mode === "single_thread" ? "single_thread" : "global");
  const mainRuntime = (draft as { main_runtime?: import("@nano/product-contracts/worker-runtimes").MainAgentRuntime } | null | undefined)?.main_runtime ?? "dsh";
  const features = definitionsForRole(personal, caps?.features ?? [], effectiveMode, mainRuntime);
  const visible = (name: string) => draft?.execution_mode !== "native" || !["delegate_worker", "read_worker"].includes(name);
  const fixed = [...new Set([...(caps?.fixed_tools ?? []).filter(visible), ...fixedTools(mode, role, false, mainRuntime, draft?.execution_mode)])];
  const baseCatalog: CapabilityCatalog = {
    features,
    tools: caps?.tools.map(x => x.name).filter(visible) ?? [],
    skills: caps?.skills.map(x => x.name) ?? [],
    fixed_tools: fixed,
  };
  const draftAllowsManager = draft ? effectiveSelectedTools(draft, baseCatalog).includes("plugin_manager") : true;
  const pluginTools: Record<string, PluginToolCatalogEntry> = {};
  for (const tool of caps?.tools ?? []) {
    if (tool.source_group !== "workspace") continue;
    pluginTools[tool.name] = {
      bundle: tool.plugin_bundle ?? null,
      title: localizePluginText(tool.plugin_title, language) ?? null,
      enabled: fixed.includes(tool.name) || (draftAllowsManager && tool.enabled !== false),
    };
  }
  return { ...baseCatalog, fixed_tools: fixed, plugin_tools: pluginTools };
}

type FeatureRequirementEntry = NonNullable<CapabilityCatalog["features"]>[number];

/** Collect every tool required by currently enabled feature definitions. */
export function featureRequiredToolSet(
  features: readonly FeatureRequirementEntry[] | undefined,
  effectiveFeatures: Record<string, boolean> | undefined,
): Set<string> {
  const required = new Set<string>();
  if (!features || !effectiveFeatures) return required;
  for (const feature of features) {
    if (!effectiveFeatures[feature.key]) continue;
    for (const toolName of feature.requires.tools) required.add(toolName);
  }
  return required;
}

/** Project the selected, fixed, and locked tools into the editor, including names missing from the live catalog. */
export function agentToolChoices(
  tools: AgentAllowlistOption[],
  effective: string[],
  fixed: string[],
  missing: string[] = [],
  features?: readonly FeatureRequirementEntry[],
  effectiveFeatures?: Record<string, boolean>,
) {
  const allowsPlugins = effective.includes("plugin_manager");
  const requiredByFeature = featureRequiredToolSet(features, effectiveFeatures);
  const unlisted = [...missing, ...fixed.filter(name => !tools.some(tool => tool.name === name))];
  const lockFor = (name: string, isWorkspace: boolean): { locked?: boolean; lockCategory?: "fixed" | "feature" | "plugin" } => {
    if (isWorkspace) return { locked: true, lockCategory: "plugin" };
    if (requiredByFeature.has(name)) return { locked: true, lockCategory: "feature" };
    if (fixed.includes(name)) return { locked: true, lockCategory: "fixed" };
    return {};
  };
  return {
    selected: [...new Set([...effective, ...fixed])].filter(name => name !== "memory"),
    fixed,
    options: [
      ...tools
        .filter(tool => !["delegate_worker", "read_worker"].includes(tool.name) || fixed.includes(tool.name))
        .map(tool => {
          const isWorkspace = tool.source_group === "workspace";
          return {
            ...tool,
            ...(isWorkspace ? { enabled: fixed.includes(tool.name) || (allowsPlugins && tool.enabled !== false) } : {}),
            ...lockFor(tool.name, isWorkspace),
          };
        }),
      ...unlisted.map(name => ({ name, ...lockFor(name, false) })),
    ],
  };
}

export function restoreBlockedCapabilities<T extends CapabilityDraft>(
  draft: T,
  blocks: CapabilityBlock[],
  caps: CapabilitySnapshot | undefined,
  personal = false,
): T {
  const hadPersonalFlag = Object.prototype.hasOwnProperty.call(draft, "personal_agent");
  const effectivePersonal = personal || Boolean(draft.personal_agent);
  let next = {
    ...draft,
    ...(effectivePersonal ? { personal_agent: draft.personal_agent ?? true } : {}),
    features: { ...draft.features },
    tool_allowlist: [...(draft.tool_allowlist ?? [])],
    skills: draft.skills ? [...draft.skills] : draft.skills,
  } as T;
  for (const block of blocks) {
    if (block.code === "capability_unavailable") continue;
    const { kind, name } = block.target;
    if (kind === "feature") next.features = { ...next.features, [name]: true };
    if (kind === "tool") next.tool_allowlist = [...new Set([...(next.tool_allowlist ?? []), name])];
    if (kind === "skill") {
      next.skills_selection_mode = "explicit_denylist";
      next.skills = (next.skills ?? []).filter(item => item !== name);
    }
  }
  const catalog = capabilityCatalog(caps, next.work_mode, effectivePersonal, next);
  const resolved = effectiveCapabilityFeatures(next, catalog.features ?? [], catalog);
  const enabled = catalog.features?.find(feature => resolved[feature.key] ?? feature.default_on);
  if (enabled) next = changeCapability(next, { kind: "feature", name: enabled.key, enabled: true }, catalog).draft;
  if (!hadPersonalFlag && "personal_agent" in next) {
    const { personal_agent: _personalAgent, ...clean } = next as T & { personal_agent?: boolean };
    return clean as T;
  }
  return next;
}

interface Feedback {
  message: string;
  anchor: HTMLElement | null;
  stamp: number;
  actions: { label: string; run(): void }[];
}

function CapabilityToast({ message, anchor, stamp, actions }: Feedback) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: 16, top: 16 });
  const [visible, setVisible] = useState(true);
  useLayoutEffect(() => {
    setVisible(true);
    const place = () => {
      if (!anchor?.isConnected) { setVisible(false); return; }
      const r = anchor.getBoundingClientRect();
      const h = ref.current?.getBoundingClientRect().height ?? 40;
      const w = ref.current?.getBoundingClientRect().width ?? 280;
      if (r.bottom < 0 || r.top > window.innerHeight) { setVisible(false); return; }
      const top = r.top - h - 8 >= 16 ? r.top - h - 8 : r.bottom + 8;
      if (top + h > window.innerHeight - 16) { setVisible(false); return; }
      setPosition({ top, left: Math.max(16, Math.min(r.left, window.innerWidth - w - 16)) });
    };
    place();
    const hide = () => setVisible(false);
    window.addEventListener("resize", hide);
    window.addEventListener("scroll", hide, true);
    // Keep the action available while the user is pointing at it or navigating by keyboard.
    const overlay = ref.current;
    let timer: number;
    const scheduleDismissal = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!overlay?.matches(":hover") && !overlay?.contains(document.activeElement)) hide();
      }, 2000);
    };
    scheduleDismissal();
    overlay?.addEventListener("pointerleave", scheduleDismissal);
    overlay?.addEventListener("focusout", scheduleDismissal);
    return () => {
      window.clearTimeout(timer);
      overlay?.removeEventListener("pointerleave", scheduleDismissal);
      overlay?.removeEventListener("focusout", scheduleDismissal);
      window.removeEventListener("resize", hide);
      window.removeEventListener("scroll", hide, true);
    };
  }, [anchor, stamp, actions]);
  return createPortal(<div ref={ref} className="im-capability-toast" role="status" aria-live="polite" aria-atomic="true" aria-hidden={!visible} style={{ position: "fixed", zIndex: 100000, ...position, width: "max-content", maxWidth: "min(320px, calc(100vw - 32px))", padding: "8px 12px", borderRadius: 7, fontSize: 13, lineHeight: 1.5, color: "white", background: "#303638", boxShadow: "0 4px 16px #0002", pointerEvents: visible && actions.length ? "auto" : "none", opacity: visible ? 1 : 0, transition: "opacity 150ms ease" }}>
    <span>{message}</span>
    {visible && actions.map(action => <button key={action.label} type="button" className="ml-2 underline" onClick={() => { setVisible(false); action.run(); }}>
      {action.label}
    </button>)}
  </div>, document.body);
}

export function useCapabilityEditor<T extends CapabilityDraft | null>(
  draft: T,
  setDraft: (value: T | ((current: T) => T)) => void,
  caps: CapabilitySnapshot | undefined,
  agentId?: string,
  personal = false,
  page?: string,
  onCommit?: (next: CapabilityDraft, actions: CapabilityAction[]) => void,
  openSection?: (section: "abilities" | "automation" | "plugins" | "work") => void,
) {
  const { t, i18n } = useTranslation();
  const latest = useRef(draft); latest.current = draft;
  const [toast, setToast] = useState<Feedback | null>(null);
  useEffect(() => {
    if (!agentId || !caps) return;
    // Prime the read when the capability editor becomes available; closing still refreshes it.
    void (async () => { try { await getAgentCapabilityUsage(agentId); } catch { /* The close action reports unavailable usage. */ } })();
  }, [agentId, caps?.node_id]);
  const applyChain = useRef<Promise<void>>(Promise.resolve());
  const activeAsync = useRef(0);
  const interactionAnchor = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const remember = (event: Event) => {
      if (event.target instanceof Element) interactionAnchor.current = event.target.closest<HTMLElement>("button, input, label");
    };
    document.addEventListener("pointerdown", remember, true);
    document.addEventListener("keydown", remember, true);
    return () => { document.removeEventListener("pointerdown", remember, true); document.removeEventListener("keydown", remember, true); };
  }, []);
  // A usage check belongs to the editor that initiated it, even on a round trip.
  const generation = useRef(0);
  function cancelChecks() {
    generation.current++;
    setToast(null);
  }
  useLayoutEffect(() => {
    cancelChecks();
    return () => { generation.current++; };
  }, [page]);
  function show(blocks: CapabilityBlock[], anchor = interactionAnchor.current ?? document.activeElement as HTMLElement | null) {
    const block = blocks.find(item => !["required_by_feature", "fixed_capability"].includes(item.code)) ?? blocks[0]; if (!block) return;
    const featureName = (id: string) => t(caps?.features?.find(f => f.key === id)?.label_i18n ?? id);
    const key = blocks.length > 1 && blocks.every(item => ["required_by_feature", "fixed_capability"].includes(item.code)) ? "retained"
      : block.code === "provided_by_plugin" ? (block.plugin ? "providedByPlugin" : "providedByPluginGeneric")
      : block.code === "plugin_requires_manager" ? (block.plugin ? "pluginRequiresManager" : "pluginRequiresManagerGeneric")
      : block.code === "required_by_feature" ? ((block.required_by?.length ?? 0) === 1 ? "requiredByOne" : "requiredByMany")
      : block.code === "active_tasks" ? "activeTasks" : block.code === "active_schedules" ? "activeSchedules"
      : block.code === "fixed_capability" ? "fixed" : block.code === "capability_busy" ? "busy" : "unavailable";
    const message = t(`agents.capabilityFeedback.${key}`, { feature: block.required_by?.map(featureName).join("、"), plugin: block.plugin ?? "" });
    const zh = i18n.language.startsWith("zh");
    const actions: Feedback["actions"] = [];
    const features = block.code === "plugin_requires_manager" ? ["plugin_management"] : block.required_by ?? [];
    if (features.length && key !== "retained") {
      for (const feature of features) {
        const section = feature === "heartbeat" || feature === "cron_scheduling" ? "automation" : "abilities";
        actions.push({
          label: features.length > 1 ? featureName(feature) : zh ? "查看功能" : "View feature",
          run() {
            if (page !== section) openSection?.(section);
            requestAnimationFrame(() => {
              const target = document.getElementById(`feature-${feature}`);
              target?.focus({ preventScroll: true });
              target?.scrollIntoView?.({ block: "center" });
            });
          },
        });
      }
    } else if (openSection && block.code === "provided_by_plugin") {
      actions.push({ label: zh ? "查看插件" : "View plugins", run: () => openSection("plugins") });
    } else if (openSection && block.code === "active_schedules") {
      actions.push({ label: zh ? "查看定时任务" : "View schedules", run: () => openSection("automation") });
    } else if (openSection && latest.current?.work_mode === "global" &&
      (block.code === "active_tasks" || block.code === "capability_busy")) {
      actions.push({ label: zh ? "查看工作" : "View work", run: () => openSection("work") });
    }
    setToast({ message, anchor, stamp: Date.now(), actions });
  }
  function apply(actions: CapabilityAction[]) {
    const anchor = interactionAnchor.current ?? document.activeElement as HTMLElement | null;
    const started = generation.current;
    const runStep = (): Promise<void> | void => {
      if (generation.current !== started || !latest.current) return;
      setToast(null);
      const effectivePersonal = personal || Boolean(latest.current.personal_agent);
      let next: CapabilityDraft = effectivePersonal
        ? { ...latest.current, personal_agent: latest.current.personal_agent ?? true }
        : latest.current;
      const blocks: CapabilityBlock[] = [];
      const role = effectivePersonal ? "personal" : "root";
      const workspaceNames = (caps?.tools ?? []).filter(x => x.source_group === "workspace").map(x => x.name);
      for (const action of actions) {
        const catalog = capabilityCatalog(caps, next.work_mode, effectivePersonal, next, i18n.language);
        const result = changeCapability(next, action, catalog);
        blocks.push(...result.blocks); next = result.draft;
      }
      const previous = effectivePersonal
        ? { ...latest.current, personal_agent: latest.current.personal_agent ?? true }
        : latest.current;
      const prevCatalog = capabilityCatalog(caps, previous.work_mode, effectivePersonal, previous, i18n.language);
      const previousFeatures = effectiveCapabilityFeatures(previous, prevCatalog.features ?? [], prevCatalog);
      const previousTools = effectiveSelectedTools(previous, prevCatalog);
      const sanitizedNextTools = sanitizeStaticToolAllowlist(next.tool_allowlist ?? [], next.work_mode, role, workspaceNames);
      next = { ...next, tool_allowlist: sanitizedNextTools };
      const nextEffectiveTools = effectiveSelectedTools(next, prevCatalog);
      const removed = [
        ...Object.keys(previousFeatures).filter(k => previousFeatures[k] && !next.features?.[k]).map(name => ({ kind: "feature" as const, name })),
        ...previousTools.filter(k => !nextEffectiveTools.includes(k) && !prevCatalog.fixed_tools.includes(k)).map(name => ({ kind: "tool" as const, name })),
        ...(caps?.skills ?? []).filter(({name}) => {
          const wasActive = name === "nano-computer-use"
            ? isComputerUseSkillActive(previous, prevCatalog.features ?? [], prevCatalog)
            : skillSelected(previous, name);
          const nowActive = name === "nano-computer-use"
            ? isComputerUseSkillActive(next, prevCatalog.features ?? [], prevCatalog)
            : skillSelected(next, name);
          return wasActive && !nowActive;
        }).map(({name}) => ({ kind: "skill" as const, name })),
      ];
      const finalize = () => {
        // Preserve text/model edits made while any usage request was in flight, and immediately update
        // latest.current so subsequent rapid clicks observe this optimistic toggle.
        const mergedDraft = latest.current
          ? { ...latest.current, features: next.features, tool_allowlist: next.tool_allowlist, skills: next.skills, skills_selection_mode: next.skills_selection_mode } as T
          : latest.current;
        latest.current = mergedDraft;
        setDraft(current => current ? { ...current, features: next.features, tool_allowlist: next.tool_allowlist, skills: next.skills, skills_selection_mode: next.skills_selection_mode } as T : current);
        if (blocks.length) show(blocks, anchor);
        const sanitizedPrevTools = sanitizeStaticToolAllowlist(previous.tool_allowlist ?? [], previous.work_mode, role, workspaceNames);
        const capabilityChanged =
          JSON.stringify(previous.features ?? {}) !== JSON.stringify(next.features ?? {}) ||
          JSON.stringify(sanitizedPrevTools) !== JSON.stringify(next.tool_allowlist ?? []) ||
          JSON.stringify(previous.skills ?? []) !== JSON.stringify(next.skills ?? []);
        if (onCommit && actions.length > 0 && capabilityChanged) {
          onCommit(next, actions);
        }
      };
      if (!agentId || !removed.length) {
        finalize();
        return;
      }
      return (async () => {
        try {
          const usage = await getAgentCapabilityUsage(agentId);
          for (const target of removed) {
            if (target.name === "task_graph" && usage.active_tasks > 0) blocks.push({ code: "active_tasks", target });
            if (target.kind === "feature" && target.name === "cron_scheduling" && usage.active_schedules > 0) blocks.push({ code: "active_schedules", target });
            if (usage.busy.some(x => x.kind === target.kind && x.name === target.name)) blocks.push({ code: "capability_busy", target });
          }
        } catch { blocks.push({ code: "capability_unavailable", target: removed[0] }); }
        if (generation.current !== started) return;
        if (blocks.some(b => ["active_tasks", "active_schedules", "capability_busy", "capability_unavailable"].includes(b.code))) { show(blocks, anchor); return; }
        finalize();
      })();
    };
    if (activeAsync.current === 0) {
      const pending = runStep();
      if (!pending) return Promise.resolve();
      activeAsync.current += 1;
      applyChain.current = pending.finally(() => { activeAsync.current = Math.max(0, activeAsync.current - 1); });
      return applyChain.current;
    }
    activeAsync.current += 1;
    applyChain.current = applyChain.current
      .then(() => runStep(), () => runStep())
      .finally(() => { activeAsync.current = Math.max(0, activeAsync.current - 1); });
    return applyChain.current;
  }
  function toggleTool(name: string, enabled: boolean) {
    if (!latest.current) return;
    void apply([{ kind: "tool", name, enabled }]);
  }
  function skills(disabled: string[]) {
    if (!latest.current) return;
    const current = latest.current;
    const catalog = capabilityCatalog(caps, current.work_mode, personal, current);
    const computerSkillActive = isComputerUseSkillActive(current, catalog.features, catalog);
    const enabled = (name: string) => (name === "nano-computer-use" ? computerSkillActive : skillSelected(current, name));
    const names = [...new Set([...(caps?.skills ?? []).map(x => x.name), ...(current.skills ?? []), ...disabled])]
      .filter(name => name !== "nano-computer-use" || computerSkillActive);
    void apply(names.filter(n => enabled(n) === disabled.includes(n)).map(name => ({ kind: "skill", name, enabled: !disabled.includes(name) })));
  }
  function reject(error: unknown) {
    const blocks = (error as { blocks?: CapabilityBlock[] })?.blocks;
    if (!blocks?.length) return false;
    setDraft(current => current ? restoreBlockedCapabilities(current, blocks, caps, personal) : current);
    show(blocks); return true;
  }
  return { apply, toggleTool, skills, reject, cancelChecks, toast: toast ? <CapabilityToast key={toast.stamp} {...toast} /> : null };
}
