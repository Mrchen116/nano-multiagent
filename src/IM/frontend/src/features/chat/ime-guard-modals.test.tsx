import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n } from "../../i18n";
import { testConversation } from "../../test/chat-records";
import { ModelDiscoveryModal } from "../settings/models/model-service-editor";
import { CustomAcpWorkerModal } from "../settings/nodes/custom-acp-worker-modal";
import { SoloDockerExportDialog } from "../settings/remote-access/solo-docker-export-dialog";
import type { Conversation, Message } from "./chat-types";
import { ForwardMessageModal } from "./components/forward-message-modal";
import { NewChatModal } from "./components/new-chat-modal";
import { NewGroupModal } from "./components/new-group-modal";
import { EmojiPicker } from "./emoji/emoji-picker";

function dispatchEscape(
  target: EventTarget,
  options: { isComposing?: boolean; keyCode?: number } = {},
) {
  const event = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
    isComposing: options.isComposing ?? false,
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

describe("WEB-1: IME composition Escape guards across chat and settings modals", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    window.localStorage.clear();
    await i18n.changeLanguage("zh-CN");
    globalThis.fetch = vi.fn(async () => Response.json([])) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("guards Escape in ForwardMessageModal, NewGroupModal, NewChatModal, and EmojiPicker during IME composition", () => {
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
    dispatchEscape(window, { isComposing: true });
    dispatchEscape(window, { keyCode: 229 });
    expect(closeForward).not.toHaveBeenCalled();
    dispatchEscape(window);
    expect(closeForward).toHaveBeenCalledTimes(1);
    unmountForward();

    const closeGroup = vi.fn();
    const { unmount: unmountGroup } = render(
      <NewGroupModal agents={[]} onClose={closeGroup} onCreate={vi.fn()} />,
    );
    dispatchEscape(window, { isComposing: true });
    dispatchEscape(window, { keyCode: 229 });
    expect(closeGroup).not.toHaveBeenCalled();
    dispatchEscape(window);
    expect(closeGroup).toHaveBeenCalledTimes(1);
    unmountGroup();

    const closeChat = vi.fn();
    const { unmount: unmountChat } = render(
      withQueryClient(<NewChatModal onClose={closeChat} onSelect={async () => {}} />),
    );
    dispatchEscape(window, { isComposing: true });
    dispatchEscape(window, { keyCode: 229 });
    expect(closeChat).not.toHaveBeenCalled();
    dispatchEscape(window);
    expect(closeChat).toHaveBeenCalledTimes(1);
    unmountChat();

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
    dispatchEscape(document, { isComposing: true });
    dispatchEscape(document, { keyCode: 229 });
    expect(closeEmoji).not.toHaveBeenCalled();
    dispatchEscape(document);
    expect(closeEmoji).toHaveBeenCalledTimes(1);
    unmountEmoji();
  });

  it("guards Escape in CustomAcpWorkerModal, ModelDiscoveryModal, and SoloDockerExportDialog during IME composition", () => {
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
    dispatchEscape(window, { isComposing: true });
    dispatchEscape(window, { keyCode: 229 });
    expect(closeAcp).not.toHaveBeenCalled();
    dispatchEscape(window);
    expect(closeAcp).toHaveBeenCalledTimes(1);
    unmountAcp();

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
    dispatchEscape(window, { isComposing: true });
    dispatchEscape(window, { keyCode: 229 });
    expect(closeDiscovery).not.toHaveBeenCalled();
    dispatchEscape(window);
    expect(closeDiscovery).toHaveBeenCalledTimes(1);
    unmountDiscovery();

    const closeSoloExport = vi.fn();
    const { unmount: unmountSolo } = render(
      <SoloDockerExportDialog open onClose={closeSoloExport} />,
    );
    dispatchEscape(window, { isComposing: true });
    dispatchEscape(window, { keyCode: 229 });
    expect(closeSoloExport).not.toHaveBeenCalled();
    dispatchEscape(window);
    expect(closeSoloExport).toHaveBeenCalledTimes(1);
    unmountSolo();
  });
});
