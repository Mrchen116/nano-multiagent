import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDesktopBootContextForTest } from "../../../desktop/desktop-context";
import { useAuthStore } from "../../auth/auth-store";
import { MessageImage } from "../components/message-image";
import type { Message } from "../chat-types";
import {
  ChatImageInvalidationBridge,
  ChatImageStreamBoundaryReset,
  ChatImageStreamProvider,
  resetDesktopImageViewerCapabilityCacheForTest,
} from "./chat-image-stream-context";
import { DesktopApiError } from "../../../desktop/desktop-api";
import { clearAllWebImageViewerSnapshots } from "./image-viewer-handoff";

vi.mock("../../../desktop/desktop-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../desktop/desktop-api")>();
  return {
    ...actual,
    openDesktopImageViewer: vi.fn().mockResolvedValue({ ok: true, viewer_id: "v_desktop_1" }),
    invalidateDesktopImageViewer: vi.fn().mockResolvedValue(undefined),
  };
});

import * as desktopApi from "../../../desktop/desktop-api";

const PNG_BLOB = new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });

function makeMessage(id: string, attachments: Message["attachments"]): Message {
  return {
    id,
    conversation_id: "conv_1",
    sender: { id: "u1", type: "user", display_name: "Alice" },
    content: "",
    created_at: "2026-12-24T00:00:00Z",
    attachments,
  } as Message;
}

describe("ChatImageStreamProvider & Lightbox / Desktop integration", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let createObjectUrlSpy: ReturnType<typeof vi.spyOn>;
  let revokeObjectUrlSpy: ReturnType<typeof vi.spyOn>;
  let originalInnerWidth: number;
  let originalMatchMedia: typeof window.matchMedia;

  beforeEach(() => {
    originalInnerWidth = window.innerWidth;
    originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true });
    window.matchMedia = vi.fn().mockReturnValue({
      matches: true,
      media: "(any-pointer: fine)",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }) as unknown as typeof window.matchMedia;
    setDesktopBootContextForTest(null);
    resetDesktopImageViewerCapabilityCacheForTest();
    clearAllWebImageViewerSnapshots();
    useAuthStore.setState({
      accessToken: "tok_1",
      user: { id: "user_1", username: "alice", display_name: "Alice" } as never,
      hydrated: true,
    });
    fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(new Response(PNG_BLOB, { status: 200, headers: { "content-type": "image/png" } })),
    );
    vi.stubGlobal("fetch", fetchMock);
    let seq = 0;
    createObjectUrlSpy = vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:test-${++seq}`);
    revokeObjectUrlSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  });

  afterEach(() => {
    Object.defineProperty(window, "innerWidth", { value: originalInnerWidth, configurable: true });
    window.matchMedia = originalMatchMedia;
    setDesktopBootContextForTest(null);
    resetDesktopImageViewerCapabilityCacheForTest();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("opens in-page Lightbox on Desktop Web, navigates without wrap-around, handles blocked popout, and revokes on invalidation", async () => {
    const messages = [
      makeMessage("m1", [
        { url: "/im/v1/conversations/conv_1/attachments/img_a", file_name: "north.png", content_type: "image/png" },
      ]),
      makeMessage("m2", [
        { url: "/im/v1/conversations/conv_1/attachments/sheet_1", file_name: "report.xlsx", content_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
      ]),
      makeMessage("m3", [
        { url: "/im/v1/conversations/conv_1/attachments/img_b", file_name: "south.png", content_type: "image/png" },
        { url: "/im/v1/conversations/conv_1/attachments/img_c", file_name: "east.png", content_type: "image/png" },
      ]),
    ];

    render(
      <ChatImageStreamProvider conversationId="conv_1" sourceKind="chat" messages={messages}>
        <MessageImage src="/im/v1/conversations/conv_1/attachments/img_b" alt="south.png" messageId="m3" />
      </ChatImageStreamProvider>,
    );

    const thumbBtn = await screen.findByRole("button", { name: /south\.png/i });
    fireEvent.click(thumbBtn);

    expect(await screen.findByTestId("chat-image-lightbox")).toBeTruthy();
    expect(screen.getByTestId("chat-image-filename").textContent).toBe("south.png");
    expect(screen.getByTestId("chat-image-counter").textContent).toBe("2 / 3");

    // ArrowLeft -> north.png (1 / 3), prev button disabled (no wrap)
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(screen.getByTestId("chat-image-filename").textContent).toBe("north.png");
    expect(screen.getByTestId("chat-image-counter").textContent).toBe("1 / 3");
    expect((screen.getByTestId("chat-image-prev") as HTMLButtonElement).disabled).toBe(true);

    // ArrowRight twice -> south.png -> east.png (3 / 3), next button disabled
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByTestId("chat-image-filename").textContent).toBe("east.png");
    expect(screen.getByTestId("chat-image-counter").textContent).toBe("3 / 3");
    expect((screen.getByTestId("chat-image-next") as HTMLButtonElement).disabled).toBe(true);

    // Blocked window.open keeps Lightbox open on east.png and displays inline blocked notice + retry
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);
    fireEvent.click(screen.getByTestId("chat-image-popout"));
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("chat-image-blocked-notice")).toBeTruthy();
    expect(screen.getByTestId("chat-image-filename").textContent).toBe("east.png");

    // Revocation immediately closes in-page Lightbox dialog and revokes blob URLs
    window.dispatchEvent(new CustomEvent("im:conversation-invalidated", { detail: "conv_1" }));
    await waitFor(() => expect(screen.queryByTestId("chat-image-lightbox")).toBeNull());
    expect(createObjectUrlSpy).toHaveBeenCalled();
    expect(revokeObjectUrlSpy).toHaveBeenCalled();
  });

  it("propagates im:conversation-invalidated from app shell even when no chat stream provider is mounted", async () => {
    setDesktopBootContextForTest({
      imOrigin: "http://127.0.0.1:19154",
      contextEpoch: 3,
      platform: "darwin-arm64",
      seedReady: true,
      seedError: null,
      hostLogPath: "/tmp/host.log",
      pendingServerSwitch: null,
      deepLinkError: null,
      hasStoredSession: true,
      cachedUser: null,
      workspaceMode: "remote",
      storageKey: "http://127.0.0.1:19154",
      soloAvailable: false,
      soloStartupState: "ready",
      soloStartupError: null,
      lastRemoteImOrigin: null,
    });
    vi.mocked(desktopApi.invalidateDesktopImageViewer).mockClear();

    render(<ChatImageInvalidationBridge />);
    window.dispatchEvent(new CustomEvent("im:conversation-invalidated", { detail: "conv_away" }));
    await waitFor(() => {
      expect(desktopApi.invalidateDesktopImageViewer).toHaveBeenCalledTimes(1);
      expect(desktopApi.invalidateDesktopImageViewer).toHaveBeenCalledWith("conv_away");
    });
  });

  it("preserves open Lightbox during offline_cached transient state instead of falsely revoking", async () => {
    const messages = [
      makeMessage("m1", [
        { url: "/im/v1/conversations/conv_1/attachments/img_a", file_name: "a.png", content_type: "image/png" },
      ]),
    ];

    render(
      <ChatImageStreamProvider conversationId="conv_1" sourceKind="chat" messages={messages}>
        <MessageImage src="/im/v1/conversations/conv_1/attachments/img_a" alt="a.png" messageId="m1" />
      </ChatImageStreamProvider>,
    );

    fireEvent.click(await screen.findByRole("button", { name: /a\.png/i }));
    expect(await screen.findByTestId("chat-image-lightbox")).toBeTruthy();

    // Entering offline_cached clears accessToken while keeping cached user -> must NOT clear Lightbox
    useAuthStore.setState({ accessToken: null, sessionMode: "offline_cached" });
    expect(screen.getByTestId("chat-image-lightbox")).toBeTruthy();
    expect(screen.queryByTestId("chat-image-revoked")).toBeNull();
  });

  it("routes Desktop clicks directly to openDesktopImageViewer with source stream items", async () => {
    setDesktopBootContextForTest({
      imOrigin: "http://127.0.0.1:19154",
      contextEpoch: 3,
      platform: "darwin-arm64",
      seedReady: true,
      seedError: null,
      hostLogPath: "/tmp/host.log",
      pendingServerSwitch: null,
      deepLinkError: null,
      hasStoredSession: true,
      cachedUser: null,
      workspaceMode: "remote",
      storageKey: "http://127.0.0.1:19154",
      soloAvailable: false,
      soloStartupState: "ready",
      soloStartupError: null,
      lastRemoteImOrigin: null,
    });
    const messages = [
      makeMessage("m1", [
        { url: "/im/v1/conversations/conv_1/attachments/img_a", file_name: "a.png", content_type: "image/png" },
      ]),
    ];

    render(
      <ChatImageStreamProvider conversationId="conv_1" sourceKind="chat" messages={messages}>
        <MessageImage src="/im/v1/conversations/conv_1/attachments/img_a" alt="a.png" messageId="m1" />
      </ChatImageStreamProvider>,
    );

    const thumbBtn = await screen.findByRole("button", { name: /a\.png/i });
    fireEvent.click(thumbBtn);

    await waitFor(() => {
      expect(desktopApi.openDesktopImageViewer).toHaveBeenCalledWith({
        conversation_id: "conv_1",
        source_kind: "chat",
        thread_root_message_id: null,
        items: [{ url: "/im/v1/conversations/conv_1/attachments/img_a", file_name: "a.png", message_id: "m1" }],
        initial_index: 0,
      });
    });
    expect(screen.queryByTestId("chat-image-lightbox")).toBeNull();
  });

  it("keeps tool-card / boundary-reset images isolated from chat image stream", async () => {
    const messages = [
      makeMessage("m1", [
        { url: "/im/v1/conversations/conv_1/attachments/img_a", file_name: "a.png", content_type: "image/png" },
      ]),
    ];

    render(
      <ChatImageStreamProvider conversationId="conv_1" sourceKind="chat" messages={messages}>
        <ChatImageStreamBoundaryReset>
          <MessageImage src="/im/v1/conversations/conv_other/attachments/img_x" alt="other.png" messageId="m9" />
        </ChatImageStreamBoundaryReset>
      </ChatImageStreamProvider>,
    );

    const thumbBtn = await screen.findByRole("button", { name: /other\.png/i });
    fireEvent.click(thumbBtn);
    expect(screen.queryByTestId("chat-image-lightbox")).toBeNull();
  });

  it("falls back to existing preview on mobile viewports (< 1024px) instead of opening desktop Lightbox", async () => {
    Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
    const messages = [
      makeMessage("m1", [
        { url: "/im/v1/conversations/conv_1/attachments/img_a", file_name: "mobile.png", content_type: "image/png" },
      ]),
    ];

    render(
      <ChatImageStreamProvider conversationId="conv_1" sourceKind="chat" messages={messages}>
        <MessageImage src="/im/v1/conversations/conv_1/attachments/img_a" alt="mobile.png" messageId="m1" />
      </ChatImageStreamProvider>,
    );

    const thumbBtn = await screen.findByRole("button", { name: /mobile\.png/i });
    fireEvent.click(thumbBtn);
    expect(screen.queryByTestId("chat-image-lightbox")).toBeNull();
  });

  it("falls back to in-page Lightbox without Web popout on legacy 0.4.6 shell 405 and skips repeat 405 open/invalidate calls", async () => {
    setDesktopBootContextForTest({
      imOrigin: "http://127.0.0.1:19154",
      contextEpoch: 3,
      platform: "win32-x64",
      seedReady: true,
      seedError: null,
      hostLogPath: "/tmp/host.log",
      pendingServerSwitch: null,
      deepLinkError: null,
      hasStoredSession: true,
      cachedUser: null,
      workspaceMode: "remote",
      storageKey: "http://127.0.0.1:19154",
      soloAvailable: false,
      soloStartupState: "ready",
      soloStartupError: null,
      lastRemoteImOrigin: null,
    });
    vi.mocked(desktopApi.openDesktopImageViewer).mockReset();
    vi.mocked(desktopApi.invalidateDesktopImageViewer).mockReset();
    vi.mocked(desktopApi.openDesktopImageViewer).mockRejectedValueOnce(
      new DesktopApiError(405, "Method Not Allowed"),
    );

    const messages = [
      makeMessage("m1", [
        { url: "/im/v1/conversations/conv_1/attachments/img_a", file_name: "a.png", content_type: "image/png" },
        { url: "/im/v1/conversations/conv_1/attachments/img_b", file_name: "b.png", content_type: "image/png" },
      ]),
    ];

    render(
      <>
        <ChatImageInvalidationBridge />
        <ChatImageStreamProvider conversationId="conv_1" sourceKind="chat" messages={messages}>
          <MessageImage src="/im/v1/conversations/conv_1/attachments/img_a" alt="a.png" messageId="m1" />
        </ChatImageStreamProvider>
      </>,
    );

    const thumbBtn = await screen.findByRole("button", { name: /a\.png/i });
    fireEvent.click(thumbBtn);

    expect(await screen.findByTestId("chat-image-lightbox")).toBeTruthy();
    expect(screen.getByTestId("chat-image-filename").textContent).toBe("a.png");
    expect(screen.queryByTestId("chat-image-popout")).toBeNull();
    expect(desktopApi.openDesktopImageViewer).toHaveBeenCalledTimes(1);

    // Close via Escape and click again: cached unsupported avoids any repeat 405 network request.
    await waitFor(() => {
      fireEvent.keyDown(window, { key: "Escape" });
      expect(screen.queryByTestId("chat-image-lightbox")).toBeNull();
    });

    fireEvent.click(thumbBtn);
    expect(await screen.findByTestId("chat-image-lightbox")).toBeTruthy();
    expect(desktopApi.openDesktopImageViewer).toHaveBeenCalledTimes(1);

    // Invalidation bridge also skips invalidating a legacy shell known to lack the route.
    window.dispatchEvent(new CustomEvent("im:conversation-invalidated", { detail: "conv_1" }));
    await waitFor(() => expect(screen.queryByTestId("chat-image-lightbox")).toBeNull());
    expect(desktopApi.invalidateDesktopImageViewer).not.toHaveBeenCalled();
  });

  it("opens in-page Lightbox immediately with zero host calls when host explicitly declares imageViewer: false", async () => {
    setDesktopBootContextForTest({
      imOrigin: "http://127.0.0.1:19154",
      contextEpoch: 3,
      platform: "darwin-arm64",
      shellProtocol: 7,
      capabilities: { imageViewer: false },
      seedReady: true,
      seedError: null,
      hostLogPath: "/tmp/host.log",
      pendingServerSwitch: null,
      deepLinkError: null,
      hasStoredSession: true,
      cachedUser: null,
      workspaceMode: "remote",
      storageKey: "http://127.0.0.1:19154",
      soloAvailable: false,
      soloStartupState: "ready",
      soloStartupError: null,
      lastRemoteImOrigin: null,
    });
    vi.mocked(desktopApi.openDesktopImageViewer).mockReset();
    vi.mocked(desktopApi.invalidateDesktopImageViewer).mockReset();

    const messages = [
      makeMessage("m1", [
        { url: "/im/v1/conversations/conv_1/attachments/img_a", file_name: "a.png", content_type: "image/png" },
      ]),
    ];

    render(
      <>
        <ChatImageInvalidationBridge />
        <ChatImageStreamProvider conversationId="conv_1" sourceKind="chat" messages={messages}>
          <MessageImage src="/im/v1/conversations/conv_1/attachments/img_a" alt="a.png" messageId="m1" />
        </ChatImageStreamProvider>
      </>,
    );

    fireEvent.click(await screen.findByRole("button", { name: /a\.png/i }));
    expect(await screen.findByTestId("chat-image-lightbox")).toBeTruthy();
    expect(screen.queryByTestId("chat-image-popout")).toBeNull();
    expect(desktopApi.openDesktopImageViewer).not.toHaveBeenCalled();

    window.dispatchEvent(new CustomEvent("im:conversation-invalidated", { detail: "conv_1" }));
    await waitFor(() => expect(screen.queryByTestId("chat-image-lightbox")).toBeNull());
    expect(desktopApi.invalidateDesktopImageViewer).not.toHaveBeenCalled();
  });

  it("never falls back to Lightbox on 401/403/409 desktop_session_changed and retries after transient 500", async () => {
    setDesktopBootContextForTest({
      imOrigin: "http://127.0.0.1:19154",
      contextEpoch: 3,
      platform: "darwin-arm64",
      shellProtocol: 7,
      capabilities: { imageViewer: true },
      seedReady: true,
      seedError: null,
      hostLogPath: "/tmp/host.log",
      pendingServerSwitch: null,
      deepLinkError: null,
      hasStoredSession: true,
      cachedUser: null,
      workspaceMode: "remote",
      storageKey: "http://127.0.0.1:19154",
      soloAvailable: false,
      soloStartupState: "ready",
      soloStartupError: null,
      lastRemoteImOrigin: null,
    });
    const messages = [
      makeMessage("m1", [
        { url: "/im/v1/conversations/conv_1/attachments/img_a", file_name: "a.png", content_type: "image/png" },
      ]),
    ];

    render(
      <ChatImageStreamProvider conversationId="conv_1" sourceKind="chat" messages={messages}>
        <MessageImage src="/im/v1/conversations/conv_1/attachments/img_a" alt="a.png" messageId="m1" />
      </ChatImageStreamProvider>,
    );

    const thumbBtn = await screen.findByRole("button", { name: /a\.png/i });

    for (const err of [
      new DesktopApiError(401, "Unauthorized"),
      new DesktopApiError(403, "Forbidden"),
      new DesktopApiError(409, "Desktop session changed", "desktop_session_changed"),
      new DesktopApiError(409, "当前团队或会话上下文已切换"),
    ]) {
      vi.mocked(desktopApi.openDesktopImageViewer).mockRejectedValueOnce(err);
      fireEvent.click(thumbBtn);
      await waitFor(() => expect(desktopApi.openDesktopImageViewer).toHaveBeenCalled());
      await new Promise((r) => setTimeout(r, 10));
      expect(screen.queryByTestId("chat-image-lightbox")).toBeNull();
    }

    // Transient 500 falls back once without permanently disabling native window retries.
    vi.mocked(desktopApi.openDesktopImageViewer).mockReset();
    vi.mocked(desktopApi.openDesktopImageViewer)
      .mockRejectedValueOnce(new DesktopApiError(500, "Window spawn failed"))
      .mockResolvedValueOnce({ ok: true, viewer_id: "v_ok" });

    fireEvent.click(thumbBtn);
    expect(await screen.findByTestId("chat-image-lightbox")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("chat-image-lightbox")).toBeNull());

    fireEvent.click(thumbBtn);
    await waitFor(() => expect(desktopApi.openDesktopImageViewer).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId("chat-image-lightbox")).toBeNull();
  });
});
