import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useNavigate, useLocation, useParams } from "react-router-dom";
import { useTranslation } from "../../i18n";
import { getMessageDetail, getMessageContext } from "./chat-api";
import { useAuthStore } from "../auth/auth-store";
import {
  clearMessageTargetHighlight,
  flashMessageTarget,
  notifyMessageScrollerNavigation
} from "./components/message-navigation";
import { isAccessDenied, type useChatVisit } from "./use-chat-visit";
import type { useChatHistory } from "./use-chat-history";

/** Read the current link and keep explicit navigation ahead of saved reading positions. */
export function useChatRoute() {
  const { conversationId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const routeParams = new URLSearchParams(location.search);
  const explicitLocator = routeParams.get("message_id");
  const threadLocator = routeParams.get("thread");
  const stateReturnAnchor: string | null = typeof location.state?.returnAnchorMessageId === "string" ? location.state.returnAnchorMessageId : null;
  const [cleanupAnchor, setCleanupAnchor] = useState<{conversationId: string; messageId: string} | null>(null);
  const workReturnUrl: string | null = typeof location.state?.workReturnUrl === "string" ? location.state.workReturnUrl : null;

  function openThread(id: string) {
    if (id === threadLocator) return;
    navigate(`${location.pathname}?thread=${encodeURIComponent(id)}`, {
      replace: Boolean(threadLocator), state:threadLocator ? location.state : {...location.state,fromThreadTimeline:true},
    });
  }
  function closeThread() {
    if (location.state?.fromThreadTimeline) navigate(-1);
    else navigate(location.pathname,{replace:true,state:location.state});
  }

  return {
    conversationId, explicitLocator, threadLocator, stateReturnAnchor, workReturnUrl,
    cleanupAnchor, setCleanupAnchor, openThread, closeThread,
  };
}

interface ChatLocationOptions {
  route: ReturnType<typeof useChatRoute>;
  source: ReturnType<typeof useChatVisit>["source"];
  paging: ReturnType<typeof useChatHistory>["paging"];
  chatRootRef: RefObject<HTMLDivElement | null>;
}

/** Resolve a source into the live timeline or a separate historical interval. */
export function useChatLocation({ route, source, paging, chatRootRef }: ChatLocationOptions) {
  const {
    conversationId, explicitLocator, threadLocator, stateReturnAnchor, cleanupAnchor,
    setCleanupAnchor, workReturnUrl,
  } = route;
  const {
    membershipReady, selfUserId, isOnlineAuth, readingPositions, conversationDetailQuery,
    cleanupRevision, messagesQuery, activeConversation,
  } = source;
  const {
    hasMoreHistory, isLoadingHistory, isDiscarded, streamState, observeExecutionCleanup,
    loadOlderMessages,
  } = paging;
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const { t, i18n } = useTranslation();
  const [locatorNotice, setLocatorNotice] = useState("");
  const locatedRef = useRef("");
  const savedReadingPos = conversationId ? readingPositions.get(conversationId) : undefined;
  const canUseSavedReadingPos = Boolean(
    savedReadingPos &&
      (streamState.messages.length === 0 || streamState.messages.at(-1)?.id === savedReadingPos.latestId),
  );
  // Privacy records and older Work links carry only the message ID. A reply is never in main history,
  // so resolve its location by identity before starting main-timeline pagination.
  const needsSourceLookup = Boolean(explicitLocator && !threadLocator &&
    !(streamState.conversation_id === conversationId && streamState.messages.some(message => message.id === explicitLocator && !message.thread_root_message_id)));
  const sourceLookupEnabled = needsSourceLookup && Boolean(isOnlineAuth && activeConversation && !messagesQuery.isLoading && hasMoreHistory !== null);
  const sourceLookup = useQuery({
    queryKey: ["chat", "work-source", selfUserId, conversationId, explicitLocator, location.key, cleanupRevision],
    enabled: sourceLookupEnabled,
    queryFn: async ({signal}) => {
      try {
        const detail = await getMessageDetail(conversationId!, explicitLocator!, signal);
        signal.throwIfAborted();
        observeExecutionCleanup(conversationId!, detail.execution_cleanup_revision);
        return detail.message.thread_root_message_id ?? null;
      } catch (error) {
        if (!signal.aborted && isAccessDenied(error)) {
          void queryClient.invalidateQueries({queryKey: ["chat", "conversation-detail", conversationId, selfUserId]});
        }
        throw error;
      }
    },
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
  const sourceThreadRoot = needsSourceLookup && activeConversation && sourceLookup.data;
  useEffect(() => {
    if (!sourceThreadRoot || useAuthStore.getState().user?.id !== selfUserId) return;
    const params = new URLSearchParams(location.search);
    params.set("thread", sourceThreadRoot);
    navigate({pathname: location.pathname, search: params.toString(), hash: location.hash}, {replace: true, state: location.state});
  }, [sourceThreadRoot, selfUserId, location, navigate]);
  let sourceNotice = "";
  let retrySourceLookup = false;
  const sourceMissing = Boolean(
    needsSourceLookup &&
    activeConversation &&
    sourceLookup.isError &&
    (sourceLookup.error as {status?: number}).status === 404,
  );
  if (needsSourceLookup && activeConversation) {
    if (messagesQuery.isError && hasMoreHistory === null) {
      sourceNotice = "无法读取此聊天";
    } else if ((sourceLookupEnabled && (sourceLookup.isFetching || sourceLookup.isPending)) || sourceThreadRoot || (!sourceLookupEnabled && isOnlineAuth && messagesQuery.isLoading)) {
      sourceNotice = "正在定位原消息…";
    } else if (sourceLookup.isError) {
      if (sourceMissing) {
        // The message lookup can return 404 even when the chat is still readable.
        sourceNotice = "聊天已打开，但原消息已不可定位";
      } else if (isAccessDenied(sourceLookup.error)) {
        sourceNotice = "无法读取此聊天";
      } else {
        sourceNotice = "无法定位原消息，请重试";
        retrySourceLookup = true;
      }
    }
  }
  const locatorMessageId = threadLocator || (needsSourceLookup && !(sourceLookup.isSuccess && sourceLookup.data === null))
    ? null
    : explicitLocator ??
      (cleanupAnchor?.conversationId === conversationId
        ? cleanupAnchor?.messageId ?? null
        : !canUseSavedReadingPos
          ? stateReturnAnchor
          : null);

  const visibleTimeline = streamState.conversation_id === conversationId &&
    (activeConversation?.execution_cleanup_revision ?? 0) <= cleanupRevision &&
    (messagesQuery.data?.execution_cleanup_revision ?? 0) <= cleanupRevision
    ? streamState.timeline ?? []
    : [];

  // The latest page continues receiving stream events while an older, disjoint
  // interval is displayed. Never splice these intervals across an unread gap.
  const contextTarget = explicitLocator && locatorMessageId === explicitLocator ? explicitLocator : null;
  const contextKey = ["chat", "message-context", conversationId, cleanupRevision, selfUserId, contextTarget, location.key];
  const contextDiscarded = !!contextTarget && isDiscarded(contextTarget);
  const targetInLiveTimeline = !!contextTarget && visibleTimeline.some(item => item.type === "message" && item.message.id === contextTarget);
  const contextEnabled = !!(contextTarget && activeConversation && !contextDiscarded && hasMoreHistory !== null &&
    streamState.conversation_id === conversationId && (!messagesQuery.isError || visibleTimeline.length > 0) &&
    (queryClient.getQueryData(contextKey) || !targetInLiveTimeline));
  type ContextCursor = {id: string; direction: "around" | "before" | "after"};
  const context = useInfiniteQuery({
    queryKey: contextKey,
    enabled: Boolean(isOnlineAuth && contextEnabled),
    initialPageParam: {id: contextTarget ?? "", direction: "around"} as ContextCursor,
    queryFn: async ({pageParam, signal}) => {
      try {
        const page = await getMessageContext(conversationId!, pageParam.id, pageParam.direction, signal);
        signal.throwIfAborted();
        observeExecutionCleanup(conversationId!, page.execution_cleanup_revision);
        return page;
      } catch (error) {
        if (!signal.aborted && isAccessDenied(error)) {
          void queryClient.invalidateQueries({queryKey: ["chat", "conversation-detail", conversationId, selfUserId]});
        }
        throw error;
      }
    },
    getPreviousPageParam: (page): ContextCursor | undefined => page.previous_cursor ? {id:page.previous_cursor, direction:"before"} : undefined,
    getNextPageParam: (page): ContextCursor | undefined => page.next_cursor ? {id:page.next_cursor, direction:"after"} : undefined,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const contextStatus = (context.error as {status?:number} | null)?.status;
  const contextForbidden = contextEnabled && contextStatus === 403;
  const contextMissing = contextDiscarded || (contextEnabled && contextStatus === 404 && !context.data);
  const contextPageMissing = contextEnabled && contextStatus === 404 && Boolean(context.data);
  const hasContextWindow = Boolean(
    contextEnabled &&
    !contextMissing &&
    context.data &&
    !contextForbidden &&
    !context.data.pages.some(page => page.execution_cleanup_revision !== cleanupRevision),
  );
  const canTrackLiveReading = !explicitLocator || Boolean(threadLocator) || sourceMissing || contextMissing || (targetInLiveTimeline && !hasContextWindow);
  const contextTimeline = useMemo(() => {
    if (!hasContextWindow || !context.data) return [];
    const live = new Map(visibleTimeline.flatMap(item => item.type === "message" ? [[item.message.id, item] as const] : []));
    return context.data.pages.flatMap(page => page.items)
      .filter(item => !isDiscarded(item.type === "message" ? item.message.id : item.before_message_id))
      .map(item => item.type === "message" ? live.get(item.message.id) ?? item : item);
  }, [hasContextWindow, context.data, visibleTimeline]);
  const displayedTimeline = hasContextWindow ? contextTimeline : visibleTimeline;
  const visibleLocatorNotice = sourceNotice || (contextMissing || contextPageMissing ? "聊天已打开，但原消息已不可定位"
    : contextEnabled && context.isError ? (contextForbidden ? "无法读取此聊天" : "无法定位原消息，请重试")
    : isOnlineAuth && contextEnabled && context.isPending ? "正在加载原消息所在历史…" : locatorNotice);

  useEffect(() => {
    locatedRef.current = "";
    setLocatorNotice("");
    clearMessageTargetHighlight(chatRootRef.current);
  }, [conversationId, locatorMessageId, cleanupRevision, membershipReady, location.key]);

  useEffect(() => {
    if (!locatorMessageId || !conversationId || locatedRef.current === `${conversationId}:${locatorMessageId}`) return;
    if ((messagesQuery.isError && !visibleTimeline.length) || (conversationDetailQuery.isError && !activeConversation)) {
      setLocatorNotice("无法读取此聊天"); return;
    }
    if (!activeConversation || messagesQuery.isLoading || hasMoreHistory === null || isLoadingHistory) return;
    const messageExists = displayedTimeline.some(item => item.type === "message" && item.message.id === locatorMessageId);
    if (!messageExists) {
      if (contextTarget) return;
      if (hasMoreHistory) {
        setLocatorNotice("正在加载原消息所在历史…");
        void loadOlderMessages().catch(() => { setLocatorNotice("历史读取失败，请重新打开链接重试"); locatedRef.current = `${conversationId}:${locatorMessageId}`; });
      } else if (streamState.messages.length || messagesQuery.data?.items.length === 0) {
        setLocatorNotice("聊天已打开，但原消息已不可定位");
      }
      return;
    }
    const frame = requestAnimationFrame(() => {
      const element = Array.from(chatRootRef.current?.querySelectorAll<HTMLElement>("[id^=chat-message-][data-message-id]") ?? []).find(node => node.dataset.messageId === locatorMessageId);
      if (!element) return;
      notifyMessageScrollerNavigation(element);
      element.scrollIntoView?.({ block: "center", behavior: "instant" });
      locatedRef.current = `${conversationId}:${locatorMessageId}`;
      if (explicitLocator) {
        flashMessageTarget(element, chatRootRef.current);
        setLocatorNotice("已定位原消息");
      } else {
        setLocatorNotice("");
        setCleanupAnchor(null);
        if (stateReturnAnchor && location.state) {
          const { returnAnchorMessageId: _, ...rest } = location.state as Record<string, unknown>;
          navigate(location.pathname + location.search, {
            replace: true,
            state: Object.keys(rest).length ? rest : undefined,
          });
        }
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [locatorMessageId, explicitLocator, conversationId, messagesQuery.isError, messagesQuery.isLoading, messagesQuery.data, conversationDetailQuery.isError, activeConversation, hasMoreHistory, isLoadingHistory, displayedTimeline, contextTarget, loadOlderMessages, location.key]);


  const navigationNotice = (
    <>
      {(workReturnUrl || visibleLocatorNotice || hasContextWindow) && <div className="im-work-chat-navigation" role="status">
        {workReturnUrl && <button type="button" onClick={() => navigate(workReturnUrl)}>{t("agents.work.← 返回工作")}</button>}
        {visibleLocatorNotice && <span>{t(`agents.work.${visibleLocatorNotice}`, {defaultValue:visibleLocatorNotice})}</span>}
        {hasContextWindow && <>
          {context.hasPreviousPage && <button type="button" disabled={context.isFetching} onClick={() => void context.fetchPreviousPage()}>{t("chat.messagePane.earlierContext")}</button>}
          {context.hasNextPage && <button type="button" disabled={context.isFetching} onClick={() => void context.fetchNextPage()}>{t("chat.messagePane.laterContext")}</button>}
        </>}
        {contextEnabled && context.isError && !contextMissing && !contextPageMissing && !contextForbidden && <button type="button" onClick={() => {
          if (context.isFetchPreviousPageError) void context.fetchPreviousPage();
          else if (context.isFetchNextPageError) void context.fetchNextPage();
          else void context.refetch();
        }}>{t("common.retry")}</button>}
        {hasContextWindow && <button type="button" onClick={() => navigate(location.pathname, {replace: true, state: location.state})}>{t("chat.messagePane.latestContext")}</button>}
        {retrySourceLookup && <button type="button" onClick={() => void sourceLookup.refetch()}>{t("common.retry")}</button>}
      </div>}
    </>
  );

  // Never join disjoint pages by treating an older context as the live prepend cursor.
  const displayedHistory = {
    hasMore: hasContextWindow ? context.hasPreviousPage : hasMoreHistory,
    isLoading: hasContextWindow ? context.isFetchingPreviousPage : isLoadingHistory,
    loadOlder() {
      if (hasContextWindow) {
        if (context.hasPreviousPage && !context.isFetching) void context.fetchPreviousPage();
      } else {
        void loadOlderMessages();
      }
    },
  };

  return {
    locatorMessageId, visibleTimeline, displayedHistory, hasContextWindow,
    canTrackLiveReading, displayedTimeline, navigationNotice,
  };
}
