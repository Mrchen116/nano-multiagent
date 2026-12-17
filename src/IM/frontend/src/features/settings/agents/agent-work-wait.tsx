import * as Dialog from "@radix-ui/react-dialog";
import { workHttp, type WorkProgress, type WorkRetrySummary, type WorkStopTarget } from "@nano/product-contracts/im-work-http";
import { useState } from "react";
import { useTranslation } from "../../../i18n";
import { randomUuid } from "../../../random-uuid";
import { retryReason, useWaitDuration } from "../../agent-wait";
import { workRequest } from "./agent-work-api";

export function WorkPhase({progress}: {progress: WorkProgress}) {
  const zh = useTranslation().i18n.language.startsWith("zh");
  const duration = useWaitDuration(progress.since_ms, progress.server_ms);
  const labels = {
    preparing: zh ? "正在准备上下文" : "Preparing context",
    waiting: zh ? "等待模型响应" : "Waiting for a model response",
    generating: zh ? "正在生成回复" : "Generating a reply",
    tool: zh ? "正在执行工具" : "Running a tool",
    unknown: zh ? "尚未收到新进展" : "No new progress yet",
    retrying: zh ? "正在自动重试" : "Retrying automatically",
  };
  return <div className="im-work-wait">
    <strong>{labels[progress.phase]}</strong>
    {(progress.phase === "waiting" || progress.quiet) && <p>{zh ? `已等待 ${duration}` : `Waiting for ${duration}`}</p>}
  </div>;
}

export function RetrySummary({summary, server, expanded, toggle, onStop}: {
  summary: WorkRetrySummary;
  server?: number;
  expanded: boolean;
  toggle(): void;
  onStop?: () => void;
}) {
  const {i18n} = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const {started_ms, last_retry_ms, ended_ms, outcome} = summary;
  const duration = useWaitDuration(started_ms, server, ended_ms);
  const reason = retryReason(summary.reason);
  const count = summary.retry_count.toLocaleString(i18n.language);
  const title = {
    recovered: zh ? "模型已恢复响应" : "Model response resumed",
    failed: zh ? "重试后仍未完成" : "Still incomplete after retries",
    interrupted: zh ? "本轮已停止" : "Turn stopped",
  };
  const days = new Set([started_ms,last_retry_ms,ended_ms ?? server].flatMap(ms => ms == null ? [] : [new Date(ms).toDateString()]));
  const time = (ms: number | null) => ms == null ? (zh ? "未知" : "Unknown") :
    new Date(ms).toLocaleString(i18n.language, {
      ...(days.size > 1 && {month:"short",day:"numeric"}),hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false,
    });
  const retrying = reason ? reason + (zh ? "，正在重试" : ". Retrying") : zh ? "正在自动重试" : "Retrying automatically";
  return <div className={`im-work-wait ${outcome ?? "retrying"}`}>
    <div className="im-work-wait-head">
      <strong>{outcome ? title[outcome] : retrying}</strong>
      <button type="button" aria-expanded={expanded} onClick={toggle}>
        {expanded ? (zh ? "收起详情" : "Hide details") : (zh ? "查看详情" : "View details")} <span aria-hidden>{expanded ? "↑" : "↓"}</span>
      </button>
    </div>
    <p><span>{zh ? `${outcome ? "重试" : "已重试"} ${count} 次` : `${count} ${summary.retry_count === 1 ? "retry" : "retries"}`}</span>
      <span>{zh ? `${outcome ? "共" : "已"}等待 ${duration}` : `${outcome ? "Total wait" : "Waiting"} · ${duration}`}</span></p>
    {expanded && <>
      <dl>
        <dt>{zh ? "开始等待" : "Waiting since"}</dt><dd>{time(started_ms)}</dd>
        <dt>{zh ? "最近重试" : "Latest retry"}</dt><dd>{summary.retry_count === 0 ? (zh ? "尚未开始" : "Not started") : time(last_retry_ms)}</dd>
        <dt>{zh ? "最近错误" : "Latest error"}</dt><dd>{reason || (zh ? "原因未确认" : "Cause unconfirmed")}</dd>
      </dl>
      {onStop && <button className="im-work-stop" type="button" onClick={onStop}>{zh ? "停止本轮" : "Stop this turn"}</button>}
    </>}
  </div>;
}

// Keep the original confirmation alive even if the live row recovers or changes segments.
export function TurnStop({target, agentId, name, stoppedInHistory, close, refresh}: {
  target: WorkStopTarget; agentId: string; name: string; stoppedInHistory: boolean; close(): void; refresh(): void;
}) {
  const zh = useTranslation().i18n.language.startsWith("zh");
  const [operation_id] = useState(randomUuid);
  const [state, setState] = useState<"confirm" | "stopping" | "pending" | "stopped" | "ended" | "stale">("confirm");
  const labels = {
    stopping: zh ? "正在停止…" : "Stopping…",
    stopped: zh ? "本轮已停止" : "Turn stopped",
    stale: zh ? "重试状态已变化，未停止" : "Retry status changed. The turn was not stopped.",
    ended: zh ? "本轮已结束" : "This turn has ended",
    pending: zh ? "停止结果待确认" : "Stop result unconfirmed",
  };
  const submit = async () => {
    setState("stopping");
    const request = workHttp.stop.request({params:{agent_id:agentId},body:{operation_id,target}});
    try {
      setState((await workRequest(request)).status);
    } catch {
      setState("pending");
    }
    refresh();
  };
  if (state === "stopped" && stoppedInHistory) return null;
  if (state !== "confirm") return <p role="status" className="im-work-callout">
    {labels[state]} {state === "pending" && <button type="button" onClick={submit}>{zh ? "查询结果" : "Check result"}</button>}
  </p>;
  return <Dialog.Root open onOpenChange={open => { if (!open) close(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="chat-modal-backdrop">
        <Dialog.Content className="chat-modal">
          <header className="chat-modal-header"><Dialog.Title>{zh ? `停止${name}的本轮工作？` : `Stop this turn for ${name}?`}</Dialog.Title></header>
          <div className="chat-modal-body"><Dialog.Description>
            {zh ? `本轮正在处理的工作将中断。${name}在各个可写聊天中负责的进行中和等待中任务也会暂缓，包括本轮未处理的任务。已完成的操作不会撤销。`
              : `This interrupts the current turn. All in-progress and waiting tasks assigned to ${name} across writable chats will also be paused, including tasks untouched in this turn. Completed actions will remain in effect.`}
          </Dialog.Description></div>
          <footer className="chat-modal-footer">
            <Dialog.Close asChild><button type="button" className="chat-modal-btn-ghost">{zh ? "继续等待" : "Keep waiting"}</button></Dialog.Close>
            <button type="button" className="chat-modal-btn-primary im-work-confirm-stop" onClick={submit}>{zh ? "确认停止" : "Confirm stop"}</button>
          </footer>
        </Dialog.Content>
      </Dialog.Overlay>
    </Dialog.Portal>
  </Dialog.Root>;
}
