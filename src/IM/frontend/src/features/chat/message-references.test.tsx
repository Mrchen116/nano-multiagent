import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useAuthStore } from "../auth/auth-store";
import * as chatApi from "./chat-api";
import type { Conversation, Message } from "./chat-types";
import { conversationPreview } from "./components/conversation-preview";
import { ForwardMessageModal } from "./components/forward-message-modal";
import { serializeMessageBody } from "./components/message-content-policy";
import { invalidateMessagePreviews } from "./message-preview-cache";
import { MessageReferenceCards } from "./components/message-reference-cards";
import {
  buildCanonicalMessageUrl,
  buildForwardMessageContent,
  canShareMessage,
  extractMessageReferences,
  isForwardTargetWritable,
  isNonPublicSourceConversation,
  sanitizeMessagePreviewLinks,
  splitFoldedMessageContent,
} from "./message-references";

function makeConv(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: "c_pub",
    title: "Product Room",
    type: "group",
    direct_kind: null,
    participants: [
      { type: "user", id: "u1", display_name: "Alice" },
      { type: "user", id: "u2", display_name: "Bob" },
    ],
    participant_ids: ["u1", "u2"],
    owner_id: "o1",
    creator_id: "u1",
    is_pinned: false,
    is_muted: false,
    unread_count: 0,
    last_message_at: null,
    last_message_preview: null,
    created_at: "2026-12-01T00:00:00Z",
    visibility: "public",
    is_member: true,
    can_write: true,
    ...overrides,
  };
}

function makeMsg(overrides: Partial<Message> = {}): Message {
  return {
    id: "m_1",
    conversation_id: "c_pub",
    sender_user_id: "u1",
    sender_type: "user",
    sender: { type: "user", id: "u1", display_name: "Alice" },
    content: "Hello team",
    attachments: [],
    permission_requests: [],
    delivery_status: "completed",
    created_at: "2026-12-14T08:30:00Z",
    ...overrides,
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
  useAuthStore.setState({
    accessToken: "token-u1",
    user: { id: "u1", username: "alice", display_name: "Alice", owner_id: "o1" } as never,
  });
});

describe("shared message-reference-vectors (Web)", () => {
  const vectorsPath = resolve(process.cwd(), "../../..", "src/IM/shared/message-reference-vectors.json");
  const vectors = JSON.parse(readFileSync(vectorsPath, "utf8")) as {
    origin: string;
    maxCardsPerMessage: number;
    cases: Array<{
      name: string;
      text: string;
      references: Array<{
        conversation_id: string;
        message_id: string;
        thread_root_message_id: string | null;
        canonical_url: string;
        standalone: boolean;
      }>;
      foldedLines: number[];
      previewSanitized: string;
    }>;
  };

  for (const testCase of vectors.cases) {
    it(`vector: ${testCase.name}`, () => {
      const extracted = extractMessageReferences(testCase.text, [vectors.origin], vectors.maxCardsPerMessage);
      expect(extracted.references).toEqual(testCase.references);
      expect(extracted.foldedLines).toEqual(testCase.foldedLines);
      expect(sanitizeMessagePreviewLinks(testCase.text, [vectors.origin])).toBe(testCase.previewSanitized);
    });
  }
});

describe("message reference eligibility, preview formatting & copy fidelity", () => {
  it("enforces share eligibility across regular, attachment-only, system, notice, and credential messages", () => {
    expect(canShareMessage(makeMsg())).toBe(true);
    expect(canShareMessage(makeMsg({ content: "", attachments: [{ url: "/im/v1/conversations/c_pub/images/i1" }] }))).toBe(true);
    expect(canShareMessage(makeMsg({ sender: { type: "system", id: "sys" } }))).toBe(false);
    expect(canShareMessage(makeMsg({ system_notice: { kind: "task_graph" } }))).toBe(false);
    expect(canShareMessage(makeMsg({ credential_requests: [{ request_id: "cr1" } as never] }))).toBe(false);
    expect(canShareMessage(makeMsg({ delivery_status: "failed" }))).toBe(false);
  });

  it("filters writable targets and identifies non-public sources accurately", () => {
    expect(isForwardTargetWritable(makeConv())).toBe(true);
    expect(isForwardTargetWritable(makeConv({ can_write: false }))).toBe(false);
    expect(isForwardTargetWritable(makeConv({ can_write: undefined }))).toBe(false);
    expect(isForwardTargetWritable(makeConv({ is_hidden: true }))).toBe(false);
    expect(isForwardTargetWritable(makeConv({ dissolved_at: "2026-12-01T00:00:00Z" }))).toBe(false);
    expect(isForwardTargetWritable(makeConv({ is_observer: true }))).toBe(false);
    expect(isForwardTargetWritable(makeConv({ is_member: false }))).toBe(false);
    expect(isForwardTargetWritable(makeConv({ external_source: "wechat" }))).toBe(false);

    expect(isNonPublicSourceConversation(makeConv({ type: "group", visibility: "public" }))).toBe(false);
    expect(isNonPublicSourceConversation(makeConv({ type: "group", visibility: "private" }))).toBe(true);
    expect(isNonPublicSourceConversation(makeConv({ type: "direct", visibility: "private" }))).toBe(true);
  });

  it("localizes server [message-link] placeholder in conversation sidebar previews", () => {
    const conv = makeConv({ last_message_preview: "请看这个 [message-link]" });
    const t = ((key: string) => (key === "chat.messageReference.linkPlaceholder" ? "[消息链接]" : key)) as never;
    expect(conversationPreview(conv, t)).toBe("请看这个 [消息链接]");
  });

  it("preserves exact note + real canonical URL via serializeMessageBody when standalone link lines are folded", () => {
    const url = buildCanonicalMessageUrl("c_pub", "m_1", "t_root", "https://im.nanoim.win");
    const content = buildForwardMessageContent(url, "帮我跟进一下");
    const extracted = extractMessageReferences(content, ["https://im.nanoim.win"]);
    const { visibleText, foldedUrls } = splitFoldedMessageContent(content, extracted.foldedLines, ["https://im.nanoim.win"]);
    expect(visibleText).toBe("帮我跟进一下");
    expect(foldedUrls).toEqual([url]);

    const container = document.createElement("div");
    container.innerHTML = `<span>${visibleText}</span><span class="sr-only"><br /><a data-im-bare-url="${url}" href="${url}">${url}</a></span>`;
    expect(serializeMessageBody(container)).toBe(`帮我跟进一下\n${url}`);

    // Link-only forward preserves exact canonical URL without blank leading line
    const linkOnly = document.createElement("div");
    linkOnly.innerHTML = `<span class="sr-only"><a data-im-bare-url="${url}" href="${url}">${url}</a></span>`;
    expect(serializeMessageBody(linkOnly)).toBe(url);
  });
});

describe("MessageReferenceCards", () => {
  it("renders authorized preview card and restricted zero-leak fallback via batched API", async () => {
    const resolveSpy = vi.spyOn(chatApi, "resolveMessagePreviews").mockResolvedValue({
      items: [
        {
          conversation_id: "c_pub",
          message_id: "m_1",
          status: "available",
          conversation_title: "Product Room",
          conversation_type: "group",
          thread_root_message_id: "t_root",
          sender: { type: "user", id: "u1", display_name: "Alice", avatar_version: null },
          content_excerpt: "Frozen API spec ready [message-link]",
          created_at: "2026-12-14T08:30:00Z",
          attachments: [],
          is_interactive: false,
        },
        {
          conversation_id: "c_priv",
          message_id: "m_secret",
          status: "restricted",
        },
      ],
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <MessageReferenceCards
            references={[
              {
                conversation_id: "c_pub",
                message_id: "m_1",
                thread_root_message_id: null,
                canonical_url: "https://im.nanoim.win/chat/c_pub?message_id=m_1",
                standalone: true,
              },
              {
                conversation_id: "c_priv",
                message_id: "m_secret",
                thread_root_message_id: null,
                canonical_url: "https://im.nanoim.win/chat/c_priv?message_id=m_secret",
                standalone: true,
              },
            ]}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const card = await screen.findByTestId("message-ref-card-c_pub-m_1");
    expect(card.getAttribute("href")).toBe("/chat/c_pub?thread=t_root&message_id=m_1");
    expect(card.textContent).toContain("Alice");
    expect(card.textContent).toContain("Product Room");
    expect(card.textContent).toContain("Frozen API spec ready");
    expect(screen.getByTestId("message-reference-cards").getAttribute("data-clipboard-exclude")).toBe("true");

    const restricted = await screen.findByTestId("message-ref-restricted-c_priv-m_secret");
    expect(restricted.textContent).toBeTruthy();
    expect(restricted.textContent).not.toContain("Secret");
    expect(resolveSpy).toHaveBeenCalledTimes(1);
  });

  it("resets and refetches mounted preview cards on revocation invalidation so stale content disappears immediately", async () => {
    let revoked = false;
    const resolveSpy = vi.spyOn(chatApi, "resolveMessagePreviews").mockImplementation(async () => ({
      items: [
        revoked
          ? { conversation_id: "c_priv", message_id: "m_1", status: "restricted" }
          : {
              conversation_id: "c_priv",
              message_id: "m_1",
              status: "available",
              conversation_title: "Secret Room",
              conversation_type: "group",
              thread_root_message_id: null,
              sender: { type: "user", id: "u1", display_name: "Alice", avatar_version: null },
              content_excerpt: "Confidential roadmap",
              created_at: "2026-12-14T08:30:00Z",
              attachments: [],
              is_interactive: false,
            },
      ],
    }));

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <MessageReferenceCards
            references={[
              {
                conversation_id: "c_priv",
                message_id: "m_1",
                thread_root_message_id: null,
                canonical_url: "https://im.nanoim.win/chat/c_priv?message_id=m_1",
                standalone: true,
              },
            ]}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const beforeCard = await screen.findByTestId("message-ref-card-c_priv-m_1");
    expect(beforeCard.textContent).toContain("Confidential roadmap");

    revoked = true;
    invalidateMessagePreviews(queryClient, { conversationId: "c_priv", remove: true });

    const afterCard = await screen.findByTestId("message-ref-restricted-c_priv-m_1");
    expect(afterCard.textContent).not.toContain("Confidential roadmap");
    expect(screen.queryByTestId("message-ref-card-c_priv-m_1")).toBeNull();
    expect(resolveSpy).toHaveBeenCalledTimes(2);
  });
});

describe("ForwardMessageModal", () => {
  it("filters writable targets, shows private source warning, preserves draft on error, and refreshes idempotency key on edit", async () => {
    const sentKeys: string[] = [];
    let shouldFail = true;
    const createSpy = vi.spyOn(chatApi, "createMessage").mockImplementation(async (req) => {
      sentKeys.push(req.idempotencyKey ?? "");
      if (shouldFail) throw new Error("Network temporary error");
      return makeMsg({ id: "m_forwarded", conversation_id: req.conversationId, content: req.content });
    });

    const privateSource = makeConv({ id: "c_dm", title: "Bob", type: "direct", visibility: "private" });
    const writableGroup = makeConv({ id: "c_team", title: "Engineering", type: "group", visibility: "public" });
    const readOnlyGroup = makeConv({ id: "c_ro", title: "Archived", can_write: false });
    const externalShadow = makeConv({ id: "c_wx", title: "WeChat", external_source: "wechat" });
    const onForwarded = vi.fn();
    const onClose = vi.fn();

    render(
      <MemoryRouter>
        <ForwardMessageModal
          open
          sourceConversation={privateSource}
          sourceMessage={makeMsg({ id: "m_dm1", conversation_id: "c_dm", content: "Check this privately" })}
          conversations={[privateSource, writableGroup, readOnlyGroup, externalShadow]}
          selfUserId="u1"
          onClose={onClose}
          onForwarded={onForwarded}
        />
      </MemoryRouter>,
    );

    expect(screen.getByTestId("forward-private-notice")).toBeTruthy();
    expect(screen.getByTestId("forward-target-c_team")).toBeTruthy();
    expect(screen.queryByTestId("forward-target-c_ro")).toBeNull();
    expect(screen.queryByTestId("forward-target-c_wx")).toBeNull();

    fireEvent.click(screen.getByTestId("forward-target-c_team"));
    const noteInput = screen.getByTestId("forward-note-input") as HTMLTextAreaElement;
    fireEvent.change(noteInput, { target: { value: "First attempt" } });
    fireEvent.click(screen.getByTestId("forward-submit-btn"));

    await screen.findByTestId("forward-error");
    expect(noteInput.value).toBe("First attempt");
    expect(onClose).not.toHaveBeenCalled();

    // Retry unchanged -> reuses exact same Idempotency-Key
    fireEvent.click(screen.getByTestId("forward-submit-btn"));
    await waitFor(() => expect(sentKeys).toHaveLength(2));
    expect(sentKeys[1]).toBe(sentKeys[0]);

    // Edit note and succeed -> generates a fresh Idempotency-Key
    shouldFail = false;
    fireEvent.change(noteInput, { target: { value: "Updated note" } });
    fireEvent.click(screen.getByTestId("forward-submit-btn"));
    await waitFor(() => expect(onForwarded).toHaveBeenCalledTimes(1));
    expect(sentKeys).toHaveLength(3);
    expect(sentKeys[2]).not.toBe(sentKeys[0]);
    expect(createSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        conversationId: "c_team",
        content: expect.stringContaining("Updated note\n"),
      }),
    );
  });
});
