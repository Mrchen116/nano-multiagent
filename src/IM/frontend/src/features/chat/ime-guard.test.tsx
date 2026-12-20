import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setDesktopBootContextForTest } from "../../desktop/desktop-context";
import { testConversation } from "../../test/chat-records";
import { DesktopServerBar } from "../../desktop/desktop-server-bar";
import { DesktopWorkspaceSwitchDialog } from "../../desktop/desktop-workspace-switch-dialog";
import { i18n } from "../../i18n";
import { ModelDiscoveryModal } from "../settings/models/model-service-editor";
import { BrowserPairingSection } from "../settings/nodes/browser-pairing-section";
import { CustomAcpWorkerModal } from "../settings/nodes/custom-acp-worker-modal";
import { SoloDockerExportDialog } from "../settings/remote-access/solo-docker-export-dialog";
import { AttachmentAnnotationsPanel } from "./artifacts/attachment-annotations-panel";
import type { AttachmentAnnotationAnchor, Conversation, Message } from "./chat-types";
import { ForwardMessageModal } from "./components/forward-message-modal";
import { NewChatModal } from "./components/new-chat-modal";
import { NewGroupModal } from "./components/new-group-modal";
import { EmojiPicker } from "./emoji/emoji-picker";
import { isImeComposing } from "./ime-guard";

function dispatchKeyboardEvent(
  target: EventTarget,
  key: string,
  options: {
    isComposing?: boolean;
    keyCode?: number;
    metaKey?: boolean;
    ctrlKey?: boolean;
  } = {},
) {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    isComposing: options.isComposing ?? false,
    metaKey: options.metaKey ?? false,
    ctrlKey: options.ctrlKey ?? false,
  });
  if (options.keyCode !== undefined) {
    Object.defineProperty(event, "keyCode", { value: options.keyCode });
    Object.defineProperty(event, "which", { value: options.keyCode });
  }
  act(() => {
    target.dispatchEvent(event);
  });
}

function withQueryClient(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return <QueryClientProvider client={client}>{ui}</QueryClientProvider>;
}

describe("WEB-1 & WEB-3: IME composition guards and horizontal scrollbar CSS", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    window.localStorage.clear();
    await i18n.changeLanguage("zh-CN");
  });

  afterEach(() => {
    setDesktopBootContextForTest(undefined);
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("detects IME composition across DOM and React synthetic keyboard events", () => {
    expect(isImeComposing(null)).toBe(false);
    expect(isImeComposing(undefined)).toBe(false);
    expect(isImeComposing({ isComposing: false, keyCode: 13 })).toBe(false);
    expect(isImeComposing({ isComposing: true, keyCode: 13 })).toBe(true);
    expect(isImeComposing({ isComposing: false, keyCode: 229 })).toBe(true);
    expect(
      isImeComposing({
        isComposing: false,
        nativeEvent: { isComposing: true, keyCode: 13 },
      }),
    ).toBe(true);
    expect(
      isImeComposing({
        isComposing: false,
        nativeEvent: { isComposing: false, keyCode: 229 },
      }),
    ).toBe(true);
  });

  it("guards Enter and Escape in DesktopServerBar and DesktopWorkspaceSwitchDialog during IME composition", async () => {
    setDesktopBootContextForTest({
      imOrigin: "https://im.example",
      contextEpoch: 1,
      platform: "win32-x64",
    });
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), window.location.origin).pathname;
      if (path === "/desktop/v1/workspaces") {
        return Response.json({ items: [] });
      }
      return Response.json({ code: "unexpected_call" }, { status: 500 });
    });
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    render(<DesktopServerBar />);
    fireEvent.click(screen.getByRole("button", { name: "切换服务" }));

    const serverInput = screen.getByLabelText("IM 服务地址");
    fireEvent.change(serverInput, { target: { value: "http://public.example.com" } });

    // Composing Enter must not trigger save()/validation alert; composing Escape must not close editor.
    dispatchKeyboardEvent(serverInput, "Enter", { isComposing: true });
    dispatchKeyboardEvent(serverInput, "Enter", { keyCode: 229 });
    expect(screen.queryByRole("alert")).toBeNull();

    dispatchKeyboardEvent(serverInput, "Escape", { isComposing: true });
    dispatchKeyboardEvent(serverInput, "Escape", { keyCode: 229 });
    expect(screen.getByLabelText("IM 服务地址")).toBeInTheDocument();

    // Plain Enter runs save() validation; plain Escape closes editing.
    dispatchKeyboardEvent(serverInput, "Enter");
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    dispatchKeyboardEvent(serverInput, "Escape");
    expect(screen.queryByLabelText("IM 服务地址")).toBeNull();

    const onCloseWorkspace = vi.fn();
    render(<DesktopWorkspaceSwitchDialog open onClose={onCloseWorkspace} />);
    const wsInput = await screen.findByLabelText("团队地址或邀请链接");
    fireEvent.change(wsInput, { target: { value: "http://public.example.com" } });

    dispatchKeyboardEvent(wsInput, "Enter", { isComposing: true });
    dispatchKeyboardEvent(wsInput, "Enter", { keyCode: 229 });
    expect(screen.queryByRole("alert")).toBeNull();

    dispatchKeyboardEvent(window, "Escape", { isComposing: true });
    dispatchKeyboardEvent(window, "Escape", { keyCode: 229 });
    expect(onCloseWorkspace).not.toHaveBeenCalled();

    dispatchKeyboardEvent(wsInput, "Enter");
    expect(await screen.findByRole("alert")).toBeInTheDocument();

    dispatchKeyboardEvent(window, "Escape");
    expect(onCloseWorkspace).toHaveBeenCalledTimes(1);
  });

  it("guards Enter on BrowserPairingSection connection key input during IME composition", async () => {
    const pairRequests: unknown[] = [];
    const browserSnapshot = {
      supported: true,
      state: "not_paired" as const,
      chrome_installed: true,
      chrome_running: true,
      chrome_version_ok: true,
      extension_installed: true,
      profiles: [{ profile: "Default", extension_installed: true }],
      selected_profile: "Default",
    };
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), window.location.origin).pathname;
      if (path === "/desktop/v1/local-node/browser" && init?.body) {
        const parsed = JSON.parse(String(init.body)) as { action?: string };
        if (parsed.action === "pair") pairRequests.push(parsed);
      }
      return Response.json({
        ok: true,
        browser: browserSnapshot,
      });
    }) as unknown as typeof fetch;

    render(
      withQueryClient(
        <BrowserPairingSection
          localDesktopTransport
          defaultExpanded
          variant="desktop-strip"
          initialBrowser={browserSnapshot}
        />,
      ),
    );

    const tokenInput = screen.getByPlaceholderText("粘贴 Token");
    fireEvent.change(tokenInput, { target: { value: "tok-12345" } });

    dispatchKeyboardEvent(tokenInput, "Enter", { isComposing: true });
    dispatchKeyboardEvent(tokenInput, "Enter", { keyCode: 229 });
    expect(pairRequests).toHaveLength(0);

    dispatchKeyboardEvent(tokenInput, "Enter");
    await waitFor(() => expect(pairRequests).toHaveLength(1));
  });

  it("guards capture-phase Escape and Cmd/Ctrl+Enter in AttachmentAnnotationsPanel during IME composition", async () => {
    globalThis.fetch = vi.fn(async () =>
      Response.json({
        thread_root_message_id: "msg-root",
        items: [],
      }),
    ) as unknown as typeof fetch;

    const anchor: AttachmentAnnotationAnchor = {
      kind: "lines",
      start: 1,
      end: 2,
      quote: "const x = 1;",
    };
    const onClearDraftAnchor = vi.fn();
    const onCloseInspect = vi.fn();
    const onQueueDraft = vi.fn(() => true);
    const onUpdateQueuedDraft = vi.fn(() => true);

    const { rerender } = render(
      withQueryClient(
        <AttachmentAnnotationsPanel
          conversationId="conv-1"
          messageId="msg-1"
          threadRootMessageId="msg-root"
          attachmentUrl="/im/v1/conversations/conv-1/attachments/att-1"
          canWrite
          zh
          expanded
          draftAnchor={anchor}
          onClearDraftAnchor={onClearDraftAnchor}
          onCloseInspect={onCloseInspect}
          onQueueDraft={onQueueDraft}
          onUpdateQueuedDraft={onUpdateQueuedDraft}
          onJumpToAnchor={vi.fn()}
        />,
      ),
    );

    const composeInput = await screen.findByTestId("artifact-annotation-input");
    fireEvent.change(composeInput, { target: { value: "需要修改" } });

    dispatchKeyboardEvent(composeInput, "Escape", { isComposing: true });
    dispatchKeyboardEvent(composeInput, "Escape", { keyCode: 229 });
    expect(onClearDraftAnchor).not.toHaveBeenCalled();

    dispatchKeyboardEvent(composeInput, "Enter", { ctrlKey: true, isComposing: true });
    dispatchKeyboardEvent(composeInput, "Enter", { metaKey: true, keyCode: 229 });
    expect(fetch).toHaveBeenCalledTimes(1); // Only initial listAttachmentAnnotations query.

    dispatchKeyboardEvent(composeInput, "Escape");
    expect(onClearDraftAnchor).toHaveBeenCalledTimes(1);

    // Rerender in inspect mode with an inline queued draft to test inspector Escape & inline draft editor.
    rerender(
      withQueryClient(
        <AttachmentAnnotationsPanel
          conversationId="conv-1"
          messageId="msg-1"
          threadRootMessageId="msg-root"
          attachmentUrl="/im/v1/conversations/conv-1/attachments/att-1"
          canWrite
          zh
          expanded
          draftAnchor={null}
          inspectTarget={{
            anchor,
            rect: { left: 20, top: 20, right: 120, bottom: 40, width: 100, height: 20 },
          }}
          queuedDrafts={[
            {
              id: "draft-1",
              anchor,
              content: "初始批注",
            },
          ]}
          onClearDraftAnchor={onClearDraftAnchor}
          onCloseInspect={onCloseInspect}
          onQueueDraft={onQueueDraft}
          onUpdateQueuedDraft={onUpdateQueuedDraft}
          onJumpToAnchor={vi.fn()}
        />,
      ),
    );

    dispatchKeyboardEvent(document, "Escape", { isComposing: true });
    dispatchKeyboardEvent(document, "Escape", { keyCode: 229 });
    expect(onCloseInspect).not.toHaveBeenCalled();

    // Enter inline draft edit mode and test composing Escape / Ctrl+Enter on the inline editor.
    fireEvent.click(screen.getAllByTestId("artifact-draft-edit-draft-1")[0]!);
    const inlineInput = screen.getAllByTestId("artifact-draft-edit-input")[0]!;
    fireEvent.change(inlineInput, { target: { value: "更新后的批注" } });

    dispatchKeyboardEvent(inlineInput, "Escape", { isComposing: true });
    dispatchKeyboardEvent(inlineInput, "Escape", { keyCode: 229 });
    expect(screen.getAllByTestId("artifact-draft-edit-input").length).toBeGreaterThan(0);

    dispatchKeyboardEvent(inlineInput, "Enter", { ctrlKey: true, isComposing: true });
    dispatchKeyboardEvent(inlineInput, "Enter", { metaKey: true, keyCode: 229 });
    expect(onUpdateQueuedDraft).not.toHaveBeenCalled();

    dispatchKeyboardEvent(inlineInput, "Enter", { ctrlKey: true });
    expect(onUpdateQueuedDraft).toHaveBeenCalledWith("draft-1", "更新后的批注");

    dispatchKeyboardEvent(document, "Escape");
    expect(onCloseInspect).toHaveBeenCalledTimes(1);
  });

  it("guards Escape across chat/settings modals and popovers during IME composition", () => {
    globalThis.fetch = vi.fn(async () => Response.json([])) as unknown as typeof fetch;

    // 1. ForwardMessageModal
    const closeForward = vi.fn();
    const conv: Conversation = {
      ...testConversation("conv-1", "General", "u-1"),
      type: "group",
      visibility: "public",
      can_write: true,
      is_member: true,
    };
    const msg: Message = {
      id: "msg-1",
      conversation_id: "conv-1",
      sender: { type: "user", id: "u-1", display_name: "Alice" },
      sender_user_id: "u-1",
      sender_type: "user",
      content: "hello",
      attachments: [],
      delivery_status: "sent",
      created_at: "2026-01-01T00:00:00Z",
      permission_requests: [],
    };
    const { unmount: unmountForward } = render(
      <ForwardMessageModal
        open
        sourceConversation={conv}
        sourceMessage={msg}
        conversations={[conv]}
        selfUserId="u-1"
        onClose={closeForward}
        onForwarded={vi.fn()}
      />,
    );
    dispatchKeyboardEvent(window, "Escape", { isComposing: true });
    dispatchKeyboardEvent(window, "Escape", { keyCode: 229 });
    expect(closeForward).not.toHaveBeenCalled();
    dispatchKeyboardEvent(window, "Escape");
    expect(closeForward).toHaveBeenCalledTimes(1);
    unmountForward();

    // 2. NewGroupModal
    const closeGroup = vi.fn();
    const { unmount: unmountGroup } = render(
      <NewGroupModal agents={[]} onClose={closeGroup} onCreate={vi.fn()} />,
    );
    dispatchKeyboardEvent(window, "Escape", { isComposing: true });
    dispatchKeyboardEvent(window, "Escape", { keyCode: 229 });
    expect(closeGroup).not.toHaveBeenCalled();
    dispatchKeyboardEvent(window, "Escape");
    expect(closeGroup).toHaveBeenCalledTimes(1);
    unmountGroup();

    // 3. NewChatModal
    const closeChat = vi.fn();
    const { unmount: unmountChat } = render(
      withQueryClient(<NewChatModal onClose={closeChat} onSelect={async () => {}} />),
    );
    dispatchKeyboardEvent(window, "Escape", { isComposing: true });
    dispatchKeyboardEvent(window, "Escape", { keyCode: 229 });
    expect(closeChat).not.toHaveBeenCalled();
    dispatchKeyboardEvent(window, "Escape");
    expect(closeChat).toHaveBeenCalledTimes(1);
    unmountChat();

    // 4. EmojiPicker
    const closeEmoji = vi.fn();
    function EmojiHarness() {
      const triggerRef = useRef<HTMLButtonElement | null>(null);
      return (
        <div>
          <button ref={triggerRef} type="button">
            Emoji
          </button>
          <EmojiPicker
            open
            isMobile={false}
            userId="u-1"
            triggerRef={triggerRef}
            onSelectInlineEmoji={vi.fn()}
            onSelectSticker={vi.fn()}
            onClose={closeEmoji}
          />
        </div>
      );
    }
    const { unmount: unmountEmoji } = render(<EmojiHarness />);
    dispatchKeyboardEvent(document, "Escape", { isComposing: true });
    dispatchKeyboardEvent(document, "Escape", { keyCode: 229 });
    expect(closeEmoji).not.toHaveBeenCalled();
    dispatchKeyboardEvent(document, "Escape");
    expect(closeEmoji).toHaveBeenCalledTimes(1);
    unmountEmoji();

    // 5. CustomAcpWorkerModal
    const closeAcp = vi.fn();
    const { unmount: unmountAcp } = render(
      <CustomAcpWorkerModal
        open
        editingItem={null}
        existingIds={[]}
        submitting={false}
        errorMessage={null}
        onClose={closeAcp}
        onSubmit={async () => {}}
      />,
    );
    dispatchKeyboardEvent(window, "Escape", { isComposing: true });
    dispatchKeyboardEvent(window, "Escape", { keyCode: 229 });
    expect(closeAcp).not.toHaveBeenCalled();
    dispatchKeyboardEvent(window, "Escape");
    expect(closeAcp).toHaveBeenCalledTimes(1);
    unmountAcp();

    // 6. ModelDiscoveryModal
    const closeDiscovery = vi.fn();
    const { unmount: unmountDiscovery } = render(
      <ModelDiscoveryModal
        candidates={[{ id: "gpt-5.4", name: "GPT-5.4" }]}
        existingModels={[]}
        text={(zh) => zh}
        onConfirm={vi.fn()}
        onClose={closeDiscovery}
      />,
    );
    dispatchKeyboardEvent(window, "Escape", { isComposing: true });
    dispatchKeyboardEvent(window, "Escape", { keyCode: 229 });
    expect(closeDiscovery).not.toHaveBeenCalled();
    dispatchKeyboardEvent(window, "Escape");
    expect(closeDiscovery).toHaveBeenCalledTimes(1);
    unmountDiscovery();

    // 7. SoloDockerExportDialog
    const closeSoloExport = vi.fn();
    const { unmount: unmountSolo } = render(
      <SoloDockerExportDialog open onClose={closeSoloExport} />,
    );
    dispatchKeyboardEvent(window, "Escape", { isComposing: true });
    dispatchKeyboardEvent(window, "Escape", { keyCode: 229 });
    expect(closeSoloExport).not.toHaveBeenCalled();
    dispatchKeyboardEvent(window, "Escape");
    expect(closeSoloExport).toHaveBeenCalledTimes(1);
    unmountSolo();
  });

  it("sets both width and height to 6px on ::-webkit-scrollbar for Windows WebView2 horizontal scrollbars", () => {
    const cssPath = resolve(dirname(fileURLToPath(import.meta.url)), "../../styles/global.css");
    const css = readFileSync(cssPath, "utf-8");
    const match = css.match(/^\s*::-webkit-scrollbar\s*\{([^}]*)\}/m);
    expect(match).not.toBeNull();
    expect(match?.[1]).toMatch(/\bwidth:\s*6px\s*;/);
    expect(match?.[1]).toMatch(/\bheight:\s*6px\s*;/);
  });
});
