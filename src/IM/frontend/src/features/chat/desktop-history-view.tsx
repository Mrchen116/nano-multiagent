import { collapsedApprovalAnchor } from "./components/message-scroll-geometry";
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getDesktopBootContext, getDesktopImOrigin } from "../../desktop/desktop-context";
import { useTranslation } from "../../i18n";
import { subscribeUserStream } from "../../realtime/user-stream";
import { useAuthStore } from "../auth/auth-store";
import { DesktopHistorySession } from "./desktop-history-session";

const Context = createContext<DesktopHistorySession | null>(null);
const none = () => null;
const noopSubscription = () => () => {};

function subscribeWorkspace(listener: () => void) {
  window.addEventListener("crewden:workspaces-updated", listener);
  return () => window.removeEventListener("crewden:workspaces-updated", listener);
}

export function DesktopHistoryProvider({children}: {children:ReactNode}) {
  const userId = useAuthStore(s => s.user?.id);
  const online = useAuthStore(s => Boolean(s.accessToken));
  // A LAN update keeps the React tree mounted but rotates the host history generation.
  useSyncExternalStore(subscribeWorkspace, getDesktopImOrigin, none);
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

function messageTextFingerprint(el: HTMLElement): string {
  return el.textContent ?? "";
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
    const admissions = new Map<string, Promise<void> | "done" | "failed" | "retired">();
    const admittedFingerprints = new Map<string, string>();
    const touched = new Set<string>();
    const isVisibleMessage = (messageId: string) => {
      for (const el of visible) {
        if (el.dataset.historyChat === id && el.isConnected && el.dataset.historyMessage === messageId) return true;
      }
      return false;
    };
    const record = () => {
      if (document.visibilityState !== "visible" || !document.hasFocus()) return;
      const newIds = new Set<string>(), localIds:string[] = [];
      const fingerprints = new Map<string, string>();
      for (const el of visible) {
        if (el.dataset.historyChat !== id || !el.isConnected) continue;
        const messageId = el.dataset.historyMessage;
        if (!messageId) continue;
        if (el.hasAttribute("data-history-local")) {
          if (!touched.has(messageId)) { localIds.push(messageId); touched.add(messageId); }
        } else if (online && title) {
          const status = admissions.get(messageId);
          if (status === "retired" || status === "failed" || status instanceof Promise) continue;
          const fingerprint = messageTextFingerprint(el);
          if (status === "done" && admittedFingerprints.get(messageId) === fingerprint) continue;
          if (hasVisibleMessageText(el)) {
            newIds.add(messageId);
            fingerprints.set(messageId, fingerprint);
          }
        }
      }
      if (localIds.length) void session.touch(id,localIds.slice(-50)).catch(() => {});
      if (!newIds.size || !title) return;
      const batch = [...newIds].slice(-50);
      const batchFingerprints = new Map<string, string>();
      for (const key of batch) {
        const fp = fingerprints.get(key);
        if (fp !== undefined) batchFingerprints.set(key, fp);
      }
      const settle = (status:"done" | "failed") => {
        for (const key of batch) {
          if (admissions.get(key) !== request) continue;
          if (status === "done") {
            admissions.set(key, "done");
            const fp = batchFingerprints.get(key);
            if (fp !== undefined) admittedFingerprints.set(key, fp);
          } else if (isVisibleMessage(key)) {
            admissions.set(key, "failed");
          } else {
            admissions.delete(key);
          }
        }
      };
      const request = session.seen(id,title,batch,visit,batchFingerprints).then(
        outcome => settle(outcome === "retry" ? "failed" : "done"),
        () => settle("failed"),
      );
      for (const key of batch) admissions.set(key, request);
      return request;
    };
    const unsubscribe = session.watchVisibleText({
      id,
      async retry() {
        // An online event can arrive just before the previous attempt times out.
        await Promise.all([...admissions.values()].filter(status => status instanceof Promise));
        for (const [key, status] of admissions) if (status === "failed") admissions.delete(key);
        await record();
      },
      retire(messageId) {
        if (messageId) {
          admissions.set(messageId, "retired");
          admittedFingerprints.delete(messageId);
          touched.add(messageId);
        } else {
          for (const key of admissions.keys()) admissions.set(key, "retired");
          for (const el of visible) {
            const key = el.dataset.historyMessage;
            if (key) {
              admissions.set(key, "retired");
              touched.add(key);
            }
          }
          admittedFingerprints.clear();
        }
      },
    });
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const el = entry.target as HTMLElement;
        if (entry.isIntersecting && entry.intersectionRect.width > 0 && entry.intersectionRect.height > 0) visible.add(el);
        else {
          visible.delete(el);
          // Only clear failed admissions when scrolled out so recover() will not replay off-screen
          // items, while preserving done/in-flight/touched entries for the active visit.
          const messageId = el.dataset.historyMessage;
          if (messageId && admissions.get(messageId) === "failed") admissions.delete(messageId);
        }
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
      let contentChanged = false;
      const checkContentChange = (node: Node) => {
        const container = (node instanceof Element ? node : node.parentElement)?.closest(selector);
        if (!(container instanceof HTMLElement) || !visible.has(container)) return;
        const messageId = container.dataset.historyMessage;
        if (messageId && admissions.get(messageId) === "done" && admittedFingerprints.get(messageId) !== messageTextFingerprint(container)) {
          contentChanged = true;
        }
      };
      for (const change of records) {
        if (change.type === "attributes") {
          observer.unobserve(change.target as Element);
          if ((change.target as Element).matches(selector)) observer.observe(change.target as Element);
        } else if (change.type === "characterData") {
          checkContentChange(change.target);
        } else {
          change.removedNodes.forEach(node => scan(node,false));
          change.addedNodes.forEach(node => scan(node,true));
          checkContentChange(change.target);
        }
      }
      if (contentChanged) record();
    });
    mutations.observe(root,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:["data-history-message"]});
    let frame = 0;
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame=0; record(); });
    };
    root.addEventListener("scroll",onScroll,true);
    window.addEventListener("focus",record);
    document.addEventListener("visibilitychange",record);
    return () => {
      unsubscribe();
      visible.clear();
      cancelAnimationFrame(frame);
      root.removeEventListener("scroll",onScroll,true);
      observer.disconnect();
      mutations.disconnect();
      window.removeEventListener("focus",record);
      document.removeEventListener("visibilitychange",record);
    };
  }, [session,ready,ref,id,title,online,visit]);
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

export function useDesktopHistoryPage(id: string, root: string | null, enabled: boolean) {
  const {session,directory} = useDesktopHistory();
  const scope = session?.visible(id);
  const available = enabled && Boolean(scope);
  const generation = directory?.generation;
  const result = useQuery({
    queryKey:pageKey(session,generation,id,root),
    queryFn:() => session!.read(id,root), enabled:available, networkMode:"always",
    retry:false, staleTime:Infinity, gcTime:0,
  });
  // Keep the last resolved same-scope page mounted across `scope.message_ids` key churn while
  // `session.read` refreshes in flight, so newly captured visible messages never unmount/remount
  // retained rows above the viewport. Any account, origin, generation, chat, or thread change
  // discards the fallback immediately, and deleted/forgotten message IDs are pruned synchronously.
  const lastLoadedRef = useRef<{
    session: DesktopHistorySession | null;
    origin: string | undefined;
    userId: string | undefined;
    generation: string | undefined;
    id: string;
    root: string | null;
    data: NonNullable<typeof result.data>;
  } | null>(null);
  const cached = lastLoadedRef.current;
  const matchesScope = Boolean(
    cached
    && cached.session === session
    && cached.origin === session?.origin
    && cached.userId === session?.userId
    && cached.generation === generation
    && cached.id === id
    && cached.root === root,
  );
  if (!available || !scope) {
    lastLoadedRef.current = null;
    return null;
  }
  if (result.data) {
    lastLoadedRef.current = {
      session,
      origin: session?.origin,
      userId: session?.userId,
      generation,
      id,
      root,
      data: result.data,
    };
    return result.data;
  }
  if (result.isFetching && matchesScope && cached) {
    const retained = new Set(scope.message_ids);
    const messages = cached.data.messages.every((row) => retained.has(row.id))
      ? cached.data.messages
      : cached.data.messages.filter((row) => retained.has(row.id));
    if (messages === cached.data.messages && cached.data.topics === scope.topics) {
      return cached.data;
    }
    return { ...cached.data, messages, topics: scope.topics };
  }
  // Any non-fetching error/null settle or scope mismatch discards cached rows so a later refetch
  // cannot resurrect pre-failure data.
  lastLoadedRef.current = null;
  return result.data ?? null;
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
  const row = Array.from(viewport.querySelectorAll<HTMLElement>("[data-message-id]")).find(el => el.dataset.messageId === saved.id) ?? collapsedApprovalAnchor(viewport, saved.id);
  if (!row) return false;
  viewport.scrollTop += row.getBoundingClientRect().top - viewport.getBoundingClientRect().top - saved.offset;
  if (consume) anchors!.delete(key);
  return true;
}

/** Keep the reader's position while the first online page replaces local text. */
export function useDesktopReadingAnchor(
  viewport: RefObject<HTMLDivElement | null>, id: string, root: string | null, readingLocal: boolean,
) {
  const session = useContext(Context);
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el || !session || !readingLocal) return;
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
  }, [session,id,root,readingLocal,viewport]);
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
