import { createTestQueryClient, withMemoryRouter } from "../../../test/query-providers";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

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
    { type: "agent", id: "planner", user_id: "ag-planner", display_name: "Planner" }
  ],
  participant_ids: ["u-self", "u-lin", "ag-planner"]
};

const CONTACTS: Contact[] = [
  { user_id: "u-self", kind: "human", display_name: "Alex", username: "alex" },
  { user_id: "u-lin", kind: "human", display_name: "Lin Xia", username: "linxia", signature: "On a walk" },
  {
    user_id: "pa-lin",
    kind: "agent",
    role: "personal",
    agent_id: "lin-pa",
    owner_id: "o-lin",
    owner_user_id: "u-lin",
    display_name: "Lin PA",
    status: "online"
  },
  {
    user_id: "ag-qa",
    kind: "agent",
    agent_id: "qa-bot",
    owner_id: "o-lin",
    owner_user_id: "u-lin",
    display_name: "QA Bot",
    status: "online"
  }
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
    ...over
  };
}

describe("PersonPopover in MessagePane", () => {
  beforeEach(async () => {
    await act(async () => setLanguage("en"));
  });

  it("opens colleague card from group avatar and @mention chips (excluding quote previews), messages or appends @mention", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn().mockResolvedValue(undefined);
    const onStartDirectChat = vi.fn().mockResolvedValue(undefined);
    const messages: Message[] = [
      msg({ id: "m-human", content: 'Hi <mention type="user" target_id="u-lin"/>!' }),
      msg({
        id: "m-agent",
        sender_type: "agent",
        sender_user_id: "ag-planner",
        sender: { type: "agent", id: "planner", user_id: "ag-planner", display_name: "Planner" },
        content: 'Synced with <mention type="user" target_id="u-lin"/> on **scope**.',
        reply_to: {
          message_id: "m-human",
          sender: { type: "user", id: "u-lin", display_name: "Lin Xia" },
          content: 'Quote <mention type="user" target_id="u-lin"/> inside link',
          attachments: []
        }
      })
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
          mentionCandidates={[
            { user_id: "u-lin", display_name: "Lin Xia", initials: "LX", status: "online" }
          ]}
          onSend={onSend}
        />,
      )
    );

    // Quote preview inside <Link className="chat-message-quote"> must NOT nest a <button>.
    const quoteLink = container.querySelector(".chat-message-quote")!;
    expect(quoteLink.querySelector("button")).toBeNull();

    expect(screen.queryByText("On a walk")).toBeNull();
    // Clicking the colleague's message avatar opens PersonPopover.
    await user.click(screen.getByRole("button", { name: "View Lin Xia’s card" }));
    const dialog = await screen.findByRole("dialog", { name: "Lin Xia" });
    expect(within(dialog).getByText("On a walk")).toBeVisible();
    expect(within(dialog).getByRole("link", { name: /Lin Xia/ })).toHaveAttribute("href", "/people/u-lin");
    expect(within(dialog).getByText("@linxia")).toBeVisible();
    expect(within(dialog).queryByText("Lin PA")).toBeNull();
    expect(within(dialog).queryByText("QA Bot")).toBeNull();

    // Pre-type a draft, reopen via Markdown @mention chip, and click "@ Mention" to verify non-destructive append + wire tag!
    await user.keyboard("{Escape}");
    const composer = screen.getByPlaceholderText(/Message Product Daily/);
    await user.type(composer, "Quick check:");

    const agentBubble = screen.getByTestId("message-bubble-m-agent");
    await user.click(within(agentBubble).getByRole("button", { name: "@Lin Xia" }));
    const dialogFromMention = await screen.findByRole("dialog", { name: "Lin Xia" });
    await user.click(within(dialogFromMention).getByRole("button", { name: "@ Mention" }));

    expect(composer).toHaveValue("Quick check: @Lin Xia ");
    await user.type(composer, "ready?");
    await user.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() =>
      expect(onSend).toHaveBeenCalledWith(
        'Quick check: <mention type="user" target_id="u-lin"/> ready?',
        [],
        undefined,
        expect.any(String)
      )
    );
  });

  it("links the direct peer and drops the signature and link when contact visibility is lost", () => {
    const client = createTestQueryClient();
    const conversation: Conversation = { ...GROUP_CONV, type: "direct", direct_kind: "user-user", title: "Lin Xia",
      participants: GROUP_CONV.participants.slice(0, 2), participant_ids: ["u-self", "u-lin"] };
    const pane = (contacts: Contact[]) => withMemoryRouter(client,
      <MessagePane conversation={conversation} messages={[]} selfUserId="u-self" contacts={contacts} mentionCandidates={[]} onSend={vi.fn()} />);
    const view = render(pane(CONTACTS));
    expect(screen.getByRole("link", { name: "Lin Xia" })).toHaveAttribute("href", "/people/u-lin");
    expect(screen.getByText("On a walk")).toBeVisible();
    view.rerender(pane(CONTACTS.slice(0, 1)));
    expect(screen.queryByText("On a walk")).toBeNull();
    expect(screen.queryByRole("link", { name: "Lin Xia" })).toBeNull();
  });

  it("never renders a colleague card trigger for external unmapped surrogate senders", () => {
    const client = createTestQueryClient();
    render(
      withMemoryRouter(
        client,
        <MessagePane
          conversation={GROUP_CONV}
          messages={[
            msg({
              id: "m-ext-surrogate",
              // Surrogate sender_user_id matches real colleague u-lin, distinguished by external: avatar_id!
              sender_user_id: "u-lin",
              sender: {
                type: "user",
                id: "u-lin",
                user_id: "u-lin",
                display_name: "External Visitor",
                avatar_id: "external:feishu:ou_abc"
              },
              content: "From Feishu"
            })
          ]}
          selfUserId="u-self"
          contacts={CONTACTS}
          onStartDirectChat={vi.fn()}
          mentionCandidates={[]}
          onSend={vi.fn()}
        />,
      )
    );

    expect(screen.queryByRole("button", { name: /View .* card/i })).toBeNull();
  });

  it.each(["avatar", "mention"])("inserts @mention into the thread composer from the thread %s", async trigger => {
    const user = userEvent.setup();
    const rootMsg = msg({ id: "m-root", content: 'Thread root mentioning <mention type="user" target_id="u-lin"/>' });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).includes("/threads/m-root")) {
          return Response.json({ root: rootMsg, following: true, items: [] });
        }
        return new Response(null, { status: 404 });
      })
    );

    try {
      const client = createTestQueryClient();
      const { container } = render(
        withMemoryRouter(
          client,
          <MessagePane
            conversation={GROUP_CONV}
            messages={[rootMsg]}
            initialThreadId="m-root"
            selfUserId="u-self-thread"
            contacts={CONTACTS}
            onStartDirectChat={vi.fn()}
            mentionCandidates={[
              { user_id: "u-lin", display_name: "Lin Xia", initials: "LX", status: "online" }
            ]}
            onSend={vi.fn()}
          />,
        )
      );

      const threadCol = await waitFor(() => {
        const el = container.querySelector(".chat-thread-column");
        expect(el).not.toBeNull();
        return el as HTMLElement;
      });
      const button = await within(threadCol).findByRole("button", { name: trigger === "avatar" ? "View Lin Xia’s card" : "@Lin Xia" });
      await user.click(button);
      expect(await screen.findByRole("dialog", { name: "Lin Xia" })).toBeVisible();
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("dialog", { name: "Lin Xia" })).not.toBeInTheDocument();
      expect(threadCol).toBeVisible();
      expect(button).toHaveFocus();
      await user.click(button);

      const dialog = await screen.findByRole("dialog", { name: "Lin Xia" });
      await user.click(within(dialog).getByRole("button", { name: "@ Mention" }));

      const mainComposer = screen.getByPlaceholderText(/Message Product Daily/);
      const threadComposer = within(threadCol).getByPlaceholderText(/Reply in thread/);
      expect(mainComposer).toHaveValue("");
      expect(threadComposer).toHaveValue("@Lin Xia ");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
