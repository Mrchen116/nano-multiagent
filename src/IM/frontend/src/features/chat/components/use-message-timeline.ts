import { formatHM } from "../message-time";
import { readingTimeline } from "../reading-timeline";
import { canReplyMessage } from "./message-actions";
import { buildReplacedInteractiveIds, timelineTimeDividers } from "./message-status-meta";
import { useLayoutEffect, useMemo, useRef } from "react";
import { useTranslation } from "../../../i18n";
import type { Message } from "../chat-types";
import type { AvailableMessageIdsStore } from "./tool-calls-panel";
import { useOptimisticSends } from "../optimistic-send-store";
import type { MessagePaneProps } from "./message-pane-props";

interface MessageTimelineOptions {
  conversation: MessagePaneProps["conversation"];
  saved: MessagePaneProps["saved"];
  timeline: MessagePaneProps["timeline"];
  messagesProp: MessagePaneProps["messages"];
  selfUserId: string | null;
}

export function useMessageTimeline({
  conversation, saved, timeline, messagesProp, selfUserId
}: MessageTimelineOptions) {
  const { i18n } = useTranslation();
  const renderedTimeline = useMemo(() => (timeline ?? (messagesProp ?? []).map(message => ({ type: "message" as const, message })))
    .filter(item => item.type !== "message" || !item.message.thread_root_message_id), [timeline, messagesProp]);
  const messages = useMemo(() => renderedTimeline.flatMap(item => item.type === "message" ? [item.message] : []), [renderedTimeline]);
  const canStartThread = (message: Message) => !conversation.external_source && conversation.can_write !== false && canReplyMessage(message) &&
    (message.sender.type !== "agent" || message.delivery_status === "completed");
  const rows = useMemo(() => readingTimeline(renderedTimeline, saved?.messages, null), [renderedTimeline, saved]);
  const timeDividers = useMemo(() => timelineTimeDividers(rows, i18n.language), [rows, i18n.language]);
  const rowFormattedHM = useMemo(
    () => rows.map(row => (row.type === "agent_config_changed" ? "" : formatHM(row.message.created_at))),
    [rows],
  );
  const topics = useMemo(() => new Map(saved?.topics.map(topic => [topic.root_id, topic])), [saved?.topics]);
  const missingRoots = useMemo(() => {
    if (!saved?.topics.length) return saved?.topics;
    const presentIds = new Set<string>();
    for (const row of rows) {
      if (row.type !== "agent_config_changed") presentIds.add(row.message.id);
    }
    return saved.topics.filter(topic => !presentIds.has(topic.root_id));
  }, [rows, saved?.topics]);
  const prevAnchoredIdsRef = useRef<ReadonlySet<string>>(new Set());
  const anchoredMessageIds = useMemo(() => {
    const prev = prevAnchoredIdsRef.current;
    if (prev.size === messages.length && messages.every(message => prev.has(message.id))) {
      return prev;
    }
    const next = new Set(messages.map((message) => message.id));
    prevAnchoredIdsRef.current = next;
    return next;
  }, [messages]);
  const anchoredMessageIdsRef = useRef<ReadonlySet<string>>(anchoredMessageIds);
  const anchoredMessageIdsListenersRef = useRef<Set<() => void>>(new Set());
  const anchoredMessageIdsStore = useMemo<AvailableMessageIdsStore>(() => ({
    getSnapshot: () => anchoredMessageIdsRef.current,
    subscribe: (listener) => {
      const listeners = anchoredMessageIdsListenersRef.current;
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  }), []);
  useLayoutEffect(() => {
    if (anchoredMessageIdsRef.current === anchoredMessageIds) return;
    anchoredMessageIdsRef.current = anchoredMessageIds;
    anchoredMessageIdsListenersRef.current.forEach(listener => listener());
  }, [anchoredMessageIds]);
  const optimisticOwner = selfUserId ?? "";
  const optimisticItems = useOptimisticSends(optimisticOwner, conversation.id);
  const confirmedMessageKeys = useMemo(() => {
    const set = new Set<string>();
    for (const m of messages) {
      set.add(m.id);
      if (m.client_idempotency_key) set.add(m.client_idempotency_key);
    }
    return set;
  }, [messages]);
  const tailOptimistic = useMemo(
    () => optimisticItems.filter(item => !confirmedMessageKeys.has(item.key)),
    [optimisticItems, confirmedMessageKeys],
  );
  const submittedMessages = useMemo(
    () =>
      new Map(
        messages
          .filter(m => (m.sender.id === selfUserId || m.sender_user_id === selfUserId) && m.interaction_reply)
          .map(m => [m.interaction_reply!.source_message_id, m.id]),
      ),
    [messages, selfUserId],
  );
  const replacedIds = useMemo(() => buildReplacedInteractiveIds(messages), [messages]);
  const mainMessagesById = useMemo(() => {
    const map = new Map<string, Message>();
    for (const msg of messages) map.set(msg.id, msg);
    return map;
  }, [messages]);

  return {
    messages, canStartThread, rows, timeDividers, rowFormattedHM, topics,
    missingRoots, anchoredMessageIds, anchoredMessageIdsStore, optimisticOwner,
    tailOptimistic, submittedMessages, replacedIds, mainMessagesById
  };
}
