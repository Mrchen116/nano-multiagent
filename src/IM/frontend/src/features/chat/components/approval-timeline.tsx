import { CheckCircle2, ChevronDown, ChevronRight, ChevronUp } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "../../../i18n";
import { formatWorkerRuntimeName } from "../../settings/agents/agent-work-api";
import type { Message } from "../chat-types";
import { formatHM } from "../message-time";
import { approvalRuns, type LocalApproval } from "./approval-runs";
import { notifyMessageScrollerNavigation } from "./message-navigation";
import { PermissionSource, type PermissionCardProps } from "./permission-card";
import type { MessagePaneProps } from "./message-pane-props";
import "./approval-timeline.css";

type Timeline = NonNullable<PermissionCardProps["timeline"]>;
type Expansion = Map<string, "list" | "detail">;

/** Keep the user's selection on the original member, even when adjacent requests settle or history prepends. */
export function useApprovalTimeline(enabled: boolean, rows: Parameters<typeof approvalRuns>[0],
  times: ReadonlyMap<string, string>, topics: ReadonlyMap<string, unknown>, unread: string | null,
  {focusMessageId: focusId, threadVisitKey, historyProcess, onApprovalConfirmed}: Pick<MessagePaneProps,
    "focusMessageId" | "threadVisitKey" | "historyProcess" | "onApprovalConfirmed">) {
  const [local, setLocal] = useState(new Map<string, LocalApproval>());
  const {runs, positions, deferred, waitingFor} = useMemo(() => approvalRuns(enabled ? rows : [], times, topics, unread, local),
    [enabled, rows, times, topics, unread, local]);
  useEffect(() => {
    if (!waitingFor) return;
    // An offline device must not block independent decisions indefinitely.
    // Once exposed, a successor stays visible even if the original reply arrives late.
    const timer = window.setTimeout(() => setLocal(prev => {
      const entry = prev.get(waitingFor);
      if (!entry || entry.confirmed) return prev;
      return new Map(prev).set(waitingFor, {...entry, atTail:false});
    }), 1500);
    return () => window.clearTimeout(timer);
  }, [waitingFor]);
  const release = useCallback((id: string, requestId: string) => {
    setLocal(prev => {
      if (prev.get(id)?.requestId !== requestId) return prev;
      const next = new Map(prev);
      next.delete(id);
      return next;
    });
  }, []);
  const [open, setOpen] = useState<Expansion>(new Map());
  const latest = useRef(runs);
  useLayoutEffect(() => { latest.current = runs; }, [runs]);
  const reveal = useCallback((id: string) => {
    // Quote and process links perform their DOM lookup in this same click.
    if (latest.current.has(id)) flushSync(() => setOpen(previous => new Map(previous).set(id, "detail")));
  }, []);
  useLayoutEffect(() => {
    if (focusId) setOpen(previous => new Map(previous).set(focusId, "detail"));
  }, [focusId, threadVisitKey]);

  // The POST can replay a decision taken on another device. Only the stored request
  // (or its stream event) can confirm which note, if any, belonged to that decision.
  async function reconcile(messageId: string, requestId: string) {
    setLocal(prev => {
      const entry = prev.get(messageId);
      if (entry?.requestId !== requestId) return prev;
      return new Map(prev).set(messageId, {...entry, confirmed:true});
    });
    if (!historyProcess || !onApprovalConfirmed) return;
    const detail = await historyProcess.load(messageId, new AbortController().signal).catch(() => null);
    const request = detail?.permission_requests?.find(item => item.request_id === requestId);
    if (request?.status === "resolved") onApprovalConfirmed(messageId, request);
  }

  function renderRun(run: Message[], bubble: (m: Message, card: Timeline) => ReactNode) {
    const grouped = run.length > 1;
    const expanded = run.some(m => open.has(m.id));
    const toggle = (id?: string) => setOpen(previous => {
      const next = new Map(previous);
      if (id) {
        if (next.get(id) !== "detail") next.set(id, "detail");
        else if (grouped) next.set(id, "list");
        else next.delete(id);
      } else if (expanded) {
        for (const message of run) next.delete(message.id);
      } else next.set(run[0]!.id, "list");
      return next;
    });
    const renderMember = (m: Message) => bubble(m, {
      grouped, time: formatHM(m.created_at), expanded: open.get(m.id) === "detail",
      onToggle: () => toggle(m.id),
      ordinal: positions.get(m.id),
      local: local.get(m.id)?.requestId === m.permission_requests![0]!.request_id,
      onStart: requestId => {
        const last = rows.at(-1);
        const atTail = last?.type === "message" && last.message.id === m.id;
        setLocal(prev => new Map(prev).set(m.id, {requestId, atTail, confirmed:false}));
      },
      onRelease: release,
      onConfirmed: requestId => void reconcile(m.id, requestId),
    });
    return <ApprovalRun messages={run} expanded={expanded} onToggle={() => toggle()}>
      {(!grouped || expanded) && run.map(renderMember)}
    </ApprovalRun>;
  }
  return { runs, reveal, renderRun, defer: (id: string) => deferred.has(id) && focusId !== id && !open.has(id) };
}

function ApprovalRun({ messages, expanded, onToggle, children }: {
  messages: Message[]; expanded: boolean; onToggle(): void; children: ReactNode;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLButtonElement>(null);
  const count = messages.length;
  const group = count > 1;
  const first = messages[0]!;
  const request = first.permission_requests![0]!;
  const worker = request.worker;
  const long = count > 10;
  function toggle() {
    flushSync(onToggle);
    const header = ref.current;
    if (!header) return;
    notifyMessageScrollerNavigation(header);
    header.focus({preventScroll:true});
    header.scrollIntoView?.({block: expanded ? "nearest" : "start"});
  }
  return <div className={group ? "approval-run approval-run--group" : "approval-run"}
    data-open={expanded || undefined}
    data-message-id={group && !expanded ? first.id : undefined}
    data-approval-members={group && !expanded ? JSON.stringify(messages.map(m => m.id)) : undefined}
    onClickCapture={event => {
      if ((event.target as HTMLElement).closest("[data-approval-toggle], .permission-tech button")) {
        notifyMessageScrollerNavigation(event.currentTarget);
      }
    }}>
    {group && <div className={long ? "approval-run-head approval-run-sticky" : "approval-run-head"}>
      <button type="button" ref={ref} className="approval-run-toggle" onClick={toggle}
        data-testid="approval-group-toggle" aria-expanded={expanded}>
        <CheckCircle2 size={16} aria-hidden />
        <strong>{t("chat.permission.allowedCount", {count})}</strong>
        {!expanded && <span>{formatWorkerRuntimeName(worker?.runtime, worker?.runtime_display_name ?? worker?.runtimeDisplayName)}</span>}
        {expanded ? <ChevronDown size={15} aria-hidden/> : <ChevronRight size={15} aria-hidden/>}
      </button>
      {expanded && <PermissionSource request={request}/>}
    </div>}
    {children}
    {long && expanded && <button type="button" className="approval-run-close" onClick={toggle}
      data-testid="approval-group-close">{t("chat.permission.collapseCount", {count})}<ChevronUp size={15} aria-hidden/></button>}
  </div>;
}
