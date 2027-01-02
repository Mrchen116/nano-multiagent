import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  Clock3,
  Settings,
  ChevronLeft,
  LayoutGrid,
  MessagesSquare,
  Blocks,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { useTranslation } from "../../../i18n";
import { useIsMobile } from "../../../hooks/use-is-mobile";
import { deviceStatusLabel, resolveDeviceStatus, type AgentDisplayStatus } from "../../chat/agent-presence";
import "./agent-details.css";

export type AgentDetailSection =
  | "abilities"
  | "automation"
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
  abilities: Blocks,
  automation: Clock3,
};

/** Shared identity strip. Management actions stay with their existing permission checks. */
export function AgentIdentity({
  avatar,
  name,
  badge,
  device,
  status,
  agentStatus,
  showStatus = true,
  children,
  onBack,
}: {
  avatar: ReactNode;
  name: string;
  badge?: ReactNode;
  device?: string | null;
  status?: string | null;
  agentStatus?: AgentDisplayStatus | null;
  showStatus?: boolean;
  children: ReactNode;
  onBack: () => void;
}) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const mobile = useIsMobile();
  const deviceState = resolveDeviceStatus(status);
  const degradedBadge = agentStatus === "degraded" ? (
    <span className="im-agent-lifecycle-badge" style={{ background: "#fef3c7", color: "#92400e" }}>
      {zh ? "运行异常" : "Degraded"}
    </span>
  ) : null;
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
          {degradedBadge}
        </div>
        <div className="agent-device" title={device ?? undefined}>
          {device && <span>{device}</span>}
          {showStatus && <span className={`im-agent-panel-node ${deviceState}`}>{deviceStatusLabel(deviceState, zh)}</span>}
        </div>
      </div>
      <div className="agent-actions">{children}</div>
    </div>
  );
}

/** Only offer expansion when the saved signature actually needs more than two lines. */
export function OverviewSignature({ text }: { text: string }) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const id = useId();
  const label = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);

  useLayoutEffect(() => {
    const element = label.current!;
    const measure = () => {
      const twoLines = 2 * parseFloat(getComputedStyle(element).lineHeight);
      setOverflow(element.scrollHeight > twoLines + 1);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text]);

  return (
    <div className="agent-overview-signature">
      <p ref={label} id={id} className={expanded ? undefined : "clamped"}>{text}</p>
      {overflow && (
        <button type="button" aria-controls={id} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? (zh ? "收起" : "Show less") : (zh ? "展开" : "Show more")}
        </button>
      )}
    </div>
  );
}

type View = AgentDetailSection | "profile";

export function AgentSettingsButton({ active, onClick }: {active: boolean; onClick: () => void}) {
  const { t, i18n } = useTranslation();
  const title = i18n.language.startsWith("zh") ? "设置" : t("agents.detail.sections.config");
  return <button type="button" aria-label={title} title={title} className="agent-settings-button"
    aria-pressed={active} onClick={onClick}><Settings size={19} /></button>;
}

/** Keep the original deep links. Only show the tools relevant to the selected area. */
export function AgentNavigation({ owner, work, plugins, active, select, trailing }: {
  owner: boolean;
  work: boolean;
  plugins: boolean;
  active: View;
  select: (view: View) => void;
  trailing?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const mobile = useIsMobile();
  const primary: View[] = [owner ? "overview" : "profile"];
  if (work) primary.push("work");
  else if (owner) primary.push("sessions");
  if (owner) primary.push("abilities", "automation");
  const sections: Partial<Record<View, View[]>> = owner ? {
    work: work ? ["work","sessions"] : [],
    abilities: plugins ? ["abilities","skills","plugins"] : ["abilities","skills"],
    automation: work ? ["automation","events"] : [],
    config: ["config","channels"],
  } : {};
  const parent = (Object.keys(sections) as View[]).find(id => sections[id]?.includes(active)) ?? active;
  const secondary = sections[parent] ?? [];
  const compactMobileSettings = mobile && parent === "config";
  const labels: Partial<Record<View,string>> = {
    profile:t("agents.publicProfile"), abilities:zh?"能力":"Capabilities", automation:zh?"自动化":"Automation",
    sessions:zh?"对话":t("agents.detail.sections.sessions"),
  };
  const sublabels: Partial<Record<View,string>> = {
    work:zh?"工作动态":"Activity", sessions:zh?"关联对话":"Related chats",
    abilities:zh?"能力管理":"Manage", skills:zh?"使用统计":"Skill activity",
    automation:zh?"定时与检查":"Schedules & check-ins", events:zh?"事件触发":"Event sources",
    config:zh?"助手设置":"Assistant settings", channels:zh?"外部连接":"Channels",
  };
  return <>
    {!compactMobileSettings && (
      <div className="agent-tabs-row">
        <nav className="agent-tabs" aria-label={t("agents.detail.sections.navLabel")}>
          {primary.map(id => {
            const Icon = icons[id];
            return <button key={id} type="button" aria-pressed={parent===id} onClick={() => select(id)}>
              {Icon && <Icon size={16} aria-hidden="true" />}{labels[id] ?? t(`agents.detail.sections.${id}`)}
            </button>;
          })}
        </nav>
        {trailing}
      </div>
    )}
    {secondary.length > 0 && (
      <div className={`agent-subnav-wrap${compactMobileSettings ? " is-compact" : ""}`}>
        {compactMobileSettings && (
          <button
            type="button"
            className="agent-subnav-exit"
            onClick={() => select("overview")}
          >
            <ChevronLeft size={15} aria-hidden="true" />
            <span>{zh ? "概览" : "Overview"}</span>
          </button>
        )}
        <nav className="agent-subnav" aria-label={zh?"本页选项":"Section options"}>
          {secondary.map(id => <button key={id} type="button" aria-pressed={active===id}
            onClick={() => { if (active!==id) select(id); }}>{sublabels[id] ?? t(`agents.detail.sections.${id}`)}</button>)}
        </nav>
      </div>
    )}
  </>;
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

    ["workspace", zh ? "设备与路径" : "Workspace"],
    ["delete", zh ? "删除助手" : "Delete assistant"],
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
