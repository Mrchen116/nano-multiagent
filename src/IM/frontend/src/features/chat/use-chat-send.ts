import { useMutation, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useEffect, useRef, type RefObject, type Dispatch, type SetStateAction } from "react";
import { useTranslation } from "../../i18n";
import { createMessage, type ListMessagesResult } from "./chat-api";
import { forgetInteractionBackground } from "./interaction-background";
import type { Attachment, Conversation, Message } from "./chat-types";
import {
  hydrateOptimisticSends,
  reconcileConfirmedMessages,
  registerOptimisticCallbacks,
  useFailedSendConversationIds
} from "./optimistic-send-store";
import { composerStoreFor, forgetComposerConversation } from "./components/composer-draft-store";
import { InteractionSubmissionError } from "./interactive/submission-error";
import type { ChatWorkspaceError } from "./use-chat-stream";

interface ChatSendOptions {
  conversationId: string | undefined;
  conversationIdRef: RefObject<string | undefined>;
  selfUserId: string | null;
  localConversations: Conversation[];
  messagesQuery: UseQueryResult<ListMessagesResult>;
  setWorkspaceError: Dispatch<SetStateAction<ChatWorkspaceError | null>>;
  appendCreated: (created: Message) => void;
  retireConversationReads: (id: string) => void;
  closeDeniedConversation: (id: string) => void;
}

export function useChatSend({
  conversationId, conversationIdRef, selfUserId, localConversations, messagesQuery,
  setWorkspaceError, appendCreated, retireConversationReads, closeDeniedConversation
}: ChatSendOptions) {
  const queryClient = useQueryClient();
  const { t, i18n } = useTranslation();
  function clearSendError(sourceConversationId: string) {
    setWorkspaceError((current) =>
      current?.kind === "send" && current.conversationId === sourceConversationId
        ? null
        : current
    );
  }

  function acceptCreatedMessage(created: Message) {
    clearSendError(created.conversation_id);
    if (created.thread_root_message_id) {
      void queryClient.invalidateQueries({ queryKey: ["chat", "messages", created.conversation_id] });
    }
    appendCreated(created);
    void queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
  }

  const acceptCreatedMessageRef = useRef(acceptCreatedMessage);
  acceptCreatedMessageRef.current = acceptCreatedMessage;
  const closeDeniedConversationRef = useRef(closeDeniedConversation);
  closeDeniedConversationRef.current = closeDeniedConversation;
  const localConversationsRef = useRef(localConversations);
  localConversationsRef.current = localConversations;
  const failedSendConversationIds = useFailedSendConversationIds(selfUserId);

  useEffect(() => {
    if (!selfUserId) return;
    void hydrateOptimisticSends(selfUserId, {
      isDirectChat: cid => localConversationsRef.current.find(c => c.id === cid)?.type === "direct",
    });
    return registerOptimisticCallbacks(selfUserId, {
      onConfirmed: message => acceptCreatedMessageRef.current(message),
      onRevoked: cid => {
        if (conversationIdRef.current === cid) {
          closeDeniedConversationRef.current(cid);
        } else {
          retireConversationReads(cid);
          queryClient.setQueryData<Conversation[]>(["chat", "conversations"], rows => rows?.filter(c => c.id !== cid));
          forgetComposerConversation(composerStoreFor(selfUserId), cid);
          void forgetInteractionBackground(selfUserId, cid).catch(() => {});
        }
      },
      onReadOnlyOrDissolved: cid => {
        void queryClient.invalidateQueries({ queryKey: ["chat", "conversation-detail", cid, selfUserId] });
        void queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
      },
    });
  }, [selfUserId, queryClient]);

  useEffect(() => {
    if (!selfUserId || !messagesQuery.data?.items.length) return;
    reconcileConfirmedMessages(
      selfUserId,
      messagesQuery.data.items.flatMap(item => item.type === "message" ? [item.message] : []),
    );
  }, [selfUserId, messagesQuery.data]);

  const sendMutation = useMutation({
    mutationFn: (payload: { conversationId: string; text: string; attachments: Attachment[]; replyToMessageId?:string; replyQuotedText?:string; interactionReply?: import("./interactive/types").InteractionReplyInput; idempotencyKey?: string }) =>
      createMessage({
        conversationId: payload.conversationId,
        content: payload.text,
        attachments: payload.attachments,
        interactionReply: payload.interactionReply,
        idempotencyKey: payload.idempotencyKey,
        replyToMessageId: payload.replyToMessageId,
        replyQuotedText: payload.replyQuotedText,
      }),
    onSuccess: acceptCreatedMessage,
    onError: (err, payload) => {
      if (conversationIdRef.current !== payload.conversationId) return;
      setWorkspaceError({
        conversationId: payload.conversationId,
        kind: "send",
        message: err instanceof InteractionSubmissionError ? t(`chat.interactive.${err.reason}Error`) : err instanceof Error ? err.message : t("chat.messagePane.sendError"),
        ...(err instanceof InteractionSubmissionError ? {submissionMessageId: err.submissionMessageId} : {})
      });
    }
  });

  return {
    clearSendError, acceptCreatedMessage, failedSendConversationIds, sendMutation
  };
}
