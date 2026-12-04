import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { DesktopHistoryConversation } from "@nano/product-contracts/desktop-http";
import { getDesktopBootContext } from "../../desktop/desktop-context";
import { useTranslation } from "../../i18n";
import { subscribeUserStream } from "../../realtime/user-stream";
import { useAuthStore } from "../auth/auth-store";
import { DesktopHistorySession } from "./desktop-history-session";

const Context = createContext<DesktopHistorySession | null>(null);
const none = () => null;
const noopSubscription = () => () => {};

export function DesktopHistoryProvider({children}: {children:ReactNode}) {
  const userId = useAuthStore(s => s.user?.id);
  const online = useAuthStore(s => Boolean(s.accessToken));
  const boot = getDesktopBootContext();
  const session = useMemo(() => boot?.readHistory && userId ? new DesktopHistorySession(userId,boot.imOrigin) : null,
    [boot?.readHistory, boot?.imOrigin, boot?.contextEpoch, userId]);
  useLayoutEffect(() => { session?.start(); return () => session?.stop(); }, [session]);
  useEffect(() => {
    if (!session || !online) return;
    const recover = () => { void session.recover().catch(() => {}); };
    recover();
    window.addEventListener("online",recover);
    const off = subscribeUserStream({onRecovery:recover, onEvent:event => { void session.event(event).catch(() => {}); }});
    return () => { off(); window.removeEventListener("online",recover); };
  }, [session,online]);
  return <Context.Provider value={session}>{children}</Context.Provider>;
}

export function useDesktopHistory() {
  const session = useContext(Context);
  const directory = useSyncExternalStore(session?.subscribe ?? noopSubscription,session?.snapshot ?? none);
  return {session,directory};
}

/** Observe the displayed message body itself. A visible preview or thread root never admits children. */
export function useCaptureDesktopText(ref: RefObject<HTMLDivElement | null>, id?: string, title?: string) {
  const {session,directory} = useDesktopHistory();
  const online = useAuthStore(s => Boolean(s.accessToken));
  const ready = Boolean(directory);
  const visit = useMemo(() => session?.visitGeneration(),[session,id]);
  useEffect(() => { session?.select(id); return () => session?.select(undefined); }, [session,id]);
  useEffect(() => {
    const root = ref.current;
    if (!root || !id || !session || !ready || visit === undefined || typeof IntersectionObserver === "undefined") return;
    const visible = new Set<HTMLElement>();
    const seen = new Set<string>(), touched = new Set<string>();
    const record = () => {
      if (document.visibilityState !== "visible" || !document.hasFocus()) return;
      const newIds:string[] = [], localIds:string[] = [];
      for (const el of visible) {
        if (el.dataset.historyChat !== id || !el.isConnected) continue;
        const messageId = el.dataset.historyMessage;
        if (!messageId) continue;
        if (el.hasAttribute("data-history-local")) {
          if (!touched.has(messageId)) { localIds.push(messageId); touched.add(messageId); }
        } else if (online && title && !seen.has(messageId)) {
          newIds.push(messageId); seen.add(messageId);
        }
      }
      if (localIds.length) void session.touch(id,localIds.slice(-50)).catch(() => {});
      if (newIds.length && title) void session.seen(id,title,newIds.slice(-50),visit).catch(() => {});
    };
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const el = entry.target as HTMLElement;
        if (entry.isIntersecting && entry.intersectionRect.width > 0 && entry.intersectionRect.height > 0) visible.add(el);
        else { visible.delete(el); seen.delete(el.dataset.historyMessage ?? ""); touched.delete(el.dataset.historyMessage ?? ""); }
      }
      record();
    });
    const selector = "[data-history-message]";
    function scan(node:Node, add:boolean) {
      if (!(node instanceof Element)) return;
      function observe(el:Element) {
        if (add) observer.observe(el);
        else { observer.unobserve(el); visible.delete(el as HTMLElement); }
      }
      if (node.matches(selector)) observe(node);
      node.querySelectorAll(selector).forEach(observe);
    }
    scan(root,true);
    const mutations = new MutationObserver(records => {
      for (const change of records) {
        if (change.type === "attributes") {
          observer.unobserve(change.target as Element);
          if ((change.target as Element).matches(selector)) observer.observe(change.target as Element);
        } else {
          change.removedNodes.forEach(node => scan(node,false));
          change.addedNodes.forEach(node => scan(node,true));
        }
      }
    });
    mutations.observe(root,{childList:true,subtree:true,attributes:true,attributeFilter:["data-history-message"]});
    window.addEventListener("focus",record);
    document.addEventListener("visibilitychange",record);
    return () => { observer.disconnect(); mutations.disconnect(); window.removeEventListener("focus",record); document.removeEventListener("visibilitychange",record); };
  }, [session,ready,ref,id,title,online,visit]);
}

export function DesktopTopicLinks({topics,onOpen}: {topics:DesktopHistoryConversation["topics"]; onOpen:(id:string)=>void}) {
  const {t} = useTranslation();
  if (!topics.length) return null;
  return <nav className="desktop-history-topics" aria-label={t("chat.messagePane.savedTopics")}>
    {topics.map(topic => <button key={topic.root_id} type="button" data-thread-root-id={topic.root_id}
      className="chat-thread-entry" onClick={() => onOpen(topic.root_id)}>
      <span>{topic.preview || t("chat.messagePane.savedTopics")}</span>
      <time dateTime={topic.created_at}>{new Date(topic.created_at).toLocaleDateString()}</time>
    </button>)}
  </nav>;
}

export function DesktopHistoryRows({id,root=null,empty=null}: {id:string;root?:string|null;empty?:ReactNode}) {
  const {session,directory} = useDesktopHistory();
  const {t} = useTranslation();
  const available = Boolean(session?.visible(id));
  const result = useQuery({
    queryKey:["desktop-read-text",session?.origin,session?.userId,directory?.generation,id,root],
    queryFn:() => session!.read(id,root), enabled:available, networkMode:"always",
    retry:false, staleTime:Infinity, gcTime:0,
  });
  const rows = available ? result.data?.messages : null;
  if (!rows?.length) return <>{empty}</>;
  return <div data-testid={root ? "desktop-history-thread" : "desktop-history-main"} className="desktop-history-rows">
    <small>{t("chat.messagePane.savedText")}</small>
    {rows.map(row => <article className="desktop-history-row" key={row.id} data-message-id={row.id}>
      <header><strong>{row.author}</strong> <time dateTime={row.created_at}>{new Date(row.created_at).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"})}</time></header>
      <div className="chat-bubble-card" data-history-local="" data-history-chat={id} data-history-message={row.id}>{row.text}</div>
    </article>)}
  </div>;
}

export function DesktopPendingHistory({chat,root,onOpen,onClose}: {chat:DesktopHistoryConversation;root:string|null;onOpen:(id:string)=>void;onClose:()=>void}) {
  const {t} = useTranslation();
  const missing = <p className="chat-history-status">{t("chat.messagePane.savedMiss")}</p>;
  return <section className={root ? "chat-pane chat-pane--with-thread" : "chat-pane"} aria-label={chat.title}>
    <div className="chat-pane-main">
      <header className="chat-pane-header"><h2 className="chat-pane-title">{chat.title}</h2></header>
      <div className="chat-pane-messages"><div className="chat-pane-message-list">
        <DesktopHistoryRows id={chat.conversation_id} empty={missing}/>
        <DesktopTopicLinks topics={chat.topics} onOpen={onOpen}/>
      </div></div>
    </div>
    {root && <aside className="chat-thread-column" aria-label={t("chat.messagePane.threadTitle")}>
      <header className="chat-pane-header"><h2 className="chat-pane-title">{t("chat.messagePane.threadTitle")}</h2>
        <button type="button" className="chat-pane-back" onClick={onClose} aria-label={t("common.close")}>×</button></header>
      <div className="chat-pane-messages"><DesktopHistoryRows id={chat.conversation_id} root={root} empty={missing}/></div>
    </aside>}
  </section>;
}

export function DesktopHistorySettings() {
  const {session,directory} = useDesktopHistory();
  const {t} = useTranslation();
  const client = useQueryClient();
  const [busy,setBusy] = useState(false);
  const [failed,setFailed] = useState(false);
  if (!session || !directory) return null;
  const bytes = directory.bytes;
  return <section className="settings-card settings-section">
    <h2>{t("chat.messagePane.localText")}</h2>
    <p>{t("chat.messagePane.localTextUsage",{used:new Intl.NumberFormat(undefined,{maximumFractionDigits:2}).format(bytes < 1000000 ? bytes/1000 : bytes/1000000),unit:bytes < 1000000 ? "kB" : "MB"})}</p>
    <p>{t("chat.messagePane.localTextScope")}</p>
    <button className="im-btn" type="button" disabled={busy || !bytes} onClick={async () => {
      setBusy(true); setFailed(false);
      try {
        await session.invalidate({action:"clear"});
        // Returning from Settings while offline must not reopen a pre-clear React Query page.
        for (const kind of ["messages","message-context","message-process","thread","conversation-detail"]) {
          client.removeQueries({queryKey:["chat",kind]});
        }
        client.removeQueries({queryKey:["desktop-read-text"]});
      } catch { setFailed(true); } finally { setBusy(false); }
    }}>{t("chat.messagePane.clearLocalText")}</button>
    {failed && <p role="alert">{t("chat.messagePane.clearLocalTextError")}</p>}
  </section>;
}
