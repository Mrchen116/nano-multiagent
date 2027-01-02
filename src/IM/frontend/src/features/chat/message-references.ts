import { getDesktopImOrigin } from "../../desktop/desktop-context";
import { getPublicImBaseUrl } from "../navigation/in-app-im-link";
import type { Conversation, Message } from "./chat-types";

export const MESSAGE_LINK_PLACEHOLDER = "[message-link]";
export const MAX_MESSAGE_REFERENCE_CARDS = 3;

const TRAILING_PUNCTUATION = new Set([
  ".", ",", ";", ":", "!", "?", "'", "\"",
  "。", "，", "；", "：", "！", "？", "、", "”", "’", "》", "）", "】", "」", "』",
]);

const MATCHING_BRACKETS: Record<string, string> = {
  ")": "(",
  "]": "[",
  "}": "{",
};

export interface ExtractedMessageReference {
  conversation_id: string;
  message_id: string;
  thread_root_message_id: string | null;
  canonical_url: string;
  standalone: boolean;
}

export interface MessageReferenceExtraction {
  references: ExtractedMessageReference[];
  foldedLines: number[];
}

interface RawLinkMatch {
  start: number;
  end: number;
  raw: string;
  conversation_id: string;
  message_id: string;
  thread_root_message_id: string | null;
  canonical_url: string;
}

function normalizeOrigin(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/** Return the ordered allowed current-IM origins for link matching, primary first. */
export function getCurrentImOrigins(currentHref?: string, desktopImOrigin?: string | null): string[] {
  const href = currentHref ?? (typeof window !== "undefined" ? window.location.href : "https://im.nanoim.win");
  const desktop = desktopImOrigin !== undefined ? desktopImOrigin : getDesktopImOrigin();
  const primary = normalizeOrigin(getPublicImBaseUrl(href, desktop));
  const current = normalizeOrigin(href);
  const out: string[] = [];
  if (primary) out.push(primary);
  if (current && !out.includes(current)) out.push(current);
  return out.length ? out : ["https://im.nanoim.win"];
}

function buildOriginSet(allowedOrigins: readonly string[]): { primary: string; set: Set<string> } {
  const normalized: string[] = [];
  for (const item of allowedOrigins) {
    const origin = normalizeOrigin(item);
    if (origin && !normalized.includes(origin)) normalized.push(origin);
  }
  return { primary: normalized[0] ?? "https://im.nanoim.win", set: new Set(normalized) };
}

function stripTrailingUrlPunctuation(raw: string): string {
  let end = raw.length;
  while (end > 0) {
    const ch = raw[end - 1]!;
    if (TRAILING_PUNCTUATION.has(ch)) {
      end -= 1;
      continue;
    }
    const open = MATCHING_BRACKETS[ch];
    if (open) {
      let openCount = 0;
      let closeCount = 0;
      for (let i = 0; i < end; i += 1) {
        if (raw[i] === open) openCount += 1;
        else if (raw[i] === ch) closeCount += 1;
      }
      if (closeCount > openCount) {
        end -= 1;
        continue;
      }
    }
    break;
  }
  return raw.slice(0, end);
}

function maskNonBareRegions(line: string): string {
  const chars = line.split("");
  let i = 0;
  while (i < chars.length) {
    if (chars[i] === "`") {
      let tickLen = 1;
      while (i + tickLen < chars.length && chars[i + tickLen] === "`") tickLen += 1;
      const closeIdx = line.indexOf("`".repeat(tickLen), i + tickLen);
      if (closeIdx !== -1) {
        for (let k = i; k < closeIdx + tickLen; k += 1) chars[k] = " ";
        i = closeIdx + tickLen;
        continue;
      }
      i += tickLen;
      continue;
    }
    if (chars[i] === "[") {
      const closeBracket = line.indexOf("]", i + 1);
      if (closeBracket !== -1 && line[closeBracket + 1] === "(") {
        let depth = 1;
        let j = closeBracket + 2;
        while (j < line.length && depth > 0) {
          if (line[j] === "(") depth += 1;
          else if (line[j] === ")") depth -= 1;
          j += 1;
        }
        if (depth === 0) {
          for (let k = i; k < j; k += 1) chars[k] = " ";
          i = j;
          continue;
        }
      }
    }
    i += 1;
  }
  return chars.join("");
}

function parseCandidateUrl(
  rawUrl: string,
  origins: { primary: string; set: Set<string> },
): Omit<RawLinkMatch, "start" | "end" | "raw"> | null {
  let parsed: URL;
  try {
    if (rawUrl.startsWith("/chat/")) {
      parsed = new URL(rawUrl, origins.primary);
    } else {
      parsed = new URL(rawUrl);
      if (parsed.username || parsed.password) return null;
      if (!origins.set.has(parsed.origin)) return null;
    }
  } catch {
    return null;
  }
  const segments = parsed.pathname.split("/").filter(Boolean);
  if (segments.length !== 2 || segments[0] !== "chat") return null;
  let conversationId: string;
  try {
    conversationId = decodeURIComponent(segments[1]!);
  } catch {
    return null;
  }
  if (!conversationId) return null;
  const messageId = parsed.searchParams.get("message_id")?.trim() ?? "";
  if (!messageId) return null;
  const threadRaw = parsed.searchParams.get("thread")?.trim() ?? "";
  const threadRoot = threadRaw || null;
  const query = threadRoot
    ? `thread=${encodeURIComponent(threadRoot)}&message_id=${encodeURIComponent(messageId)}`
    : `message_id=${encodeURIComponent(messageId)}`;
  return {
    conversation_id: conversationId,
    message_id: messageId,
    thread_root_message_id: threadRoot,
    canonical_url: `${origins.primary}/chat/${encodeURIComponent(conversationId)}?${query}`,
  };
}

function findLineMessageLinks(
  line: string,
  origins: { primary: string; set: Set<string> },
): RawLinkMatch[] {
  const masked = maskNonBareRegions(line);
  const matches: RawLinkMatch[] = [];
  const tokenRe = /https?:\/\/[^\s<>]+|(?:^|(?<=[\s(\[{（【「『]))\/chat\/[^\s<>]+/g;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(masked)) !== null) {
    const start = m.index;
    const rawSlice = line.slice(start, start + m[0].length);
    const cleaned = stripTrailingUrlPunctuation(rawSlice);
    if (!cleaned) continue;
    const parsed = parseCandidateUrl(cleaned, origins);
    if (!parsed) continue;
    matches.push({
      start,
      end: start + cleaned.length,
      raw: cleaned,
      ...parsed,
    });
  }
  return matches;
}

function isFenceToggle(line: string, activeFence: string | null): string | null | undefined {
  const trimmed = line.replace(/^\s{0,3}/, "");
  const m = /^(`{3,}|~{3,})/.exec(trimmed);
  if (!m) return undefined;
  const marker = m[1]!;
  if (!activeFence) return marker;
  if (marker[0] === activeFence[0] && marker.length >= activeFence.length && trimmed.slice(marker.length).trim() === "") {
    return null;
  }
  return undefined;
}

/** Extract bounded unique current-IM bare message links matching shared vectors. */
export function extractMessageReferences(
  text: string,
  allowedOrigins: readonly string[] = getCurrentImOrigins(),
  maxCards = MAX_MESSAGE_REFERENCE_CARDS,
): MessageReferenceExtraction {
  const origins = buildOriginSet(allowedOrigins);
  const lines = text.split(/\r?\n/);
  const references: ExtractedMessageReference[] = [];
  const seenKeys = new Set<string>();
  const lineStandaloneKeys: Array<{ lineIndex: number; key: string }> = [];
  let activeFence: string | null = null;

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex]!;
    const fenceNext = isFenceToggle(line, activeFence);
    if (fenceNext !== undefined) {
      activeFence = fenceNext;
      continue;
    }
    if (activeFence !== null) continue;
    const lineMatches = findLineMessageLinks(line, origins);
    if (!lineMatches.length) continue;
    const trimmed = line.trim();
    const isStandaloneLine = lineMatches.length === 1 && trimmed === lineMatches[0]!.raw;
    for (const hit of lineMatches) {
      const key = `${hit.conversation_id}\0${hit.message_id}`;
      if (isStandaloneLine) {
        lineStandaloneKeys.push({ lineIndex, key });
      }
      if (seenKeys.has(key)) continue;
      if (references.length >= maxCards) continue;
      seenKeys.add(key);
      references.push({
        conversation_id: hit.conversation_id,
        message_id: hit.message_id,
        thread_root_message_id: hit.thread_root_message_id,
        canonical_url: hit.canonical_url,
        standalone: isStandaloneLine,
      });
    }
  }

  const foldedLines = lineStandaloneKeys
    .filter((item) => seenKeys.has(item.key))
    .map((item) => item.lineIndex);

  return { references, foldedLines };
}

/** Replace bare current-IM message links with neutral placeholder matching shared vectors. */
export function sanitizeMessagePreviewLinks(
  text: string,
  allowedOrigins: readonly string[] = getCurrentImOrigins(),
): string {
  const origins = buildOriginSet(allowedOrigins);
  const lines = text.split(/\r?\n/);
  const outLines: string[] = [];
  let activeFence: string | null = null;

  for (const line of lines) {
    const fenceNext = isFenceToggle(line, activeFence);
    if (fenceNext !== undefined) {
      activeFence = fenceNext;
      outLines.push(line);
      continue;
    }
    if (activeFence !== null) {
      outLines.push(line);
      continue;
    }
    const hits = findLineMessageLinks(line, origins);
    if (!hits.length) {
      outLines.push(line);
      continue;
    }
    let cursor = 0;
    let replaced = "";
    for (const hit of hits) {
      replaced += line.slice(cursor, hit.start) + MESSAGE_LINK_PLACEHOLDER;
      cursor = hit.end;
    }
    replaced += line.slice(cursor);
    outLines.push(replaced);
  }

  return outLines.join(" ").replace(/\s+/g, " ").trim();
}

/** Localize server placeholder token and any raw current-IM message links for sidebar/card previews. */
export function formatMessagePreviewText(
  text: string,
  localizedLabel: string,
  allowedOrigins: readonly string[] = getCurrentImOrigins(),
): string {
  if (!text) return "";
  const sanitized = text.includes("/chat/") ? sanitizeMessagePreviewLinks(text, allowedOrigins) : text;
  if (!sanitized.includes(MESSAGE_LINK_PLACEHOLDER)) return sanitized;
  return sanitized.split(MESSAGE_LINK_PLACEHOLDER).join(localizedLabel);
}

/** Split visible message text from visually-folded standalone message-link lines while preserving copy URLs. */
export function splitFoldedMessageContent(
  text: string,
  foldedLines: readonly number[],
  allowedOrigins: readonly string[] = getCurrentImOrigins(),
): { visibleText: string; foldedUrls: string[] } {
  if (!foldedLines.length) return { visibleText: text, foldedUrls: [] };
  const foldedSet = new Set(foldedLines);
  const origins = buildOriginSet(allowedOrigins);
  const lines = text.split(/\r?\n/);
  const visibleLines: string[] = [];
  const foldedUrls: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (foldedSet.has(i)) {
      const hits = findLineMessageLinks(line, origins);
      foldedUrls.push(hits[0]?.canonical_url ?? line.trim());
    } else {
      visibleLines.push(line);
    }
  }
  // Drop trailing blank lines left right above folded standalone links.
  while (visibleLines.length > 0 && visibleLines[visibleLines.length - 1]!.trim() === "") {
    visibleLines.pop();
  }
  while (visibleLines.length > 0 && visibleLines[0]!.trim() === "") {
    visibleLines.shift();
  }
  return { visibleText: visibleLines.join("\n"), foldedUrls };
}

/** Return whether a confirmed message is eligible for Copy Link and Forward. */
export function canShareMessage(message: Message): boolean {
  if (message.sender.type === "system") return false;
  if (message.system_notice || message.pa_operation) return false;
  if ((message.credential_requests?.length ?? 0) > 0) return false;
  if (!["completed", "sent", "pending"].includes(message.delivery_status)) return false;
  return Boolean(message.id);
}

/** Only visible member conversations with confirmed write access can receive a new task or message. */
export function isWritableChatTarget(conversation: Conversation): boolean {
  return (
    conversation.can_write === true &&
    !conversation.is_hidden &&
    !conversation.dissolved_at &&
    conversation.is_observer !== true &&
    conversation.is_member !== false
  );
}

/** Forwarding only supports native IM conversations. */
export function isForwardTargetWritable(conversation: Conversation): boolean {
  return isWritableChatTarget(conversation) && !conversation.external_source;
}

/** Return whether forwarding from this source conversation should show the private visibility notice. */
export function isNonPublicSourceConversation(conversation: Conversation): boolean {
  return conversation.type === "direct" || conversation.visibility !== "public";
}

/** Build the canonical shareable URL for a message (preserving thread positioning for replies). */
export function buildCanonicalMessageUrl(
  conversationId: string,
  messageId: string,
  threadRootMessageId?: string | null,
  originOverride?: string,
): string {
  const origin = normalizeOrigin(originOverride) ?? getCurrentImOrigins()[0]!;
  const query = threadRootMessageId
    ? `thread=${encodeURIComponent(threadRootMessageId)}&message_id=${encodeURIComponent(messageId)}`
    : `message_id=${encodeURIComponent(messageId)}`;
  return `${origin}/chat/${encodeURIComponent(conversationId)}?${query}`;
}

/** Compose the forwarded message payload combining optional commentary and canonical URL. */
export function buildForwardMessageContent(canonicalUrl: string, note?: string): string {
  const trimmed = (note ?? "").trim();
  return trimmed ? `${trimmed}\n${canonicalUrl}` : canonicalUrl;
}
