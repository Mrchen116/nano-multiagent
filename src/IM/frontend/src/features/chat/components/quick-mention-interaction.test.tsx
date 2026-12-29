import { createTestQueryClient, withMemoryRouter } from "../../../test/query-providers";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLanguage } from "../../../i18n";
import type { Conversation, Message } from "../chat-types";
import type { Contact } from "../contacts-api";
import { insertComposerText, readComposerSnapshot } from "./composer-test-helpers";
import { MessagePane } from "./message-pane";

const GROUP_CONV: Conversation = {
  id: "grp-1",
  title: "Product Daily",
  type: "group",
  direct_kind: null,
  owner_id: "u-self",
  creator_id: "u-self",
  is_pinned: false,
  is_muted: false,
  unread_count: 0,
  last_message_preview: null,
  last_message_at: null,
  created_at: "2026-01-01T00:00:00Z",
  run_state: "idle",
  source_agent_id: null,
  source_node_id: null,
  can_write: true,
  participants: [
    { type: "user", id: "u-self", user_id: "u-self", display_name: "Alex" },
    { type: "user", id: "u-lin", user_id: "u-lin", display_name: "Lin Xia" },
    { type: "agent", id: "qa-bot", user_id: "ag-qa", display_name: "QA Bot" },
  ],
  participant_ids: ["u-self", "u-lin", "ag-qa"],
};

const CONTACTS: Contact[] = [
  { user_id: "u-self", kind: "human", display_name: "Alex", username: "alex", signature: "Building things" },
  { user_id: "u-lin", kind: "human", display_name: "Lin Xia", username: "linxia", signature: "On a walk" },
  {
    user_id: "ag-qa",
    kind: "agent",
    agent_id: "qa-bot",
    owner_id: "u-lin",
    owner_user_id: "u-lin",
    owner_display_name: "Lin Xia",
    display_name: "QA Bot",
    work_mode: "single_thread",
    status: "online",
  },
];

function msg(over: Partial<Message>): Message {
  return {
    id: "m-1",
    conversation_id: "grp-1",
    sender_type: "user",
    sender_user_id: "u-lin",
    sender: { type: "user", id: "u-lin", user_id: "u-lin", display_name: "Lin Xia" },
    content: "Hello team!",
    attachments: [],
    permission_requests: [],
    delivery_status: "completed",
    created_at: "2026-01-01T10:00:00Z",
    ...over,
  };
}

describe("Quick @mention interactions in MessagePane and ThreadColumn", () => {
  beforeEach(async () => {
    await act(async () => setLanguage("en"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("supports desktop hover-@ quick mention on sender name for both humans and Agents without opening card", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn().mockResolvedValue(undefined);
    const messages: Message[] = [
      msg({ id: "m-lin", content: "Ping" }),
      msg({
        id: "m-qa",
        sender_type: "agent",
        sender_user_id: "ag-qa",
        sender: { type: "agent", id: "qa-bot", user_id: "ag-qa", display_name: "QA Bot" },
        content: "Ready",
      }),
    ];

    const client = createTestQueryClient();
    render(
      withMemoryRouter(
        client,
        <MessagePane
          conversation={GROUP_CONV}
          messages={messages}
          selfUserId="u-self"
          contacts={CONTACTS}
          onStartDirectChat={vi.fn()}
          mentionCandidates={[]}
          onSend={onSend}
        />,
      ),
    );

    const composer = screen.getByRole("textbox");
    await user.type(composer, "Quick check:");

    await user.click(screen.getByRole("button", { name: "Mention Lin Xia" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(readComposerSnapshot(composer).draft).toBe("Quick check: @Lin Xia ");

    await user.click(screen.getByRole("button", { name: "Mention QA Bot" }));
    expect(readComposerSnapshot(composer).draft).toBe("Quick check: @Lin Xia @QA Bot ");

    insertComposerText(composer, "ready?");
    await user.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() =>
      expect(onSend).toHaveBeenCalledWith(
        'Quick check: <mention type="user" target_id="u-lin"/> <mention type="user" target_id="ag-qa"/> ready?',
        [],
        undefined,
        expect.any(String),
      ),
    );
  });

  it("supports desktop hover-@ quick mention inside ThreadColumn targeting the thread composer", async () => {
    const user = userEvent.setup();
    const rootMsg = msg({ id: "m-root", content: "Thread root" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).includes("/threads/m-root")) {
          return Response.json({ root: rootMsg, following: true, items: [] });
        }
        return new Response(null, { status: 404 });
      }),
    );

    const client = createTestQueryClient();
    const { container } = render(
      withMemoryRouter(
        client,
        <MessagePane
          conversation={GROUP_CONV}
          messages={[rootMsg]}
          initialThreadId="m-root"
          selfUserId="u-self"
          contacts={CONTACTS}
          onStartDirectChat={vi.fn()}
          mentionCandidates={[]}
          onSend={vi.fn()}
        />,
      ),
    );

    const threadCol = await waitFor(() => {
      const el = container.querySelector(".chat-thread-column");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    const senderBtn = await within(threadCol).findByRole("button", { name: "Mention Lin Xia" });
    await user.click(senderBtn);

    const threadComposer = within(threadCol).getByRole("textbox");
    const mainComposer = screen.getAllByRole("textbox").find((el) => el !== threadComposer)!;
    expect(readComposerSnapshot(mainComposer).draft).toBe("");
    expect(readComposerSnapshot(threadComposer).draft).toBe("@Lin Xia ");
  });

  it("supports mobile 450ms long-press avatar to @mention without opening card, cancelling on >6px move", () => {
    vi.useFakeTimers();
    const client = createTestQueryClient();
    render(
      withMemoryRouter(
        client,
        <MessagePane
          conversation={GROUP_CONV}
          messages={[msg({ id: "m-lin", content: "Hello" })]}
          selfUserId="u-self"
          contacts={CONTACTS}
          onStartDirectChat={vi.fn()}
          mentionCandidates={[]}
          isMobile
          onSend={vi.fn()}
        />,
      ),
    );

    const trigger = screen.getByRole("button", { name: "View Lin Xia’s card" });
    const composer = screen.getByRole("textbox");

    fireEvent.pointerDown(trigger, { button: 0, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(trigger, { clientX: 20, clientY: 32 });
    act(() => { vi.advanceTimersByTime(500); });
    fireEvent.pointerCancel(trigger);
    expect(readComposerSnapshot(composer).draft).toBe("");
    expect(screen.queryByRole("dialog")).toBeNull();

    // Keyboard activation (detail === 0) after scroll-cancelled drag must still open the card.
    fireEvent.click(trigger, { detail: 0 });
    expect(screen.getByRole("dialog", { name: "Lin Xia" })).toBeVisible();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Lin Xia" })).toBeNull();

    // Hold still for 450ms -> inserts @Lin Xia and suppresses trailing pointer click.
    fireEvent.pointerDown(trigger, { button: 0, clientX: 20, clientY: 20 });
    act(() => { vi.advanceTimersByTime(450); });
    fireEvent.pointerUp(trigger);
    fireEvent.click(trigger, { detail: 1 });
    expect(readComposerSnapshot(composer).draft).toBe("@Lin Xia ");
    expect(screen.queryByRole("dialog")).toBeNull();

    // Short tap still opens the unified identity card.
    fireEvent.pointerDown(trigger, { button: 0, clientX: 20, clientY: 20 });
    act(() => { vi.advanceTimersByTime(100); });
    fireEvent.pointerUp(trigger);
    fireEvent.click(trigger, { detail: 1 });
    expect(screen.getByRole("dialog", { name: "Lin Xia" })).toBeVisible();
  });
});
