import { isDesktopClient } from "../../../desktop/desktop-context";
import { isRasterImageMime } from "../attachments/attachment-chip";
import type { Message } from "../chat-types";
import { protectedResourceUrl } from "../components/message-image";

export type ChatImageSourceKind = "chat" | "thread";

export interface ChatImageStreamItem {
  /** Normalized relative protected IM image path: `/im/v1/conversations/<cid>/(images|attachments)/<id>`. */
  url: string;
  fileName: string;
  messageId: string;
}

const MARKDOWN_IMAGE_RE = /!\[([^\]]*)\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g;
const FENCED_CODE_BLOCK_RE = /```[\s\S]*?```|~~~[\s\S]*?~~~/g;

/** Normalize a protected in-app image URL to its origin-independent pathname (`/im/v1/conversations/...`). */
export function normalizeProtectedImagePath(
  rawUrl: string,
  conversationId?: string,
): string | null {
  const full = protectedResourceUrl(rawUrl, conversationId);
  if (!full) return null;
  try {
    return new URL(full).pathname;
  } catch {
    return null;
  }
}

function defaultFileNameFromPath(pathname: string): string {
  const segment = pathname.split("/").pop()?.trim();
  return segment || "image";
}

/**
 * Extract all viewable protected raster images in chronological reading order
 * from a single source stream (main chat messages OR a single thread's root + replies).
 *
 * Non-image attachments (Excel, PDF, video, SVG, etc.) are skipped, and attachments
 * also referenced by interactive cards or inline markdown within the same message are
 * deduplicated while preserving multi-image ordering.
 */
export function extractStreamImages(
  messages: readonly Message[],
  conversationId: string,
): ChatImageStreamItem[] {
  const result: ChatImageStreamItem[] = [];
  for (const message of messages) {
    if (!message || !message.id) continue;
    const seenInMessage = new Set<string>();

    if (Array.isArray(message.attachments)) {
      for (const att of message.attachments) {
        if (!att?.url || !isRasterImageMime(att.content_type)) continue;
        const normalizedPath = normalizeProtectedImagePath(att.url, conversationId);
        if (!normalizedPath || seenInMessage.has(normalizedPath)) continue;
        seenInMessage.add(normalizedPath);
        const fileName = att.file_name?.trim() || defaultFileNameFromPath(normalizedPath);
        result.push({
          url: normalizedPath,
          fileName,
          messageId: message.id,
        });
      }
    }

    const rendersMarkdown = !(message.sender?.type === "user" && !message.pa_agent_id);
    if (message.content && rendersMarkdown) {
      const scanContent = message.content.replace(FENCED_CODE_BLOCK_RE, "");
      MARKDOWN_IMAGE_RE.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = MARKDOWN_IMAGE_RE.exec(scanContent)) !== null) {
        const alt = match[1]?.trim() ?? "";
        const rawHref = match[2]?.trim() ?? "";
        if (!rawHref) continue;
        const normalizedPath = normalizeProtectedImagePath(rawHref, conversationId);
        if (!normalizedPath || seenInMessage.has(normalizedPath)) continue;
        seenInMessage.add(normalizedPath);
        result.push({
          url: normalizedPath,
          fileName: alt || defaultFileNameFromPath(normalizedPath),
          messageId: message.id,
        });
      }
    }
  }
  return result;
}

/** Locate the exact index of a clicked image inside the extracted stream sequence. */
export function findClickedImageIndex(
  items: readonly ChatImageStreamItem[],
  clickedUrl: string,
  messageId?: string,
): number {
  const normalizedTarget = normalizeProtectedImagePath(clickedUrl) ?? clickedUrl;
  if (messageId) {
    const exactIdx = items.findIndex(
      (item) => item.messageId === messageId && item.url === normalizedTarget,
    );
    if (exactIdx >= 0) return exactIdx;
  }
  return items.findIndex((item) => item.url === normalizedTarget);
}

/**
 * Determine whether the current Web browser environment qualifies for the desktop
 * browser image viewer (`>= 1024px` desktop layout with fine pointer).
 *
 * Mobile (`< 768px`) and tablet (`< 1024px` or coarse-only pointer) keep existing previews.
 */
export function isDesktopWebImageViewerEligible(): boolean {
  if (typeof window === "undefined") return false;
  if (isDesktopClient()) return false;
  if (window.innerWidth < 1024) return false;
  if (typeof window.matchMedia === "function") {
    const finePointer = window.matchMedia("(any-pointer: fine)");
    if (finePointer && finePointer.media !== "not all" && !finePointer.matches) {
      return false;
    }
  }
  return true;
}
