import { useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";

import { useTranslation } from "../../../i18n";
import type { MentionCandidate } from "../chat-types";
import { Avatar } from "./avatar";
import { agentStatusLabel, avatarDotForStatus } from "../agent-presence";
import { filterMentionCandidates } from "./composer-mentions";
import { ownerContainsNode, type ChatComposerHandle } from "./composer-focus-registry";

export interface MentionPickerProps {
  candidates: MentionCandidate[];
  query: string;
  /** Keep mobile keyboard Enter as newline; selection happens via tap on mobile. */
  isMobile?: boolean;
  /** Restrict window-level keyboard handling to events belonging to this input when multiple composers are mounted. */
  ownerInputRef?: RefObject<ChatComposerHandle | HTMLElement | null>;
  onSelect(candidate: MentionCandidate): void;
  onClose(): void;
}

function isEditableTextTarget(node: EventTarget | null): boolean {
  return (
    node instanceof HTMLElement &&
    (node.tagName === "TEXTAREA" || node.tagName === "INPUT" || node.isContentEditable)
  );
}

/**
 * Dropdown shown above the composer when the user types `@` / `＠` in a group chat.
 *
 * Ranks display-name prefix/substring matches ahead of human `@username` and Agent ID
 * matches. Desktop keyboard supports ArrowUp/ArrowDown (with scroll-into-view),
 * Enter/Tab confirmation (excluding Shift and other modifiers), Escape dismissal, and
 * WebKit IME composition guards.
 */
export function MentionPicker({
  candidates,
  query,
  isMobile = false,
  ownerInputRef,
  onSelect,
  onClose,
}: MentionPickerProps) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const filtered = useMemo(() => filterMentionCandidates(candidates, query), [candidates, query]);
  const [highlighted, setHighlighted] = useState(0);
  const baseId = useId();
  const optionId = (idx: number) => `${baseId}-mention-opt-${idx}`;

  const candidatesKey = filtered.map((c) => `${c.user_id}:${c.display_name}`).join("|");
  useEffect(() => {
    setHighlighted(0);
  }, [candidatesKey]);

  useEffect(() => {
    if (filtered.length === 0) return;
    document.getElementById(optionId(highlighted))?.scrollIntoView?.({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlighted, baseId, filtered.length]);

  const isVisible = candidates.length === 0 || filtered.length > 0;

  // Global keydown for arrow navigation, Enter/Tab selection, and Escape dismissal scoped to owner input.
  useEffect(() => {
    if (!isVisible) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.isComposing || e.keyCode === 229) return;
      const owner = ownerInputRef?.current;
      const target = e.target;
      const active = document.activeElement;
      const targetIsGlobal =
        target === e.currentTarget ||
        !(target instanceof Element) ||
        target === document.body ||
        target === document.documentElement;
      const activeIsGlobal =
        !active || active === document.body || active === document.documentElement;
      const ownedBySelf =
        Boolean(owner) && (ownerContainsNode(owner, target) || ownerContainsNode(owner, active));

      // Allow Escape to dismiss a visible restored picker even when focus is on a non-text
      // control (e.g. sidebar chat button after switching chats), while never hijacking
      // Escape already handled by a higher layer or targeted at another text input.
      if (e.key === "Escape" && !e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const ownedByOtherInput =
          Boolean(owner) &&
          !ownedBySelf &&
          ((isEditableTextTarget(target) && !ownerContainsNode(owner, target)) ||
            (isEditableTextTarget(active) && !ownerContainsNode(owner, active)));
        if (!ownedByOtherInput) {
          e.preventDefault();
          onClose();
        }
        return;
      }

      if (owner && !ownedBySelf && !(targetIsGlobal && activeIsGlobal)) {
        return;
      }
      if (filtered.length === 0) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setHighlighted((i) => (i + 1) % filtered.length);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setHighlighted((i) => (i - 1 + filtered.length) % filtered.length);
      } else if (
        !isMobile &&
        !e.repeat &&
        (e.key === "Enter" || e.key === "Tab") &&
        !e.shiftKey &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        e.preventDefault();
        const choice = filtered[highlighted];
        if (choice) onSelect(choice);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isVisible, isMobile, filtered, highlighted, onSelect, onClose, ownerInputRef]);

  useEffect(() => {
    if (!isVisible) return;
    function isOutsidePickerAndOwner(target: Node | null): boolean {
      if (!target) return false;
      if (pickerRef.current?.contains(target)) return false;
      if (ownerContainsNode(ownerInputRef?.current, target)) return false;
      return true;
    }
    function onPointerDown(e: MouseEvent) {
      if (isOutsidePickerAndOwner(e.target as Node | null)) onClose();
    }
    function onFocusIn(e: FocusEvent) {
      if (isOutsidePickerAndOwner(e.target as Node | null)) onClose();
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("focusin", onFocusIn);
    };
  }, [isVisible, onClose, ownerInputRef]);

  if (candidates.length === 0) {
    return (
      <div ref={pickerRef} className="chat-mention-picker" aria-label={t("chat.mention.header")}>
        <div className="chat-mention-picker-header">{t("chat.mention.header")}</div>
        <div className="chat-mention-picker-row" style={{ cursor: "default", opacity: 0.6 }}>
          {t("chat.mention.noAgents")}
        </div>
      </div>
    );
  }

  if (filtered.length === 0) {
    return null;
  }

  return (
    <div
      ref={pickerRef}
      className="chat-mention-picker"
      role="listbox"
      aria-label={t("chat.mention.header")}
      aria-activedescendant={optionId(highlighted)}
    >
      <div className="chat-mention-picker-header">{t("chat.mention.header")}</div>
      {filtered.map((c, idx) => (
        <button
          key={c.user_id}
          id={optionId(idx)}
          type="button"
          role="option"
          aria-selected={idx === highlighted}
          className="chat-mention-picker-row"
          style={idx === highlighted ? { background: "var(--im-surface-2)" } : undefined}
          onMouseDown={(e) => {
            // mousedown (not click) so the composer doesn't lose focus before we insert.
            e.preventDefault();
            onSelect(c);
          }}
          onMouseEnter={() => setHighlighted(idx)}
        >
          <Avatar id={c.user_id} size={26} status={c.agent_id && c.displayStatus ? avatarDotForStatus(c.displayStatus) : null} />
          <span className="chat-mention-picker-name">{c.display_name}</span>
          {c.agent_id && c.displayStatus && c.displayStatus !== "online" && (
            <span className={`im-agent-lifecycle-badge${c.displayStatus === "degraded" ? " warning" : ""}`}>
              {agentStatusLabel(c.displayStatus, zh)}
            </span>
          )}
          <span className="chat-mention-picker-handle">
            {c.subtitle ?? (c.username ? `@${c.username}` : `@${c.user_id}`)}
          </span>
        </button>
      ))}
    </div>
  );
}
