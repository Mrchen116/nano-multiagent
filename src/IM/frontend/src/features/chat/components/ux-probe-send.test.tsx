import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "../../../i18n";
import { testConversation } from "../../../test/chat-records";
import * as api from "../chat-api";
import type { Conversation, Message } from "../chat-types";
import { hasComposeDraftConflict } from "../chat-workspace-page";
import {
  consumeOptimisticForReedit,
  enqueueOptimisticSend,
  hydrateOptimisticSends,
  resetOptimisticSendStores,
  useOptimisticSends,
} from "../optimistic-send-store";
import {
  composerStoreFor,
  editComposerDraft,
  EMPTY_COMPOSER_SNAPSHOT,
  resetComposerStores,
} from "./composer-draft-store";
import { ForwardMessageModal } from "./forward-message-modal";
import { useOptimisticReedit } from "./optimistic-send-bubble";
import { listSendAttempts } from "./send-attempt-store";

vi.mock("../chat-api", () => ({
  lookupMessageAttempt: vi.fn(async () => null),
  createMessage: vi.fn(),
  getConversation: vi.fn(),
  resolveMessagePreviews: vi.fn(async () => ({ items: [] })),
}));

beforeEach(() => {
  vi.mocked(api.lookupMessageAttempt).mockReset().mockResolvedValue(null);
  vi.mocked(api.createMessage).mockReset();
});

afterEach(() => {
  resetOptimisticSendStores();
  resetComposerStores();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

const baseSendInput = {
  userId: "u",
  conversationId: "c",
  isDirectChat: false,
  attachments: [],
  draftMentions: [],
  draftSnapshot: EMPTY_COMPOSER_SNAPSHOT,
};

describe("bugfix-1029 send queue, drafts, artifactQuote & forward regressions", () => {
  it.each([undefined, "root"])(
    "#01: persists every queued send immediately upon enqueue so reload restores all queued bubbles in order (root=%s)",
    async (root) => {
      const send = vi.fn(() => new Promise<void>(() => {}));
      for (const text of ["first", "second"]) {
        enqueueOptimisticSend({
          ...baseSendInput,
          threadRootMessageId: root,
          text,
          displayDraft: text,
          customSend: send,
        });
      }
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect((await listSendAttempts("u", "c")).map((a) => a.text)).toEqual(["first", "second"]);

      resetOptimisticSendStores();
      await hydrateOptimisticSends("u");
      const { result } = renderHook(() => useOptimisticSends("u", "c", root));
      expect(result.current.map((i) => i.text)).toEqual(["first", "second"]);
      expect(send).toHaveBeenCalledTimes(1);
      expect(api.createMessage).not.toHaveBeenCalled();
    },
  );

  it("#09 + R1-R1 + V1: protects unsent artifactQuote from overwrite on Re-edit and PA compose, and restores original artifactQuote without dual synthetic replyTo banners", async () => {
    expect(
      hasComposeDraftConflict(
        { ...EMPTY_COMPOSER_SNAPSHOT, artifactQuote: { label: "only-quote.ts", excerpt: "const x = 1" } },
        "incoming prompt",
      ),
    ).toBe(true);
    expect(
      hasComposeDraftConflict(
        { ...EMPTY_COMPOSER_SNAPSHOT, draft: "same", artifactQuote: { label: "only-quote.ts" } },
        "same",
      ),
    ).toBe(true);

    const send = vi.fn(async () => {
      throw Object.assign(new Error("bad"), { status: 422 });
    });
    const originalQuote = {
      label: "old.md",
      excerpt: "old",
      messageId: "host-msg-1",
      sourceConversationId: "c",
      attachmentUrl: "/im/v1/conversations/c/resources/old",
    };
    const draft = { ...EMPTY_COMPOSER_SNAPSHOT, draft: "fix", artifactQuote: originalQuote };
    const syntheticEffectiveReplyTo = {
      message_id: "host-msg-1",
      sender: { type: "user" as const, id: "u", display_name: "Alice" },
      content: "host body",
      quoted_text: "old.md · old",
      attachments: [],
    };
    const item = enqueueOptimisticSend({
      ...baseSendInput,
      text: "fix",
      displayDraft: "fix",
      replyTo: syntheticEffectiveReplyTo,
      draftSnapshot: draft,
      customSend: send,
    });

    const writeSnapshot = vi.fn();
    const { result } = renderHook(() => ({
      items: useOptimisticSends("u", "c"),
      re: useOptimisticReedit({
        optimisticOwner: "u",
        readDraft: () => ({ ...EMPTY_COMPOSER_SNAPSHOT, artifactQuote: { label: "new.md" } }),
        writeSnapshot,
        focusInput: () => {},
      }),
    }));

    await waitFor(() => expect(result.current.items[0]?.state).toBe("failed_non_retryable"));

    act(() => result.current.re.handleReedit(item.key));
    expect(result.current.re.pendingReeditKey).toBe(item.key);
    expect(writeSnapshot).not.toHaveBeenCalled();

    act(() => result.current.re.confirmReedit());
    expect(result.current.re.pendingReeditKey).toBeNull();
    expect(writeSnapshot).toHaveBeenCalledTimes(1);
    expect(writeSnapshot.mock.calls[0]?.[0]).toMatchObject({
      draft: "fix",
      artifactQuote: originalQuote,
      replyTo: undefined,
    });

    const send404 = vi.fn(async () => {
      throw Object.assign(new Error("reply target not found"), {
        status: 404,
        detail: "reply target not found",
      });
    });
    const item404 = enqueueOptimisticSend({
      ...baseSendInput,
      text: "retry after host deleted",
      displayDraft: "retry after host deleted",
      replyTo: syntheticEffectiveReplyTo,
      draftSnapshot: {
        ...EMPTY_COMPOSER_SNAPSHOT,
        draft: "retry after host deleted",
        artifactQuote: originalQuote,
      },
      customSend: send404,
    });
    await waitFor(async () => {
      const stored = await listSendAttempts("u", "c");
      expect(stored.find((a) => a.key === item404.key)?.failureKind).toBe("non_retryable");
    });
    resetOptimisticSendStores();
    await hydrateOptimisticSends("u");
    const restoredAfterReload = consumeOptimisticForReedit("u", item404.key);
    expect(restoredAfterReload?.replyTo).toBeUndefined();
    expect(restoredAfterReload?.artifactQuote).toEqual({
      label: "old.md",
      excerpt: "old",
      sourceConversationId: "c",
      attachmentUrl: "/im/v1/conversations/c/resources/old",
    });
  });

  it("#07: cross-tab draft clear or update prunes stale ready upload cards while preserving genuinely uploading tasks", () => {
    const store = composerStoreFor("multi");
    const att = { url: "/a", file_name: "a.txt", content_type: "text/plain" };
    editComposerDraft(store, "c", {
      pending: [att],
      uploads: [{ id: "1", file: new File(["a"], "a.txt"), status: "ready", attachment: att }],
    });
    const key = Object.keys(localStorage).find((k) => k.endsWith("::multi"))!;
    localStorage.removeItem(key);
    window.dispatchEvent(new StorageEvent("storage", { key, newValue: null }));
    expect(store.get("c")).toBeUndefined();

    const inFlight = { id: "2", file: new File(["b"], "b.txt"), status: "uploading" as const };
    editComposerDraft(store, "c2", {
      pending: [att],
      uploads: [
        { id: "1", file: new File(["a"], "a.txt"), status: "ready", attachment: att },
        inFlight,
      ],
    });
    localStorage.removeItem(key);
    window.dispatchEvent(new StorageEvent("storage", { key, newValue: null }));
    expect(store.get("c2")?.pending).toEqual([]);
    expect(store.get("c2")?.uploads).toEqual([inFlight]);
  });

  it("#03: ForwardMessageModal clears hidden target selection and disables submit when search filters it out", async () => {
    const conv = (id: string): Conversation =>
      ({
        ...testConversation(id, id, "u"),
        type: "group",
        can_write: true,
        is_member: true,
      }) as Conversation;
    const msg = {
      id: "m",
      conversation_id: "orig",
      sender: { type: "user", id: "u", display_name: "Alice" },
      sender_user_id: "u",
      sender_type: "user",
      content: "hi",
      attachments: [],
      delivery_status: "sent",
      created_at: "2026-12-20T00:00:00Z",
      permission_requests: [],
    } as Message;
    vi.mocked(api.createMessage).mockResolvedValue({ ...msg, id: "sent" });

    render(
      <ForwardMessageModal
        open
        sourceConversation={conv("orig")}
        sourceMessage={msg}
        selfUserId="u"
        conversations={[conv("alpha"), conv("beta")]}
        onClose={vi.fn()}
        onForwarded={vi.fn()}
      />,
    );

    const submitBtn = screen.getByTestId("forward-submit-btn") as HTMLButtonElement;
    fireEvent.click(screen.getByTestId("forward-target-alpha"));
    expect(submitBtn.disabled).toBe(false);

    fireEvent.change(screen.getByTestId("forward-target-search"), { target: { value: "beta" } });
    expect(screen.queryByTestId("forward-target-alpha")).toBeNull();
    expect(screen.getByTestId("forward-target-beta").getAttribute("aria-selected")).toBe("false");
    await waitFor(() => expect(submitBtn.disabled).toBe(true));

    fireEvent.click(submitBtn);
    expect(api.createMessage).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId("forward-target-search"), { target: { value: "" } });
    expect(screen.getByTestId("forward-target-alpha").getAttribute("aria-selected")).toBe("false");
    expect(submitBtn.disabled).toBe(true);

    fireEvent.click(screen.getByTestId("forward-target-beta"));
    expect(submitBtn.disabled).toBe(false);
    fireEvent.click(submitBtn);
    await waitFor(() =>
      expect(api.createMessage).toHaveBeenCalledWith(expect.objectContaining({ conversationId: "beta" })),
    );
  });

  it("#10: cold-start hydration restores persisted artifactQuote alongside draft text", async () => {
    const first = await import("./composer-draft-store");
    const store = first.composerStoreFor("usr");
    first.editComposerDraft(store, "c", {
      draft: "请修改",
      artifactQuote: { label: "a.ts", excerpt: "abc", messageId: "m1" },
    });
    expect(localStorage.getItem(localStorage.key(0)!)).toContain("abc");

    vi.resetModules();
    const next = await import("./composer-draft-store");
    const cold = next.composerStoreFor("usr").get("c");
    expect(cold?.draft).toBe("请修改");
    expect(cold?.artifactQuote).toEqual({ label: "a.ts", excerpt: "abc", messageId: "m1" });
    next.resetComposerStores();
  });
});
