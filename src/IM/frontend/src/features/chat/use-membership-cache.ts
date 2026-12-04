import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { subscribeUserStream } from "../../realtime/user-stream";
import { forgetInboxEntry, setInboxStreamGap } from "./inbox-entry";
import { listConversations } from "./chat-api";
import { evictUserAvatarBlobs, resetFailedAvatarBlobs } from "./components/avatar-blob-store";
import { composerStoreFor, forgetComposerConversation, restoreComposerMembership } from "./components/composer-draft-store";
import { useAuthStore } from "../auth/auth-store";
import { getChatCacheGeneration, removeConversationFromCache, saveConversationsCache } from "./chat-list-cache";
import type { Conversation } from "./chat-types";
import { retireChatReadCache } from "./chat-read-cache";
import { forgetInteractionBackground } from "./interaction-background";

/** Membership changes also invalidate chats while the user is viewing settings. */
export function useMembershipCache() {
  const client = useQueryClient();
  useEffect(() => {
    let pending = false;
    let disposed = false;
    let invalidateOnFailure = false;
    let running: Promise<void> | undefined;
    let directoryResetQueued = false;
    function resetVisibleContacts() {
      // IM can announce several affected chats in the same permission transition.
      if (directoryResetQueued) return;
      directoryResetQueued = true;
      queueMicrotask(() => {
        directoryResetQueued = false;
        const userId = useAuthStore.getState().user?.id;
        if (disposed || !userId) return;
        void client.resetQueries({queryKey:["contacts", userId]});
        void client.resetQueries({queryKey:["people-directory", userId]});
      });
    }
    function refresh(fromEvent = false): Promise<void> {
      pending = true;
      invalidateOnFailure ||= fromEvent;
      if (running) return running;
      // Coalesce a replay burst, but read again when a change arrives during a request.
      running = Promise.resolve().then(async () => {
        while (pending && !disposed) {
          pending = false;
          const userId = useAuthStore.getState().user?.id;
          const cacheGen = userId ? getChatCacheGeneration(userId) : undefined;
          const conversations = await listConversations();
          if (disposed || useAuthStore.getState().user?.id !== userId) continue;
          if (pending) continue;
          const visible = new Set(conversations.map(c => c.id));
          const previous = client.getQueryData<Conversation[]>(["chat", "conversations"]) ?? [];
          for (const chat of previous) {
            if (visible.has(chat.id)) continue;
            retireChatReadCache(client, chat.id);
            forgetComposerConversation(composerStoreFor(userId ?? null), chat.id);
            if (userId) void forgetInteractionBackground(userId, chat.id).catch(() => {});
          }
          for (const chat of conversations) retireChatReadCache(client, chat.id, chat.execution_cleanup_revision ?? 0);
          client.removeQueries({ queryKey: ["chat", "slash-candidates"] });
          restoreComposerMembership(composerStoreFor(userId ?? null), visible);
          client.setQueryData(["chat", "conversations"], conversations);
          if (userId) {
            void saveConversationsCache(userId, conversations, cacheGen);
          }
        }
      }).catch(error => {
        if (invalidateOnFailure) void client.invalidateQueries({ queryKey: ["chat", "conversations"] });
        throw error;
      }).finally(() => { running = undefined; invalidateOnFailure = false; });
      return running;
    }
    let continuousAccount: string | null = null;
    const unsubscribe = subscribeUserStream({ onReadContinuity: account => {
      if (!account && continuousAccount) setInboxStreamGap(client, continuousAccount, true);
      if (account) setInboxStreamGap(client, account, false);
      continuousAccount = account;
    }, onConnectionStatus: status => {
      const account = useAuthStore.getState().user?.id;
      if (status && account) setInboxStreamGap(client, account, true);
    }, onRecovery: snapshot => {
      for (const [id, revision] of Object.entries(snapshot?.executionCleanupRevisions ?? {})) retireChatReadCache(client, id, revision);
      resetFailedAvatarBlobs();
      void client.resetQueries({ queryKey: ["people-directory", useAuthStore.getState().user?.id] });
      void client.invalidateQueries({ queryKey: ["contacts"] });
      return refresh();
    }, onEvent: event => {
      const conversationId = event.payload.conversation_id;
      if (typeof conversationId === 'string' && (event.eventType.startsWith('message.') ||
          event.eventType === 'conversation.membership_changed' || event.eventType === 'conversation.deleted' ||
          event.eventType === 'conversation.execution_cleanup')) {
        forgetInboxEntry(client, conversationId);
      }
      if (event.eventType === "contacts.changed") {
        resetVisibleContacts();
        return;
      }
      if (event.eventType === "user.profile_updated") {
        const uid = typeof event.payload.user_id === "string" ? event.payload.user_id : null;
        const nextName = typeof event.payload.display_name === "string" ? event.payload.display_name : undefined;
        const nextAvatar =
          typeof event.payload.avatar_version === "string" || event.payload.avatar_version === null
            ? event.payload.avatar_version
            : undefined;
        if (uid) {
          evictUserAvatarBlobs(uid, nextAvatar);
          const current = useAuthStore.getState().user;
          if (current && current.id === uid) {
            useAuthStore.getState().replaceUser({
              ...current,
              ...(nextName !== undefined ? { display_name: nextName } : {}),
              ...(nextAvatar !== undefined ? { avatar_version: nextAvatar } : {}),
            });
            void client.invalidateQueries({ queryKey: ["settings", "account"] });
          }
          for (const prefix of [
            ["contacts"],
            ["people-directory", current?.id],
            ["chat", "conversations"],
            ["chat", "conversation-detail"],
            ["chat", "messages"],
            ["chat", "thread"],
            ["company", "members"],
            ["task-graphs"],
            ["personal-agent"],
          ]) {
            void client.invalidateQueries({ queryKey: prefix });
          }
        }
        return;
      }
      if (
        event.eventType === "task_graph.changed"
        || (event.eventType === "message.created"
          && typeof event.payload.system_notice === "object"
          && event.payload.system_notice !== null
          && (event.payload.system_notice as { kind?: unknown }).kind === "task_graph")
      ) {
        void client.invalidateQueries({ queryKey: ["task-graphs"] });
        if (event.eventType === "task_graph.changed") return;
      }
      if (event.eventType === "conversation.execution_cleanup") {
        const { conversation_id: id, execution_cleanup_revision: revision } = event.payload;
        if (typeof id === "string" && typeof revision === "number") retireChatReadCache(client, id, revision);
        return;
      }
      if (event.eventType === "message.reconciled") {
        const { conversation_id: id, message_id: messageId } = event.payload;
        if (typeof id === "string" && typeof messageId === "string") {
          void client.invalidateQueries({ queryKey: ["chat", "message-process", id], predicate: query => query.queryKey[5] === messageId });
        }
        return;
      }
      if (event.eventType !== "conversation.membership_changed" && event.eventType !== "conversation.deleted") return;
      const id = event.payload.conversation_id;
      if (typeof id !== "string") return;
      const activeUserId = useAuthStore.getState().user?.id;
      if (activeUserId) void removeConversationFromCache(activeUserId, id);
      resetVisibleContacts();
      retireChatReadCache(client, id);
      void refresh(true).catch(() => {});
    } });
    return () => { disposed = true; unsubscribe(); };
  }, [client]);
}
