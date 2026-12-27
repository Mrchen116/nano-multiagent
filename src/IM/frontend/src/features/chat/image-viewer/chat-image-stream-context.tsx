import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  DesktopApiError,
  invalidateDesktopImageViewer,
  openDesktopImageViewer,
} from "../../../desktop/desktop-api";
import {
  getDesktopBootContext,
  getDesktopCapability,
  isDesktopClient,
} from "../../../desktop/desktop-context";
import { useAuthStore } from "../../auth/auth-store";
import type { Message } from "../chat-types";
import { ChatImageViewerCanvas } from "./chat-image-viewer-canvas";
import {
  broadcastImageViewerConversationInvalidated,
  buildStandaloneImageViewerUrl,
  clearAllWebImageViewerSnapshots,
  createWebViewerId,
  registerWebImageViewerSnapshot,
} from "./image-viewer-handoff";
import {
  extractStreamImages,
  findClickedImageIndex,
  isDesktopWebImageViewerEligible,
  normalizeProtectedImagePath,
  type ChatImageSourceKind,
  type ChatImageStreamItem,
} from "./stream-images";
import type { ImageViewState } from "./zoom-math";

export interface ChatImageStreamContextValue {
  /** Try to open a clicked protected chat image in the Desktop native window or Desktop Web Lightbox.
   *  Returns true if handled by the standalone viewer; false to let mobile/tablet fall back to legacy preview.
   */
  openImage(input: { url: string; fileName: string; messageId?: string; triggerEl?: HTMLElement | null }): boolean;
}

const ChatImageStreamContext = createContext<ChatImageStreamContextValue | null>(null);

/** Read the nearest chat/thread image stream context, or `null` outside eligible message lists. */
export function useOptionalChatImageStream(): ChatImageStreamContextValue | null {
  return useContext(ChatImageStreamContext);
}

/** Explicitly opt out of the chat image stream viewer (used around tool cards and composer drafts). */
export function ChatImageStreamBoundaryReset({ children }: { children: React.ReactNode }) {
  return <ChatImageStreamContext.Provider value={null}>{children}</ChatImageStreamContext.Provider>;
}

interface ActiveLightboxState {
  conversationId: string;
  sourceKind: ChatImageSourceKind;
  threadRootMessageId: string | null;
  items: ChatImageStreamItem[];
  index: number;
  revoked: boolean;
  popupBlocked: boolean;
}

export interface ChatImageStreamProviderProps {
  conversationId: string;
  sourceKind: ChatImageSourceKind;
  threadRootMessageId?: string | null;
  messages: readonly Message[];
  children: React.ReactNode;
}

/**
 * Provide source-stream-scoped image viewing (`chat` or `thread`) for Desktop & Desktop Web.
 *
 * - Crewden Desktop: opens/reuses the independent native Tauri `image-viewer` window without
 *   touching `ArtifactWorkspace`.
 * - Desktop Web (`>= 1024px` fine pointer): opens the in-page `ChatImageLightbox` without
 *   touching `ArtifactWorkspace`, with on-demand pop-out to `/image-viewer` and popup-block fallback.
 * - Mobile / tablet Web: returns `false` so existing preview paths stay untouched.
 */
/**
 * Persistent authenticated-shell bridge that propagates `im:conversation-invalidated`
 * to the Desktop native `image-viewer` window and Web `/image-viewer` tabs even when
 * the main window has navigated away from `/chat/:id` (e.g. to `/tasks` or `/settings`).
 * Mounted once in `App` so multiple stream providers never emit duplicate invalidations.
 */
/** Track whether the running legacy Desktop shell lacks `/desktop/v1/image-viewer/*` (405/404), scoped to the active boot context. */
let desktopImageViewerUnsupportedScope: string | null = null;

function currentDesktopBootScope(): string | null {
  const boot = typeof getDesktopBootContext === "function" ? getDesktopBootContext() : null;
  if (!boot) return null;
  const cap = boot.capabilities?.imageViewer;
  return `${boot.storageKey ?? ""}|${boot.imOrigin}|${boot.contextEpoch}|${cap === undefined ? "u" : String(cap)}`;
}

/** Reset the cached legacy-shell capability probe state inside tests. */
export function resetDesktopImageViewerCapabilityCacheForTest(): void {
  desktopImageViewerUnsupportedScope = null;
}

function classifyDesktopImageViewerError(error: unknown): { fallback: boolean; markUnsupported: boolean } {
  if (error instanceof DesktopApiError) {
    // Auth revocation (401/403) or any 409 session/context conflict (both client-side `desktop_session_changed`
    // and host-side `handle_image_viewer_open` stale-epoch 409 without a `code` field) must never open Lightbox.
    if (error.status === 401 || error.status === 403 || error.status === 409) {
      return { fallback: false, markUnsupported: false };
    }
    // Axum 0.7 `.fallback(get(...))` on pre-feat-1154 shells returns 405 Method Not Allowed for POST.
    if (error.status === 404 || error.status === 405) {
      return { fallback: true, markUnsupported: true };
    }
    return { fallback: true, markUnsupported: false };
  }
  return { fallback: true, markUnsupported: false };
}

function shouldSkipNativeDesktopImageViewer(): boolean {
  if (typeof getDesktopCapability === "function" && getDesktopCapability("imageViewer") === false) {
    return true;
  }
  const scope = currentDesktopBootScope();
  return scope !== null && desktopImageViewerUnsupportedScope === scope;
}

export function ChatImageInvalidationBridge() {
  useEffect(() => {
    const onInvalidated = (event: Event) => {
      const revokedId = (event as CustomEvent<string>).detail;
      if (typeof revokedId !== "string" || !revokedId) return;
      if (isDesktopClient()) {
        if (!shouldSkipNativeDesktopImageViewer()) {
          void invalidateDesktopImageViewer(revokedId).catch(() => {});
        }
      } else {
        broadcastImageViewerConversationInvalidated(revokedId);
      }
    };
    window.addEventListener("im:conversation-invalidated", onInvalidated);
    return () => window.removeEventListener("im:conversation-invalidated", onInvalidated);
  }, []);
  return null;
}

export function ChatImageStreamProvider({
  conversationId,
  sourceKind,
  threadRootMessageId = null,
  messages,
  children,
}: ChatImageStreamProviderProps) {
  const userId = useAuthStore((state) =>
    state.sessionMode === "signed_out" ? null : state.user?.id ?? null,
  );
  const items = useMemo(
    () => extractStreamImages(messages, conversationId),
    [messages, conversationId],
  );
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const [lightbox, setLightbox] = useState<ActiveLightboxState | null>(null);
  const returnFocusElRef = useRef<HTMLElement | null>(null);
  const mountedRef = useRef(true);
  const activeScopeRef = useRef({ conversationId, userId });
  activeScopeRef.current = { conversationId, userId };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const closeLightbox = useCallback(() => {
    setLightbox(null);
    const trigger = returnFocusElRef.current;
    returnFocusElRef.current = null;
    if (trigger && trigger.isConnected) {
      trigger.focus({ preventScroll: true });
    }
  }, []);

  // Clear Lightbox and module-level handoff snapshots on logout or account switch.
  const prevUserIdRef = useRef<string | null>(userId);
  useEffect(() => {
    if (prevUserIdRef.current !== userId) {
      prevUserIdRef.current = userId;
      clearAllWebImageViewerSnapshots();
      setLightbox(null);
    }
  }, [userId]);

  // Close local in-page Lightbox immediately when its source conversation is invalidated.
  useEffect(() => {
    const onInvalidated = (event: Event) => {
      const revokedId = (event as CustomEvent<string>).detail;
      if (typeof revokedId !== "string" || !revokedId) return;
      setLightbox((prev) => (prev && prev.conversationId === revokedId ? null : prev));
    };
    window.addEventListener("im:conversation-invalidated", onInvalidated);
    return () => window.removeEventListener("im:conversation-invalidated", onInvalidated);
  }, []);

  const openImage = useCallback(
    (input: { url: string; fileName: string; messageId?: string; triggerEl?: HTMLElement | null }): boolean => {
      const desktop = isDesktopClient();
      if (!desktop && !isDesktopWebImageViewerEligible()) {
        return false;
      }
      const normalizedPath = normalizeProtectedImagePath(input.url, conversationId);
      if (!normalizedPath) return false;

      let streamItems = itemsRef.current;
      let initialIndex = findClickedImageIndex(streamItems, normalizedPath, input.messageId);
      if (initialIndex < 0) {
        // Fallback single-item sequence if the message is still hydrating or came from a non-standard block.
        streamItems = [
          {
            url: normalizedPath,
            fileName: input.fileName.trim() || "image",
            messageId: input.messageId || "unknown",
          },
        ];
        initialIndex = 0;
      }

      const openInPageLightbox = () => {
        returnFocusElRef.current = input.triggerEl ?? (document.activeElement as HTMLElement | null);
        setLightbox({
          conversationId,
          sourceKind,
          threadRootMessageId: sourceKind === "thread" ? threadRootMessageId : null,
          items: streamItems,
          index: initialIndex,
          revoked: false,
          popupBlocked: false,
        });
      };

      if (desktop) {
        if (shouldSkipNativeDesktopImageViewer()) {
          openInPageLightbox();
          return true;
        }
        const capturedUserId = activeScopeRef.current.userId;
        const capturedConversationId = conversationId;
        const capturedBootScope = currentDesktopBootScope();
        void openDesktopImageViewer({
          conversation_id: conversationId,
          source_kind: sourceKind,
          thread_root_message_id: sourceKind === "thread" ? threadRootMessageId : null,
          items: streamItems.map((item) => ({
            url: item.url,
            file_name: item.fileName,
            message_id: item.messageId,
          })),
          initial_index: initialIndex,
        }).catch((error) => {
          const { fallback, markUnsupported } = classifyDesktopImageViewerError(error);
          if (
            markUnsupported &&
            capturedBootScope !== null &&
            (typeof getDesktopCapability !== "function" || getDesktopCapability("imageViewer") !== true)
          ) {
            desktopImageViewerUnsupportedScope = capturedBootScope;
          }
          if (
            fallback &&
            mountedRef.current &&
            activeScopeRef.current.conversationId === capturedConversationId &&
            activeScopeRef.current.userId === capturedUserId
          ) {
            openInPageLightbox();
          }
        });
        return true;
      }

      openInPageLightbox();
      return true;
    },
    [conversationId, sourceKind, threadRootMessageId],
  );

  const handlePopOut = useCallback(
    (currentView: ImageViewState) => {
      if (!lightbox || lightbox.revoked || !userId) return;
      const activeItem = lightbox.items[lightbox.index];
      if (!activeItem) return;

      const viewerId = createWebViewerId();
      registerWebImageViewerSnapshot({
        viewerId,
        userId,
        conversationId: lightbox.conversationId,
        sourceKind: lightbox.sourceKind,
        threadRootMessageId: lightbox.threadRootMessageId,
        items: lightbox.items,
        initialIndex: lightbox.index,
        viewState: currentView,
      });

      const targetUrl = buildStandaloneImageViewerUrl({
        viewerId,
        conversationId: lightbox.conversationId,
        sourceKind: lightbox.sourceKind,
        threadRootMessageId: lightbox.threadRootMessageId,
        messageId: activeItem.messageId,
        imagePath: activeItem.url,
      });

      const opened = window.open(
        targetUrl,
        `crewden-image-viewer-${viewerId}`,
        "popup=yes,width=900,height=640,resizable=yes",
      );
      if (!opened) {
        setLightbox((prev) => (prev ? { ...prev, popupBlocked: true } : null));
        return;
      }
      opened.focus?.();
      closeLightbox();
    },
    [lightbox, userId, closeLightbox],
  );

  const value = useMemo<ChatImageStreamContextValue>(() => ({ openImage }), [openImage]);

  return (
    <ChatImageStreamContext.Provider value={value}>
      {children}
      {lightbox &&
        typeof document !== "undefined" &&
        createPortal(
          <ChatImageViewerCanvas
            variant="lightbox"
            items={lightbox.items}
            index={lightbox.index}
            revoked={lightbox.revoked}
            popupBlocked={lightbox.popupBlocked}
            onIndexChange={(nextIndex) =>
              setLightbox((prev) => (prev ? { ...prev, index: nextIndex } : null))
            }
            onClose={closeLightbox}
            onPopOut={isDesktopClient() ? undefined : handlePopOut}
            onRevoked={() =>
              setLightbox((prev) => (prev ? { ...prev, revoked: true, items: [], popupBlocked: false } : null))
            }
          />,
          document.body,
        )}
    </ChatImageStreamContext.Provider>
  );
}
