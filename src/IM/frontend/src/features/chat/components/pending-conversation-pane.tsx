import { type ReactNode } from "react";

/** Minimal loading shell used only before any conversation metadata or cache exists for the selected route. */
export function PendingConversationPane({ children }: { children: ReactNode }) {
  return (
    <section className="chat-pane">
      <div className="chat-pane-main">
        <header className="chat-pane-header chat-pane-pending-header">
          <div className="chat-pane-header-body" />
        </header>
        <div className="chat-pane-messages-stage">
          <div className="chat-pane-messages">
            <div className="chat-pane-message-list">{children}</div>
          </div>
        </div>
      </div>
    </section>
  );
}
