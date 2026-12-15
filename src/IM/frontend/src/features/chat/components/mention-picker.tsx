import { useEffect, useRef, useState, type RefObject } from "react";

import { useTranslation } from "../../../i18n";
import type { MentionCandidate } from "../chat-types";
import { Avatar } from "./avatar";

export interface MentionPickerProps {
  candidates: MentionCandidate[];
  query: string;
  /** Restrict window-level keyboard handling to events belonging to this input when multiple composers are mounted. */
  ownerInputRef?: RefObject<HTMLElement | null>;
  onSelect(candidate: MentionCandidate): void;
  onClose(): void;
}

/**
 * Dropdown shown above the composer when the user types `@` in a group chat.
 * Filter is a prefix match (case-insensitive) on display_name — matches the
 * prototype's `name.toLowerCase().startsWith(query.toLowerCase())` behaviour.
 * Keyboard navigation (ArrowUp/ArrowDown/Enter) is supported so the user can
 * select without leaving the keyboard.
 *
 * feat-982: secondary handle column shows readable identity metadata
 * (human `@username`, Agent role/owner subtitle) when supplied by the
 * workspace, falling back to `@user_id` for minimal fixtures.
 */
export function MentionPicker({ candidates, query, ownerInputRef, onSelect, onClose }: MentionPickerProps) {
  const { t } = useTranslation();
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const q = query.toLowerCase();
  const filtered = q
    ? candidates.filter((c) => c.display_name.toLowerCase().startsWith(q))
    : candidates;
  const [highlighted, setHighlighted] = useState(0);

  // Reset highlight when filtered list changes
  useEffect(() => {
    setHighlighted(0);
  }, [filtered.length, q]);

  const isVisible = candidates.length === 0 || filtered.length > 0;

  // Global keydown for arrow navigation, Enter selection, and Escape dismissal scoped to owner input.
  useEffect(() => {
    if (!isVisible) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.isComposing) return;
      const owner = ownerInputRef?.current;
      if (owner) {
        const target = e.target;
        const active = document.activeElement;
        const targetIsGlobal = target === e.currentTarget || !(target instanceof Element) || target === document.body || target === document.documentElement;
        const activeIsGlobal = !active || active === document.body || active === document.documentElement;
        const ownedBySelf = target === owner || active === owner;
        if (!ownedBySelf && !(targetIsGlobal && activeIsGlobal)) {
          return;
        }
      }
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (filtered.length === 0) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setHighlighted((i) => (i + 1) % filtered.length);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setHighlighted((i) => (i - 1 + filtered.length) % filtered.length);
      } else if (e.key === "Enter") {
        e.preventDefault();
        const choice = filtered[highlighted];
        if (choice) onSelect(choice);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isVisible, filtered, highlighted, onSelect, onClose, ownerInputRef]);

  useEffect(() => {
    if (!isVisible) return;
    function onPointerDown(e: MouseEvent) {
      const target = e.target as Node | null;
      if (!target) return;
      if (pickerRef.current?.contains(target)) return;
      if (ownerInputRef?.current?.contains(target)) return;
      onClose();
    }
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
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
    <div ref={pickerRef} className="chat-mention-picker" aria-label={t("chat.mention.header")}>
      <div className="chat-mention-picker-header">{t("chat.mention.header")}</div>
      {filtered.map((c, idx) => (
        <button
          key={c.user_id}
          type="button"
          className="chat-mention-picker-row"
          style={idx === highlighted ? { background: "var(--im-surface-2)" } : undefined}
          onMouseDown={(e) => {
            // mousedown (not click) so the composer doesn't lose focus before we insert.
            e.preventDefault();
            onSelect(c);
          }}
          onMouseEnter={() => setHighlighted(idx)}
        >
          <Avatar id={c.user_id} size={26} />
          <span className="chat-mention-picker-name">{c.display_name}</span>
          <span className="chat-mention-picker-handle">
            {c.subtitle ?? (c.username ? `@${c.username}` : `@${c.user_id}`)}
          </span>
        </button>
      ))}
    </div>
  );
}
