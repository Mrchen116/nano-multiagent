import type { WorkRetrySummary } from "@nano/product-contracts/im-work-http";
import { useEffect, useState } from "react";
import { getCurrentLanguage } from "../i18n";

/** Cached Work stays readable offline. Live claims require a successful read after reconnect. */
export function useProgressConfirmed({dataUpdatedAt, refetch}: {dataUpdatedAt: number; refetch: () => Promise<unknown>}) {
  const [since, setSince] = useState(() => navigator.onLine ? 0 : Infinity);
  useEffect(() => {
    function offline() { setSince(Infinity); }
    function online() {
      setSince(Date.now());
      void refetch();
    }
    window.addEventListener("offline", offline);
    window.addEventListener("online", online);
    return () => {
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", online);
    };
  }, [refetch]);
  return dataUpdatedAt >= since;
}

export function waitWorkLink(agentId: string, wait?: {session_id?: string; turn_id?: string}) {
  const query = new URLSearchParams({view: "work"});
  if (wait?.session_id && wait.turn_id) {
    query.set("wait_session", wait.session_id);
    query.set("wait_turn", wait.turn_id);
  }
  return `/settings/agents/${encodeURIComponent(agentId)}?${query}`;
}

export function retryReason(reason?: WorkRetrySummary["reason"]) {
  const zh = getCurrentLanguage() === "zh";
  switch (reason) {
    case "timeout": return zh ? "模型响应超时" : "Model response timed out";
    case "connection": return zh ? "连接失败" : "Connection failed";
    case "interrupted": return zh ? "连接中断" : "Connection interrupted";
    default: return "";
  }
}

function formatWait(ms: number) {
  const zh = getCurrentLanguage() === "zh";
  const minutes = Math.floor(ms / 60_000);
  if (!minutes) {
    const seconds = Math.floor(ms / 1000);
    return zh ? `${seconds} 秒` : `${seconds} sec`;
  }
  const parts = [
    [Math.floor(minutes / 1440), zh ? "天" : "d"],
    [Math.floor(minutes / 60) % 24, zh ? "小时" : "hr"],
    [minutes % 60, zh ? "分钟" : "min"],
  ];
  return parts.filter(([count]) => count).map(part => part.join(" ")).join(" ");
}

/** Advance only confirmed waits, at minute boundaries relative to the server snapshot. */
export function useWaitDuration(start?: number | null, server?: number, end?: number) {
  const [clock, setClock] = useState({server, delta: 0});
  useEffect(() => {
    if (start == null || server == null || end != null) return;
    const received = Date.now();
    let timer: number;
    function tick() {
      window.clearTimeout(timer);
      if (document.hidden) return;
      const delta = Date.now() - received;
      setClock({server, delta});
      timer = window.setTimeout(tick, 60_000 - Math.max(0, server! + delta - start!) % 60_000);
    }
    tick();
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [start, server, end]);
  const now = end ?? (server != null ? server + (clock.server === server ? clock.delta : 0) : undefined);
  if (start == null || now == null) return getCurrentLanguage() === "zh" ? "未知" : "Unknown";
  return formatWait(Math.max(0, now - start));
}
