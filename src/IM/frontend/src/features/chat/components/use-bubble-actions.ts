import React from "react";
import { useCallback, useMemo, useRef } from "react";
import type { InteractionReplyInput } from "../interactive/types";
import type { MessagePaneProps } from "./message-pane-props";

interface BubbleActionsOptions {
  historyProcess: MessagePaneProps["historyProcess"];
  onComposeMessage: MessagePaneProps["onComposeMessage"];
  onCredentialConverged: MessagePaneProps["onCredentialConverged"];
  onRetryProcessing: MessagePaneProps["onRetryProcessing"];
  onFork: MessagePaneProps["onFork"];
  onSendRef: React.RefObject<MessagePaneProps["onSend"]>;
  forceScrollToBottomRef?: React.MutableRefObject<boolean>;
}

export function useBubbleActions({
  historyProcess, onComposeMessage, onCredentialConverged, onRetryProcessing, onFork, onSendRef,
  forceScrollToBottomRef,
}: BubbleActionsOptions) {
  const historyProcessLoadRef = useRef(historyProcess?.load);
  historyProcessLoadRef.current = historyProcess?.load;
  const hasHistoryProcess = Boolean(historyProcess);
  const stableHistoryProcess = useMemo(
    () =>
      hasHistoryProcess && historyProcess
        ? {
            accountId: historyProcess.accountId,
            revision: historyProcess.revision,
            load: (id: string, signal: AbortSignal) => historyProcessLoadRef.current!(id, signal),
          }
        : undefined,
    [hasHistoryProcess, historyProcess?.accountId, historyProcess?.revision],
  );
  const onForkRef = useRef(onFork);
  onForkRef.current = onFork;
  const handleForkMessage = useCallback((messageId: string) => {
    onForkRef.current?.(messageId);
  }, []);
  const onComposeMessageRef = useRef(onComposeMessage);
  onComposeMessageRef.current = onComposeMessage;
  const handleComposeFromBubble = useCallback(
    (target: string, text: string) =>
      onComposeMessageRef.current ? onComposeMessageRef.current(target, text) : Promise.resolve(),
    [],
  );
  const onCredentialConvergedRef = useRef(onCredentialConverged);
  onCredentialConvergedRef.current = onCredentialConverged;
  const handleCredentialConverged = useCallback(
    (messageId: string, updated: import("@nano/product-contracts/credential-requests").ChatCredentialRequest) => {
      onCredentialConvergedRef.current?.(messageId, updated);
    },
    [],
  );
  const onRetryProcessingRef = useRef(onRetryProcessing);
  onRetryProcessingRef.current = onRetryProcessing;
  const handleRetryProcessing = useCallback(
    (noticeMessageId: string) =>
      onRetryProcessingRef.current ? onRetryProcessingRef.current(noticeMessageId) : Promise.resolve(),
    [],
  );
  const handleInteractionSend = useCallback(
    (input: InteractionReplyInput, key: string) => {
      if (forceScrollToBottomRef) forceScrollToBottomRef.current = true;
      return Promise.resolve(onSendRef.current("", [], input, key));
    },
    [forceScrollToBottomRef],
  );

  return {
    stableHistoryProcess, handleForkMessage, handleComposeFromBubble,
    handleCredentialConverged, handleRetryProcessing, handleInteractionSend
  };
}
