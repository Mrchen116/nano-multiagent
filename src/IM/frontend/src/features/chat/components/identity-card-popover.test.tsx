import { createTestQueryClient, withMemoryRouter } from "../../../test/query-providers";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLanguage } from "../../../i18n";
import type { Conversation, Message } from "../chat-types";
import type { Contact } from "../contacts-api";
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
    { type: "agent", id: "planner", user_id: "ag-planner", display_name: "Planner" },
    { type: "agent", id: "lin-pa", user_id: "pa-lin", role: "personal", display_name: "Lin PA" },
    { type: "agent", id: "qa-bot", user_id: "ag-qa", display_name: "QA Bot" },
  ],
  participant_ids: ["u-self", "u-lin", "ag-planner", "pa-lin", "ag-qa"],
};

const CONTACTS: Contact[] = [
  { user_id: "u-self", kind: "human", display_name: "Alex", username: "alex", signature: "Building things" },
  { user_id: "u-lin", kind: "human", display_name: "Lin Xia", username: "linxia", signature: "On a walk" },
  {
    user_id: "ag-planner",
    kind: "agent",
    agent_id: "planner",
    owner_id: "u-lin",
    owner_user_id: "u-lin",
    owner_display_name: "Lin Xia",
    display_name: "Planner",
    signature: "Plans sprints",
    work_mode: "global",
    node_name: "Lin Mac",
    status: "online",
  },
  {
    user_id: "pa-lin",
    kind: "agent",
    role: "personal",
    agent_id: "lin-pa",
    owner_id: "u-lin",
    owner_user_id: "u-lin",
    owner_display_name: "Lin Xia",
    display_name: "Lin PA",
    signature: "Should stay hidden for PA",
    work_mode: "global",
    status: "online",
  },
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

describe("Unified IdentityCardPopover & quick @mention in MessagePane", () => {
  beforeEach(async () => {
    await act(async () => setLanguage("en"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("opens unified identity card for colleagues, colleague PA, unsigned ordinary Agents, and @mention chips with no @Mention button", async () => {
    const user = userEvent.setup();
    const onStartDirectChat = vi.fn().mockResolvedValue(undefined);
    const messages: Message[] = [
      msg({ id: "m-human", content: 'Hi <mention type="user" target_id="u-lin"/> and <mention type="user" target_id="ag-qa"/>!' }),
      msg({
        id: "m-qa",
        sender_type: "agent",
        sender_user_id: "ag-qa",
        sender: { type: "agent", id: "qa-bot", user_id: "ag-qa", display_name: "QA Bot" },
        content: 'Synced with <mention type="user" target_id="u-lin"/> on **scope**.',
        reply_to: {
          message_id: "m-human",
          sender: { type: "user", id: "u-lin", display_name: "Lin Xia" },
          content: 'Quote <mention type="user" target_id="u-lin"/> inside link',
          attachments: [],
        },
      }),
      msg({
        id: "m-pa",
        sender_type: "agent",
        sender_user_id: "pa-lin",
        sender: { type: "agent", id: "lin-pa", user_id: "pa-lin", role: "personal", display_name: "Lin PA" },
        content: "Noted on Lin Xia's behalf.",
      }),
    ];

    const client = createTestQueryClient();
    const { container } = render(
      withMemoryRouter(
        client,
        <MessagePane
          conversation={GROUP_CONV}
          messages={messages}
          selfUserId="u-self"
          contacts={CONTACTS}
          onStartDirectChat={onStartDirectChat}
          mentionCandidates={[]}
          onSend={vi.fn()}
        />,
      ),
    );

    // Quote preview inside <Link className="chat-message-quote"> must NOT nest a <button>.
    const quoteLink = container.querySelector(".chat-message-quote")!;
    expect(quoteLink.querySelector("button")).toBeNull();

    // 1. Human colleague avatar opens unified card with Message & profile link, NO "@ Mention" button.
    await user.click(screen.getByRole("button", { name: "View Lin Xia’s card" }));
    const humanCard = await screen.findByRole("dialog", { name: "Lin Xia" });
    expect(within(humanCard).getByText("On a walk")).toBeVisible();
    expect(within(humanCard).getByRole("link", { name: /Lin Xia/ })).toHaveAttribute("href", "/people/u-lin");
    expect(within(humanCard).getByText("@linxia")).toBeVisible();
    expect(within(humanCard).getByRole("button", { name: "Message" })).toBeVisible();
    expect(within(humanCard).queryByRole("button", { name: /@ Mention|@ 提及/ })).toBeNull();
    await user.keyboard("{Escape}");

    // 2. Unsigned ordinary Agent avatar opens unified card with clickable owner link & Message, no raw agent_id.
    await user.click(screen.getByRole("button", { name: "View QA Bot’s card" }));
    const qaCard = await screen.findByRole("dialog", { name: "QA Bot" });
    expect(within(qaCard).getByRole("link", { name: "Lin Xia" })).toHaveAttribute("href", "/people/u-lin");
    expect(within(qaCard).getByRole("link", { name: /QA Bot/ })).toHaveAttribute("href", "/settings/agents/qa-bot");
    expect(within(qaCard).queryByText("qa-bot")).toBeNull();
    await user.click(within(qaCard).getByRole("button", { name: "Message" }));
    expect(onStartDirectChat).toHaveBeenCalledWith(expect.objectContaining({ agent_id: "qa-bot" }));

    // 3. Colleague public PA avatar opens unified card with owner link & Message, NO profile link, NO signature.
    await user.click(screen.getByRole("button", { name: "View Lin PA’s card" }));
    const paCard = await screen.findByRole("dialog", { name: "Lin PA" });
    expect(within(paCard).getByRole("link", { name: "Lin Xia" })).toHaveAttribute("href", "/people/u-lin");
    expect(within(paCard).queryByRole("link", { name: /Lin PA/ })).toBeNull();
    expect(within(paCard).queryByText("Should stay hidden for PA")).toBeNull();
    expect(within(paCard).getByRole("button", { name: "Message" })).toBeVisible();
    await user.keyboard("{Escape}");

    // 4. Inline @mention chips for both human & Agent open the unified card.
    const humanBubble = screen.getByTestId("message-bubble-m-human");
    await user.click(within(humanBubble).getByRole("button", { name: "@QA Bot" }));
    expect(await screen.findByRole("dialog", { name: "QA Bot" })).toBeVisible();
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

    const composer = screen.getByPlaceholderText(/Message Product Daily/);
    await user.type(composer, "Quick check:");

    // Click human sender name -> inserts @Lin Xia without opening dialog.
    await user.click(screen.getByRole("button", { name: "Mention Lin Xia" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(composer).toHaveValue("Quick check: @Lin Xia ");

    // Click Agent sender name -> inserts @QA Bot as well.
    await user.click(screen.getByRole("button", { name: "Mention QA Bot" }));
    expect(composer).toHaveValue("Quick check: @Lin Xia @QA Bot ");

    await user.type(composer, "ready?");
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

    const mainComposer = screen.getByPlaceholderText(/Message Product Daily/);
    const threadComposer = within(threadCol).getByPlaceholderText(/Reply in thread/);
    expect(mainComposer).toHaveValue("");
    expect(threadComposer).toHaveValue("@Lin Xia ");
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
    const composer = screen.getByPlaceholderText(/Message Product Daily/);

    // Move >6px during press cancels long-press and does not insert mention or open card.
    fireEvent.pointerDown(trigger, { button: 0, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(trigger, { clientX: 20, clientY: 32 });
    act(() => { vi.advanceTimersByTime(500); });
    fireEvent.pointerCancel(trigger);
    expect(composer).toHaveValue("");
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
    expect(composer).toHaveValue("@Lin Xia ");
    expect(screen.queryByRole("dialog")).toBeNull();

    // Short tap still opens the unified identity card.
    fireEvent.pointerDown(trigger, { button: 0, clientX: 20, clientY: 20 });
    act(() => { vi.advanceTimersByTime(100); });
    fireEvent.pointerUp(trigger);
    fireEvent.click(trigger, { detail: 1 });
    expect(screen.getByRole("dialog", { name: "Lin Xia" })).toBeVisible();
  });

  it("links the direct-user header and opens unified card from direct-agent header (hiding redundant Message button)", async () => {
    const user = userEvent.setup();
    const client = createTestQueryClient();

    // 1. Direct-user header links to /people/:id and drops link when contact visibility is lost.
    const directUserConv: Conversation = {
      ...GROUP_CONV,
      type: "direct",
      direct_kind: "user-user",
      title: "Lin Xia",
      participants: GROUP_CONV.participants.slice(0, 2),
      participant_ids: ["u-self", "u-lin"],
    };
    const pane = (contacts: Contact[]) =>
      withMemoryRouter(
        client,
        <MessagePane
          conversation={directUserConv}
          messages={[]}
          selfUserId="u-self"
          contacts={contacts}
          mentionCandidates={[]}
          onSend={vi.fn()}
        />,
      );
    const view = render(pane(CONTACTS));
    expect(screen.getByRole("link", { name: "Lin Xia" })).toHaveAttribute("href", "/people/u-lin");
    expect(screen.getByText("On a walk")).toBeVisible();
    view.rerender(pane(CONTACTS.slice(0, 1)));
    expect(screen.queryByText("On a walk")).toBeNull();
    expect(screen.queryByRole("link", { name: "Lin Xia" })).toBeNull();
    view.unmount();

    // 2. Direct-agent header works even for unsigned single-thread Agents and hides redundant Message button.
    const directAgentConv: Conversation = {
      ...GROUP_CONV,
      id: "dm-qa",
      type: "direct",
      direct_kind: "user-agent",
      title: "QA Bot",
      participants: [
        GROUP_CONV.participants[0]!,
        { type: "agent", id: "qa-bot", user_id: "ag-qa", display_name: "QA Bot" },
      ],
      participant_ids: ["u-self", "ag-qa"],
    };
    render(
      withMemoryRouter(
        client,
        <MessagePane
          conversation={directAgentConv}
          messages={[]}
          selfUserId="u-self"
          contacts={CONTACTS}
          onStartDirectChat={vi.fn()}
          mentionCandidates={[]}
          onSend={vi.fn()}
        />,
      ),
    );
    await user.click(screen.getByRole("button", { name: "QA Bot" }));
    const dialog = await screen.findByRole("dialog", { name: "QA Bot" });
    expect(within(dialog).getByRole("link", { name: "Lin Xia" })).toHaveAttribute("href", "/people/u-lin");
    expect(within(dialog).queryByRole("button", { name: "Message" })).toBeNull();
  });

  it("never renders an identity trigger or quick-mention button for external unmapped surrogate senders", () => {
    const client = createTestQueryClient();
    render(
      withMemoryRouter(
        client,
        <MessagePane
          conversation={GROUP_CONV}
          messages={[
            msg({
              id: "m-ext-surrogate",
              sender_user_id: "u-lin",
              sender: {
                type: "user",
                id: "u-lin",
                user_id: "u-lin",
                display_name: "External Visitor",
                avatar_id: "external:feishu:ou_abc",
              },
              content: "From Feishu",
            }),
          ]}
          selfUserId="u-self"
          contacts={CONTACTS}
          onStartDirectChat={vi.fn()}
          mentionCandidates={[]}
          onSend={vi.fn()}
        />,
      ),
    );

    expect(screen.queryByRole("button", { name: /View .* card/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /Mention External Visitor/i })).toBeNull();
  });
});
