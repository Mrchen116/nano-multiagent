import { act, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTestQueryClient, withQueryClient } from "../../../test/query-providers";
import { authFetchJson } from "../../auth/auth-fetch";
import { createMessage } from "../chat-api";
import type { Conversation, Message } from "../chat-types";
import { resetComposerStores } from "./composer-draft-store";
import { MessagePane, type MessagePaneProps } from "./message-pane";

vi.mock("../chat-api", () => ({
  createMessage: vi.fn(),
  lookupMessageAttempt: vi.fn().mockResolvedValue(null),
}));
vi.mock("../../auth/auth-fetch", () => ({ authFetchJson: vi.fn() }));
vi.mock("../../settings/agents/im-agent-config-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../settings/agents/im-agent-config-api")>()),
  getAgentRole: vi.fn().mockResolvedValue({ content: "", version: null }),
}));

function makeMessage(id: string, overrides: Partial<Message> = {}): Message {
  return {
    id,
    conversation_id: "conv-1",
    sender: { type: "user", id: "u-peer", display_name: "Peer" },
    sender_type: "user",
    sender_user_id: "u-peer",
    content: `Body of ${id}`,
    created_at: "2026-11-24T09:30:00Z",
    attachments: [],
    permission_requests: [],
    delivery_status: "completed",
    ...overrides,
  };
}

function makeGroupConversation(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: "conv-1",
    type: "group",
    title: "Design Sync",
    participants: [
      { type: "user", id: "u-me", user_id: "u-me", display_name: "Me" },
      { type: "user", id: "u-peer", user_id: "u-peer", display_name: "Alice" },
      { type: "agent", id: "agent-1", user_id: "u-agent-1", display_name: "Coder" },
    ],
    participant_ids: ["u-me", "u-peer", "agent-1"],
    unread_count: 0,
    last_message_at: null,
    last_message_preview: null,
    direct_kind: null,
    owner_id: "u-me",
    creator_id: "u-me",
    is_pinned: false,
    is_muted: false,
    created_at: "2026-11-24T09:00:00Z",
    ...overrides,
  };
}

function renderPane(props: Partial<MessagePaneProps> & { conversation: Conversation; messages: Message[] }) {
  const client = createTestQueryClient();
  return render(
    withQueryClient(
      client,
      <MemoryRouter>
        <MessagePane
          selfUserId="u-me"
          mentionCandidates={[
            { user_id: "u-peer", display_name: "Alice", initials: "AL", status: "online" },
            { user_id: "u-agent-1", agent_id: "agent-1", display_name: "Coder", initials: "CO", status: "online" },
          ]}
          slashSkills={[{ kind: "skill", name: "review", description: "Review code", location: "workspace", fromAgents: ["Coder"] }]}
          onSend={vi.fn()}
          {...props}
        />
      </MemoryRouter>,
    ),
  );
}

describe("Main chat and Thread UI parity", () => {
  beforeEach(() => {
    resetComposerStores();
    vi.mocked(createMessage).mockReset();
    vi.mocked(authFetchJson).mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("isolates SlashPicker and MentionPicker per composer and layers Escape without deadlock", async () => {
    const root = makeMessage("root-1", {
      thread: { reply_count: 1, unread_count: 0 },
    });
    const reply = makeMessage("reply-1", {
      thread_root_message_id: "root-1",
      content: "Thread reply",
    });
    vi.mocked(authFetchJson).mockResolvedValue({
      root,
      following: true,
      items: [{ type: "message", message: reply }],
    });

    renderPane({
      conversation: makeGroupConversation(),
      messages: [root],
      initialThreadId: "root-1",
    });

    await screen.findByText("Thread reply");
    const threadEl = document.querySelector(".chat-thread-column") as HTMLElement;
    const threadInput = within(threadEl).getByRole("textbox") as HTMLTextAreaElement;
    const mainInput = screen.getAllByRole("textbox").find((el) => el !== threadInput) as HTMLTextAreaElement;

    // Slash picker in Thread: first Escape closes only the picker; Thread stays open.
    threadInput.focus();
    fireEvent.change(threadInput, { target: { value: "/" } });
    expect(within(threadEl).getByRole("listbox")).toBeInTheDocument();

    fireEvent.keyDown(threadInput, { key: "Escape" });
    expect(within(threadEl).queryByRole("listbox")).not.toBeInTheDocument();
    expect(document.querySelector(".chat-thread-column")).toBeInTheDocument();

    // Mention highlight mirror + MentionPicker scoped to Thread composer:
    // unbound '@Al' does not highlight until selected; confirmed '@Alice' highlights in mirror.
    fireEvent.change(threadInput, { target: { value: "@Al" } });
    expect(threadEl.querySelector(".chat-composer-mention-highlight")).toBeNull();
    expect(within(threadEl).getByText("Alice")).toBeInTheDocument();
    fireEvent.keyDown(threadInput, { key: "Enter" });
    expect(threadInput).toHaveValue("@Alice ");
    expect(threadEl.querySelector(".chat-composer-mention-highlight")).toHaveTextContent("@Alice");
    expect(mainInput).toHaveValue("");

    // Outside click dismisses MentionPicker without deleting typed @text (both matching and non-matching emails).
    fireEvent.change(mainInput, { target: { value: "Hey @Al" } });
    expect(screen.getByText("Alice")).toBeInTheDocument();
    fireEvent.mouseDown(threadInput);
    expect(screen.queryByText("Alice")).not.toBeInTheDocument();
    expect(mainInput).toHaveValue("Hey @Al");

    vi.mocked(createMessage).mockResolvedValueOnce(
      makeMessage("email-reply", { thread_root_message_id: "root-1", content: "contact foo@example.com" }),
    );
    fireEvent.change(threadInput, { target: { value: "contact foo@example.com" } });
    const threadSendBtn = within(threadEl).getByRole("button", { name: "Send" });
    fireEvent.mouseDown(threadSendBtn);
    fireEvent.click(threadSendBtn);
    await waitFor(() =>
      expect(createMessage).toHaveBeenCalledWith(expect.objectContaining({ content: "contact foo@example.com" })),
    );

    // Leave Main slash picker open (unfocused), focus Thread input, and verify Escape closes Thread cleanly.
    fireEvent.change(mainInput, { target: { value: "/" } });
    expect(screen.getAllByRole("listbox")).toHaveLength(1);
    threadInput.focus();
    fireEvent.keyDown(threadInput, { key: "Escape" });
    expect(document.querySelector(".chat-thread-column")).not.toBeInTheDocument();
  });

  it("exposes toolbar, pane-level context menu, code copy, and suppresses Fork/OpenThread inside Thread", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const root = makeMessage("root-agent", {
      sender: { type: "agent", id: "agent-1", display_name: "Coder" },
      sender_type: "agent",
      kernel_message_id: "km-root",
      content: "Root agent prompt",
      thread: { reply_count: 1, unread_count: 0 },
    });
    const agentReply = makeMessage("reply-agent", {
      sender: { type: "agent", id: "agent-1", display_name: "Coder" },
      sender_type: "agent",
      kernel_message_id: "km-reply",
      thread_root_message_id: "root-agent",
      content: "Here is code:\n```ts\nconst ok = 1;\n```",
      elapsed_ms: 12000,
    });
    const runningReply = makeMessage("reply-running", {
      sender: { type: "agent", id: "agent-1", display_name: "Coder" },
      sender_type: "agent",
      thread_root_message_id: "root-agent",
      content: "Still running",
      delivery_status: "running",
    });
    vi.mocked(authFetchJson).mockResolvedValue({
      root,
      following: true,
      items: [
        { type: "message", message: agentReply },
        { type: "message", message: runningReply },
      ],
    });

    const directConv = makeGroupConversation({
      type: "direct",
      title: "Coder",
      direct_kind: "agent",
    });

    renderPane({
      conversation: directConv,
      messages: [root],
      initialThreadId: "root-agent",
      isDirectChat: true,
      agentOnline: true,
      globalAgentIds: ["agent-1"],
      onFork: vi.fn(),
    });

    await screen.findByText(/Here is code:/);
    const threadEl = document.querySelector(".chat-thread-column") as HTMLElement;
    const replyRow = document.getElementById("thread-message-reply-agent") as HTMLElement;

    // Thread reply toolbar uses thread- prefix and never offers Fork or OpenThread.
    expect(within(threadEl).getByTestId("thread-message-actions-reply-agent")).toBeInTheDocument();
    expect(within(threadEl).queryByTestId("thread-message-branch-reply-agent")).not.toBeInTheDocument();
    expect(within(threadEl).queryByTestId("thread-message-thread-reply-agent")).not.toBeInTheDocument();
    expect(within(threadEl).getByTestId("thread-message-elapsed-reply-agent")).toHaveTextContent("12.0s");

    // Right-click opens pane-level ContextMenu and stays open (source === "thread" bypasses timeline cleanup).
    const card = replyRow.querySelector(".chat-bubble-card") as HTMLElement;
    const rightClick = createEvent.contextMenu(card, { button: 2, buttons: 2 });
    Object.defineProperty(rightClick, "pointerType", { value: "mouse" });
    fireEvent(card, rightClick);
    const menu = await screen.findByRole("menu");
    expect(within(menu).queryByTestId("thread-message-branch-reply-agent")).not.toBeInTheDocument();
    expect(within(menu).queryByTestId("thread-message-thread-reply-agent")).not.toBeInTheDocument();
    fireEvent.click(within(menu).getByTestId("thread-message-copy-reply-agent"));
    await waitFor(() => expect(writeText).toHaveBeenCalled());

    // Code block copy inside Thread routes through pane-level requestCopy.
    writeText.mockClear();
    const copyCodeBtn = replyRow.querySelector(".im-code-copy") as HTMLButtonElement;
    fireEvent.click(copyCodeBtn);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("const ok = 1;"));

    // Right-clicking a running Thread message must not expose Reply in ContextMenu.
    const runningCard = document.getElementById("thread-message-reply-running")!.querySelector(".chat-bubble-card") as HTMLElement;
    const runningRightClick = createEvent.contextMenu(runningCard, { button: 2, buttons: 2 });
    Object.defineProperty(runningRightClick, "pointerType", { value: "mouse" });
    fireEvent(runningCard, runningRightClick);
    const runningMenu = await screen.findByRole("menu");
    expect(within(runningMenu).getByTestId("thread-message-copy-reply-running")).toBeInTheDocument();
    expect(within(runningMenu).queryByTestId("thread-message-reply-reply-running")).not.toBeInTheDocument();
  });

  it("renders Thread running/failed status, cross-day dividers, and read-only notice", async () => {
    const root = makeMessage("root-2", {
      created_at: "2026-11-23T10:00:00Z",
      thread: { reply_count: 3, unread_count: 0 },
    });
    const dayOneRunning = makeMessage("r-running", {
      sender: { type: "agent", id: "agent-1", display_name: "Coder" },
      sender_type: "agent",
      thread_root_message_id: "root-2",
      content: "Working...",
      delivery_status: "running",
      created_at: "2026-11-23T10:05:00Z",
    });
    const dayTwoFailed = makeMessage("r-failed", {
      sender: { type: "agent", id: "agent-1", display_name: "Coder" },
      sender_type: "agent",
      thread_root_message_id: "root-2",
      content: "Errored",
      delivery_status: "failed",
      created_at: "2026-11-24T11:00:00Z",
    });
    vi.mocked(authFetchJson).mockResolvedValue({
      root,
      following: true,
      items: [
        { type: "message", message: dayOneRunning },
        { type: "message", message: dayTwoFailed },
      ],
    });

    renderPane({
      conversation: makeGroupConversation({ can_write: false, dissolved_at: "2026-11-24T12:00:00Z", is_observer: false }),
      messages: [root],
      initialThreadId: "root-2",
    });

    await screen.findByText("Working...");
    const threadEl = document.querySelector(".chat-thread-column") as HTMLElement;
    expect(within(threadEl).getAllByTestId("thread-time-divider").length).toBeGreaterThanOrEqual(2);
    expect(within(threadEl).getByText(/⏱/)).toBeInTheDocument();
    expect(within(threadEl).getByText(/failed|失败/i)).toBeInTheDocument();
    expect(within(threadEl).getByRole("status")).toBeInTheDocument();
    expect(within(threadEl).queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("supports Thread send-text-only with failed upload and re-edit restoring pending attachments", async () => {
    const root = makeMessage("root-3", {
      thread: { reply_count: 0, unread_count: 0 },
    });
    vi.mocked(authFetchJson).mockResolvedValue({ root, following: true, items: [] });

    const uploadAttachment = vi.fn()
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({
        url: "http://im.local/im/uploads/spec.pdf",
        content_type: "application/pdf",
        file_name: "spec.pdf",
      });
    const nonRetryableError = Object.assign(new Error("too large"), { status: 413 });
    vi.mocked(createMessage)
      .mockResolvedValueOnce(makeMessage("sent-text-only", { thread_root_message_id: "root-3", content: "Text only" }))
      .mockRejectedValueOnce(nonRetryableError)
      .mockResolvedValueOnce(makeMessage("sent-reedited", { thread_root_message_id: "root-3", content: "With file" }));

    renderPane({
      conversation: makeGroupConversation(),
      messages: [root],
      initialThreadId: "root-3",
      uploadAttachment,
    });

    const threadEl = document.querySelector(".chat-thread-column") as HTMLElement;
    const threadInput = await within(threadEl).findByRole("textbox");
    const dropzone = threadInput.closest("[data-dragging]") as HTMLElement;

    // Failed upload + "Send text only" keeps the failed upload card while sending text without attachments.
    fireEvent.drop(dropzone, {
      dataTransfer: { files: [new File(["bad"], "broken.png", { type: "image/png" })], types: ["Files"] },
    });
    const sendTextOnlyBtn = await within(threadEl).findByRole("button", { name: /Send text only|仅发送文字/ });
    fireEvent.change(threadInput, { target: { value: "Text only" } });
    fireEvent.click(sendTextOnlyBtn);

    await waitFor(() =>
      expect(createMessage).toHaveBeenCalledWith(
        expect.objectContaining({ content: "Text only", attachments: [], threadRootMessageId: "root-3" }),
      ),
    );
    // Failed upload card remains retained until explicitly removed.
    const removeFailed = within(threadEl).getByRole("button", { name: /Remove broken\.png|移除 broken\.png/ });
    fireEvent.click(removeFailed);

    // Upload a valid attachment, fail with 413 (non-retryable), click Re-edit, and verify pending attachment resends.
    fireEvent.drop(dropzone, {
      dataTransfer: { files: [new File(["pdf"], "spec.pdf", { type: "application/pdf" })], types: ["Files"] },
    });
    await within(threadEl).findByRole("button", { name: /Remove spec\.pdf|移除 spec\.pdf/ });
    fireEvent.change(threadInput, { target: { value: "With file" } });
    fireEvent.submit(threadInput.closest("form")!);

    const reeditTrigger = await within(threadEl).findByRole("button", { name: /Re-edit|重新编辑/ });
    await act(async () => {
      fireEvent.click(reeditTrigger);
    });
    expect(threadInput).toHaveValue("With file");
    expect(within(threadEl).getByText("spec.pdf")).toBeInTheDocument();

    fireEvent.submit(threadInput.closest("form")!);
    await waitFor(() =>
      expect(createMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({
          content: "With file",
          threadRootMessageId: "root-3",
          attachments: [expect.objectContaining({ url: "http://im.local/im/uploads/spec.pdf", file_name: "spec.pdf" })],
        }),
      ),
    );
  });
});
