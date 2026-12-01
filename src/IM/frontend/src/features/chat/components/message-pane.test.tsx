import { act, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {MemoryRouter} from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from "vitest";

import "../../../i18n";
import * as desktopApi from "../../../desktop/desktop-api";
import { setDesktopBootContextForTest } from "../../../desktop/desktop-context";
import * as desktopAgents from "../../../desktop/use-desktop-local-agents";
import type { Attachment, Conversation, MentionCandidate, Message, PermissionRequest } from "../chat-types";
import { AttachmentPreviewTrigger } from "../interactive/open-intelligent-ui/attachment-images";
import { MessagePane, type ReadingPosition } from "./message-pane";

const DIRECT_CONV: Conversation = {
  id: "c1",
  title: "Planner",
  participants: [{ type: "agent", id: "a-planner", display_name: "Planner" }],
  participant_ids: ["a-planner"],
  type: "direct",
  direct_kind: "agent",
  owner_id: "u1",
  creator_id: "u1",
  is_pinned: false,
  is_muted: false,
  unread_count: 0,
  last_message_preview: null,
  last_message_at: null,
  created_at: "2026-01-01T00:00:00Z"
};

const GROUP_CONV: Conversation = {
  ...DIRECT_CONV,
  id: "c2",
  title: "Sprint Crew",
  type: "group",
  direct_kind: null,
  participants: [
    { type: "user", id: "u1", display_name: "You" },
    { type: "agent", id: "a-planner", display_name: "Planner" },
    { type: "agent", id: "a-coder", display_name: "Coder" }
  ],
  participant_ids: ["u1", "a-planner", "a-coder"]
};

const SAMPLE_MESSAGES: Message[] = [
  {
    id: "m1",
    conversation_id: "c1",
    sender: { type: "user", id: "u1", display_name: "You" },
    sender_user_id: "u1",
    sender_type: "user",
    content: "Hello",
    attachments: [],
    delivery_status: "completed",
    created_at: "2026-01-01T00:00:00Z",
    permission_requests: []
  },
  {
    id: "m2",
    conversation_id: "c1",
    sender: { type: "agent", id: "a-planner", display_name: "Planner" },
    sender_user_id: "u1",
    sender_type: "agent",
    content: "Hi back",
    attachments: [],
    delivery_status: "completed",
    created_at: "2026-01-01T00:00:01Z",
    permission_requests: []
  }
];

const MENTION_CANDIDATES: MentionCandidate[] = [
  { user_id: "a-planner", agent_id: "a-planner", display_name: "Planner", initials: "PL", status: "online" },
  { user_id: "a-coder", agent_id: "a-coder", display_name: "Coder", initials: "CO", status: "online" }
];

describe("MessagePane", () => {
  it("opens and reveals the original UNC file URL from a Windows Desktop chat message", async () => {
    setDesktopBootContextForTest({ imOrigin: "https://im.example", contextEpoch: 1, platform: "win32-x64" });
    const localAgents = vi.spyOn(desktopAgents, "useDesktopLocalAgentMap").mockReturnValue(
      new Map([["a-planner", { display_name: "Planner", workspace_root: "//fileserver/team/work" }]]),
    );
    const open = vi.spyOn(desktopApi, "openDesktopWorkspacePath").mockResolvedValue({ ok: true, resolved_path: "", is_directory: false });
    const pdf = "file://fileserver/team/work/total%20%231.pdf";
    const script = "file://fileserver/team/work/run%2Ecmd";
    try {
      render(<MessagePane conversation={DIRECT_CONV} messages={[{
        ...SAMPLE_MESSAGES[1], content: `[Report](${pdf}) [Script](${script})`,
      }]} mentionCandidates={[]} onSend={() => {}} />);
      await userEvent.click(screen.getByRole("link", { name: "Report" }));
      await userEvent.click(screen.getByRole("button", { name: "Open file" }));
      await userEvent.click(screen.getAllByRole("button", { name: "Show in Explorer" })[0]);
      await userEvent.click(screen.getByRole("link", { name: "Script" }));
      expect(open.mock.calls.map(([request]) => request)).toEqual([
        { agent_id: "a-planner", path: pdf, action: "open" },
        { agent_id: "a-planner", path: pdf, action: "open" },
        { agent_id: "a-planner", path: pdf, action: "reveal" },
        { agent_id: "a-planner", path: script, action: "reveal" },
      ]);
    } finally {
      setDesktopBootContextForTest(undefined);
      open.mockRestore();
      localAgents.mockRestore();
    }
  });

  it.each([false, true])('keeps a large group header compact and opens its member details (mobile=%s)', async isMobile => {
    const members = Array.from({length: 100}, (_, i) => ({type: 'user' as const, id: `member-${i}`, display_name: `Member ${i}`}));
    const open = vi.fn();
    const { container } = render(<MessagePane conversation={{...GROUP_CONV, participants:members}} messages={[]} mentionCandidates={[]} onSend={() => {}} onOpenConfig={open} isMobile={isMobile} />);
    const header = within(container.querySelector('.chat-pane-header')! as HTMLElement);
    expect(header.queryByText('Member 0')).not.toBeInTheDocument();
    await userEvent.click(header.getByRole('button', {name: '100 members'}));
    expect(open).toHaveBeenCalledOnce();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function setScrollMetrics(
    el: HTMLElement,
    metrics: { scrollTop: number; scrollHeight: number; clientHeight: number }
  ) {
    Object.defineProperty(el, "scrollTop", {
      configurable: true,
      get: () => metrics.scrollTop,
      set: (value) => {
        metrics.scrollTop = Number(value);
      },
    });
    Object.defineProperty(el, "scrollHeight", {
      configurable: true,
      get: () => metrics.scrollHeight,
    });
    Object.defineProperty(el, "clientHeight", {
      configurable: true,
      get: () => metrics.clientHeight,
    });
  }

  it('links each Global reply to its own message anchor in the same Agent Work', () => {
    const reply = SAMPLE_MESSAGES[1];
    render(<MemoryRouter><MessagePane conversation={DIRECT_CONV} messages={[reply, {...reply, id: 'older/reply?', content: 'Older reply'}]} globalAgentIds={['a-planner']} mentionCandidates={[]} onSend={() => {}} /></MemoryRouter>);
    const links = screen.getAllByRole('toolbar').flatMap(toolbar =>
      within(toolbar).queryAllByRole('link', {name: /^(Execution record|执行记录)$/i})
    );
    expect(document.querySelector('.chat-work-link')).toBeNull();
    expect(links.map(link => link.getAttribute('href'))).toEqual([
      '/settings/agents/a-planner?view=work&message_id=m2',
      '/settings/agents/a-planner?view=work&message_id=older%2Freply%3F'
    ]);
  });

  it("opens the Work action from the menu on a read-only reply with no text", () => {
    const reply = {...SAMPLE_MESSAGES[1], content: ""};
    render(<MemoryRouter><MessagePane conversation={{...DIRECT_CONV, can_write: false}}
      messages={[reply]} globalAgentIds={["a-planner"]} mentionCandidates={[]} onSend={() => {}} /></MemoryRouter>);

    const bubble = screen.getByTestId("message-bubble-m2");
    const rightClick = createEvent.contextMenu(bubble, {button: 2, buttons: 2});
    Object.defineProperty(rightClick, "pointerType", {value: "mouse"});
    fireEvent(bubble, rightClick);
    const action = screen.getByRole("menuitem", {name: /^(Execution record|执行记录)$/i});
    expect(action).toHaveAttribute("href", "/settings/agents/a-planner?view=work&message_id=m2");
    expect(screen.queryByTestId("message-thread-m2")).toBeNull();
    expect(action).toHaveFocus();
  });

  it("reads a private topic delivery through the DM watermark without rendering it in the timeline", () => {
    const onReadMessage = vi.fn();
    const props = {conversation: DIRECT_CONV, messages: SAMPLE_MESSAGES, mentionCandidates: [], onSend: vi.fn(), onReadMessage};
    const {rerender} = render(<MessagePane {...props} directReadThroughId="last-topic-reply" />);
    expect(onReadMessage).toHaveBeenLastCalledWith("last-topic-reply");
    const reply = {...SAMPLE_MESSAGES[0], id: "next-topic-reply", content: "inside the topic", thread_root_message_id: "m1"};
    rerender(<MessagePane {...props} messages={[...SAMPLE_MESSAGES, reply]} directReadThroughId={reply.id}/>);
    expect(screen.queryByText("inside the topic")).not.toBeInTheDocument();
    expect(onReadMessage).toHaveBeenLastCalledWith(reply.id);
    onReadMessage.mockClear();
    rerender(<MessagePane {...props} directReadThroughId="historical-topic" focusMessageId="m1" />);
    expect(onReadMessage).not.toHaveBeenCalled();
  });

  it("renders the conversation title and each message content", () => {
    render(
      <MessagePane
        conversation={DIRECT_CONV}
        messages={SAMPLE_MESSAGES}
        mentionCandidates={[]}
        onSend={() => {}}
      />
    );
    expect(screen.getByRole("heading", { name: "Planner" })).toBeInTheDocument();
    expect(screen.getByText("Hello")).toBeInTheDocument();
    expect(screen.getByText("Hi back")).toBeInTheDocument();
  });

  it("preserves authored line breaks and wrapping semantics in user messages", () => {
    const multilineUserMessage: Message = {
      ...SAMPLE_MESSAGES[0],
      id: "m-multiline-user",
      content: "line one\nline two",
    };
    render(
      <MessagePane
        conversation={DIRECT_CONV}
        messages={[multilineUserMessage]}
        mentionCandidates={[]}
        onSend={() => {}}
      />
    );

    expect(screen.getByTestId("message-bubble-m-multiline-user")
      .querySelector(".chat-message-body"))
      .toHaveClass("chat-bubble-content");
  });

  it("renders the configuration boundary before its anchor without message-bubble semantics", () => {
    render(
      <MessagePane
        conversation={DIRECT_CONV}
        timeline={[
          { type: "message", message: SAMPLE_MESSAGES[0]! },
          {
            type: "agent_config_changed",
            id: "boundary-1",
            conversation_id: "c1",
            agent_id: "a-planner",
            before_message_id: "m2",
            applied_at: "2026-07-22T00:00:00Z"
          },
          { type: "message", message: SAMPLE_MESSAGES[1]! }
        ]}
        mentionCandidates={[]}
        onSend={() => {}}
      />
    );

    const divider = screen.getByRole("separator", { name: "Agent 配置已更新" });
    const anchor = screen.getByTestId("message-bubble-m2");
    expect(divider).toHaveTextContent("Agent 配置已更新 · 后续请求将不再命中此前的上下文缓存");
    expect(divider.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(divider).not.toHaveClass("chat-bubble");
    expect(divider.querySelector("[data-message-id]")).toBeNull();
  });

  it("does not render an unanchored configuration boundary as an orphan timeline entry", () => {
    render(
      <MessagePane
        conversation={DIRECT_CONV}
        timeline={[
          {
            type: "agent_config_changed",
            id: "orphan-boundary",
            conversation_id: "c1",
            agent_id: "a-planner",
            before_message_id: "not-loaded",
            applied_at: "2026-07-22T00:00:00Z"
          },
          { type: "message", message: SAMPLE_MESSAGES[0]! }
        ]}
        mentionCandidates={[]}
        onSend={() => {}}
      />
    );

    expect(screen.queryByRole("separator", { name: "Agent 配置已更新" })).not.toBeInTheDocument();
  });

  it("keeps empty-chat introductions at the top and follows the first real message", () => {
    const props = {conversation:DIRECT_CONV, messages:[] as Message[], mentionCandidates:[], onSend:vi.fn()};
    const {container, rerender} = render(<MessagePane {...props} />);
    const scroller = container.querySelector(".chat-pane-messages") as HTMLElement;
    const metrics = {scrollTop:0, scrollHeight:900, clientHeight:400};
    setScrollMetrics(scroller, metrics);
    rerender(<MessagePane {...props} messages={[]} />);
    expect(scroller.scrollTop).toBe(0);
    rerender(<MessagePane {...props} messages={SAMPLE_MESSAGES} />);
    expect(scroller.scrollTop).toBe(900);
  });

  it.each([false, true])("restores the saved row unless the conversation advanced while away (new=%s)", newMessage => {
    const readingPositions = new Map<string, ReadingPosition>();
    const props = { conversation: DIRECT_CONV, messages: SAMPLE_MESSAGES, readingPositions, mentionCandidates: [], onSend: vi.fn() };
    const first = render(<MessagePane {...props} />);
    setScrollMetrics(first.container.querySelector(".chat-pane-messages")!, {scrollTop: 200, scrollHeight: 1200, clientHeight: 400});
    const row = first.container.querySelector<HTMLElement>('[data-message-id="m1"]')!;
    vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, -12, 100, 60));
    first.unmount();
    expect(readingPositions.get("c1")).toMatchObject({anchorId: "m1", offset: -12, latestId: "m2"});

    const conversation = {...DIRECT_CONV, last_message_at: newMessage ? "2026-01-01T00:00:02Z" : null};
    const second = render(<MessagePane {...props} conversation={conversation} messages={[]} />);
    const scroll = second.container.querySelector<HTMLElement>(".chat-pane-messages")!;
    setScrollMetrics(scroll, {scrollTop: 0, scrollHeight: 1200, clientHeight: 400});
    second.rerender(<MessagePane {...props} conversation={conversation} />);
    expect(scroll.scrollTop).toBe(newMessage ? 1200 : 12);
  });

  it("preserves a deep-linked position until the conversation is opened normally", () => {
    const props={conversation:DIRECT_CONV,messages:[] as Message[],selfUserId:"u1",mentionCandidates:[],onSend:vi.fn(),focusMessageId:"m1"};
    const {container,rerender}=render(<MessagePane {...props}/>);
    const scroller=container.querySelector(".chat-pane-messages") as HTMLElement;
    const metrics={scrollTop:0,scrollHeight:1800,clientHeight:400};
    setScrollMetrics(scroller,metrics);
    rerender(<MessagePane {...props} messages={SAMPLE_MESSAGES}/>);
    expect(scroller.scrollTop).toBe(0);
    const refreshed = [...SAMPLE_MESSAGES, {...SAMPLE_MESSAGES[1], id: "m3"}];
    rerender(<MessagePane {...props} messages={refreshed}/>);
    expect(scroller.scrollTop).toBe(0);
    rerender(<MessagePane {...props} messages={refreshed} focusMessageId={null}/>);
    expect(scroller.scrollTop).toBe(1800);
  });

  describe("history pagination scroll trigger (feat-451 R1)", () => {
    const MANY_MESSAGES: Message[] = Array.from({ length: 8 }, (_, idx) => ({
      id: `hist-${idx + 1}`,
      conversation_id: "c1",
      sender: idx % 2 === 0
        ? { type: "user", id: "u1", display_name: "You" }
        : { type: "agent", id: "a-planner", display_name: "Planner" },
      sender_user_id: idx % 2 === 0 ? "u1" : "a-planner",
      sender_type: idx % 2 === 0 ? "user" : "agent",
      content: `history message ${idx + 1}`,
      attachments: [],
      delivery_status: "completed",
      created_at: `2026-01-01T00:00:0${idx}Z`,
      permission_requests: []
    }));

    it("calls onLoadOlder when scrollTop enters the upper third of scrollable content", () => {
      const onLoadOlder = vi.fn();
      const { container } = render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={MANY_MESSAGES}
          mentionCandidates={[]}
          hasMoreHistory
          isLoadingHistory={false}
          onLoadOlder={onLoadOlder}
          onSend={() => {}}
        />
      );
      const scroller = container.querySelector(".chat-pane-messages") as HTMLElement;
      setScrollMetrics(scroller, {
        scrollTop: 260,
        scrollHeight: 1200,
        clientHeight: 300
      });

      fireEvent.scroll(scroller);

      expect(onLoadOlder).toHaveBeenCalledTimes(1);
    });

    it("does not call onLoadOlder below the upper-third threshold or while loading", () => {
      const onLoadOlder = vi.fn();
      const { container, rerender } = render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={MANY_MESSAGES}
          mentionCandidates={[]}
          hasMoreHistory
          isLoadingHistory={false}
          onLoadOlder={onLoadOlder}
          onSend={() => {}}
        />
      );
      const scroller = container.querySelector(".chat-pane-messages") as HTMLElement;
      setScrollMetrics(scroller, {
        scrollTop: 400,
        scrollHeight: 1200,
        clientHeight: 300
      });
      fireEvent.scroll(scroller);
      expect(onLoadOlder).not.toHaveBeenCalled();

      rerender(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={MANY_MESSAGES}
          mentionCandidates={[]}
          hasMoreHistory
          isLoadingHistory
          onLoadOlder={onLoadOlder}
          onSend={() => {}}
        />
      );
      setScrollMetrics(scroller, {
        scrollTop: 100,
        scrollHeight: 1200,
        clientHeight: 300
      });
      fireEvent.scroll(scroller);
      expect(onLoadOlder).not.toHaveBeenCalled();
    });

    it("keeps the prior anchor message at the same viewport position after older messages prepend", () => {
      const beforeAnchorOffset = 240;
      const afterAnchorOffset = 640;
      let anchorOffset = beforeAnchorOffset;
      const { container, rerender } = render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={MANY_MESSAGES}
          mentionCandidates={[]}
          hasMoreHistory
          isLoadingHistory={false}
          onLoadOlder={() => {}}
          onSend={() => {}}
        />
      );
      const scroller = container.querySelector(".chat-pane-messages") as HTMLElement;
      setScrollMetrics(scroller, {
        scrollTop: beforeAnchorOffset,
        scrollHeight: 900,
        clientHeight: 300
      });
      const anchor = screen.getByTestId("message-bubble-hist-4").closest(".chat-bubble") as HTMLElement;
      Object.defineProperty(anchor, "offsetTop", {
        configurable: true,
        get: () => anchorOffset,
      });

      rerender(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={MANY_MESSAGES}
          mentionCandidates={[]}
          hasMoreHistory
          isLoadingHistory
          onLoadOlder={() => {}}
          onSend={() => {}}
        />
      );

      anchorOffset = afterAnchorOffset;
      rerender(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[
            {
              ...MANY_MESSAGES[0]!,
              id: "older-1",
              content: "older message",
              created_at: "2025-12-31T23:59:00Z"
            },
            ...MANY_MESSAGES
          ]}
          mentionCandidates={[]}
          hasMoreHistory
          isLoadingHistory={false}
          onLoadOlder={() => {}}
          onSend={() => {}}
        />
      );

      expect(scroller.scrollTop).toBe(afterAnchorOffset);
    });

    it("does not treat the user as near bottom after restoring an older-history anchor away from bottom", () => {
      let anchorOffset = 600;
      const { container, rerender } = render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={MANY_MESSAGES}
          mentionCandidates={[]}
          hasMoreHistory
          isLoadingHistory={false}
          onLoadOlder={() => {}}
          onSend={() => {}}
        />
      );
      const scroller = container.querySelector(".chat-pane-messages") as HTMLElement;
      const metrics = { scrollTop: 600, scrollHeight: 900, clientHeight: 300 };
      setScrollMetrics(scroller, metrics);
      fireEvent.scroll(scroller);
      const anchor = screen.getByTestId("message-bubble-hist-1").closest(".chat-bubble") as HTMLElement;
      Object.defineProperty(anchor, "offsetTop", {
        configurable: true,
        get: () => anchorOffset,
      });

      rerender(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={MANY_MESSAGES}
          mentionCandidates={[]}
          hasMoreHistory
          isLoadingHistory
          onLoadOlder={() => {}}
          onSend={() => {}}
        />
      );

      anchorOffset = 100;
      metrics.scrollHeight = 1200;
      rerender(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[
            {
              ...MANY_MESSAGES[0]!,
              id: "older-near-bottom-1",
              content: "older near bottom reset",
              created_at: "2025-12-31T23:59:00Z"
            },
            ...MANY_MESSAGES
          ]}
          mentionCandidates={[]}
          hasMoreHistory
          isLoadingHistory={false}
          onLoadOlder={() => {}}
          onSend={() => {}}
        />
      );
      expect(scroller.scrollTop).toBe(100);

      metrics.scrollHeight = 1300;
      rerender(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[
            {
              ...MANY_MESSAGES[0]!,
              id: "older-near-bottom-1",
              content: "older near bottom reset",
              created_at: "2025-12-31T23:59:00Z"
            },
            ...MANY_MESSAGES,
            {
              ...MANY_MESSAGES[0]!,
              id: "live-after-anchor-restore",
              content: "live after anchor restore",
              created_at: "2026-01-01T00:00:20Z"
            }
          ]}
          mentionCandidates={[]}
          hasMoreHistory
          isLoadingHistory={false}
          onLoadOlder={() => {}}
          onSend={() => {}}
        />
      );

      expect(scroller.scrollTop).toBe(100);
    });

    it("clears an in-flight history anchor when switching conversations", () => {
      const beforeAnchorOffset = 240;
      const afterAnchorOffset = 640;
      let anchorOffset = beforeAnchorOffset;
      const { container, rerender } = render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={MANY_MESSAGES}
          mentionCandidates={[]}
          hasMoreHistory
          isLoadingHistory={false}
          onLoadOlder={() => {}}
          onSend={() => {}}
        />
      );
      const scroller = container.querySelector(".chat-pane-messages") as HTMLElement;
      setScrollMetrics(scroller, {
        scrollTop: beforeAnchorOffset,
        scrollHeight: 900,
        clientHeight: 300
      });
      const anchor = screen.getByTestId("message-bubble-hist-4").closest(".chat-bubble") as HTMLElement;
      Object.defineProperty(anchor, "offsetTop", {
        configurable: true,
        get: () => anchorOffset,
      });

      rerender(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={MANY_MESSAGES}
          mentionCandidates={[]}
          hasMoreHistory
          isLoadingHistory
          onLoadOlder={() => {}}
          onSend={() => {}}
        />
      );

      anchorOffset = afterAnchorOffset;
      rerender(
        <MessagePane
          conversation={{ ...DIRECT_CONV, id: "c-next", title: "Writer" }}
          messages={[
            {
              ...MANY_MESSAGES[3]!,
              conversation_id: "c-next",
              content: "next conversation message",
              created_at: "2026-01-02T00:00:00Z"
            }
          ]}
          mentionCandidates={[]}
          hasMoreHistory={false}
          isLoadingHistory={false}
          onLoadOlder={() => {}}
          onSend={() => {}}
        />
      );

      expect(scroller.scrollTop).not.toBe(afterAnchorOffset);
    });

    it("renders loading and no-more history status at the top of the message list", () => {
      const { rerender } = render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={MANY_MESSAGES}
          mentionCandidates={[]}
          hasMoreHistory
          isLoadingHistory
          onLoadOlder={() => {}}
          onSend={() => {}}
        />
      );
      expect(screen.getByText(/Loading earlier messages/i)).toBeInTheDocument();

      rerender(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={MANY_MESSAGES}
          mentionCandidates={[]}
          hasMoreHistory={false}
          isLoadingHistory={false}
          onLoadOlder={() => {}}
          onSend={() => {}}
        />
      );
      expect(screen.getByText(/No earlier messages/i)).toBeInTheDocument();
    });

    it("does not render no-more history status while history metadata is unknown", () => {
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={MANY_MESSAGES}
          mentionCandidates={[]}
          hasMoreHistory={undefined}
          isLoadingHistory={false}
          onLoadOlder={() => {}}
          onSend={() => {}}
        />
      );

      expect(screen.queryByText(/No earlier messages/i)).not.toBeInTheDocument();
    });
  });

  describe("smart auto-scroll and composer input behavior (feat-451 R2)", () => {
    const BASE_MESSAGES: Message[] = Array.from({ length: 3 }, (_, idx) => ({
      id: `scroll-${idx + 1}`,
      conversation_id: "c1",
      sender: idx % 2 === 0
        ? { type: "user", id: "u1", display_name: "You" }
        : { type: "agent", id: "a-planner", display_name: "Planner" },
      sender_user_id: idx % 2 === 0 ? "u1" : "a-planner",
      sender_type: idx % 2 === 0 ? "user" : "agent",
      content: `scroll message ${idx + 1}`,
      attachments: [],
      delivery_status: "completed",
      created_at: `2026-01-01T00:00:0${idx}Z`,
      permission_requests: []
    }));

    it("does not auto-scroll to bottom when a new message arrives while the user is reading history", () => {
      const { container, rerender } = render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={BASE_MESSAGES}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );
      const scroller = container.querySelector(".chat-pane-messages") as HTMLElement;
      const metrics = { scrollTop: 120, scrollHeight: 1200, clientHeight: 300 };
      setScrollMetrics(scroller, metrics);
      fireEvent.scroll(scroller);

      rerender(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[
            ...BASE_MESSAGES,
            {
              ...BASE_MESSAGES[0]!,
              id: "scroll-new",
              content: "new arrival",
              created_at: "2026-01-01T00:00:10Z"
            }
          ]}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );

      expect(scroller.scrollTop).toBe(120);
    });

    it("auto-scrolls to bottom when a new message arrives and the user is already near bottom", () => {
      const { container, rerender } = render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={BASE_MESSAGES}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );
      const scroller = container.querySelector(".chat-pane-messages") as HTMLElement;
      const metrics = { scrollTop: 860, scrollHeight: 1200, clientHeight: 300 };
      setScrollMetrics(scroller, metrics);
      fireEvent.scroll(scroller);
      metrics.scrollHeight = 1400;

      rerender(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[
            ...BASE_MESSAGES,
            {
              ...BASE_MESSAGES[0]!,
              id: "scroll-bottom-new",
              content: "bottom arrival",
              created_at: "2026-01-01T00:00:10Z"
            }
          ]}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );

      expect(scroller.scrollTop).toBe(1400);
    });

    it("inserts a newline on mobile Enter and sends the complete draft only with the button", async () => {
      const user = userEvent.setup();
      const onSend = vi.fn();
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={BASE_MESSAGES}
          mentionCandidates={[]}
          isMobile
          onSend={onSend}
        />
      );
      const composer = screen.getByRole("textbox") as HTMLTextAreaElement;
      await user.type(composer, "first line");
      await user.keyboard("{Enter}");
      await user.type(composer, "second line");
      expect(onSend).not.toHaveBeenCalled();
      expect(composer.value).toBe("first line\nsecond line");
      await user.click(screen.getByRole("button", { name: "Send" }));
      expect(onSend).toHaveBeenCalledWith("first line\nsecond line", [], undefined, expect.any(String));
      expect(composer.value).toBe("");
    });

    it("sends on desktop Enter without Shift and clears the composer", async () => {
      const user = userEvent.setup();
      const onSend = vi.fn();
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={BASE_MESSAGES}
          mentionCandidates={[]}
          isMobile={false}
          onSend={onSend}
        />
      );
      const composer = screen.getByRole("textbox") as HTMLTextAreaElement;
      await user.type(composer, "desktop send");
      await user.keyboard("{Enter}");
      expect(onSend).toHaveBeenCalledWith("desktop send", [], undefined, expect.any(String));
      expect(composer.value).toBe("");
    });

    it.each([
      { isComposing: true, keyCode: 13 },
      { isComposing: false, keyCode: 229 },
    ])("leaves an IME confirmation Enter to the input method (%j)", async (imeEvent) => {
      const user = userEvent.setup();
      const onSend = vi.fn();
      render(<MessagePane conversation={DIRECT_CONV} messages={BASE_MESSAGES} mentionCandidates={[]} onSend={onSend} />);
      const composer = screen.getByRole("textbox");
      await user.type(composer, "confirmed draft");

      await act(async () => {
        expect(fireEvent.keyDown(composer, { key: "Enter", ...imeEvent })).toBe(true);
        fireEvent.keyDown(composer, { key: "Enter", keyCode: 13, repeat: true });
      });
      expect(onSend).not.toHaveBeenCalled();
      expect(composer).toHaveValue("confirmed draft");

      fireEvent.keyUp(composer, { key: "Enter", keyCode: 13 });
      await user.keyboard("{Enter}");
      expect(onSend).toHaveBeenCalledExactlyOnceWith("confirmed draft", [], undefined, expect.any(String));
      expect(composer).toHaveValue("");
    });

    it("keeps the draft when the asynchronous send fails", async () => {
      const user = userEvent.setup();
      const onSend = vi.fn().mockRejectedValue(new Error("send failed"));
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={BASE_MESSAGES}
          mentionCandidates={[]}
          onSend={onSend}
        />
      );
      const composer = screen.getByRole("textbox") as HTMLTextAreaElement;
      await user.type(composer, "retry this draft");
      await user.keyboard("{Enter}");

      await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
      expect(composer.value).toBe("retry this draft");
    });

    it("does not submit the retained draft twice while its send is pending", async () => {
      const user = userEvent.setup();
      const onSend = vi.fn(() => new Promise<void>(() => {}));
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={BASE_MESSAGES}
          mentionCandidates={[]}
          onSend={onSend}
        />
      );
      const composer = screen.getByRole("textbox") as HTMLTextAreaElement;
      await user.type(composer, "one pending send");
      fireEvent.keyDown(composer, { key: "Enter", shiftKey: false });
      fireEvent.keyDown(composer, { key: "Enter", shiftKey: false });

      // Sending now begins with a draft flush, so the POST lands one microtask later; the
      // second press must still not queue a second one (the slot is claimed before the await).
      await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(onSend).toHaveBeenCalledTimes(1);
      expect(composer.value).toBe("one pending send");
    });

    it("freezes attachment add and remove while an asynchronous send is pending", async () => {
      const user = userEvent.setup();
      const uploadAttachment = vi.fn().mockResolvedValue({
        url: "http://im.local/im/uploads/first.png",
        content_type: "image/png",
        file_name: "first.png"
      });
      const onSend = vi.fn(() => new Promise<void>(() => {}));
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={BASE_MESSAGES}
          mentionCandidates={[]}
          onSend={onSend}
          uploadAttachment={uploadAttachment}
        />
      );
      const composer = screen.getByRole("textbox") as HTMLTextAreaElement;
      const dropZone = composer.closest("[data-dragging]") as HTMLElement;
      fireEvent.drop(dropZone, {
        dataTransfer: { files: [new File(["first"], "first.png", { type: "image/png" })], types: ["Files"] }
      });
      const remove = await screen.findByRole("button", { name: "Remove first.png" });
      await user.type(composer, "send with first attachment");
      fireEvent.keyDown(composer, { key: "Enter", shiftKey: false });

      await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
      expect(remove).toBeDisabled();
      fireEvent.drop(dropZone, {
        dataTransfer: { files: [new File(["second"], "second.png", { type: "image/png" })], types: ["Files"] }
      });
      expect(uploadAttachment).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("button", { name: "Remove first.png" })).toBeInTheDocument();
    });

    it("does not keep a force-scroll request when send resolves without appending a message", async () => {
      const user = userEvent.setup();
      const onSend = vi.fn();
      const { container, rerender } = render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={BASE_MESSAGES}
          mentionCandidates={[]}
          selfUserId="u1"
          onSend={onSend}
        />
      );
      const scroller = container.querySelector(".chat-pane-messages") as HTMLElement;
      const metrics = { scrollTop: 120, scrollHeight: 1200, clientHeight: 300 };
      setScrollMetrics(scroller, metrics);
      fireEvent.scroll(scroller);

      const composer = screen.getByRole("textbox") as HTMLTextAreaElement;
      await user.type(composer, "send but no append");
      await user.keyboard("{Enter}");
      await waitFor(() => expect(onSend).toHaveBeenCalledWith("send but no append", [], undefined, expect.any(String)));
      expect(scroller.scrollTop).toBe(120);

      metrics.scrollHeight = 1400;
      rerender(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[
            ...BASE_MESSAGES,
            {
              ...BASE_MESSAGES[1]!,
              id: "external-after-no-append",
              content: "external after no append",
              created_at: "2026-01-01T00:00:10Z"
            }
          ]}
          mentionCandidates={[]}
          onSend={onSend}
        />
      );

      expect(scroller.scrollTop).toBe(120);
    });

    it("keeps force-scroll for the local user message appended after send", async () => {
      const user = userEvent.setup();
      const onSend = vi.fn();
      const { container, rerender } = render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={BASE_MESSAGES}
          mentionCandidates={[]}
          selfUserId="u1"
          onSend={onSend}
        />
      );
      const scroller = container.querySelector(".chat-pane-messages") as HTMLElement;
      const metrics = { scrollTop: 120, scrollHeight: 1200, clientHeight: 300 };
      setScrollMetrics(scroller, metrics);
      fireEvent.scroll(scroller);

      const composer = screen.getByRole("textbox") as HTMLTextAreaElement;
      await user.type(composer, "local append");
      await user.keyboard("{Enter}");
      metrics.scrollHeight = 1400;

      rerender(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[
            ...BASE_MESSAGES,
            {
              ...BASE_MESSAGES[0]!,
              id: "local-user-append",
              content: "local append",
              created_at: "2026-01-01T00:00:10Z"
            }
          ]}
          mentionCandidates={[]}
          selfUserId="u1"
          onSend={onSend}
        />
      );

      expect(scroller.scrollTop).toBe(1400);
    });

    it("keeps desktop Shift+Enter as newline without sending", async () => {
      const user = userEvent.setup();
      const onSend = vi.fn();
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={BASE_MESSAGES}
          mentionCandidates={[]}
          onSend={onSend}
        />
      );
      const composer = screen.getByRole("textbox") as HTMLTextAreaElement;
      await user.type(composer, "line one");
      await user.keyboard("{Shift>}{Enter}{/Shift}");
      await user.type(composer, "line two");
      expect(onSend).not.toHaveBeenCalled();
      expect(composer.value).toBe("line one\nline two");
    });

    it("keeps mobile Enter as newline while slash candidates are open", async () => {
      const user = userEvent.setup();
      const onSend = vi.fn();
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={BASE_MESSAGES}
          mentionCandidates={[]}
          slashSkills={[{ kind: "skill", name: "doc", description: "docs", location: "/skills/doc", fromAgents: ["Planner"] }]}
          isMobile
          onSend={onSend}
        />
      );
      const composer = screen.getByRole("textbox") as HTMLTextAreaElement;
      await user.type(composer, "/");
      expect(await screen.findByText("/stop")).toBeInTheDocument();
      await user.keyboard("{Enter}");
      expect(onSend).not.toHaveBeenCalled();
      expect(composer.value).toBe("/\n");
    });

    it("does not let a held IME confirmation Enter select a chat mention", async () => {
      const user = userEvent.setup();
      const onSend = vi.fn();
      render(<MessagePane conversation={GROUP_CONV} messages={[]} mentionCandidates={MENTION_CANDIDATES} onSend={onSend} />);
      const composer = screen.getByRole("textbox");
      await user.type(composer, "@Pla");

      expect(fireEvent.keyDown(composer, { key: "Enter", keyCode: 229 })).toBe(true);
      fireEvent.keyDown(composer, { key: "Enter", keyCode: 13, repeat: true });
      expect(composer).toHaveValue("@Pla");

      fireEvent.keyUp(composer, { key: "Enter", keyCode: 13 });
      await user.keyboard("{Enter}");
      expect(composer).toHaveValue("@Planner ");
      expect(onSend).not.toHaveBeenCalled();
    });

    it("keeps mobile Enter as newline while mention candidates are open", async () => {
      const user = userEvent.setup();
      const onSend = vi.fn();
      render(<MessagePane conversation={GROUP_CONV} messages={[]} mentionCandidates={MENTION_CANDIDATES} isMobile onSend={onSend} />);
      const composer = screen.getByRole("textbox") as HTMLTextAreaElement;
      await user.type(composer, "@Pla");
      await user.keyboard("{Enter}");
      expect(onSend).not.toHaveBeenCalled();
      expect(composer.value).toBe("@Pla\n");
    });

    it("auto-grows the mobile composer up to four rows", async () => {
      const user = userEvent.setup();
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={BASE_MESSAGES}
          mentionCandidates={[]}
          isMobile
          onSend={() => {}}
        />
      );
      const composer = screen.getByRole("textbox") as HTMLTextAreaElement;
      expect(composer.rows).toBe(1);
      await user.type(composer, "one{Shift>}{Enter}{/Shift}two{Shift>}{Enter}{/Shift}three{Shift>}{Enter}{/Shift}four{Shift>}{Enter}{/Shift}five");
      expect(composer.rows).toBe(4);
    });
  });

  describe("message action menu (feat-484-M1)", () => {
    function stubClipboard() {
      const writeText = vi.fn(async () => undefined);
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText },
      });
      return writeText;
    }

    function fireContextMenu(
      element: HTMLElement,
      opts: { button: number; buttons: number; clientX: number; clientY: number; pointerType?: string }
    ) {
      const event = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: opts.button,
        buttons: opts.buttons,
        clientX: opts.clientX,
        clientY: opts.clientY,
      });
      Object.defineProperty(event, "pointerType", { value: opts.pointerType ?? "", configurable: true });
      fireEvent(element, event);
      return event;
    }

    it("copies the whole message from the desktop toolbar", async () => {
      const user = userEvent.setup();
      const writeText = stubClipboard();
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={SAMPLE_MESSAGES}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );

      await user.click(screen.getByTestId("message-copy-m2"));

      await waitFor(() => expect(writeText).toHaveBeenCalledWith("Hi back"));
      expect(await screen.findByText(/Copied/i)).toBeInTheDocument();
    });

    it("opens a desktop right-click context menu and copies the message", async () => {
      const user = userEvent.setup();
      const writeText = stubClipboard();
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={SAMPLE_MESSAGES}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );

      const bubble = screen.getByTestId("message-bubble-m2");
      fireContextMenu(bubble, { button: 2, buttons: 2, clientX: 0, clientY: 0, pointerType: "mouse" });

      expect(screen.getByRole("menu")).toBeInTheDocument();
      expect(screen.queryByRole("menuitem", { name: /^Cancel$/i })).not.toBeInTheDocument();
      await user.click(screen.getByRole("menuitem", { name: /^Copy$/i }));

      await waitFor(() => expect(writeText).toHaveBeenCalledWith("Hi back"));
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    });

    it.each([false, true])("opens the touch menu without interrupting scroll or text selection (mobile=%s)", isMobile => {
      vi.useFakeTimers();
      try {
        render(<MessagePane conversation={DIRECT_CONV} messages={SAMPLE_MESSAGES} mentionCandidates={[]} isMobile={isMobile} onSend={() => {}} />);
        const bubble = screen.getByTestId("message-bubble-m2");
        const body = bubble.querySelector(".chat-message-body")!;
        vi.spyOn(bubble, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100, x: 0, y: 0, toJSON() {} });
        fireEvent.touchStart(bubble, { touches: [{ clientX: 20, clientY: 20 }] });
        fireEvent.touchMove(bubble, { touches: [{ clientX: 20, clientY: 40 }] });
        act(() => { vi.advanceTimersByTime(600); });
        expect(screen.queryByRole("menu")).not.toBeInTheDocument();
        fireEvent.touchStart(bubble, { touches: [{ clientX: 20, clientY: 20 }] });
        act(() => { vi.advanceTimersByTime(500); });
        expect(screen.getByRole("menu")).toBeInTheDocument();
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
        fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
        fireContextMenu(bubble, { button: 2, buttons: 2, clientX: 20, clientY: 20, pointerType: "mouse" });
        expect(screen.getByRole("menu")).toBeInTheDocument();
        fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
        act(() => { vi.runOnlyPendingTimers(); });
        const range = document.createRange();
        range.selectNodeContents(body);
        window.getSelection()!.removeAllRanges();
        window.getSelection()!.addRange(range);
        fireEvent.touchStart(body, { touches: [{ clientX: 20, clientY: 20 }] });
        act(() => { vi.advanceTimersByTime(500); });
        expect(screen.queryByRole("menu")).not.toBeInTheDocument();
        expect(window.getSelection()!.toString()).toBe("Hi back");
      } finally {
        window.getSelection()?.removeAllRanges();
        vi.useRealTimers();
      }
    });

    it("offers copy and hides reply in the read-only context menu", () => {
      render(<MessagePane conversation={{...DIRECT_CONV,can_write:false}} messages={SAMPLE_MESSAGES} mentionCandidates={[]} onSend={() => {}} />);
      const bubble = screen.getByTestId("message-bubble-m2");
      fireContextMenu(bubble, { button: 2, buttons: 2, clientX: 0, clientY: 0, pointerType: "mouse" });
      expect(screen.getByRole("menuitem", { name: /^Copy$/i })).toBeInTheDocument();
      expect(screen.queryByRole("menuitem", { name: /^Reply$/i })).not.toBeInTheDocument();
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    });

    it("does not open a custom menu on a quick tap", () => {
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={SAMPLE_MESSAGES}
          mentionCandidates={[]}
          isMobile
          onSend={() => {}}
        />
      );

      const bubble = screen.getByTestId("message-bubble-m1");
      fireEvent.touchStart(bubble, { touches: [{ clientX: 24, clientY: 32 }] });
      fireEvent.touchEnd(bubble);
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("handles a browser's touch contextmenu before the hold timer and leaves pen and links native", () => {
      vi.useFakeTimers();
      try {
        const message = {...SAMPLE_MESSAGES[1], content: "[Example](https://example.com)"};
        render(<MessagePane conversation={DIRECT_CONV} messages={[message]} mentionCandidates={[]} onSend={() => {}} />);
        const bubble = screen.getByTestId(`message-bubble-${message.id}`);
        const touch = { touches: [{clientX: 0, clientY: 0}] };
        fireEvent.touchStart(bubble, touch);
        const nativeMenu = {button: 2, buttons: 0, clientX: 0, clientY: 0};
        expect(fireContextMenu(bubble, {...nativeMenu, pointerType: "touch"}).defaultPrevented).toBe(true);
        expect(screen.getByRole("menu")).toBeInTheDocument();
        act(() => vi.advanceTimersByTime(600));
        fireEvent.touchEnd(bubble);
        fireEvent.keyDown(screen.getByRole("menu"), {key: "Escape"});
        expect(fireContextMenu(bubble, {...nativeMenu, pointerType: "pen"}).defaultPrevented).toBe(false);
        const link = bubble.querySelector("a")!;
        fireEvent.touchStart(link, touch);
        expect(fireContextMenu(link, {...nativeMenu, pointerType: "touch"}).defaultPrevented).toBe(false);
        act(() => vi.advanceTimersByTime(600));
        expect(screen.queryByRole("menu")).not.toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });

    it("preserves the disclosure and attachment preview controls inside the message", () => {
      vi.useFakeTimers();
      const reply = {...SAMPLE_MESSAGES[1], interaction_reply: {
        source_message_id: "card", source_summary: "Choices", agent_id: "a-planner", state: {}, fields: []
      }};
      render(<MessagePane conversation={DIRECT_CONV} messages={[reply]} mentionCandidates={[]} onSend={() => {}} />);
      const bubble = screen.getByTestId("message-bubble-m2");
      const summary = bubble.querySelector("summary")!;
      const onPreview = vi.fn();
      const preview = render(<AttachmentPreviewTrigger onActivate={onPreview}><img alt="Preview" /></AttachmentPreviewTrigger>,
        {container: bubble.appendChild(document.createElement("div"))});
      for (const target of [summary, preview.getByAltText("Preview")]) {
        const secondary = {button: 2, buttons: 2, clientX: 0, clientY: 0};
        expect(fireContextMenu(target, {...secondary, pointerType: "mouse"}).defaultPrevented).toBe(false);
        fireEvent.touchStart(target, {touches: [{clientX: 0, clientY: 0}]});
        expect(fireContextMenu(target, {...secondary, pointerType: "touch"}).defaultPrevented).toBe(false);
        act(() => vi.advanceTimersByTime(550));
        fireEvent.touchEnd(target);
        const keyboardTarget = target.closest<HTMLElement>("summary,[role=button]")!;
        keyboardTarget.focus();
        fireEvent.keyDown(keyboardTarget, {key: "F10", shiftKey: true});
        expect(screen.queryByRole("menu")).not.toBeInTheDocument();
      }
      fireEvent.keyDown(preview.getByRole("button"), {key: "Enter"});
      expect(onPreview).toHaveBeenCalledOnce();
      fireEvent.click(summary);
      expect(summary.parentElement).not.toHaveAttribute("open");
    });

    it("does not expose dead Copy or More controls for an attachment-only user message", () => {
      const attachmentOnlyMessage: Message = {
        ...SAMPLE_MESSAGES[0],
        id: "m-attachment-only",
        content: "",
        attachments: [
          {
            url: "http://im.local/im/uploads/report.pdf",
            content_type: "application/pdf",
            file_name: "report.pdf",
          },
        ],
      };
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[attachmentOnlyMessage]}
          mentionCandidates={[]}
          isMobile
          onSend={() => {}}
        />
      );

      expect(screen.getByText("report.pdf")).toBeInTheDocument();
      expect(screen.queryByTestId("message-copy-m-attachment-only")).not.toBeInTheDocument();
      expect(screen.queryByTestId("message-more-m-attachment-only")).not.toBeInTheDocument();
    });

    it("keeps Branch available from the keyboard for an empty forkable agent reply", async () => {
      const user = userEvent.setup();
      const onFork = vi.fn();
      const emptyForkableMessage: Message = {
        ...SAMPLE_MESSAGES[1],
        id: "m-empty-forkable",
        content: "",
        kernel_message_id: "km-empty-forkable",
      } as Message;
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[emptyForkableMessage]}
          mentionCandidates={[]}
          isDirectChat
          agentOnline
          onFork={onFork}
          onSend={() => {}}
        />
      );

      expect(screen.queryByTestId("message-copy-m-empty-forkable")).not.toBeInTheDocument();
      const bubble = screen.getByTestId("message-bubble-m-empty-forkable");
      bubble.focus();
      await user.keyboard("{Shift>}{F10}{/Shift}");
      expect(screen.getByRole("menu")).toBeInTheDocument();
      expect(screen.queryByRole("menuitem", { name: /^Copy$/i })).not.toBeInTheDocument();
      await user.click(screen.getByRole("menuitem", { name: /Branch from here/i }));
      expect(onFork).toHaveBeenCalledWith("m-empty-forkable");
    });

    it("opens a Branch-only desktop context menu for an empty forkable agent reply", async () => {
      const user = userEvent.setup();
      const onFork = vi.fn();
      const emptyForkableMessage: Message = {
        ...SAMPLE_MESSAGES[1],
        id: "m-empty-forkable-context",
        content: "",
        kernel_message_id: "km-empty-forkable-context",
      } as Message;
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[emptyForkableMessage]}
          mentionCandidates={[]}
          isDirectChat
          agentOnline
          onFork={onFork}
          onSend={() => {}}
        />
      );

      fireContextMenu(
        screen.getByTestId("message-bubble-m-empty-forkable-context"),
        { button: 2, buttons: 2, clientX: 0, clientY: 0, pointerType: "mouse" }
      );

      expect(screen.getByRole("menu")).toBeInTheDocument();
      expect(screen.queryByRole("menuitem", { name: /^Copy$/i })).not.toBeInTheDocument();
      await user.click(screen.getByRole("menuitem", { name: /Branch from here/i }));
      expect(onFork).toHaveBeenCalledWith("m-empty-forkable-context");
    });

    it("shows a copy error snackbar and keeps the menu open on clipboard rejection", async () => {
      const writeText = vi.fn(async () => {
        throw new Error("denied");
      });
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText },
      });
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={SAMPLE_MESSAGES}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );

      const bubble = screen.getByTestId("message-bubble-m2");
      fireContextMenu(bubble, { button: 2, buttons: 2, clientX: 0, clientY: 0, pointerType: "mouse" });
      fireEvent.click(screen.getByRole("menuitem", { name: /^Copy$/i }));

      expect(writeText).toHaveBeenCalledWith("Hi back");
      expect(await screen.findByText(/Copy failed/i)).toBeInTheDocument();
      expect(screen.getByRole("menu")).toBeInTheDocument();
    });

    it("shows a copy error snackbar when clipboard is unavailable", async () => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: undefined,
      });
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={SAMPLE_MESSAGES}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );

      fireEvent.click(screen.getByTestId("message-copy-m2"));

      expect(await screen.findByText(/Copy failed/i)).toBeInTheDocument();
    });

    it("restores focus to the connected trigger after copy success closes the menu", async () => {
      const user = userEvent.setup();
      const writeText = stubClipboard();
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={SAMPLE_MESSAGES}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );

      const bubble = screen.getByTestId("message-bubble-m2");
      fireContextMenu(bubble, { button: 2, buttons: 2, clientX: 0, clientY: 0, pointerType: "mouse" });
      const copyItem = screen.getByRole("menuitem", { name: /^Copy$/i });
      await user.click(copyItem);

      await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
      await waitFor(() => expect(document.activeElement).toBe(bubble));
    });

    it("roving navigation can focus an aria-disabled Branch item", async () => {
      const forkableMessage: Message = {
        ...SAMPLE_MESSAGES[1],
        id: "m-fork",
        kernel_message_id: "km-fork",
      } as Message;
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[forkableMessage]}
          mentionCandidates={[]}
          isDirectChat
          agentOnline={false}
          onFork={() => {}}
          onSend={() => {}}
        />
      );

      const bubble = screen.getByTestId("message-bubble-m-fork");
      fireContextMenu(bubble, { button: 2, buttons: 2, clientX: 0, clientY: 0, pointerType: "mouse" });
      const menu = screen.getByRole("menu");

      // 首项自动聚焦,ArrowDown 应能把焦点移到 aria-disabled 的 Branch 上
      // (可聚焦以发现 disabled 原因,激活仍由 action model 拒绝)。
      await waitFor(() =>
        expect(screen.getByRole("menuitem", { name: /^Reply$/i })).toHaveFocus()
      );
      fireEvent.keyDown(menu, { key: "ArrowDown" });
      fireEvent.keyDown(menu, { key: "ArrowDown" });
      fireEvent.keyDown(menu, { key: "ArrowDown" });
      const branch = screen.getByRole("menuitem", { name: /Branch from here/i });
      expect(branch).toHaveFocus();
      expect(branch).toHaveAttribute("aria-disabled", "true");
      expect(branch).toHaveAttribute(
        "title",
        "This agent is offline; branching is unavailable."
      );
      expect(screen.getByText("This agent is offline; branching is unavailable.")).toBeInTheDocument();
    });

    it("does not restore focus when the original trigger is no longer connected", async () => {
      const user = userEvent.setup();
      const writeText = stubClipboard();
      const { rerender } = render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={SAMPLE_MESSAGES}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );

      const bubble = screen.getByTestId("message-bubble-m2");
      fireContextMenu(bubble, { button: 2, buttons: 2, clientX: 0, clientY: 0, pointerType: "mouse" });
      await user.click(screen.getByRole("menuitem", { name: /^Copy$/i }));

      // Remove the bubble before the copy settles.
      rerender(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={SAMPLE_MESSAGES.filter((m) => m.id !== "m2")}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );
      await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
      // Should not throw; focus simply stays on body.
      expect(document.activeElement).toBe(document.body);
    });

    function deferredClipboard() {
      let resolve!: () => void;
      let reject!: (err: Error) => void;
      const promise = new Promise<void>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      const writeText = vi.fn(() => promise);
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText },
      });
      return { writeText, resolve, reject };
    }

    it("ignores a stale copy promise when a newer context menu surface is open", async () => {
      const { writeText, resolve } = deferredClipboard();

      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={SAMPLE_MESSAGES}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );

      const bubble = screen.getByTestId("message-bubble-m2");
      fireContextMenu(bubble, { button: 2, buttons: 2, clientX: 0, clientY: 0, pointerType: "mouse" });
      fireEvent.click(screen.getByRole("menuitem", { name: /^Copy$/i }));
      // First copy is in-flight; menu is still open because promise is pending.
      expect(screen.getByRole("menu")).toBeInTheDocument();

      // Open a second context menu on the same bubble before the first promise resolves.
      fireContextMenu(bubble, { button: 2, buttons: 2, clientX: 0, clientY: 0, pointerType: "mouse" });
      expect(screen.getByRole("menu")).toBeInTheDocument();

      // Resolve the first (now stale) copy promise.
      resolve();

      // The newer menu must stay open and no stale notice should appear.
      await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      expect(screen.getByRole("menu")).toBeInTheDocument();
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
    });

    it("makes an old copy promise a no-op after switching conversations", async () => {
      const { writeText, resolve } = deferredClipboard();

      const { rerender } = render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={SAMPLE_MESSAGES}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );

      const bubble = screen.getByTestId("message-bubble-m2");
      fireContextMenu(bubble, { button: 2, buttons: 2, clientX: 0, clientY: 0, pointerType: "mouse" });
      fireEvent.click(screen.getByRole("menuitem", { name: /^Copy$/i }));

      // Switch conversation before the promise resolves.
      rerender(
        <MessagePane
          conversation={{ ...DIRECT_CONV, id: "c2" }}
          messages={SAMPLE_MESSAGES.map((m) => ({ ...m, conversation_id: "c2" }))}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();

      resolve();
      await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
    });

    it("makes an old copy promise a no-op after A→B→A conversation switches", async () => {
      const { writeText, resolve } = deferredClipboard();

      const { rerender } = render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={SAMPLE_MESSAGES}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );

      const bubble = screen.getByTestId("message-bubble-m2");
      fireContextMenu(bubble, { button: 2, buttons: 2, clientX: 0, clientY: 0, pointerType: "mouse" });
      fireEvent.click(screen.getByRole("menuitem", { name: /^Copy$/i }));

      rerender(
        <MessagePane
          conversation={{ ...DIRECT_CONV, id: "c2" }}
          messages={SAMPLE_MESSAGES.map((m) => ({ ...m, conversation_id: "c2" }))}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );
      rerender(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={SAMPLE_MESSAGES}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );

      resolve();
      await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
    });

    it("ignores an older copy attempt when a newer attempt supersedes it", async () => {
      const first = deferredClipboard();

      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={SAMPLE_MESSAGES}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );

      // First copy.
      fireEvent.click(screen.getByTestId("message-copy-m2"));
      expect(first.writeText).toHaveBeenCalledTimes(1);

      // Replace navigator.clipboard with second deferred before second click.
      const second = deferredClipboard();
      fireEvent.click(screen.getByTestId("message-copy-m2"));
      expect(second.writeText).toHaveBeenCalledTimes(1);

      // Resolve the older (first) promise.
      first.resolve();
      await new Promise((r) => setTimeout(r, 50));
      expect(screen.queryByRole("status")).not.toBeInTheDocument();

      // Resolve the newer (second) promise.
      second.resolve();
      expect(await screen.findByText(/Copied/i)).toBeInTheDocument();
    });

    it("does not let an old notice timer clear a newer notice", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const user = userEvent.setup();
      const writeText = stubClipboard();

      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={SAMPLE_MESSAGES}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );

      fireEvent.click(screen.getByTestId("message-copy-m2"));
      expect(await screen.findByText(/Copied/i)).toBeInTheDocument();

      // Wait a bit, then trigger a second copy before the first 1.6s timer expires.
      await act(async () => {
        vi.advanceTimersByTime(400);
      });
      fireEvent.click(screen.getByTestId("message-copy-m2"));
      expect(await screen.findByText(/Copied/i)).toBeInTheDocument();

      // Advance past the original first timer expiry; the newer notice must remain.
      await act(async () => {
        vi.advanceTimersByTime(1400);
      });
      expect(screen.getByText(/Copied/i)).toBeInTheDocument();

      // Advance past the second timer expiry; now it should disappear.
      await act(async () => {
        vi.advanceTimersByTime(1400);
      });
      await waitFor(() => expect(screen.queryByText(/Copied/i)).not.toBeInTheDocument());
      vi.useRealTimers();
    });
  });


  describe("message interactions (feat-484-M1)", () => {
    const RICH_MD_MESSAGE: Message = {
      id: "m-rich",
      conversation_id: "c1",
      sender: { type: "agent", id: "a-planner", display_name: "Planner" },
      sender_user_id: "u1",
      sender_type: "agent",
      content: [
        "Intro paragraph.",
        "",
        "- Alpha",
        "- Beta",
        "  - Nested",
        "",
        "3. Third",
        "4. Fourth",
        "",
        "| Name | Value |",
        "|------|-------|",
        "| Count | 2 |",
        "",
        "```js",
        "if (ready) {",
        "",
        "  run();",
        "}",
        "```",
        "",
        "Visit [Example](https://example.com) or see inline `code` here.",
        "Raw URL: https://example.org",
        "",
        "```python",
        'print("second block")',
        "```",
      ].join("\n"),
      attachments: [],
      delivery_status: "completed",
      created_at: "2026-01-01T00:00:02Z",
      kernel_message_id: "km-rich",
      permission_requests: [],
    };

    it("renders external links with target, rel and localized aria-label", () => {
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[RICH_MD_MESSAGE]}
          mentionCandidates={[]}
          isDirectChat
          onSend={() => {}}
        />
      );

      const namedExternal = screen.getByText("Example").closest("a") as HTMLAnchorElement;
      expect(namedExternal).toHaveAttribute("target", "_blank");
      expect(namedExternal).toHaveAttribute("rel", "noopener noreferrer");
      expect(namedExternal).toHaveAttribute("aria-label", "Example, opens in new tab");

      const rawExternal = screen.getByText("https://example.org").closest("a") as HTMLAnchorElement;
      expect(rawExternal).toHaveAttribute("target", "_blank");
      expect(rawExternal).toHaveAttribute("rel", "noopener noreferrer");
    });

    it("uses recursively formatted link text as the external link accessible name", () => {
      const formattedLinkMessage: Message = {
        ...RICH_MD_MESSAGE,
        id: "m-formatted-link",
        content: "[**OpenAI Docs**](https://example.com)",
      };
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[formattedLinkMessage]}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );

      expect(
        screen.getByRole("link", { name: "OpenAI Docs, opens in new tab" })
      ).toBeInTheDocument();
    });

    it("renders same-origin links without target", () => {
      const sameOriginMsg: Message = {
        ...RICH_MD_MESSAGE,
        id: "m-same-origin",
        content: "[OpenAPI](/openapi.json)",
      };
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[sameOriginMsg]}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );

      const link = screen.getByRole("link", { name: /OpenAPI/i }) as HTMLAnchorElement;
      expect(link).not.toHaveAttribute("target");
      expect(link).not.toHaveAttribute("rel");
    });

    it("renders a copy button on fenced code blocks and copies only that block", async () => {
      const user = userEvent.setup();
      const writeText = vi.fn(async () => undefined);
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText },
      });

      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[RICH_MD_MESSAGE]}
          mentionCandidates={[]}
          isDirectChat
          onSend={() => {}}
        />
      );

      const codeBlocks = screen.getAllByRole("button", { name: /Copy code/i });
      expect(codeBlocks).toHaveLength(2);

      await user.click(codeBlocks[0]);
      await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      expect(writeText).toHaveBeenLastCalledWith("if (ready) {\n\n  run();\n}");

      const codeBlocks2 = screen.getAllByRole("button", { name: /Copy code/i });
      await user.click(codeBlocks2[1]);
      await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
      expect(writeText).toHaveBeenLastCalledWith('print("second block")');
    });

    it("does not render a copy button on inline code", () => {
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[RICH_MD_MESSAGE]}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );

      const inlineCode = screen.getByText("code");
      expect(inlineCode.tagName).toBe("CODE");
      expect(inlineCode.closest(".im-code-block")).toBeNull();
    });

    it("keeps message actions off the status row and restores keyboard focus on Escape", async () => {
      const user = userEvent.setup();
      render(<MessagePane conversation={DIRECT_CONV} messages={SAMPLE_MESSAGES} mentionCandidates={[]} onSend={() => {}} />);
      expect(screen.queryByTestId("message-more-m2")).not.toBeInTheDocument();
      const bubble = screen.getByTestId("message-bubble-m2");
      expect(bubble.tabIndex).toBe(0);
      bubble.focus();
      await user.keyboard("{ContextMenu}");
      expect(screen.getByRole("menuitem", { name: /^Reply$/i })).toHaveFocus();
      await user.keyboard("{Escape}");
      await waitFor(() => expect(bubble).toHaveFocus());
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    });

    it("shows localized Chinese labels without isolated English 'fork'", () => {
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[RICH_MD_MESSAGE]}
          mentionCandidates={[]}
          isDirectChat
          onSend={() => {}}
        />
      );

      // No isolated "fork" text anywhere in the pane.
      expect(screen.queryByText(/fork/i)).not.toBeInTheDocument();
      // Branch action uses localized text.
      const branchButton = screen.getByTestId("message-branch-m-rich");
      expect(branchButton).toHaveAttribute("aria-label", "Branch from here");
    });
  });


  it("renders a GFM markdown table in an agent message as a real <table>", () => {
    const tableMsg: Message = {
      id: "m-table",
      conversation_id: "c1",
      sender: { type: "agent", id: "a-planner", display_name: "Planner" },
      sender_user_id: "u1",
      sender_type: "agent",
      content: [
        "Here are the repos:",
        "",
        "| Repo | Note |",
        "|------|------|",
        "| **nano-multiagent** | main |",
        "| LLM_PROXY | proxy |",
        "",
        "That is all.",
      ].join("\n"),
      attachments: [],
      delivery_status: "completed",
      created_at: "2026-01-01T00:00:02Z",
      permission_requests: [],
    };
    const { container } = render(
      <MessagePane
        conversation={DIRECT_CONV}
        messages={[tableMsg]}
        mentionCandidates={[]}
        onSend={() => {}}
      />
    );

    expect(container.querySelector("table")).not.toBeNull();
    expect(screen.getByRole("columnheader", { name: "Repo" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Note" })).toBeInTheDocument();
    // inline **bold** inside a cell still renders via renderInlineContent
    expect(screen.getByText("nano-multiagent").tagName).toBe("STRONG");
    expect(screen.getByText("LLM_PROXY")).toBeInTheDocument();
    expect(screen.getAllByRole("row")).toHaveLength(3); // 1 header + 2 body
    // prose around the table stays as paragraphs, not swallowed into it
    expect(screen.getByText("Here are the repos:")).toBeInTheDocument();
    expect(screen.getByText("That is all.")).toBeInTheDocument();
    // raw delimiter pipes are no longer dumped as plain text
    expect(screen.queryByText(/\|------\|/)).toBeNull();
  });

  // CR-6: GFM table column alignment — th/td align attr mapped to style.textAlign
  it("applies column alignment from GFM table delimiter row to th and td", () => {
    const alignMsg: Message = {
      id: "m-align",
      conversation_id: "c1",
      sender: { type: "agent", id: "a-planner", display_name: "Planner" },
      sender_user_id: "a-planner",
      sender_type: "agent",
      content: [
        "| Left | Center | Right |",
        "|:-----|:------:|------:|",
        "| a    | b      | c     |",
      ].join("\n"),
      attachments: [],
      delivery_status: "completed",
      created_at: "2026-01-01T00:00:02Z",
      permission_requests: [],
    };
    const { container } = render(
      <MessagePane
        conversation={DIRECT_CONV}
        messages={[alignMsg]}
        mentionCandidates={[]}
        onSend={() => {}}
      />
    );
    const headers = container.querySelectorAll("th");
    expect(headers[0]?.style.textAlign).toBe("left");
    expect(headers[1]?.style.textAlign).toBe("center");
    expect(headers[2]?.style.textAlign).toBe("right");
    const cells = container.querySelectorAll<HTMLTableCellElement>("tbody td");
    expect(cells[0]?.style.textAlign).toBe("left");
    expect(cells[1]?.style.textAlign).toBe("center");
    expect(cells[2]?.style.textAlign).toBe("right");
  });

  it("keeps blank lines inside fenced code blocks", () => {
    const codeMsg: Message = {
      id: "m-code",
      conversation_id: "c1",
      sender: { type: "agent", id: "a-planner", display_name: "Planner" },
      sender_user_id: "u1",
      sender_type: "agent",
      content: [
        "The file contains:",
        "",
        "```markdown",
        "# MEMORY",
        "",
        "First entry",
        "<!-- source: session -->",
        "",
        "Second entry",
        "```",
        "",
        "Done.",
      ].join("\n"),
      attachments: [],
      delivery_status: "completed",
      created_at: "2026-01-01T00:00:02Z",
      permission_requests: [],
    };
    const { container } = render(
      <MessagePane
        conversation={DIRECT_CONV}
        messages={[codeMsg]}
        mentionCandidates={[]}
        onSend={() => {}}
      />
    );

    const code = container.querySelector("pre > code");
    expect(code).not.toBeNull();
    expect(code).toHaveTextContent(
      "# MEMORY First entry <!-- source: session --> Second entry",
    );
    expect(screen.queryByText(/```markdown/)).toBeNull();
    expect(screen.getByText("Done.")).toBeInTheDocument();
  });

  it("renders an empty-state hint when there are no messages", () => {
    render(
      <MessagePane
        conversation={DIRECT_CONV}
        messages={[]}
        mentionCandidates={[]}
        onSend={() => {}}
      />
    );
    expect(screen.getByText(/No messages yet/i)).toBeInTheDocument();
  });

  it("submits typed draft and calls onSend with trimmed text", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    render(
      <MessagePane
        conversation={DIRECT_CONV}
        messages={SAMPLE_MESSAGES}
        mentionCandidates={[]}
        onSend={onSend}
      />
    );
    const composer = screen.getByRole("textbox");
    await user.type(composer, "  hello world  ");
    await user.click(screen.getByRole("button", { name: /Send/i }));
    expect(onSend).toHaveBeenCalledWith("hello world", [], undefined, expect.any(String));
  });

  describe("clipboard image attachments", () => {
    function imageAttachment(file: File): Attachment {
      return {
        url: `http://im.local/im/uploads/${file.name}`,
        content_type: file.type,
        file_name: file.name
      };
    }

    function fileItem(file: File, getAsFile: () => File | null = () => file): DataTransferItem {
      return {
        kind: "file",
        type: file.type,
        getAsFile
      } as DataTransferItem;
    }

    function dispatchPaste(
      composer: HTMLElement,
      input: { items: DataTransferItem[]; files: File[] }
    ): ClipboardEvent {
      const event = createEvent.paste(composer, {
        clipboardData: input
      }) as ClipboardEvent;
      fireEvent(composer, event);
      return event;
    }

    it("uses image items in clipboard order, ignores duplicate files and accompanying text, then sends the removable chips", async () => {
      const user = userEvent.setup();
      const first = new File([new Uint8Array(4)], "first.png", { type: "image/png" });
      const second = new File([new Uint8Array(4)], "second.jpeg", { type: "image/jpeg" });
      const uploadAttachment = vi.fn(async (file: File) => imageAttachment(file));
      const onSend = vi.fn();
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[]}
          mentionCandidates={[]}
          onSend={onSend}
          uploadAttachment={uploadAttachment}
        />
      );
      const composer = screen.getByRole("textbox");

      const event = dispatchPaste(composer, {
        items: [
          fileItem(first),
          { kind: "string", type: "text/plain", getAsString: vi.fn() } as unknown as DataTransferItem,
          fileItem(second)
        ],
        files: [first, second]
      });

      expect(event.defaultPrevented).toBe(true);
      await waitFor(() => expect(uploadAttachment).toHaveBeenCalledTimes(2));
      expect(uploadAttachment.mock.calls.map(([file]) => file.name)).toEqual(["first.png", "second.jpeg"]);
      expect(screen.getAllByRole("img").map((img) => img.getAttribute("alt"))).toEqual(["first.png", "second.jpeg"]);
      expect((composer as HTMLTextAreaElement).value).toBe("");

      await user.click(screen.getByRole("button", { name: "Remove first.png" }));
      await user.type(composer, "caption");
      await user.click(screen.getByRole("button", { name: /Send/i }));
      expect(onSend).toHaveBeenCalledWith("caption", [imageAttachment(second)], undefined, expect.any(String));
    });

    it("falls back to clipboard files only when items produce no image file", async () => {
      const unusableItemImage = new File([new Uint8Array(4)], "unusable.png", { type: "image/png" });
      const fallbackImage = new File([new Uint8Array(4)], "fallback.png", { type: "image/png" });
      const uploadAttachment = vi.fn(async (file: File) => imageAttachment(file));
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[]}
          mentionCandidates={[]}
          onSend={() => {}}
          uploadAttachment={uploadAttachment}
        />
      );
      const composer = screen.getByRole("textbox");

      const event = dispatchPaste(composer, {
        items: [fileItem(unusableItemImage, () => null)],
        files: [fallbackImage]
      });

      expect(event.defaultPrevented).toBe(true);
      expect(await screen.findByRole("img", { name: "fallback.png" })).toBeInTheDocument();
      expect(uploadAttachment).toHaveBeenCalledTimes(1);
      expect(uploadAttachment).toHaveBeenCalledWith(fallbackImage);
    });

    it.each([
      {
        label: "plain text",
        items: [{ kind: "string", type: "text/plain", getAsString: vi.fn() } as unknown as DataTransferItem],
        files: [] as File[]
      },
      {
        label: "a non-image file",
        items: [fileItem(new File([new Uint8Array(4)], "notes.pdf", { type: "application/pdf" }))],
        files: [new File([new Uint8Array(4)], "notes.pdf", { type: "application/pdf" })]
      },
      {
        label: "an unusable image item without a files fallback",
        items: [fileItem(new File([new Uint8Array(4)], "missing.png", { type: "image/png" }), () => null)],
        files: [] as File[]
      }
    ])("leaves native paste untouched for $label", async ({ items, files }) => {
      const user = userEvent.setup();
      const uploadAttachment = vi.fn();
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[]}
          mentionCandidates={[]}
          onSend={() => {}}
          uploadAttachment={uploadAttachment}
        />
      );
      const composer = screen.getByRole("textbox");
      await user.type(composer, "keep draft");

      const event = dispatchPaste(composer, { items, files });

      expect(event.defaultPrevented).toBe(false);
      expect(uploadAttachment).not.toHaveBeenCalled();
      expect((composer as HTMLTextAreaElement).value).toBe("keep draft");
      expect(screen.queryByRole("img")).not.toBeInTheDocument();
    });

    it("does not accept pasted attachments while the composer is busy sending", () => {
      const image = new File([new Uint8Array(4)], "busy.png", { type: "image/png" });
      const uploadAttachment = vi.fn();
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[]}
          mentionCandidates={[]}
          onSend={() => {}}
          isSending
          uploadAttachment={uploadAttachment}
        />
      );
      const composer = screen.getByRole("textbox");

      dispatchPaste(composer, { items: [fileItem(image)], files: [image] });

      expect(uploadAttachment).not.toHaveBeenCalled();
    });

    it("keeps successful pasted images in order and reports each failed upload without aborting the batch", async () => {
      const first = new File([new Uint8Array(4)], "first-ok.png", { type: "image/png" });
      const failed = new File([new Uint8Array(4)], "failed.png", { type: "image/png" });
      const last = new File([new Uint8Array(4)], "last-ok.png", { type: "image/png" });
      const failure = new Error("upload rejected");
      const uploadAttachment = vi.fn(async (file: File) => {
        if (file === failed) throw failure;
        return imageAttachment(file);
      });
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[]}
          mentionCandidates={[]}
          onSend={() => {}}
          uploadAttachment={uploadAttachment}
        />
      );
      const composer = screen.getByRole("textbox");

      dispatchPaste(composer, {
        items: [fileItem(first), fileItem(failed), fileItem(last)],
        files: [first, failed, last]
      });

      await waitFor(() => expect(uploadAttachment).toHaveBeenCalledTimes(3));
      expect(uploadAttachment.mock.calls.map(([file]) => file.name)).toEqual([
        "first-ok.png",
        "failed.png",
        "last-ok.png"
      ]);
      expect(screen.getAllByRole("img").map((img) => img.getAttribute("alt"))).toEqual([
        "first-ok.png",
        "failed.png",
        "last-ok.png"
      ]);
      expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    });
  });

  it("removes a pending attachment when its chip × is clicked", async () => {
    const uploaded: Attachment = {
      url: "http://im.local/im/uploads/a.pdf",
      content_type: "application/pdf",
      file_name: "a.pdf"
    };
    const uploader = vi.fn(async () => uploaded);
    render(
      <MessagePane
        conversation={DIRECT_CONV}
        messages={[]}
        mentionCandidates={[]}
        onSend={() => {}}
        uploadAttachment={uploader}
      />
    );
    const composer = screen.getByRole("textbox");
    const dropZone = composer.closest("[data-dragging]") as HTMLElement;
    fireEvent.drop(dropZone, {
      dataTransfer: {
        files: [new File([new Uint8Array(4)], "a.pdf", { type: "application/pdf" })],
        items: [],
        types: ["Files"]
      }
    });
    const removeBtn = await screen.findByRole("button", { name: /Remove a\.pdf/i });
    await userEvent.click(removeBtn);
    expect(screen.queryByText("a.pdf")).not.toBeInTheDocument();
  });

  it("renders received-message attachments inside the bubble (image + doc)", () => {
    const withAttach: Message = {
      ...SAMPLE_MESSAGES[1]!,
      id: "m3",
      content: "see",
      attachments: [
        { url: "http://im.local/im/uploads/x.png", content_type: "image/png", file_name: "x.png" },
        { url: "http://im.local/im/uploads/y.pdf", content_type: "application/pdf", file_name: "y.pdf" }
      ]
    };
    render(
      <MessagePane
        conversation={DIRECT_CONV}
        messages={[withAttach]}
        mentionCandidates={[]}
        onSend={() => {}}
      />
    );
    expect(screen.getByRole("img", { name: "x.png" })).toHaveAttribute(
      "src",
      "http://im.local/im/uploads/x.png"
    );
    expect(screen.getByText("y.pdf")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /y\.pdf/i })).toHaveAttribute(
      "href",
      "http://im.local/im/uploads/y.pdf"
    );
  });

  it("shows mention picker after typing '@' inside a group conversation", async () => {
    const user = userEvent.setup();
    render(
      <MessagePane
        conversation={GROUP_CONV}
        messages={[]}
        mentionCandidates={MENTION_CANDIDATES}
        onSend={() => {}}
      />
    );
    await user.type(screen.getByRole("textbox"), "hey @P");
    expect(await screen.findByRole("button", { name: /Planner/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Coder/ })).not.toBeInTheDocument();
  });

  it("does not show mention picker in direct-agent conversations", async () => {
    const user = userEvent.setup();
    render(
      <MessagePane
        conversation={DIRECT_CONV}
        messages={[]}
        mentionCandidates={MENTION_CANDIDATES}
        onSend={() => {}}
      />
    );
    await user.type(screen.getByRole("textbox"), "@");
    // mention picker container is the listbox/role-button list; ensure no candidate
    // buttons render
    expect(screen.queryByRole("button", { name: /Planner/i })).not.toBeInTheDocument();
  });

  // bugfix-358 (composer): textarea 装可见形式 `@DisplayName`,wire XML 在 send 前重建。
  // 这样光标 / IME / 撤销栈跟视觉字符宽度对齐(原 textarea 装 XML 时,IME 输入框
  // 按 XML 字符长度定位,会飘到 chip 右侧远处)。
  it("inserts visible @DisplayName text into textarea (not raw XML)", async () => {
    const user = userEvent.setup();
    render(
      <MessagePane
        conversation={GROUP_CONV}
        messages={[]}
        mentionCandidates={MENTION_CANDIDATES}
        onSend={() => {}}
      />
    );
    const composer = screen.getByRole("textbox") as HTMLTextAreaElement;
    await user.type(composer, "ping @P");
    await user.click(await screen.findByRole("button", { name: /Planner/ }));
    // textarea 应该装可见形式 `@Planner`,不应含 wire XML 字符
    expect(composer.value).toContain("@Planner");
    expect(composer.value).not.toContain("<mention");
    expect(composer.value).not.toContain('target_id="');
  });

  it("reconstructs wire <mention/> XML in onSend when picker-tracked label is present", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    render(
      <MessagePane
        conversation={GROUP_CONV}
        messages={[]}
        mentionCandidates={MENTION_CANDIDATES}
        onSend={onSend}
      />
    );
    const composer = screen.getByRole("textbox") as HTMLTextAreaElement;
    await user.type(composer, "ping @P");
    await user.click(await screen.findByRole("button", { name: /Planner/ }));
    await user.type(composer, "hi");
    await user.keyboard("{Enter}");
    expect(onSend).toHaveBeenCalledTimes(1);
    const sentText = onSend.mock.calls[0][0];
    expect(sentText).toContain('<mention type="user" target_id="a-planner"/>');
    expect(sentText).not.toContain("@Planner");
  });

  it("drops a tracked mention from wire content when user deletes the @DisplayName label before send", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    render(
      <MessagePane
        conversation={GROUP_CONV}
        messages={[]}
        mentionCandidates={MENTION_CANDIDATES}
        onSend={onSend}
      />
    );
    const composer = screen.getByRole("textbox") as HTMLTextAreaElement;
    await user.type(composer, "@P");
    await user.click(await screen.findByRole("button", { name: /Planner/ }));
    // User regrets, removes whole `@Planner ` and types plain text instead
    await user.clear(composer);
    await user.type(composer, "never mind");
    await user.keyboard("{Enter}");
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend.mock.calls[0][0]).toBe("never mind");
    expect(onSend.mock.calls[0][0]).not.toContain("<mention");
  });

  // R4 C1: PermissionCard mount point — renders inline card when message has permission_request
  describe("PermissionCard mount point (R4)", () => {
    const PERM_REQUEST: PermissionRequest = {
      request_id: "req-1",
      tool_name: "bash",
      tool_input: { command: "ls" },
      question: "Allow bash to run this command?",
      options: [
        { id: "allow_once", label: "Allow once", description: "Allow this single action" },
        { id: "deny", label: "Deny", description: "Block this action" },
      ],
      status: "pending",
    };

    const AGENT_MSG_WITH_PERM: Message = {
      id: "m-perm",
      conversation_id: "c1",
      sender: { type: "agent", id: "a-planner", display_name: "Planner" },
      sender_user_id: "u1",
      sender_type: "agent",
      content: "",
      attachments: [],
      delivery_status: "running",
      created_at: "2026-01-01T00:00:00Z",
      permission_requests: [PERM_REQUEST],
    };

    it("answers a Worker card in the owner chat and shows the actual terminal body after reopening", async () => {
      const question = "Reviewer (codex, w12) requests chmod +x /tmp/check";
      const card = {
        ...PERM_REQUEST, request_id: "worker-approval", agent_id: "a-planner", call_id: "call-12",
        worker: {workerId: "w12", label: "Reviewer", runtime: "codex"}, tool_name: "command",
        question, tool_input: {command: "chmod +x /tmp/check"}, expires_at: Date.now() + 60_000,
      };
      const message: Message = {...AGENT_MSG_WITH_PERM, content: question, delivery_status: "completed", permission_requests: [card]};
      const props = {conversation: DIRECT_CONV, mentionCandidates: [], onSend: () => {}};
      const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({status: "submitted", decision: "allow_once"}));
      try {
        const view = render(<MessagePane {...props} messages={[message]} />);
        const region = within(screen.getByRole("region", {name: /command/i}));
        expect(region.getByText(question)).toBeVisible();
        expect(region.getByTestId("permission-tool-input")).toHaveTextContent("chmod +x /tmp/check");
        await userEvent.click(region.getByRole("button", {name: /allow once/i}));
        expect(fetch).toHaveBeenCalledWith(expect.stringContaining("/c1/permissions/worker-approval"), expect.objectContaining({
          method: "POST", body: JSON.stringify({message_id: message.id, decision: "allow_once"}),
        }));
        view.unmount();
        render(<MessagePane {...props} messages={[{...message, content: question + "\n\n已取消",
          permission_requests: [{...card, status: "resolved", decision: "cancelled"}]}]} />);
        expect(screen.getByText(question)).toBeVisible();
        expect(screen.getByText("已取消")).toBeVisible();
        expect(screen.queryByRole("button", {name: /allow once/i})).not.toBeInTheDocument();
      } finally { fetch.mockRestore(); }
    });

    it("renders the pending PermissionCard INSIDE the bubble (feat-434 合一气泡)", () => {
      const { container } = render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[AGENT_MSG_WITH_PERM]}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );
      expect(screen.getByText(/Allow bash to run this command/i)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /allow once/i })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /deny/i })).toBeInTheDocument();
      // feat-434 决策 1/3: the card now lives inside the agent bubble card, not as a
      // sibling floating outside it (the old "黑框墙" lived outside chat-bubble-card).
      const card = container.querySelector(".chat-permission-card");
      expect(card).not.toBeNull();
      expect(card?.closest(".chat-bubble-card")).not.toBeNull();
    });

    // feat-434 决策 3: a resolved审批 no longer renders an独立 card —— its呈现 moved to
    // the tool-call row's gate region. The bubble must NOT show a resolved permission card.
    it("does NOT render a resolved permission card (已决并入工具行)", () => {
      const resolvedMsg: Message = {
        ...AGENT_MSG_WITH_PERM,
        id: "m-resolved",
        permission_requests: [{ ...PERM_REQUEST, status: "resolved", decision: "allow_once" }],
      };
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[resolvedMsg]}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );
      expect(screen.queryByTestId("permission-resolved")).not.toBeInTheDocument();
      // no pending buttons either (it's resolved)
      expect(screen.queryByRole("button", { name: /allow once/i })).not.toBeInTheDocument();
    });

  });

  // Both screen sizes share a compact header; mobile retains touch-sized actions.
  describe("R11-8: mobile compact header", () => {
    it("hides participants line on mobile", () => {
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={SAMPLE_MESSAGES}
          mentionCandidates={[]}
          onSend={() => {}}
          onBack={() => {}}
          isMobile
        />
      );
      expect(screen.queryByText("Planner", { selector: ".chat-pane-participants" })).not.toBeInTheDocument();
    });

    it("keeps machine details out of the mobile conversation header", () => {
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={SAMPLE_MESSAGES}
          mentionCandidates={[]}
          onSend={() => {}}
          onBack={() => {}}
          isMobile
          nodeName="laptop-prod"
          nodeStatus="online"
        />
      );
      expect(document.querySelector(".chat-kind-badge")).toBeNull();
      expect(screen.queryByText("laptop-prod")).not.toBeInTheDocument();
      expect(document.querySelector(".chat-pane-header [data-avatar]")).toBeNull();
      expect(document.querySelector(".chat-pane-messages [data-avatar]")).not.toBeNull();
    });

    it("hides the header TokenChip on mobile (token chip lives under each bubble per R6)", () => {
      const msg: Message = {
        ...SAMPLE_MESSAGES[1],
        token_usage: { output: 100, context_used: 5000, context_window: 20000 }
      };
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[msg]}
          mentionCandidates={[]}
          onSend={() => {}}
          onBack={() => {}}
          isMobile
        />
      );
      const header = document.querySelector(".chat-pane-header");
      expect(header).not.toBeNull();
      expect(header!.querySelector(".chat-token-chip")).toBeNull();
    });

    it("renders compact icon-only Config button on mobile (no Config text)", () => {
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={SAMPLE_MESSAGES}
          mentionCandidates={[]}
          onSend={() => {}}
          onBack={() => {}}
          onOpenConfig={() => {}}
          isMobile
        />
      );
      const configBtn = screen.getByRole("button", { name: /config/i });
      expect(configBtn.className).toMatch(/compact|icon|chat-pane-config-icon/);
      expect(configBtn.textContent?.trim()).toBe("");
      expect(configBtn.querySelector("svg")).not.toBeNull();
    });

    it("keeps desktop identity and an accessible icon-only Config action", () => {
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={SAMPLE_MESSAGES}
          mentionCandidates={[]}
          onSend={() => {}}
          onOpenConfig={() => {}}
        />
      );
      expect(document.querySelector(".chat-pane-participants")).toBeNull();
      const configBtn = screen.getByRole("button", { name: /config/i });
      expect(configBtn.textContent).toBe("");
      expect(configBtn).toHaveAttribute("title", "Config");
    });
  });

  // R8.5 — R11-7 MessageBubble visual rewrite on the production Chat path.
  // Prototype source: docs/changes/archive/feat-340-agent-native-im/attachments/prototype/project/im-components.jsx::MessageBubble
  //   avatar 30×30 outside bubble (row-reverse for user) + timestamp + per-bubble TokenChip in status row below bubble
  describe("R11-7 MessageBubble visual", () => {
    const TS_USER: Message = {
      id: "mt-user",
      conversation_id: "c1",
      sender: { type: "user", id: "u1", display_name: "You" },
      sender_user_id: "u1",
      sender_type: "user",
      content: "User bubble",
      attachments: [],
      delivery_status: "completed",
      created_at: "2026-05-12T14:30:00Z",
      permission_requests: []
    };
    const TS_AGENT_LOW: Message = {
      id: "mt-agent-low",
      conversation_id: "c1",
      sender: { type: "agent", id: "a-planner", display_name: "Planner" },
      sender_user_id: "u1",
      sender_type: "agent",
      content: "Agent bubble low usage",
      attachments: [],
      delivery_status: "completed",
      created_at: "2026-05-12T14:30:01Z",
      token_usage: { output: 1234, context_used: 30000, context_window: 200000 },
      permission_requests: []
    };
    it("keeps both sender avatars outside the message bubbles", () => {
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[TS_USER, TS_AGENT_LOW]}
          selfUserId={TS_USER.sender.id}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );
      const userBubble = screen.getByTestId(`message-bubble-${TS_USER.id}`);
      const userAvatar = screen.getByTestId(`message-avatar-${TS_USER.id}`);
      expect(userAvatar).toBeVisible();
      expect(userBubble.contains(userAvatar)).toBe(false);
      const agentAvatar = screen.getByTestId(`message-avatar-${TS_AGENT_LOW.id}`);
      const agentBubble = screen.getByTestId(`message-bubble-${TS_AGENT_LOW.id}`);
      expect(agentBubble.contains(agentAvatar)).toBe(false);
    });

    it("renders a timestamp BELOW the bubble (not inside) in HH:MM format", () => {
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[TS_USER]}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );
      const ts = screen.getByTestId(`message-timestamp-${TS_USER.id}`);
      const bubble = screen.getByTestId(`message-bubble-${TS_USER.id}`);
      expect(bubble.contains(ts)).toBe(false);
      expect(ts.textContent ?? "").toMatch(/\d{1,2}:\d{2}/);
    });

    it("renders a per-bubble TokenChip when token_usage is present", () => {
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[TS_AGENT_LOW]}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );
      const chip = screen.getByTestId(`message-token-chip-${TS_AGENT_LOW.id}`);
      expect(chip).toBeInTheDocument();
      const bubble = screen.getByTestId(`message-bubble-${TS_AGENT_LOW.id}`);
      expect(bubble.contains(chip)).toBe(true);
    });

    it("does not render a per-bubble TokenChip when token_usage is absent", () => {
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[TS_USER]}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );
      expect(screen.queryByTestId(`message-token-chip-${TS_USER.id}`)).not.toBeInTheDocument();
    });
  });

  // bugfix-413: agent 气泡块级 Markdown 渲染（react-markdown 管线）
  describe("MarkdownContent block-level rendering (bugfix-413)", () => {
    function agentMsg(content: string): Message {
      return {
        id: "m-block",
        conversation_id: "c1",
        sender: { type: "agent", id: "a-planner", display_name: "Planner" },
        sender_user_id: "a-planner",
        sender_type: "agent",
        content,
        attachments: [],
        delivery_status: "completed",
        created_at: "2026-01-01T00:00:00Z",
        permission_requests: [],
      };
    }

    it("preserves ordinary agent line breaks alongside paragraphs and inline Markdown", () => {
      const { container } = render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[agentMsg([
            "你好 Tracy，**欢迎**！",
            "",
            "你可以找我：",
            "• 理思路",
            "• 做功课：[资料](https://example.com)",
            "",
            "直接说需求就好。",
          ].join("\n"))]}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );

      const paragraphs = container.querySelectorAll(".im-md > p");
      expect(paragraphs).toHaveLength(3);
      expect(paragraphs[1]?.querySelectorAll("br")).toHaveLength(2);
      expect(screen.getByText("欢迎").tagName).toBe("STRONG");
      expect(screen.getByRole("link", { name: /资料/ })).toHaveAttribute("href", "https://example.com");
    });

    it.each(["  \n", "\\\n"])("keeps an explicit Markdown line break singular (%j)", (lineBreak) => {
      const { container } = render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[agentMsg(`第一行${lineBreak}第二行`)]}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );

      expect(container.querySelectorAll(".im-md br")).toHaveLength(1);
      expect(container.querySelectorAll(".im-md > p")).toHaveLength(1);
    });

    it("renders <script> as escaped text, not executed", () => {
      const { container } = render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[agentMsg('<script>alert("xss")</script>')]}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );
      // No actual <script> element should exist in DOM
      expect(container.querySelector("script")).toBeNull();
    });

    // mention 在各类块级元素内的渲染（bugfix-413 关键回归点）
    describe("@mention inside block-level elements", () => {
      const PARTICIPANTS = [
        { type: "agent" as const, id: "a-planner", display_name: "Planner" },
        { type: "agent" as const, id: "a-coder", display_name: "Coder" },
      ];
      const CONV_WITH_PARTICIPANTS = {
        ...DIRECT_CONV,
        participants: PARTICIPANTS,
        participant_ids: ["a-planner", "a-coder"],
      };

      function agentMsgWithParticipants(content: string): Message {
        return { ...agentMsg(content), conversation_id: CONV_WITH_PARTICIPANTS.id };
      }

      it("renders mention chip inside a paragraph", () => {
        render(
          <MessagePane
            conversation={CONV_WITH_PARTICIPANTS}
            messages={[agentMsgWithParticipants('<mention type="user" target_id="a-coder"/> 你怎么看？')]}
            mentionCandidates={[]}
            onSend={() => {}}
          />
        );
        expect(screen.getByText("@Coder")).toBeInTheDocument();
        expect(screen.queryByText(/<mention/)).toBeNull();
      });

      // CR-1: CommonMark HTML block type-7 — mention 独占首行紧跟非空行时
      // remark-parse 将整段（mention行+后续文本）打包为单个 html 节点，
      // 旧 MENTION_FULL_RE 全锚定失配导致 mention 退化为字面量。
      it("preserves line breaks after a mention on the first line (type-7 html block)", () => {
        const { container } = render(
          <MessagePane
            conversation={CONV_WITH_PARTICIPANTS}
            messages={[agentMsgWithParticipants('<mention type="user" target_id="a-coder"/>\n正文继续\n第二行')]}
            mentionCandidates={[]}
            onSend={() => {}}
          />
        );
        expect(screen.getByText("@Coder")).toBeInTheDocument();
        // Prose text after the mention must still appear
        expect(screen.getByText(/正文继续/)).toBeInTheDocument();
        expect(screen.queryByText(/<mention/)).toBeNull();
        expect(container.querySelectorAll(".im-md > p")).toHaveLength(1);
        expect(container.querySelectorAll(".im-md br")).toHaveLength(2);
      });

      it("renders multiple mentions mixed with text in a single html node", () => {
        // Two mentions in the same block-level html node (no blank lines between)
        render(
          <MessagePane
            conversation={CONV_WITH_PARTICIPANTS}
            messages={[agentMsgWithParticipants(
              '<mention type="user" target_id="a-coder"/> 和 <mention type="user" target_id="a-planner"/> 请审阅'
            )]}
            mentionCandidates={[]}
            onSend={() => {}}
          />
        );
        expect(screen.getByText("@Coder")).toBeInTheDocument();
        expect(screen.getByText("@Planner")).toBeInTheDocument();
        expect(screen.queryByText(/<mention/)).toBeNull();
      });
    });
  });

  // bugfix-358 R6: MessageBubble renders <mention/> inline tags as MentionChip nodes
  describe("MessageBubble MentionChip rendering (bugfix-358)", () => {
    const GROUP_CONV_WITH_PARTICIPANTS: Conversation = {
      ...GROUP_CONV,
      id: "c-group-mention",
      participants: [
        { type: "user", id: "u1", display_name: "You" },
        { type: "agent", id: "a-planner", display_name: "Planner" },
        { type: "agent", id: "a-coder", display_name: "Coder" },
      ],
    };

    const AGENT_MSG_WITH_MENTION: Message = {
      id: "m-mention",
      conversation_id: "c-group-mention",
      sender: { type: "agent", id: "a-planner", display_name: "Planner" },
      sender_user_id: "a-planner",
      sender_type: "agent",
      content: '<mention type="user" target_id="a-coder"/> 你怎么看？',
      attachments: [],
      delivery_status: "completed",
      created_at: "2026-01-01T00:00:00Z",
      permission_requests: [],
    };

    it("renders mention tag as chip showing current display_name (not raw tag text)", () => {
      render(
        <MessagePane
          conversation={GROUP_CONV_WITH_PARTICIPANTS}
          messages={[AGENT_MSG_WITH_MENTION]}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );
      // Should not show raw XML tag
      expect(screen.queryByText(/<mention/)).not.toBeInTheDocument();
      // Should show the display_name chip for the mentioned agent
      expect(screen.getByText("@Coder")).toBeInTheDocument();
    });

    it("renders unknown target_id as fallback @unknown text", () => {
      const msg: Message = {
        ...AGENT_MSG_WITH_MENTION,
        id: "m-unknown",
        content: '<mention type="user" target_id="nonexistent-agent"/> hello',
      };
      render(
        <MessagePane
          conversation={GROUP_CONV_WITH_PARTICIPANTS}
          messages={[msg]}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );
      // Unknown target: should degrade gracefully (not throw, not show raw tag)
      expect(screen.queryByText(/<mention/)).not.toBeInTheDocument();
    });

  });

  // feat-414-M1 W1: running 气泡 status 行随时间推进显示实时 tick 秒数
  describe("feat-414-M1 · running tick (W1)", () => {
    it("advances the running tick text after 6 seconds", () => {
      vi.useFakeTimers();
      const NOW = new Date("2026-01-01T10:00:00Z").getTime();
      vi.setSystemTime(NOW);

      const RUNNING_MSG: Message = {
        id: "m-running-tick",
        conversation_id: "c1",
        sender: { type: "agent", id: "a-planner", display_name: "Planner" },
        sender_user_id: "u1",
        sender_type: "agent",
        content: "Processing…",
        attachments: [],
        delivery_status: "running",
        // created_at = 3s before NOW so initial tick starts at 3s
        created_at: new Date(NOW - 3000).toISOString(),
        permission_requests: []
      };

      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[RUNNING_MSG]}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );

      // Advance clock by 6 seconds → tick should reach ~9s from created_at
      vi.advanceTimersByTime(6000);

      // Status row should contain a digit-seconds pattern (e.g. "9s")
      const statusRow = screen.getByTestId(`message-timestamp-m-running-tick`).closest("div")!;
      expect(statusRow.textContent).toMatch(/\d+s/);

      vi.useRealTimers();
    });
  });

  // feat-414-M1 W2: 用户气泡不显示 ⏱ 耗时（sender_type=user 无 elapsed）
  describe("feat-414-M1 · user bubble no elapsed (W2)", () => {
    it("does not render message-elapsed testid for a user message", () => {
      const USER_MSG: Message = {
        id: "m-user-no-elapsed",
        conversation_id: "c1",
        sender: { type: "user", id: "u1", display_name: "You" },
        sender_user_id: "u1",
        sender_type: "user",
        content: "User message",
        attachments: [],
        delivery_status: "completed",
        elapsed_ms: 1234, // even if elapsed_ms is set, user bubble must not display it
        created_at: "2026-01-01T00:00:00Z",
        permission_requests: []
      };

      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[USER_MSG]}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      );

      expect(
        screen.queryByTestId("message-elapsed-m-user-no-elapsed")
      ).toBeNull();
    });
  });

  // feat-430: slash picker integration in the composer (single + group chat).
  describe("slash picker (feat-430)", () => {
    const SLASH_SKILLS = [
      { kind: "skill" as const, name: "pr-review", description: "review", location: "/a", fromAgents: ["Planner"] },
      { kind: "skill" as const, name: "doc", description: "docs", location: "/b", fromAgents: ["Planner"] },
    ];

    it("opens the slash picker with control commands and skills when typing '/' at the start", async () => {
      const user = userEvent.setup();
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[]}
          mentionCandidates={[]}
          slashSkills={SLASH_SKILLS}
          onSend={() => {}}
        />
      );
      await user.type(screen.getByRole("textbox"), "/");
      expect(await screen.findByText("/stop")).toBeInTheDocument();
      expect(screen.getByText("/new")).toBeInTheDocument();
      expect(screen.getByText("/compact")).toBeInTheDocument();
      expect(screen.getByText("pr-review")).toBeInTheDocument();
    });

    it.each(["/new", "/compact"])(
      "submits exact %s with Enter instead of trapping it in the slash picker",
      async (command) => {
        const user = userEvent.setup();
        const onSend = vi.fn();
        render(
          <MessagePane
            conversation={DIRECT_CONV}
            messages={[]}
            mentionCandidates={[]}
            slashSkills={SLASH_SKILLS}
            onSend={onSend}
          />
        );
        const box = screen.getByRole("textbox") as HTMLTextAreaElement;
        await user.type(box, command);
        await user.keyboard("{Enter}");
        expect(onSend).toHaveBeenCalledWith(command, [], undefined, expect.any(String));
        expect(box.value).toBe("");
      }
    );

    it("inserts /skill:name when a skill is selected", async () => {
      const user = userEvent.setup();
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[]}
          mentionCandidates={[]}
          slashSkills={SLASH_SKILLS}
          onSend={() => {}}
        />
      );
      const box = screen.getByRole("textbox") as HTMLTextAreaElement;
      await user.type(box, "/pr");
      await user.click(await screen.findByText("pr-review"));
      expect(box.value).toBe("/skill:pr-review ");
    });

    it("shows and inserts authoritative dynamic commands supplied by the active runtime", async () => {
      const user = userEvent.setup();
      render(
        <MessagePane
          conversation={DIRECT_CONV}
          messages={[]}
          mentionCandidates={[]}
          slashSkills={[]}
          slashCommands={[
            { kind: "command", name: "workflows", description: "Inspect Workflow runs" },
          ]}
          onSend={() => {}}
        />
      );
      const box = screen.getByRole("textbox") as HTMLTextAreaElement;
      await user.type(box, "/work");
      await user.click(await screen.findByText("/workflows"));
      expect(box.value).toBe("/workflows ");
    });

    it("addresses a group Agent when selecting its model-derived effort command", async () => {
      const user = userEvent.setup();
      const onSend = vi.fn();
      render(
        <MessagePane
          conversation={GROUP_CONV}
          messages={[]}
          mentionCandidates={MENTION_CANDIDATES}
          slashSkills={[]}
          slashCommands={[
            {
              kind: "command",
              name: "effort",
              description: "Set session reasoning effort: medium, max",
              fromAgents: ["Coder"],
              targetAgentId: "a-coder",
            },
          ]}
          onSend={onSend}
        />
      );
      const box = screen.getByRole("textbox") as HTMLTextAreaElement;
      await user.type(box, "/eff");
      await user.click(await screen.findByText("/effort"));

      expect(box.value).toBe("@Coder /effort ");
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      await user.type(box, "max");
      await user.keyboard("{Enter}");
      expect(onSend).toHaveBeenCalledWith(
        '<mention type="user" target_id="a-coder"/> /effort max',
        [],
        undefined, expect.any(String),
      );
    });

  });
});

it.each(['legacy','owner','recipient'])('preserves PA message identity and content for %s', viewer => {
 const message:Message=viewer==='legacy'
   ? {...SAMPLE_MESSAGES[1],delegation:{agent_id:'a-planner',authorized_by:'owner',display_name:'Planner',label:'Owner’s PA · Sent on behalf'}}
   : {...SAMPLE_MESSAGES[0],id:'represented',sender:{id:'owner',type:'user',display_name:'Chen'},sender_user_id:'owner',sender_type:'user',pa_agent_id:'actual-pa',content:'**Agreed**\nNext step'};
 render(<MessagePane conversation={GROUP_CONV} selfUserId={viewer} messages={[message]} mentionCandidates={[]} onSend={()=>{}}/>);
 if(viewer==='legacy') {
   expect(screen.getByText('Owner’s PA · Sent on behalf')).toHaveClass('pa-delegation');
   expect(screen.getByText('Hi back')).toBeInTheDocument();
 } else {
   expect(screen.getByText('Chen')).toHaveClass('chat-bubble-sender');
   expect(screen.getByText(/PA 代发|Sent by PA/)).toHaveClass('pa-delegation');
   expect(screen.getByTestId('message-avatar-represented')).toHaveTextContent('C');
   expect(screen.getByText('Agreed').tagName).toBe('STRONG');
   expect(screen.getByTestId('message-bubble-represented').closest('.chat-bubble')).toHaveClass(viewer==='owner' ? 'chat-bubble--user':'chat-bubble--agent');
 }
});


it.each(['direct', 'group', 'observer'] as const)('shows sender identity where needed in %s conversations', mode => {
  const personalReply: Message = {...SAMPLE_MESSAGES[1], sender:{...SAMPLE_MESSAGES[1].sender,role:'personal'}};
  const {container} = render(<MessagePane conversation={{...(mode === 'group' ? GROUP_CONV : DIRECT_CONV),is_observer:mode==='observer'}}
    messages={[personalReply]} mentionCandidates={[]} onSend={()=>{}} />);
  expect(container.querySelector('.chat-bubble-sender') !== null).toBe(mode !== 'direct');
  expect(container.querySelector('.pa-badge')).toBeNull();
  expect(container.querySelector('.chat-kind-badge')).toBeNull();
});
