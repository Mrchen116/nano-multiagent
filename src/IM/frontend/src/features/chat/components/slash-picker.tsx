import { useEffect, useId, useMemo, useState, type RefObject } from "react";

import { useTranslation } from "../../../i18n";
import {
  filterSlashCandidates,
  type SlashCandidate,
  type SlashCommandCandidate,
  type SlashSkillCandidate,
} from "./slash-candidates";
import { ownerContainsNode, type ChatComposerHandle } from "./composer-focus-registry";

export interface SlashPickerProps {
  /** Enabled skills for this conversation (single agent, or group union). */
  skills: SlashSkillCandidate[];
  /** Dynamic commands already filtered by the active Agent runtime snapshot. */
  commands?: SlashCommandCandidate[];
  /** Prefix after `/` or `/skill:`. */
  query: string;
  /** True when already in the `/skill:` namespace → only skills are shown. */
  skillMode: boolean;
  /** Group conversations show each skill's source agents. */
  isGroup: boolean;
  /** When true, soft-keyboard Enter inserts a newline instead of confirming a candidate. */
  isMobile?: boolean;
  /** Leading targeted Agent ID when `/` follows a single bound `@Agent ` mention. */
  leadingAgentId?: string | null;
  /** Whether `/new` should be included for the active target agent(s). */
  allowNewCommand?: boolean;
  /** Restrict window-level keyboard handling to events belonging to this input when multiple composers are mounted. */
  ownerInputRef?: RefObject<ChatComposerHandle | HTMLElement | null>;
  /** Optional ref attached directly to the floating picker root (avoids in-flow wrapper jitter). */
  containerRef?: RefObject<HTMLDivElement | null>;
  onSelect(candidate: SlashCandidate): void;
  onClose(): void;
}

/**
 * feat-430: slash command / skill picker shown above the composer when the user
 * types `/` at the start of the input. Mirrors the mention-picker interaction but
 * inserts plain text (`/new `, `/compact `, `/stop `, or `/skill:name `) instead
 * of wire XML (决策 1).
 *
 * Interaction (design.md slash picker checklist + prototype):
 * - Built-in control commands + skills, prefix-filtered together; `/skill:` mode
 *   filters skills only.
 * - ↑/↓ cycle highlight (always scrolled into view), Enter/Tab confirm, Esc closes.
 * - hover only toggles the active class (never rebuilds the list — that breaks clicks);
 *   selection uses mousedown+preventDefault so the composer keeps focus.
 * - description is single-line truncated; group rows label their source agents.
 */
export function SlashPicker({
  skills,
  commands: dynamicCommands = [],
  query,
  skillMode,
  isGroup,
  isMobile = false,
  leadingAgentId = null,
  allowNewCommand = true,
  ownerInputRef,
  containerRef,
  onSelect,
  onClose,
}: SlashPickerProps) {
  const { t } = useTranslation();

  const candidates = useMemo<SlashCandidate[]>(
    () =>
      filterSlashCandidates({
        skills,
        commands: dynamicCommands,
        query,
        skillMode,
        isGroup,
        builtInDescriptions: {
          stop: t("chat.slash.stopDesc"),
          new: t(isGroup ? "chat.slash.newGroupDesc" : "chat.slash.newDesc"),
          compact: t("chat.slash.compactDesc"),
        },
        leadingAgentId,
        allowNewCommand,
      }),
    [skills, dynamicCommands, query, skillMode, isGroup, leadingAgentId, allowNewCommand, t],
  );

  const [highlighted, setHighlighted] = useState(0);
  const baseId = useId();
  const optionId = (idx: number) => `${baseId}-opt-${idx}`;

  // fix-r2 (P1.3): reset highlight when the candidate *content* changes, not only its
  // length — a background skills refresh can swap items while keeping the count, which
  // would otherwise leave the highlight pointing at a different entry than the user sees.
  const candidatesKey = candidates
    .map((c) => `${c.kind}:${c.name}:${c.kind === "command" ? c.targetAgentId ?? "" : c.location ?? ""}`)
    .join("|");
  useEffect(() => {
    setHighlighted(0);
  }, [candidatesKey]);

  // Keep the highlighted item scrolled into view (long lists overflow internally).
  // Resolve by element id (no render-body ref mutation — P2.7); scrollIntoView is absent
  // in jsdom, so guard the call for the test environment.
  useEffect(() => {
    document.getElementById(optionId(highlighted))?.scrollIntoView?.({ block: "nearest" });
    // optionId is derived from baseId (stable per mount); highlighted drives the effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlighted, baseId]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      // Ignore keystrokes during IME composition (including Safari keyCode 229) so committing
      // a CJK candidate with Enter is not hijacked as a picker selection.
      if (e.isComposing || e.keyCode === 229) return;
      const owner = ownerInputRef?.current;
      if (owner) {
        const target = e.target;
        const active = document.activeElement;
        const targetIsGlobal = target === e.currentTarget || !(target instanceof Element) || target === document.body || target === document.documentElement;
        const activeIsGlobal = !active || active === document.body || active === document.documentElement;
        const ownedBySelf = ownerContainsNode(owner, target) || ownerContainsNode(owner, active);
        if (!ownedBySelf && !(targetIsGlobal && activeIsGlobal)) {
          return;
        }
      }
      const noModifiers = !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey;
      if (candidates.length === 0) {
        if (e.key === "Escape" && !e.metaKey && !e.ctrlKey && !e.altKey) {
          e.preventDefault();
          onClose();
        }
        return;
      }
      if (e.key === "ArrowDown" && noModifiers) {
        e.preventDefault();
        setHighlighted((i) => (i + 1) % candidates.length);
      } else if (e.key === "ArrowUp" && noModifiers) {
        e.preventDefault();
        setHighlighted((i) => (i - 1 + candidates.length) % candidates.length);
      } else if (
        !e.repeat &&
        ((e.key === "Enter" && !isMobile && noModifiers) ||
          (e.key === "Tab" && noModifiers))
      ) {
        e.preventDefault();
        // fix-r2 (P1.3): guard against a stale/out-of-range highlight (content just
        // changed before the reset effect ran) so we never call onSelect(undefined).
        const choice = candidates[highlighted];
        if (choice) onSelect(choice);
      } else if (e.key === "Escape" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        onClose();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [candidates, highlighted, isMobile, onSelect, onClose, ownerInputRef]);

  if (candidates.length === 0) {
    return (
      <div ref={containerRef} className="chat-slash-picker" aria-label={t("chat.slash.header")}>
        <div className="chat-slash-picker-empty">{t("chat.slash.noMatch")}</div>
      </div>
    );
  }

  let lastKind: SlashCandidate["kind"] | null = null;
  return (
    <div
      ref={containerRef}
      className="chat-slash-picker"
      role="listbox"
      aria-label={t("chat.slash.header")}
      aria-activedescendant={optionId(highlighted)}
    >
      {candidates.map((c, idx) => {
        const header =
          c.kind !== lastKind ? (
            <div key={`head-${c.kind}`} className="chat-slash-picker-header">
              {c.kind === "command" ? t("chat.slash.commands") : t("chat.slash.skills")}
            </div>
          ) : null;
        lastKind = c.kind;
        const sourceAgents =
          c.kind === "skill"
            ? (c as SlashSkillCandidate).fromAgents
            : (c as SlashCommandCandidate).fromAgents ?? [];
        const fromLabel =
          isGroup && sourceAgents.length > 0
            ? t("chat.slash.from", { agents: sourceAgents.join(", ") })
            : null;
        return (
          <div key={`row-${c.kind}-${idx}`}>
            {header}
            <button
              type="button"
              role="option"
              id={optionId(idx)}
              aria-selected={idx === highlighted}
              className={`chat-slash-picker-row${idx === highlighted ? " is-active" : ""}`}
              // mousedown (not click) + preventDefault so the composer keeps focus and
              // the row is not rebuilt out from under the pointer before selection.
              onMouseDown={(e) => {
                e.preventDefault();
                onSelect(c);
              }}
              onMouseEnter={() => setHighlighted(idx)}
            >
              <span className="chat-slash-picker-row1">
                <span className="chat-slash-picker-name">
                  {c.kind === "command" ? `/${c.name}` : c.name}
                </span>
                {fromLabel && <span className="chat-slash-picker-from">{fromLabel}</span>}
              </span>
              {c.description && (
                <span className="chat-slash-picker-desc">{c.description}</span>
              )}
            </button>
          </div>
        );
      })}
    </div>
  );
}
