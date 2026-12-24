import { chatRelayHttp } from "@nano/product-contracts/im-chat-http";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { getDesktopImageViewerState } from "../../../desktop/desktop-api";
import { getDesktopPlatform, isDesktopClient } from "../../../desktop/desktop-context";
import { authFetchJson } from "../../auth/auth-fetch";
import { useAuthStore } from "../../auth/auth-store";
import { getMessageContext, listMessages } from "../chat-api";
import type { Message } from "../chat-types";
import { ChatImageViewerCanvas } from "./chat-image-viewer-canvas";
import {
  clearAllWebImageViewerSnapshots,
  requestWebImageViewerSnapshot,
  subscribeImageViewerInvalidation,
} from "./image-viewer-handoff";
import {
  extractStreamImages,
  findClickedImageIndex,
  normalizeProtectedImagePath,
  type ChatImageStreamItem,
} from "./stream-images";
import type { ImageViewState } from "./zoom-math";

declare global {
  interface Window {
    __CREWDEN_IMAGE_VIEWER_READY__?: boolean;
  }
}

interface StandaloneState {
  status: "loading" | "ready" | "revoked";
  conversationId: string | null;
  items: ChatImageStreamItem[];
  index: number;
  initialView: ImageViewState | null;
}

async function reconstructWebStream(params: {
  conversationId: string;
  sourceKind: "chat" | "thread";
  threadRootMessageId: string | null;
  messageId: string | null;
  imagePath: string | null;
  signal: AbortSignal;
}): Promise<{ items: ChatImageStreamItem[]; index: number } | "revoked"> {
  const { conversationId, sourceKind, threadRootMessageId, messageId, imagePath, signal } = params;
  let messages: Message[] = [];

  try {
    if (sourceKind === "thread" && threadRootMessageId) {
      const req = chatRelayHttp.thread.request({
        params: { conversation_id: conversationId, root_id: threadRootMessageId },
        query: { limit: 100 },
      });
      const page = req.decode(
        await authFetchJson(req.path, { ...req.init, signal, priority: "high" }, "thread"),
      );
      messages = [page.root, ...page.items.map((item) => item.message)];
    } else if (messageId) {
      try {
        const ctx = await getMessageContext(conversationId, messageId, "around", signal);
        messages = ctx.items.flatMap((item) => (item.type === "message" ? [item.message] : []));
      } catch (err) {
        const status = (err as { status?: number })?.status;
        if (status === 401 || status === 403 || status === 404) return "revoked";
        const page = await listMessages(conversationId, { limit: 100, signal });
        messages = page.items.flatMap((item) => (item.type === "message" ? [item.message] : []));
      }
    } else {
      const page = await listMessages(conversationId, { limit: 100, signal });
      messages = page.items.flatMap((item) => (item.type === "message" ? [item.message] : []));
    }
  } catch (err) {
    const status = (err as { status?: number })?.status;
    if (status === 401 || status === 403 || status === 404) return "revoked";
    // On transient network error, fall back to the single target image if valid so user can retry in-place.
    messages = [];
  }

  let items = extractStreamImages(messages, conversationId);
  const normalizedTarget = imagePath ? normalizeProtectedImagePath(imagePath, conversationId) : null;
  let index = normalizedTarget
    ? findClickedImageIndex(items, normalizedTarget, messageId ?? undefined)
    : 0;

  if (index < 0 && normalizedTarget) {
    items = [
      {
        url: normalizedTarget,
        fileName: normalizedTarget.split("/").pop() || "image",
        messageId: messageId || "unknown",
      },
    ];
    index = 0;
  }

  if (items.length === 0) return "revoked";
  return { items, index: Math.max(0, Math.min(items.length - 1, index)) };
}

/**
 * Standalone `/image-viewer` route mounted OUTSIDE `DesktopRouteAttentionLayout`.
 *
 * Serves both:
 * 1. Crewden Desktop independent native Tauri window (`?viewer=<id>` via loopback host store).
 * 2. Desktop Web popped-out window/tab (`BroadcastChannel` snapshot handoff + authenticated API fallback).
 */
export function StandaloneImageViewerPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const viewerIdParam = searchParams.get("viewer")?.trim() ?? "";
  const cidParam = searchParams.get("cid")?.trim() ?? "";
  const sourceParam = searchParams.get("source") === "thread" ? "thread" : "chat";
  const rootParam = searchParams.get("root")?.trim() || null;
  const midParam = searchParams.get("mid")?.trim() || null;
  const imgParam = searchParams.get("img")?.trim() || null;

  const userId = useAuthStore((state) =>
    state.sessionMode === "signed_out" ? null : state.user?.id ?? null,
  );
  const initialUserIdRef = useRef<string | null>(userId);
  const desktop = isDesktopClient();
  const isWindowsDesktop = desktop && getDesktopPlatform() === "win32-x64";

  const [state, setState] = useState<StandaloneState>({
    status: "loading",
    conversationId: cidParam || null,
    items: [],
    index: 0,
    initialView: null,
  });

  const revokeViewer = useCallback(() => {
    clearAllWebImageViewerSnapshots();
    setState((prev) => ({
      ...prev,
      status: "revoked",
      items: [],
      index: 0,
      initialView: null,
    }));
  }, []);

  // Revoke immediately if user signs out or switches accounts while standalone window is open.
  useEffect(() => {
    if (!userId) {
      revokeViewer();
      return;
    }
    if (initialUserIdRef.current === null) {
      initialUserIdRef.current = userId;
      return;
    }
    if (initialUserIdRef.current !== userId) {
      revokeViewer();
    }
  }, [userId, revokeViewer]);

  // Listen for cross-tab conversation invalidation in Web mode.
  useEffect(() => {
    if (desktop) return;
    return subscribeImageViewerInvalidation((revokedCid) => {
      setState((prev) =>
        prev.conversationId === revokedCid
          ? { ...prev, status: "revoked", items: [], index: 0, initialView: null }
          : prev,
      );
    });
  }, [desktop]);

  // Mark readiness and listen for Desktop in-place singleton window reuse events.
  useEffect(() => {
    if (!desktop) return;
    window.__CREWDEN_IMAGE_VIEWER_READY__ = true;
    const onUpdated = (event: Event) => {
      const nextId = (event as CustomEvent<{ viewerId?: string }>).detail?.viewerId?.trim();
      if (nextId) {
        setSearchParams({ viewer: nextId }, { replace: true });
      }
    };
    window.addEventListener("crewden:image-viewer-updated", onUpdated);
    return () => {
      window.__CREWDEN_IMAGE_VIEWER_READY__ = false;
      window.removeEventListener("crewden:image-viewer-updated", onUpdated);
    };
  }, [desktop, setSearchParams]);

  // Load image sequence from Desktop loopback host OR Web BroadcastChannel / API reconstruction.
  useEffect(() => {
    if (!userId) {
      revokeViewer();
      return;
    }
    const controller = new AbortController();
    setState((prev) => ({ ...prev, status: "loading" }));

    void (async () => {
      if (desktop) {
        if (!viewerIdParam) {
          revokeViewer();
          return;
        }
        try {
          const reply = await getDesktopImageViewerState(viewerIdParam);
          if (controller.signal.aborted) return;
          setState({
            status: "ready",
            conversationId: reply.conversation_id,
            items: reply.items.map((item) => ({
              url: item.url,
              fileName: item.file_name,
              messageId: item.message_id,
            })),
            index: Math.max(0, Math.min(reply.items.length - 1, reply.initial_index)),
            initialView: null,
          });
        } catch {
          if (!controller.signal.aborted) {
            revokeViewer();
          }
        }
        return;
      }

      // Desktop Web standalone tab: try instant BroadcastChannel handoff first, then authenticated API fallback.
      if (viewerIdParam) {
        const snap = await requestWebImageViewerSnapshot(viewerIdParam, userId);
        if (controller.signal.aborted) return;
        if (snap && snap.items.length > 0) {
          setState({
            status: "ready",
            conversationId: snap.conversationId,
            items: snap.items,
            index: Math.max(0, Math.min(snap.items.length - 1, snap.initialIndex)),
            initialView: snap.viewState ?? null,
          });
          return;
        }
      }

      if (!cidParam) {
        revokeViewer();
        return;
      }
      const reconstructed = await reconstructWebStream({
        conversationId: cidParam,
        sourceKind: sourceParam,
        threadRootMessageId: rootParam,
        messageId: midParam,
        imagePath: imgParam,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (reconstructed === "revoked") {
        revokeViewer();
        return;
      }
      setState({
        status: "ready",
        conversationId: cidParam,
        items: reconstructed.items,
        index: reconstructed.index,
        initialView: null,
      });
    })();

    return () => controller.abort();
  }, [desktop, userId, viewerIdParam, cidParam, sourceParam, rootParam, midParam, imgParam, revokeViewer]);

  return (
    <ChatImageViewerCanvas
      variant="window"
      hideTitlebar={isWindowsDesktop}
      items={state.items}
      index={state.index}
      revoked={state.status === "revoked"}
      initialView={state.initialView}
      onIndexChange={(nextIndex) => setState((prev) => ({ ...prev, index: nextIndex }))}
      onRevoked={revokeViewer}
    />
  );
}
