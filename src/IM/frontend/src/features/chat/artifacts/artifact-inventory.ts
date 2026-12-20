import type { Message, TimelineItem, ToolCall } from "../chat-types";
import {
  baseNameFromPath,
  canonicalArtifactKey,
  classifyArtifactKind,
  type ArtifactSource,
  type ConversationArtifactItem,
} from "./artifact-types";

const FILE_URL_RE = /file:\/\/[^\s)\]>'"]+/gi;

interface MessageArtifactCacheEntry {
  content: string;
  toolCalls: Message["tool_calls"];
  attachments: Message["attachments"];
  conversationId: string;
  includeDesktopWorkspace: boolean;
  ownerAgentId: string | null;
  items: readonly ConversationArtifactItem[];
}

const messageArtifactCache = new WeakMap<Message, MessageArtifactCacheEntry>();

function extractToolPaths(call: ToolCall): string[] {
  const out: string[] = [];
  const push = (v: unknown) => {
    if (typeof v === "string" && v.trim()) out.push(v.trim());
  };
  const detail = call.detail as Record<string, unknown> | undefined;
  const view = (detail?.native_view as Record<string, unknown> | undefined) ?? {};
  const pending = (detail?.native_call as Record<string, unknown> | undefined) ?? {};
  const input = (call.input && typeof call.input === "object" ? call.input : {}) as Record<string, unknown>;

  push(view.path);
  push(pending.path);
  push(input.file_path);
  push(input.path);
  if (Array.isArray(view.diffs)) {
    for (const d of view.diffs) {
      if (d && typeof d === "object") push((d as Record<string, unknown>).path);
    }
  }
  if (Array.isArray(view.files)) {
    for (const f of view.files) {
      if (f && typeof f === "object") push((f as Record<string, unknown>).path);
    }
  }
  return out;
}

function getMessageArtifacts(
  msg: Message,
  conversationId: string,
  includeDesktopWorkspace: boolean,
  ownerAgentId: string | null,
): readonly ConversationArtifactItem[] {
  const cached = messageArtifactCache.get(msg);
  if (
    cached &&
    cached.content === msg.content &&
    cached.toolCalls === msg.tool_calls &&
    cached.attachments === msg.attachments &&
    cached.conversationId === conversationId &&
    cached.includeDesktopWorkspace === includeDesktopWorkspace &&
    cached.ownerAgentId === ownerAgentId
  ) {
    return cached.items;
  }

  const localSeen = new Set<string>();
  const localItems: ConversationArtifactItem[] = [];
  const addLocal = (
    source: ArtifactSource,
    title: string,
    contentType?: string | null,
    subtitle?: string,
  ) => {
    const key = canonicalArtifactKey(source);
    if (localSeen.has(key)) return;
    localSeen.add(key);
    localItems.push({
      key,
      title,
      subtitle,
      artifactKind: classifyArtifactKind(title, contentType),
      source,
      messageId: msg.id,
      createdAt: msg.created_at,
    });
  };

  // 1. IM attachments (images, videos, documents, code, html, etc.)
  if (Array.isArray(msg.attachments)) {
    for (const att of msg.attachments) {
      if (!att?.url) continue;
      const name = att.file_name?.trim() || baseNameFromPath(att.url);
      addLocal(
        {
          kind: "im_attachment",
          href: att.url,
          fileName: name,
          contentType: att.content_type ?? null,
          conversationId,
          messageId: msg.id,
          ...(msg.thread_root_message_id ? { threadRootMessageId: msg.thread_root_message_id } : {}),
        },
        name,
        att.content_type,
      );
    }
  }

  // 2. Desktop authorized local workspace files (file:// links & tool call paths)
  if (includeDesktopWorkspace && ownerAgentId) {
    if (msg.content) {
      for (const match of msg.content.matchAll(FILE_URL_RE)) {
        const rawUrl = match[0].replace(/[.,;:!?]+$/, "");
        const name = baseNameFromPath(rawUrl);
        addLocal(
          {
            kind: "desktop_workspace",
            agentId: ownerAgentId,
            path: rawUrl,
            fileName: name,
            conversationId,
          },
          name,
          null,
          rawUrl,
        );
      }
    }
    const toolCalls: ToolCall[] = msg.tool_calls ?? [];
    for (const call of toolCalls) {
      if (call.status === "failed") continue;
      for (const p of extractToolPaths(call)) {
        const name = baseNameFromPath(p);
        addLocal(
          {
            kind: "desktop_workspace",
            agentId: ownerAgentId,
            path: p,
            fileName: name,
            conversationId,
          },
          name,
          null,
          p,
        );
      }
    }
  }

  messageArtifactCache.set(msg, {
    content: msg.content,
    toolCalls: msg.tool_calls,
    attachments: msg.attachments,
    conversationId,
    includeDesktopWorkspace,
    ownerAgentId,
    items: localItems,
  });
  return localItems;
}

/** Collect a deduplicated reverse-chronological inventory of IM attachments and Desktop local workspace files. */
export function extractConversationArtifacts(
  timeline: readonly TimelineItem[],
  options: {
    conversationId: string;
    isDesktop: boolean;
    localAgentIds: ReadonlySet<string>;
  },
): ConversationArtifactItem[] {
  const seen = new Set<string>();
  const items: ConversationArtifactItem[] = [];

  // Walk newest-first so recently discussed files appear at the top.
  for (let i = timeline.length - 1; i >= 0; i -= 1) {
    const entry = timeline[i];
    if (!entry || entry.type !== "message") continue;
    const msg = entry.message;
    const ownerAgentId = msg.pa_agent_id ?? (msg.sender.type === "agent" ? msg.sender.id : null);
    const includeDesktopWorkspace = Boolean(
      options.isDesktop && ownerAgentId && options.localAgentIds.has(ownerAgentId),
    );
    const candidates = getMessageArtifacts(
      msg,
      options.conversationId,
      includeDesktopWorkspace,
      ownerAgentId,
    );
    for (const item of candidates) {
      if (seen.has(item.key)) continue;
      seen.add(item.key);
      items.push(item);
    }
  }

  return items;
}
