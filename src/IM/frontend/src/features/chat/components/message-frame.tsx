import type { ReactNode } from "react";
import type { DesktopHistoryEntry } from "@nano/product-contracts/desktop-http";
import { formatHM } from "../message-time";
import { Avatar } from "./avatar";

type FrameProps = {
  message: {id: string; created_at: string};
  avatar: ReactNode;
  sender?: ReactNode;
  receipt?: ReactNode;
  status?: ReactNode;
  children: ReactNode;
  selected?: boolean;
  repeatedTime?: boolean;
  grouped?: boolean;
  streaming?: boolean;
  self?: boolean;
  thread?: boolean;
};

/** Both live messages and read-only text use the same layout for their surface. */
export function MessageFrame({message, avatar, sender, receipt, status, children, selected, repeatedTime, grouped, streaming, self, thread}: FrameProps) {
  const time = <time className={repeatedTime ? "chat-time-repeated" : undefined}
    dateTime={message.created_at} data-testid={thread ? undefined : "message-timestamp-" + message.id}>{formatHM(message.created_at)}</time>;
  if (thread) return (
    <div id={"thread-message-" + message.id} data-message-id={message.id} data-grouped={grouped ? "true" : undefined} tabIndex={-1}
      className={"chat-thread-message" + (grouped ? " chat-thread-message--grouped" : "") + (selected ? " im-work-message-target" : "")}>
      {grouped ? (
        <span className="chat-thread-avatar-spacer" aria-hidden="true">
          <time className="chat-thread-grouped-time" dateTime={message.created_at}>{formatHM(message.created_at)}</time>
        </span>
      ) : avatar}
      <div className="chat-thread-message-body">
        {!grouped ? (
          <div className="chat-thread-byline">{sender}{time}{receipt}</div>
        ) : receipt ? (
          <div className="chat-thread-byline chat-thread-byline--receipt-only">{receipt}</div>
        ) : null}
        {children}
        {status}
      </div>
    </div>
  );
  return (
    <div id={"chat-message-" + message.id} data-message-id={message.id} data-grouped={grouped ? "true" : undefined} data-streaming={streaming ? "true" : undefined} data-thread-selected={selected || undefined}
      className={"chat-bubble flex gap-2 items-end " + (self ? "chat-bubble--user flex-row-reverse" : "chat-bubble--agent flex-row") + (grouped ? " chat-bubble--grouped" : "")}>
      {grouped ? <span className="chat-bubble-avatar-spacer" aria-hidden="true" /> : avatar}
      <div className="chat-bubble-column flex flex-col min-w-0">
        {!grouped && sender}
        {children}
        <div className={"chat-bubble-status mt-[2px] flex items-center gap-2 text-[11px] text-[oklch(0.55_0.01_240)] " + (self ? "justify-end" : "justify-start")}>
          <span className="relative inline-flex items-center gap-1">{time}{receipt}</span>
          {status}
        </div>
      </div>
    </div>
  );
}

/** A retained text row has no online actions, delivery state or read receipts. */
export function ReadTextMessage({message, conversationId, selfUserId, showSender, children, ...frame}: {
  message: DesktopHistoryEntry;
  conversationId: string;
  selfUserId?: string | null;
  showSender?: boolean;
  children?: ReactNode;
} & Pick<FrameProps, "selected" | "thread" | "repeatedTime" | "grouped">) {
  const self = message.sender_type === "user" && !!selfUserId && message.sender_user_id === selfUserId;
  const sender = frame.thread ? <strong>{message.author}</strong>
    : !self && (showSender || !message.sender_user_id) &&
      <div className="chat-bubble-meta"><span className="chat-bubble-sender">{message.author}</span></div>;
  return (
    <MessageFrame {...frame} message={message} self={self} sender={sender}
      avatar={<span className="chat-bubble-avatar"><Avatar id={message.sender_user_id ?? ""} size={32} /></span>}>
      <div className="chat-bubble-card">
        <div className="chat-read-text" data-history-local="" data-history-chat={conversationId} data-history-message={message.id}>
          {message.text}
        </div>
        {children}
      </div>
    </MessageFrame>
  );
}
