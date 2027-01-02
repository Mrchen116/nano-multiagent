import { BookOpen } from "lucide-react";
import { createPortal } from "react-dom";
import { useConversationMenu } from "./use-conversation-menu";
import { getCurrentLanguage, useTranslation } from "../../../i18n";

/** A single creation entry keeps both chat actions reachable on narrow screens. */
export function NewConversationMenu({ onNewChat, onNewGroup, onDiscover, onInviteOrPair, onJoinTeam, onGenerateSkill }: {
  onNewChat?(): void;
  onNewGroup(): void;
  onDiscover?(): void;
  onInviteOrPair?(): void;
  onJoinTeam?(): void;
  onGenerateSkill?(): void;
}) {
  const { t } = useTranslation();
  const { open, setOpen, root, trigger, menuProps } = useConversationMenu();

  function select(action: () => void) {
    setOpen(false);
    trigger.current?.focus();
    action();
  }

  const menuContent = open ? (
    <div
      {...menuProps}
      role="menu"
      aria-label={t("chat.list.createConversation")}
      className="chat-conversation-menu-items chat-conversation-menu-items--create"
    >
      {onNewChat && <button type="button" role="menuitem" onClick={() => select(onNewChat)}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8v.5Z" />
        </svg>
        {t("chat.contacts.title")}
      </button>}
      <button type="button" role="menuitem" onClick={() => select(onNewGroup)}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="9" cy="8" r="4" /><path d="M2 21v-2a7 7 0 0 1 14 0v2m1-17a4 4 0 0 1 0 8m5 9v-2a7 7 0 0 0-4-6" />
        </svg>
        {t("chat.list.newGroup")}
      </button>
      {onDiscover && <button type="button" role="menuitem" onClick={() => select(onDiscover)}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><circle cx="10" cy="10" r="6" /><path d="m15 15 5 5M7 10h6M10 7v6" /></svg>
        {t("tasks.discover")}
      </button>}
      {onGenerateSkill && <button type="button" role="menuitem" onClick={() => select(onGenerateSkill)}>
        <BookOpen size={20} strokeWidth={1.7} aria-hidden="true" />
        {t("chat.list.generateSkill")}
      </button>}
      {onInviteOrPair && <button type="button" role="menuitem" data-testid="new-conv-invite-team" onClick={() => select(onInviteOrPair)}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="18" cy="5" r="3" />
          <circle cx="6" cy="12" r="3" />
          <circle cx="18" cy="19" r="3" />
          <path d="m8.6 13.5 6.8 4m0-11-6.8 4" />
        </svg>
        {getCurrentLanguage() === "zh" ? "邀请同事" : "Invite teammates"}
      </button>}
      {onJoinTeam && <button type="button" role="menuitem" data-testid="new-conv-join-team" onClick={() => select(onJoinTeam)}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
          <circle cx="9" cy="7" r="4" />
          <path d="M19 8v6M22 11h-6" />
        </svg>
        {getCurrentLanguage() === "zh" ? "加入团队" : "Join a team"}
      </button>}
    </div>
  ) : null;

  return <div ref={root} className="chat-sidebar-create">
    <button ref={trigger} type="button" className="chat-sidebar-create-trigger"
      data-testid="new-conversation-trigger"
      aria-label={t("chat.list.createConversation")} title={onGenerateSkill
        ? [t("chat.list.createConversation"), t("chat.list.generateSkill")].join(" · ")
        : t("chat.list.createConversation")}
      aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
        strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
    </button>
    {menuContent && (typeof document !== "undefined" ? createPortal(menuContent, document.body) : menuContent)}
  </div>;
}
