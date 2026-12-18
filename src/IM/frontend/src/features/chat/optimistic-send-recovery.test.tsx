import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "../auth/auth-store";
import {
  createMessage,
  getConversation,
  lookupMessageAttempt,
} from "./chat-api";
import { EMPTY_COMPOSER_SNAPSHOT } from "./components/composer-draft-store";
import { listSendAttempts, prepareSendAttempt, updateSendAttemptFailure } from "./components/send-attempt-store";
import { resetInteractionBackground } from "./interaction-background";
import {
  consumeOptimisticForReedit,
  deleteOptimisticSend,
  enqueueOptimisticSend,
  hydrateOptimisticSends,
  registerOptimisticCallbacks,
  resetOptimisticSendStores,
  useFailedSendConversationIds,
  useOptimisticSends,
} from "./optimistic-send-store";

vi.mock("./chat-api", () => ({
  createMessage: vi.fn(),
  lookupMessageAttempt: vi.fn(),
  getConversation: vi.fn(),
  discardInteractionBackground: vi.fn(),
}));

function apiError(status: number, code?: string, detail?: string): Error {
  return Object.assign(new Error(detail ?? `HTTP ${status}`), {
    status,
    ...(code ? { code } : {}),
    ...(detail ? { detail } : {}),
  });
}

function enqueue(overrides: Partial<Parameters<typeof enqueueOptimisticSend>[0]> = {}) {
  return enqueueOptimisticSend({
    userId: "u1",
    conversationId: "c1",
    isDirectChat: false,
    text: "hello",
    displayDraft: "hello",
    draftMentions: [],
    attachments: [],
    draftSnapshot: { ...EMPTY_COMPOSER_SNAPSHOT, draft: "hello" },
    ...overrides,
  });
}

beforeEach(() => {
  resetOptimisticSendStores();
  resetInteractionBackground();
  vi.mocked(createMessage).mockReset();
  vi.mocked(lookupMessageAttempt).mockReset().mockResolvedValue(null);
  vi.mocked(getConversation).mockReset();
  useAuthStore.getState().setSession({
    access_token: "tok",
    user: { id: "u1", username: "alice", display_name: "Alice", role: "member", email: null, avatar_url: null } as never,
  });
});

describe("optimistic-send-store recovery & error classification", () => {
  it("classifies 409 dissolved, 403 agent_private, 404 disambiguation, 409 conflict, and Re-edit payload sanitization accurately", async () => {
    const events: string[] = [];
    const unsubscribe = registerOptimisticCallbacks("u1", {
      onReadOnlyOrDissolved: (cid, code) => events.push(`readonly:${cid}:${code}`),
      onRevoked: cid => events.push(`revoked:${cid}`),
      onThreadUnavailable: (cid, rootId) => events.push(`thread_gone:${cid}:${rootId}`),
    });
    try {
      // 1. 409 conversation_dissolved -> clear outbox, keep history readable (NOT revoked)
      vi.mocked(createMessage).mockRejectedValueOnce(apiError(409, "conversation_dissolved"));
      enqueue({ conversationId: "c-dissolved", text: "bye", displayDraft: "bye" });
      await waitFor(() => expect(events).toContain("readonly:c-dissolved:conversation_dissolved"));

      // 2. 403 agent_project_restricted -> clear outbox, read-only
      vi.mocked(createMessage).mockRejectedValueOnce(apiError(403, "agent_project_restricted"));
      enqueue({ conversationId: "c-dm-ro", isDirectChat: true, text: "hi", displayDraft: "hi" });
      await waitFor(() => expect(events).toContain("readonly:c-dm-ro:agent_project_restricted"));

      // 3. 404 conversation_id not found -> revoked
      vi.mocked(createMessage).mockRejectedValueOnce(apiError(404, undefined, "conversation_id not found"));
      enqueue({ conversationId: "c-revoked", text: "gone", displayDraft: "gone" });
      await waitFor(() => expect(events).toContain("revoked:c-revoked"));

      // 4. 404 thread root not found -> thread unavailable only
      vi.mocked(createMessage).mockRejectedValueOnce(apiError(404, undefined, "thread root not found"));
      enqueue({ conversationId: "c-grp", threadRootMessageId: "root-gone", text: "reply", displayDraft: "reply" });
      await waitFor(() => expect(events).toContain("thread_gone:c-grp:root-gone"));

      // 5. 404 reply target not found -> non-retryable; Re-edit strips invalid replyTo and restores @DisplayName + mentions + task links
      vi.mocked(createMessage).mockRejectedValueOnce(apiError(404, undefined, "reply target not found"));
      const replyItem = enqueue({
        conversationId: "c-ok",
        text: "@user:u2 [check this](/tasks/tg_1?scope=n1&node=n1)",
        displayDraft: "@Bob check this",
        draftMentions: [{ label: "@Bob", type: "user", target_id: "u2" }],
        draftTaskLinks: [{ label: "check this", url: "/tasks/tg_1?scope=n1&node=n1", start: 5, end: 15 }],
        draftEmojis: [],
        attachments: [{ url: "/im/uploads/a.png", file_name: "a.png" }],
        replyTo: { message_id: "deleted-msg", sender: { type: "user", id: "u2" }, content: "old", attachments: [] },
      });
      await waitFor(async () => {
        expect((await listSendAttempts("u1", "c-ok"))[0]?.failureKind).toBe("non_retryable");
      });
      const reedit = consumeOptimisticForReedit("u1", replyItem.key);
      expect(reedit).toEqual({
        displayDraft: "@Bob check this",
        draftMentions: [{ label: "@Bob", type: "user", target_id: "u2" }],
        draftTaskLinks: [{ label: "check this", url: "/tasks/tg_1?scope=n1&node=n1", start: 5, end: 15 }],
        draftEmojis: [],
        attachments: [{ url: "/im/uploads/a.png", file_name: "a.png" }],
        replyTo: undefined,
        errorCode: "reply_target_not_found",
      });

      // 6. 404 resource not found -> non-retryable; Re-edit strips invalid attachments
      vi.mocked(createMessage).mockRejectedValueOnce(apiError(404, undefined, "resource not found"));
      const attItem = enqueue({
        conversationId: "c-ok",
        text: "with file",
        displayDraft: "with file",
        attachments: [{ url: "/im/uploads/expired.png", file_name: "expired.png" }],
      });
      await waitFor(async () => {
        expect((await listSendAttempts("u1", "c-ok"))[0]?.failureKind).toBe("non_retryable");
      });
      const reeditAtt = consumeOptimisticForReedit("u1", attItem.key);
      expect(reeditAtt?.attachments).toEqual([]);

      // 7. Bare 404 probes getConversation -> 404 triggers onRevoked
      vi.mocked(createMessage).mockRejectedValueOnce(apiError(404, undefined, "Not Found"));
      vi.mocked(getConversation).mockRejectedValueOnce(apiError(404));
      enqueue({ conversationId: "c-bare-404", text: "probe", displayDraft: "probe" });
      await waitFor(() => expect(events).toContain("revoked:c-bare-404"));

      // 8. 409 message_attempt_conflict -> lookup once; if missing, non-retryable
      vi.mocked(createMessage).mockRejectedValueOnce(apiError(409, "message_attempt_conflict"));
      vi.mocked(lookupMessageAttempt).mockResolvedValueOnce(null);
      const conflictItem = enqueue({ conversationId: "c-ok", text: "conflict", displayDraft: "conflict" });
      await waitFor(async () => {
        expect((await listSendAttempts("u1", "c-ok")).find(a => a.key === conflictItem.key)?.failureKind).toBe("non_retryable");
      });
      deleteOptimisticSend("u1", conflictItem.key);
    } finally {
      unsubscribe();
    }
  });

  it("hydrates persisted attempts on reload with read-only verification only (never auto-POST), tracks failed conversation IDs across main & thread, and clears on logout", async () => {
    const a1 = await prepareSendAttempt(
      "u1",
      "pa-conv",
      { ...EMPTY_COMPOSER_SNAPSHOT, draft: "unsent pa" },
      { text: "unsent pa", attachments: [] },
      { key: "k-pa", enqueueSeq: 1 },
    );
    const a2 = await prepareSendAttempt(
      "u1",
      "grp-1",
      { ...EMPTY_COMPOSER_SNAPSHOT, draft: "bad reply" },
      { text: "bad reply", attachments: [], threadRootMessageId: "root-9" },
      { key: "k-thread-nr", enqueueSeq: 2 },
    );
    await updateSendAttemptFailure(a2, { failureKind: "non_retryable", errorMessage: "Rejected", errorCode: "reply_target_not_found" });

    vi.mocked(lookupMessageAttempt).mockResolvedValueOnce(null);

    function Harness() {
      const failedIds = useFailedSendConversationIds("u1");
      const paItems = useOptimisticSends("u1", "pa-conv");
      const threadItems = useOptimisticSends("u1", "grp-1", "root-9");
      return (
        <div>
          <span data-testid="failed-ids">{[...failedIds].sort().join(",")}</span>
          <span data-testid="pa-state">{paItems[0]?.state ?? "none"}</span>
          <span data-testid="thread-state">{threadItems[0]?.state ?? "none"}</span>
        </div>
      );
    }

    render(<Harness />);
    await act(async () => {
      await hydrateOptimisticSends("u1");
    });

    // Only retryable/in-flight attempt was verified via lookup; NEVER auto-POSTed.
    expect(createMessage).not.toHaveBeenCalled();
    expect(lookupMessageAttempt).toHaveBeenCalledTimes(1);
    expect(lookupMessageAttempt).toHaveBeenCalledWith("pa-conv", a1.key, expect.anything());

    expect(screen.getByTestId("pa-state")).toHaveTextContent("failed_retryable");
    expect(screen.getByTestId("thread-state")).toHaveTextContent("failed_non_retryable");
    // Both pinned PA conversation AND thread's parent conversation report failed badge.
    expect(screen.getByTestId("failed-ids")).toHaveTextContent("grp-1,pa-conv");

    // Sign-out clears all local optimistic/failed items immediately.
    act(() => {
      useAuthStore.getState().clear();
    });
    expect(screen.getByTestId("failed-ids")).toHaveTextContent("");
    expect(screen.getByTestId("pa-state")).toHaveTextContent("none");
  });

  it("permanently deletes re-edited and deleted failed attempts so reload hydration never resurrects them", async () => {
    vi.mocked(createMessage).mockRejectedValueOnce(apiError(404, undefined, "reply target not found"));

    function Probe() {
      const items = useOptimisticSends("u1", "c-reedit");
      return <span data-testid="items">{items.map(i => `${i.text}:${i.state}`).join("|")}</span>;
    }

    render(<Probe />);
    const item = enqueue({
      conversationId: "c-reedit",
      text: "Needs reedit",
      displayDraft: "Needs reedit",
      replyTo: { message_id: "gone", sender: { type: "user", id: "u2" }, content: "old", attachments: [] },
    });

    await waitFor(() => expect(screen.getByTestId("items")).toHaveTextContent("Needs reedit:failed_non_retryable"));

    // Immediately consume for Re-edit the moment failed UI appears.
    const payload = consumeOptimisticForReedit("u1", item.key);
    expect(payload?.displayDraft).toBe("Needs reedit");
    expect(payload?.replyTo).toBeUndefined();
    await waitFor(async () => {
      expect(await listSendAttempts("u1", "c-reedit")).toHaveLength(0);
    });

    // Simulate a full page reload: reset in-memory stores and re-hydrate from IndexedDB.
    resetOptimisticSendStores();
    await hydrateOptimisticSends("u1");
    expect(await listSendAttempts("u1", "c-reedit")).toHaveLength(0);
  });
});
