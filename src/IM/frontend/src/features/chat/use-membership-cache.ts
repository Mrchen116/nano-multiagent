import { applyRealtimeStatusEvent } from "./agent-status-cache";
import { contactUpdates } from "./contact-updates";
import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { subscribeUserStream } from "../../realtime/user-stream";
import { listConversations } from "./chat-api";
import { evictUserAvatarBlobs, resetFailedAvatarBlobs } from "./components/avatar-blob-store";
import { composerStoreFor, clearComposerConversationDraft, forgetComposerConversation, restoreComposerMembership } from "./components/composer-draft-store";
import { invalidateAuthConfig } from "../auth/use-auth-config";
import { useAuthStore } from "../auth/auth-store";
import { getMe } from "../auth/auth-api";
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
    const directory = contactUpdates(client);
    let supportsDeltas = false;
    function resetVisibleContacts() { directory.apply(); }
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
          const [conversations, currentUser] = await Promise.all([listConversations(), getMe()]);
          if (disposed || useAuthStore.getState().user?.id !== userId) continue;
          if (pending) continue;
          useAuthStore.getState().replaceUser(currentUser);
          window.dispatchEvent(new Event("crewden:workspaces-updated"));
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
    const unsubscribe = subscribeUserStream({ onRecovery: snapshot => {
      for (const [id, revision] of Object.entries(snapshot?.executionCleanupRevisions ?? {})) retireChatReadCache(client, id, revision);
      supportsDeltas = !!snapshot?.contactsRevision;
      directory.cancel();
      resetFailedAvatarBlobs();
      const viewer = useAuthStore.getState().user?.id;
      void client.resetQueries({ queryKey: ["people-directory", viewer] });
      void client.resetQueries({ queryKey: ["person-profile", viewer] });
      void client.invalidateQueries({ queryKey: ["contacts"] });
      return refresh();
    }, onEvent: event => {
      if (event.eventType === "team.settings_changed") {
        invalidateAuthConfig();
        void client.invalidateQueries({ queryKey: ["team", "settings"] });
        void refresh(true).catch(() => {});
        return;
      }
      if (event.eventType === "team.join_requests_changed") {
        void client.invalidateQueries({queryKey:["team","join-requests"]});
        void client.invalidateQueries({queryKey:["company","members"]});
        void refresh(true).catch(() => {});
        return;
      }
      if (applyRealtimeStatusEvent(client, event, { isDisposed: () => disposed })) {
        return;
      }
      if (event.eventType === "node.capabilities.updated") {
        void client.invalidateQueries({ queryKey: ["settings", "node-capabilities"] });
        void client.invalidateQueries({ queryKey: ["settings", "agents"] });
        return;
      }
      if (event.eventType === "agent.config.updated" && event.payload.status === "committed") {
        void client.invalidateQueries({ queryKey: ["settings", "agents"] });
        if (Array.isArray(event.payload.changed_keys) && event.payload.changed_keys.includes("profile")) {
          // A deferred rename can settle after the PA's reply. The open pane reads its own detail cache.
          void client.invalidateQueries({ queryKey: ["chat", "conversation-detail"] });
          void client.invalidateQueries({ queryKey: ["chat", "conversations"] });
          void client.invalidateQueries({ queryKey: ["personal-agent"] });
        }
        return;
      }
      if (event.eventType === "conversation.preference_updated") {
        const {conversation_id, is_pinned, is_muted} = event.payload;
        if (typeof conversation_id !== "string" || typeof is_pinned !== "boolean" || typeof is_muted !== "boolean") return;
        const patch = (chat: Conversation) => chat.id === conversation_id ? {...chat, is_pinned, is_muted} : chat;
        client.setQueryData<Conversation[]>(["chat","conversations"], rows => rows?.map(patch).sort((a,b) =>
          Number(b.is_pinned) - Number(a.is_pinned) || (b.last_message_at ?? b.created_at).localeCompare(a.last_message_at ?? a.created_at)));
        client.setQueryData<Conversation>(["chat","conversation-detail",conversation_id,useAuthStore.getState().user?.id],
          chat => chat && patch(chat));
        return;
      }
      if (event.eventType === "contacts.changed" && event.contactDelta) {
        directory.apply(event.contactDelta);
        if ((event.contactDelta.removed_user_ids?.length ?? 0) > 0) {
          void client.invalidateQueries({ queryKey: ["personal-agent"] });
          void client.invalidateQueries({ queryKey: ["chat", "conversations"] });
        }
        return;
      }
      if (event.eventType === "contacts.changed") {
        resetVisibleContacts();
        // IM has already substituted names in plain previews. Drop stale mentions even
        // if fetching the viewer's new directory or conversation list fails.
        client.setQueryData<Conversation[]>(["chat", "conversations"], chats =>
          chats?.map(chat => chat.last_message_preview?.includes("@") ? {...chat, last_message_preview: null} : chat));
        void client.invalidateQueries({queryKey:["personal-agent"]});
        void client.invalidateQueries({queryKey:["chat", "conversations"]});
        void client.invalidateQueries({queryKey:["chat", "conversation-detail"]});
        void refresh(true).catch(() => {});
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
          directory.apply({user_id:uid,
            ...(nextName !== undefined ? {display_name:nextName} : {}),
            ...(nextAvatar !== undefined ? {avatar_version:nextAvatar} : {})});
        }
        return;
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
      if (event.eventType === "conversation.hidden") {
        const id = event.payload.conversation_id;
        if (typeof id !== "string") return;
        const activeUserId = useAuthStore.getState().user?.id;
        client.setQueryData<Conversation[]>(["chat", "conversations"], rows => rows?.filter(c => c.id !== id));
        client.setQueryData<Conversation>(["chat", "conversation-detail", id, activeUserId], chat => chat && {
          ...chat, is_hidden: true, is_pinned: false, unread_count: 0, main_unread_count: 0, unread_thread_count: 0,
        });
        if (activeUserId) void removeConversationFromCache(activeUserId, id);
        clearComposerConversationDraft(composerStoreFor(activeUserId ?? null), id);
        return;
      }
      if (event.eventType === "conversation.unhidden") {
        const id = event.payload.conversation_id;
        if (typeof id === "string") {
          const activeUserId = useAuthStore.getState().user?.id;
          client.setQueryData<Conversation>(["chat", "conversation-detail", id, activeUserId], chat => chat && { ...chat, is_hidden: false });
        }
        void refresh(true).catch(() => {});
        return;
      }
      if (event.eventType !== "conversation.membership_changed" && event.eventType !== "conversation.deleted") return;
      const id = event.payload.conversation_id;
      if (typeof id !== "string") return;
      const activeUserId = useAuthStore.getState().user?.id;
      if (activeUserId) void removeConversationFromCache(activeUserId, id);
      if (!supportsDeltas) resetVisibleContacts();
      retireChatReadCache(client, id);
      void refresh(true).catch(() => {});
    } });
    return () => { disposed = true; directory.cancel(); unsubscribe(); };
  }, [client]);
}
