import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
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
  const session = useMemo(() => boot?.readHistory && userId ? new DesktopHistorySession(userId,boot.imOrigin,boot.readHistorySocket) : null,
    [boot?.readHistory, boot?.readHistorySocket, boot?.imOrigin, boot?.contextEpoch, userId]);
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

/** Text, not image boxes or loading labels, must intersect the clipped reading viewport. */
export function hasVisibleMessageText(el:HTMLElement) {
  const clip = el.closest(".chat-pane-messages")?.getBoundingClientRect();
  if (!clip) return false;
  const left = Math.max(0,clip.left), top = Math.max(0,clip.top);
  const right = Math.min(innerWidth,clip.right), bottom = Math.min(innerHeight,clip.bottom);
  const walker = document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent?.trim() || node.parentElement?.closest('.chat-message-image-state, .chat-message-image, .sr-only, [aria-hidden="true"], .im-code-copy')) continue;
    range.selectNodeContents(node);
    for (const rect of range.getClientRects()) {
      if (rect.width > 0 && rect.height > 0 && rect.left < right && rect.right > left && rect.top < bottom && rect.bottom > top) return true;
    }
  }
  return false;
}

/** Observe the displayed message body itself. A visible preview or thread root never admits children. */
export function useCaptureDesktopText(ref: RefObject<HTMLDivElement | null>, id?: string, title?: string) {
  const {session,directory} = useDesktopHistory();
  const online = useAuthStore(s => Boolean(s.accessToken));
  const ready = Boolean(directory);
  const visit = useMemo(() => id ? session?.visitGeneration(id) : undefined,[session,id]);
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
        } else if (online && title && !seen.has(messageId) && hasVisibleMessageText(el)) {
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
    let frame = 0;
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame=0; record(); });
    };
    root.addEventListener("scroll",onScroll,true);
    window.addEventListener("focus",record);
    document.addEventListener("visibilitychange",record);
    return () => { cancelAnimationFrame(frame); root.removeEventListener("scroll",onScroll,true); observer.disconnect(); mutations.disconnect(); window.removeEventListener("focus",record); document.removeEventListener("visibilitychange",record); };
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

function pageKey(session:DesktopHistorySession|null,generation:string|undefined,id:string,root:string|null) {
  const scope = session?.visible(id);
  return ["desktop-read-text",session?.origin,session?.userId,generation,id,root,scope ? scope.message_ids : []];
}

/** Warm the most recently read main history while its saved list is already on screen. */
export function useWarmRecentDesktopChat(selected?:string) {
  const {session,directory} = useDesktopHistory();
  const client = useQueryClient();
  const recent = directory?.conversations[0];
  const id = recent?.conversation_id;
  const retained = JSON.stringify(recent?.message_ids);
  useEffect(() => {
    if (!session || selected || !id || !session.visible(id)) return;
    void client.prefetchQuery({queryKey:pageKey(session,directory?.generation,id,null),
      queryFn:() => session.read(id,null),networkMode:"always",staleTime:Infinity,gcTime:30_000});
  }, [client,session,selected,id,retained,directory?.generation]);
}

export function useDesktopHistoryPage(id: string, root: string | null) {
  const {session,directory} = useDesktopHistory();
  const available = Boolean(session?.visible(id));
  const result = useQuery({
    queryKey:pageKey(session,directory?.generation,id,root),
    queryFn:() => session!.read(id,root), enabled:available, networkMode:"always",
    retry:false, staleTime:Infinity, gcTime:0,
  });
  return available ? result.data : null;
}

type ReadingAnchor = {id:string; offset:number};
const readingAnchors = new WeakMap<DesktopHistorySession, Map<string,ReadingAnchor>>();
function scopeKey(id:string,root:string|null) { return JSON.stringify([id,root]); }

/** Restore the actual text row when the online reader replaces its offline presentation. */
export function restoreDesktopReadingAnchor(session: DesktopHistorySession | null, viewport:HTMLElement, id:string, root:string|null, consume:boolean) {
  const key = scopeKey(id,root);
  const anchors = session && readingAnchors.get(session);
  const saved = anchors?.get(key);
  if (!saved) return false;
  const row = Array.from(viewport.querySelectorAll<HTMLElement>("[data-message-id]")).find(el => el.dataset.messageId === saved.id);
  if (!row) return false;
  viewport.scrollTop += row.getBoundingClientRect().top - viewport.getBoundingClientRect().top - saved.offset;
  if (consume) anchors!.delete(key);
  return true;
}

type SavedRowsProps = {id:string;root?:string|null;empty?:ReactNode;onlineIds?:ReadonlySet<string>;onlyId?:string};

export function DesktopHistoryRows(props: SavedRowsProps) {
  const session = useContext(Context);
  return session ? <SavedRows {...props}/> : <>{props.empty}</>;
}

function SavedRows({id,root=null,empty=null,onlineIds,onlyId}: SavedRowsProps) {
  const session = useContext(Context);
  const page = useDesktopHistoryPage(id,root);
  const {t} = useTranslation();
  const list = useRef<HTMLDivElement>(null);
  const rows = page?.messages.filter(row => (!onlyId || row.id === onlyId) && !onlineIds?.has(row.id));
  useLayoutEffect(() => {
    const el = list.current?.closest<HTMLElement>(".chat-pane-messages");
    if (!el || !session || onlineIds?.size || onlyId) return;
    const key = scopeKey(id,root);
    const anchors = readingAnchors.get(session) ?? new Map<string,ReadingAnchor>();
    readingAnchors.set(session,anchors);
    if (!restoreDesktopReadingAnchor(session,el,id,root,false)) el.scrollTop = el.scrollHeight;
    const remember = () => {
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 48) { anchors.delete(key); return; }
      const top = el.getBoundingClientRect().top;
      const row = Array.from(el.querySelectorAll<HTMLElement>("[data-message-id]")).find(node => node.getBoundingClientRect().bottom > top);
      if (row?.dataset.messageId) anchors.set(key,{id:row.dataset.messageId,offset:row.getBoundingClientRect().top-top});
    };
    el.addEventListener("scroll",remember);
    return () => el.removeEventListener("scroll",remember);
  }, [session,id,root,Boolean(rows?.length),Boolean(onlineIds?.size),onlyId]);
  if (!rows?.length) return <>{empty}</>;
  return <div ref={list} data-testid={onlyId ? "desktop-history-root" : root ? "desktop-history-thread" : "desktop-history-main"} className="desktop-history-rows">
    {!onlyId && <small>{t("chat.messagePane.savedText")}</small>}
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
      <div className="chat-pane-messages"><DesktopHistoryRows id={chat.conversation_id} onlyId={root}/><DesktopHistoryRows id={chat.conversation_id} root={root} empty={missing}/></div>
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
    <p>{directory.usage_known === false ? t("chat.messagePane.localTextUsageUnknown") : t("chat.messagePane.localTextUsage",{used:new Intl.NumberFormat(undefined,{maximumFractionDigits:2}).format(bytes < 1000000 ? bytes/1000 : bytes/1000000),unit:bytes < 1000000 ? "kB" : "MB"})}</p>
    <p>{t("chat.messagePane.localTextScope")}</p>
    <button className="im-btn" type="button" disabled={busy || (!bytes && directory.usage_known !== false && !failed)} onClick={async () => {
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
