import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, ChevronDown, LoaderCircle, Settings, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";

import { bindAnchoredPopover } from "./bind-anchored-popover";
import { useTranslation } from "../../../i18n";
import { subscribeUserStream } from "../../../realtime/user-stream";
import { formatWorkerRuntimeName, hasSessionRecords, refreshReadyWork, workReads, workRequest, type WorkActivity } from "../../settings/agents/agent-work-api";
import "./agent-activity-popover.css";

export interface AgentActivityAnchor {
  agentId: string;
  name: string;
  element: HTMLElement;
}

export function AgentActivityPopover({anchor, signature, nodeName, canConfigure, fallbackRuntimeState, onClose}: {
  signature?: string;
  anchor: AgentActivityAnchor;
  nodeName?: string | null;
  canConfigure: boolean;
  fallbackRuntimeState?: "running" | "idle" | "offline" | "unknown";
  onClose(): void;
}) {
  const {t} = useTranslation();
  const card = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(true);
  const activity = useQuery({
    queryKey: ["chat-work-activity", anchor.agentId],
    queryFn: ({signal}) => workRequest(workReads.activity(anchor.agentId),signal),
    refetchInterval: 15_000,
    retry: false,
  });
  const extra = useInfiniteQuery({
    queryKey: ["chat-work-activity-list", anchor.agentId, activity.data?.revision],
    enabled: false,
    initialPageParam: activity.data?.next_cursor ?? "",
    queryFn: ({signal, pageParam}) => workRequest(workReads.activity(anchor.agentId,{after_session:pageParam}),signal),
    getNextPageParam: page => page.next_cursor ?? undefined,
    retry: false,
  });
  const client = useQueryClient();
  const refresh = activity.refetch;
  useEffect(() => {
    let timer: number | undefined;
    const schedule = () => {
      if (document.hidden || timer !== undefined) return;
      timer = window.setTimeout(() => { timer = undefined; void refresh({cancelRefetch: false}); }, 300);
    };
    const unsubscribe = subscribeUserStream({
      onEvent: event => {
        if (event.eventType === "agent.work.updated" && event.payload.agent_id === anchor.agentId && event.payload.readiness_changed === true) {
          if (!document.hidden) {
            window.clearTimeout(timer);
            timer = undefined;
            void refreshReadyWork(client, ["chat-work-activity", anchor.agentId]);
          }
          return;
        }
        if ((event.eventType === "agent.work.updated" || event.eventType === "agent.status_changed") &&
          event.payload.agent_id === anchor.agentId) schedule();
      },
      onRecovery: schedule,
    });
    document.addEventListener("visibilitychange", schedule);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
      unsubscribe();
    };
  }, [anchor.agentId, client, refresh]);
  useLayoutEffect(() => bindAnchoredPopover(
    card, anchor.element, () => onClose(), undefined, reposition => new ResizeObserver(reposition),
  ), [anchor, onClose]);

  const data = activity.data;
  const online = data?.node_connection_state === "online";
  const syncing = activity.isPending || (online && data?.record_sync_state === "catching_up");
  const confirmed = online && data?.record_sync_state === "current";
  const countsKnown = confirmed && data.running_count !== null;
  const mainStatus = !online ? "offline" : data.main_execution;
  const mainSyncing = syncing && (!online || mainStatus === "unknown");
  const active = countsKnown && data.running_count! > 0;
  const rows = expanded ? [...new Map([...(data?.sessions ?? []), ...(extra.data?.pages.flatMap(page => page.sessions) ?? [])]
    .map(session => [session.session_id, session])).values()] : [];
  const profile = `/settings/agents/${encodeURIComponent(anchor.agentId)}`;
  const label = (key: string) => t(`chat.agentActivity.${key}`);
  const spinner = <LoaderCircle className="chat-agent-activity-spinner" size={16} role="status" aria-label={label("loading")} />;

  return createPortal(
    <div ref={card} className="chat-agent-activity" role="dialog" aria-labelledby="chat-agent-activity-title" tabIndex={-1}>
      <header className="chat-agent-activity-header">
        <div>
          <h3 id="chat-agent-activity-title">{anchor.name}</h3>
          <div className="chat-agent-activity-sub">
            <span>{label("title")}</span>
            <code className="chat-agent-activity-id">{anchor.agentId}</code>
          </div>
        </div>
        {canConfigure && data && <Link to={`${profile}?view=config`} className="chat-agent-activity-icon"
          aria-label={label("config")} title={label("config")}><Settings size={17} /></Link>}
        <button className="chat-agent-activity-icon" type="button" onClick={onClose}
          aria-label={label("close")}><X size={17} /></button>
      </header>
      {signature && <p className="chat-agent-signature">{signature}</p>}
      {nodeName && <dl className="chat-agent-activity-computer"><dt>{label("computer")}</dt><dd>{nodeName}</dd></dl>}
      {activity.isError && !data ? (
        fallbackRuntimeState ? (
          <div className="chat-agent-activity-state">
            <div>
              <span>{label("main")}</span>
              <strong>{t(`tasks.runtime.${fallbackRuntimeState}`)}</strong>
            </div>
          </div>
        ) : (
          <div className="chat-agent-activity-error" role="alert">
            {label("unavailable")} <button type="button" onClick={() => void refresh()}>{label("retry")}</button>
          </div>
        )
      ) : <>
        {activity.isError && (
          <div className="chat-agent-activity-error" role="status">
            {label("unavailable")} <button type="button" onClick={() => void refresh()}>{label("retry")}</button>
          </div>
        )}
        <div className="chat-agent-activity-state">
          <div><span>{label("main")}</span>{mainSyncing ? spinner : <strong>{label(mainStatus)}</strong>}</div>
          {online && ["running", "waiting_permission"].includes(mainStatus) && data.latest_tool && <p className="chat-agent-activity-tool">
            <span>{label("latestTool")}</span> <code>{data.latest_tool.name}</code> {data.latest_tool.label}
            <small>{label(data.latest_tool.status || "unknown")}</small>
          </p>}
        </div>
        {data && data.execution_mode !== "native" && <div className="chat-agent-activity-children">
          {active ? <button type="button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
            <span>{label("children")}</span>
            <strong>{t("chat.agentActivity.runningCount", {count: data.running_count!})}</strong>
            <ChevronDown size={15} aria-hidden="true" />
          </button> : <div><span>{label("children")}</span>
            {syncing ? spinner : countsKnown ? <strong>{t("chat.agentActivity.runningCount", {count: 0})}</strong> : <span>{label("unknown")}</span>}
          </div>}
          {expanded && active && <ul>{rows.map(session => <li key={session.session_id}>
            <div>
              <Link to={hasSessionRecords(session) ? `${profile}?view=work&work_session=${encodeURIComponent(session.session_id)}` : `${profile}?view=work&work_view=delegation`}>
                {session.title || session.session_id}
              </Link>
              {session.latest_tool && <small className="chat-agent-activity-last-tool">{label("latestTool")} · {session.latest_tool.name} {session.latest_tool.label}
                {session.latest_tool.status && ` · ${label(session.latest_tool.status)}`}</small>}
            </div>
            <small>{session.runtime && `${formatWorkerRuntimeName(session.runtime, session.runtime_display_name)} · `}{label(session.status)}</small>
          </li>)}</ul>}
          {expanded && active && (extra.data ? extra.hasNextPage : data.next_cursor) && <button type="button" className="chat-agent-activity-more"
            disabled={extra.isFetching} onClick={() => extra.data ? void extra.fetchNextPage() : void extra.refetch()}>{label("more")}</button>}
        </div>}
      </>}
      {data && <footer><Link to={`${profile}?view=work`}>{label("open")}<ArrowUpRight size={16} aria-hidden="true" /></Link></footer>}
    </div>,
    document.body,
  );
}
