import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronLeft,
  LayoutGrid,
  MessagesSquare,
  SlidersHorizontal,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { useTranslation } from "../../../i18n";
import { useIsMobile } from "../../../hooks/use-is-mobile";
import "./agent-details.css";

export type AgentDetailSection =
  | "work"
  | "overview"
  | "config"
  | "channels"
  | "events"
  | "skills"
  | "plugins"
  | "sessions";
const icons: Partial<Record<AgentDetailSection | "profile", LucideIcon>> = {
  overview: LayoutGrid,
  profile: LayoutGrid,
  work: Workflow,
  sessions: MessagesSquare,
  config: SlidersHorizontal,
};

/** Shared identity strip. Management actions stay with their existing permission checks. */
export function AgentIdentity({
  avatar,
  name,
  badge,
  device,
  status,
  children,
  onBack,
}: {
  avatar: ReactNode;
  name: string;
  badge?: ReactNode;
  device?: string | null;
  status?: string | null;
  children: ReactNode;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const mobile = useIsMobile();
  const state = status === "online" || status === "offline" ? status : "unknown";
  return (
    <div className="agent-identity">
      {mobile && (
        <button className="agent-back" type="button" aria-label={t("agents.title")} onClick={onBack}>
          <ChevronLeft size={20} />
        </button>
      )}
      {avatar}
      <div className="agent-heading">
        <div className="im-agent-panel-title-line">
          <h2 className="im-agent-panel-title" title={name}>
            {name}
          </h2>
          {badge}
        </div>
        <div className="agent-device" title={device ?? undefined}>
          {device && <span>{device}</span>}
          <span className={`im-agent-panel-node ${state}`}>{t(`agents.redesign.${state}`)}</span>
        </div>
      </div>
      <div className="agent-actions">{children}</div>
    </div>
  );
}

/** Work and profile routes have different access to the owner's private tabs. */
export function AgentNavigation({
  owner,
  work,
  plugins,
  active,
  select,
  management,
}: {
  management?: ReactNode;
  owner: boolean;
  work: boolean;
  plugins: boolean;
  active: AgentDetailSection | "profile";
  select: (view: AgentDetailSection | "profile") => void;
}) {
  const { t, i18n } = useTranslation();
  const mobile = useIsMobile();
  const primary: (AgentDetailSection | "profile")[] = owner ? ["overview"] : ["profile"];
  if (work) primary.push("work");
  if (owner) primary.push("sessions", "config");
  const extra: AgentDetailSection[] = ["skills", "channels"];
  if (work) extra.push("events");
  if (plugins) extra.push("plugins");
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!mobile || !owner) return;
    const close = (event: Event) => {
      if (menu.current && !menu.current.contains(event.target as Node)) menu.current.open = false;
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [mobile, owner]);
  const label = (id: typeof active) => t(id === "profile" ? "agents.publicProfile" : `agents.detail.sections.${id}`);
  function tab(id: typeof active) {
    const Icon = icons[id];
    return (
      <button
        key={id}
        type="button"
        aria-pressed={active === id}
        onClick={() => {
          if (menu.current?.open) {
            menu.current.open = false;
            menu.current.querySelector("summary")?.focus();
          }
          select(id);
        }}
      >
        {Icon && <Icon size={16} aria-hidden="true" />}
        {label(id)}
      </button>
    );
  }
  const current = extra.find((id) => id === active);
  return (
    <nav className="agent-tabs" aria-label={t("agents.detail.sections.navLabel")}>
      {primary.map(tab)}
      {owner &&
        (mobile ? (
          <details
            ref={menu}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.currentTarget.open = false;
                event.currentTarget.querySelector("summary")?.focus();
              }
            }}
          >
            <summary className={current ? "is-current" : ""}>
              {current ? label(current) : i18n.language.startsWith("zh") ? "更多" : "More"}
              <ChevronDown size={14} />
            </summary>
            <div>
              {extra.map(tab)}
              {management}
            </div>
          </details>
        ) : (
          <div className="agent-extensions">{extra.map(tab)}</div>
        ))}
    </nav>
  );
}

export const overviewPath = (id: string) => `/settings/agents/${encodeURIComponent(id)}?view=overview`;

/** Keep every editor mounted so moving between groups cannot reset a draft. */
export function SettingsIndex({ personal }: { personal: boolean }) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const nav = useRef<HTMLElement>(null);
  const [active, setActive] = useState("identity");
  const groups = [
    ["identity", zh ? "基本资料" : "Profile"],
    ["model", zh ? "模型与推理" : "Models"],
    ...(personal ? [["personal", zh ? "聊天访问" : "Chat access"]] : []),
    ["behavior", zh ? "协作与权限" : "Collaboration"],
    ["features", zh ? "功能与计划" : "Features"],
    ["access", zh ? "技能与工具" : "Skills & tools"],
    ["workspace", zh ? "设备与路径" : "Workspace"],
  ];
  useEffect(() => {
    const scroller = nav.current!.closest(".im-agent-detail-body")!;
    const update = () => {
      const start = scroller.getBoundingClientRect().top + 70;
      const sections = Array.from(scroller.querySelectorAll<HTMLElement>("[data-group]"));
      const last = scroller.scrollTop > 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
      const current = sections.filter((section) => last || section.getBoundingClientRect().top <= start).pop();
      setActive(current?.dataset.group ?? "identity");
    };
    update();
    scroller.addEventListener("scroll", update);
    return () => scroller.removeEventListener("scroll", update);
  }, []);
  function jump(id: string) {
    const section = nav.current?.parentElement?.querySelector<HTMLElement>(`[data-group="${id}"]`);
    section?.scrollIntoView?.({ block: "start" });
    section?.focus({ preventScroll: true });
  }
  return (
    <nav ref={nav} className="agent-settings-index" aria-label={zh ? "快速定位设置" : "Jump to settings"}>
      <label>
        {zh ? "跳转到" : "Jump to"}
        <select value={active} onChange={(event) => jump(event.target.value)}>
          {groups.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      {groups.map(([id, name]) => (
        <button key={id} type="button" aria-current={active === id ? "location" : undefined} onClick={() => jump(id)}>
          {name}
        </button>
      ))}
    </nav>
  );
}
