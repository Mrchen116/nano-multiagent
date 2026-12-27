import React from "react";
import { renderInlineEmojiTextSlice } from "../emoji/inline-emoji-text";
import { isExternalUnmappedActor } from "./identity-card-popover";
import { getDesktopImOrigin } from "../../../desktop/desktop-context";
import { getPublicImBaseUrl, resolveInAppImRoute, splitBareUrls } from "../../navigation/in-app-im-link";
import { TaskGraphLink } from "../../tasks/task-graph-link";
import { classifyChatLink, isLabelJustUrl } from "./message-content-policy";
import { AttachmentLink } from "../attachments/attachment-link";
import { protectedResourceUrl } from "./message-image";
import type { Actor } from "../chat-types";
import { useMentionDirectory } from "./mention-directory";
import { parseMentions, mentionNameMap, mentionDisplayName } from "./mention-parser";

export function resolveMentionActor(
  targetId: string,
  displayName: string,
  participants?: Actor[],
): Actor {
  const matched = participants?.find(p => (p.user_id || p.id) === targetId || p.id === targetId);
  return (
    matched ?? {
      type: targetId.startsWith("pa_") || targetId.startsWith("agent:") ? "agent" : "user",
      id: targetId.startsWith("agent:") ? targetId.slice(6) : targetId,
      user_id: targetId,
      display_name: displayName,
    }
  );
}

export function MentionChip({ targetId, displayName, participants, onMentionClick }: {
  targetId: string;
  displayName: string;
  participants?: Actor[];
  onMentionClick?(targetId: string, resolvedDisplayName: string, element: HTMLElement): void;
}) {
  const directory = useMentionDirectory();
  if (displayName === "unknown") {
    const name = directory.get(targetId);
    if (name) return <span className="chat-mention-chip">@{name}</span>;
    return <span className="chat-mention-chip chat-mention-chip--unknown">@unknown</span>;
  }
  const matched = participants?.find(p => (p.user_id || p.id) === targetId || p.id === targetId);
  if (!onMentionClick || (matched && isExternalUnmappedActor(matched))) {
    return <span className="chat-mention-chip" data-target-id={targetId}>@{displayName}</span>;
  }
  return (
    <button type="button" className="chat-mention-chip chat-mention-chip--interactive"
      data-target-id={targetId} aria-haspopup="dialog"
      onClick={event => {
        event.stopPropagation();
        onMentionClick(targetId, displayName, event.currentTarget);
      }}>
      @{displayName}
    </button>
  );
}

/**
 * Render a text segment that may contain inline mention tags and markdown emphasis.
 * bugfix-358: <mention type="agent"|"user" target_id="X"/> tags are rendered as
 * chip elements showing the current display_name from the participants dictionary.
 */
export function renderInlineContent(
  text: string,
  participants: Actor[] | undefined,
  onMentionClick: ((targetId: string, displayName: string, element: HTMLElement) => void) | undefined,
  linkOpensInNewTab: (url: string) => string,
  lang: "zh" | "en",
  enlargeEmoji = false,
): React.ReactNode {
  const participantMap = mentionNameMap(participants);

  const segments = parseMentions(text);
  // Fast path: no mention segments — fall back to markdown-only rendering.
  if (segments.every((s) => s.kind === "text")) {
    return renderInlineMarkdown(text, linkOpensInNewTab, lang, enlargeEmoji);
  }

  return segments.map((seg, idx) => {
    if (seg.kind === "mention") {
      return <MentionChip key={idx} targetId={seg.target_id} displayName={mentionDisplayName(seg.target_id, participantMap)}
        participants={participants} onMentionClick={onMentionClick} />;
    }
    // Text segment: apply inline markdown within it
    return <React.Fragment key={idx}>{renderInlineMarkdown(seg.text, linkOpensInNewTab, lang, false)}</React.Fragment>;
  });
}

function tryParseInlineMarkdownLinkAt(
  text: string,
  start: number,
): { label: string; href: string; nextIndex: number } | null {
  if (text[start] !== "[") return null;
  if (start > 0 && text[start - 1] === "!") return null;

  let label = "";
  let i = start + 1;
  let closedLabel = false;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "[" || ch === "\n" || ch === "\r") return null;
    if (ch === "\\" && i + 1 < text.length) {
      const next = text[i + 1]!;
      if (next === "\\" || next === "[" || next === "]") {
        label += next;
        i += 2;
        continue;
      }
    }
    if (ch === "]") {
      closedLabel = true;
      i += 1;
      break;
    }
    label += ch;
    i += 1;
  }
  if (!closedLabel || !label.trim() || text[i] !== "(") return null;

  i += 1;
  const hrefStart = i;
  let parenDepth = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (/\s/.test(ch)) return null;
    if (ch === "(") {
      parenDepth += 1;
      i += 1;
      continue;
    }
    if (ch === ")") {
      if (parenDepth === 0) {
        const href = text.slice(hrefStart, i);
        if (!href) return null;
        return { label, href, nextIndex: i + 1 };
      }
      parenDepth -= 1;
      i += 1;
      continue;
    }
    i += 1;
  }
  return null;
}

function isRenderableHumanMarkdownHref(href: string, desktopImOrigin: string | null): boolean {
  if (protectedResourceUrl(href)) return true;
  if (resolveInAppImRoute(href, window.location.href, desktopImOrigin) !== null) return true;
  if (/^https?:\/\/[^/\s]+/i.test(href)) {
    return classifyChatLink(href, window.location.href, desktopImOrigin) !== "unsupported";
  }
  return false;
}

function renderInlineLinkElement(
  label: string,
  href: string,
  key: string,
  linkOpensInNewTab: (url: string) => string,
  desktopImOrigin: string | null,
) {
  if (protectedResourceUrl(href)) {
    return <AttachmentLink key={key} href={href}>{label}</AttachmentLink>;
  }
  const disposition = classifyChatLink(href, window.location.href, desktopImOrigin);
  if (disposition === "unsupported") {
    return <span key={key} className="im-md-link-unsupported">{label}</span>;
  }
  const isExternal = disposition === "external";
  const publicBase = getPublicImBaseUrl(window.location.href, desktopImOrigin);
  const isNamedExternal =
    isExternal &&
    !isLabelJustUrl(label, href, window.location.href) &&
    !isLabelJustUrl(label, href, publicBase);
  return (
    <TaskGraphLink
      key={key}
      href={href}
      target={isExternal ? "_blank" : undefined}
      rel={isExternal ? "noopener noreferrer" : undefined}
      className={`im-md-link ${isExternal ? "im-md-link--external" : ""}`}
      aria-label={isExternal ? linkOpensInNewTab(label || href) : undefined}
    >
      {label}
      {isNamedExternal && <span className="im-md-link-indicator" aria-hidden="true" />}
    </TaskGraphLink>
  );
}

function renderInlineBareUrls(
  text: string,
  keyPrefix: string,
  linkOpensInNewTab: (url: string) => string,
  desktopImOrigin: string | null,
  lang: "zh" | "en",
  enlargeEmoji = false,
) {
  if (!text.includes("://")) {
    return <span key={keyPrefix}>{renderInlineEmojiTextSlice(text, keyPrefix, lang, enlargeEmoji)}</span>;
  }
  const segments = splitBareUrls(text);
  if (segments.length === 1 && segments[0]?.kind === "text") {
    return <span key={keyPrefix}>{renderInlineEmojiTextSlice(text, keyPrefix, lang, enlargeEmoji)}</span>;
  }
  return segments.map((seg, i) => {
    const key = `${keyPrefix}-${i}`;
    if (seg.kind === "text") {
      return <React.Fragment key={key}>{renderInlineEmojiTextSlice(seg.text, key, lang, false)}</React.Fragment>;
    }
    return renderInlineLinkElement(seg.url, seg.url, key, linkOpensInNewTab, desktopImOrigin);
  });
}

function renderInlineTextWithLinks(
  text: string,
  keyPrefix: string,
  linkOpensInNewTab: (url: string) => string,
  lang: "zh" | "en",
) {
  const desktopImOrigin = getDesktopImOrigin();
  if (!text.includes("](")) {
    return renderInlineBareUrls(text, keyPrefix, linkOpensInNewTab, desktopImOrigin, lang, false);
  }
  const nodes: React.ReactNode[] = [];
  let plainStart = 0;
  let i = 0;
  let partIdx = 0;

  const flushPlain = (end: number) => {
    if (end <= plainStart) return;
    const chunk = text.slice(plainStart, end);
    nodes.push(
      <React.Fragment key={`${keyPrefix}-p-${partIdx++}`}>
        {renderInlineBareUrls(chunk, `${keyPrefix}-u-${partIdx}`, linkOpensInNewTab, desktopImOrigin, lang, false)}
      </React.Fragment>,
    );
  };

  while (i < text.length) {
    if (text[i] === "[") {
      const parsed = tryParseInlineMarkdownLinkAt(text, i);
      if (parsed && isRenderableHumanMarkdownHref(parsed.href, desktopImOrigin)) {
        flushPlain(i);
        nodes.push(
          renderInlineLinkElement(
            parsed.label,
            parsed.href,
            `${keyPrefix}-l-${partIdx++}`,
            linkOpensInNewTab,
            desktopImOrigin,
          ),
        );
        i = parsed.nextIndex;
        plainStart = i;
        continue;
      }
    }
    i += 1;
  }
  flushPlain(text.length);
  return nodes;
}

function renderInlineMarkdown(
  text: string,
  linkOpensInNewTab: (url: string) => string,
  lang: "zh" | "en",
  enlargeEmoji = false,
) {
  const desktopImOrigin = getDesktopImOrigin();
  const nodes: React.ReactNode[] = [];
  let plainStart = 0;
  let i = 0;
  let partIdx = 0;

  const flushPlain = (end: number) => {
    if (end <= plainStart) return;
    const chunk = text.slice(plainStart, end);
    const useLarge = enlargeEmoji && plainStart === 0 && end === text.length;
    nodes.push(
      <React.Fragment key={`t-${partIdx++}`}>
        {renderInlineBareUrls(chunk, `u-${partIdx}`, linkOpensInNewTab, desktopImOrigin, lang, useLarge)}
      </React.Fragment>,
    );
  };

  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "`") {
      const close = text.indexOf("`", i + 1);
      if (close > i + 1) {
        flushPlain(i);
        nodes.push(<code key={`c-${partIdx++}`}>{text.slice(i + 1, close)}</code>);
        i = close + 1;
        plainStart = i;
        continue;
      }
    } else if (ch === "*" && text[i + 1] === "*") {
      const close = text.indexOf("**", i + 2);
      if (close > i + 2 && !text.slice(i + 2, close).includes("*")) {
        flushPlain(i);
        nodes.push(
          <strong key={`b-${partIdx++}`}>
            {renderInlineTextWithLinks(text.slice(i + 2, close), `bi-${partIdx}`, linkOpensInNewTab, lang)}
          </strong>,
        );
        i = close + 2;
        plainStart = i;
        continue;
      }
    } else if (ch === "[") {
      const parsed = tryParseInlineMarkdownLinkAt(text, i);
      if (parsed && isRenderableHumanMarkdownHref(parsed.href, desktopImOrigin)) {
        flushPlain(i);
        nodes.push(
          renderInlineLinkElement(
            parsed.label,
            parsed.href,
            `l-${partIdx++}`,
            linkOpensInNewTab,
            desktopImOrigin,
          ),
        );
        i = parsed.nextIndex;
        plainStart = i;
        continue;
      }
    }
    i += 1;
  }
  flushPlain(text.length);
  return nodes;
}
