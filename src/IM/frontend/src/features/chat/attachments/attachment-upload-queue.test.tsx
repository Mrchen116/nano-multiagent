import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLanguage } from "../../../i18n";
import { createTestQueryClient, withQueryClient } from "../../../test/query-providers";
import { authFetchJson } from "../../auth/auth-fetch";
import { createMessage } from "../chat-api";
import type { Attachment, Conversation, Message } from "../chat-types";
import { Avatar } from "../components/avatar";
import { forgetComposerUser, resetComposerStores } from "../components/composer-draft-store";
import { readComposerSnapshot } from "../components/composer-test-helpers";
import { pane } from "../components/message-pane-test-fixture";
import { ThreadColumn } from "../components/thread-column";
import { AttachmentUploadScheduler, sharedAttachmentUploadScheduler } from "./attachment-upload-queue";
import { AttachmentUploadError, uploadOneAttachment } from "./use-attachment-upload";

vi.mock("../chat-api", () => ({ createMessage: vi.fn(), lookupMessageAttempt: vi.fn().mockResolvedValue(null) }));
vi.mock("../../auth/auth-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../auth/auth-fetch")>()),
  authFetchJson: vi.fn(),
}));

const MiB = 1024 * 1024;
const conversation: Conversation = {
  id: "queue-chat", title: "Upload Queue Chat", type: "group", direct_kind: null,
  participants: [], participant_ids: [], owner_id: "u-me", creator_id: "u-me",
  is_pinned: false, is_muted: false, unread_count: 0, last_message_preview: null,
  last_message_at: null, created_at: "2026-11-02T00:00:00Z",
};
const rootMessage: Message = {
  id: "root-1", conversation_id: conversation.id, sender: { type: "user", id: "u-peer", display_name: "Peer" },
  sender_type: "user", sender_user_id: "u-peer", content: "Thread root", created_at: "2026-11-02T00:01:00Z",
  attachments: [], permission_requests: [],
  delivery_status: "completed",
};

function sizedFile(name: string, type: string, size: number): File {
  const file = new File([size > 0 ? "x" : ""], name, { type });
  Object.defineProperty(file, "size", { value: size, configurable: true });
  return file;
}

function attachmentFor(name: string, contentType = "image/png"): Attachment {
  return {
    url: `/im/v1/conversations/${conversation.id}/attachments/${name}`,
    file_name: name,
    content_type: contentType,
  };
}

function pasteTo(target: HTMLElement, files: File[]) {
  fireEvent.paste(target, { clipboardData: { items: [], files } });
}

beforeEach(() => {
  setLanguage("en");
  resetComposerStores();
  sharedAttachmentUploadScheduler.cancelAll();
  vi.mocked(createMessage).mockReset();
  vi.mocked(authFetchJson).mockReset();
});

afterEach(() => {
  sharedAttachmentUploadScheduler.cancelAll();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AttachmentUploadScheduler and uploadOneAttachment", () => {
  it("forwards AbortSignal in uploadOneAttachment and maps 400 empty attachment to emptyFile", async () => {
    const controller = new AbortController();
    const fetchSpy = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.signal).toBe(controller.signal);
      return new Response(JSON.stringify({ detail: "empty attachment" }), { status: 400 });
    });
    vi.stubGlobal("fetch", fetchSpy);

    await expect(
      uploadOneAttachment(sizedFile("empty.txt", "text/plain", 0), conversation.id, {
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ code: "emptyFile", status: 400 });
  });

  it("releases a concurrency slot immediately on cancel even when the transport ignores AbortSignal", async () => {
    const scheduler = new AttachmentUploadScheduler(1);
    const started: string[] = [];
    const signals: Record<string, AbortSignal> = {};
    let resolveSecond!: (value: Attachment) => void;
    const completed: string[] = [];

    scheduler.enqueue({
      uploadId: "u1",
      userId: "u-me",
      conversationId: "c1",
      scopeKey: "c1",
      run: (signal) => {
        started.push("u1");
        signals.u1 = signal;
        // Intentionally never settles even when aborted.
        return new Promise<Attachment>(() => {});
      },
      onStart: () => {},
      onSuccess: () => completed.push("u1"),
      onError: () => {},
    });
    scheduler.enqueue({
      uploadId: "u2",
      userId: "u-me",
      conversationId: "c1",
      scopeKey: "c1",
      run: (signal) => {
        started.push("u2");
        signals.u2 = signal;
        return new Promise<Attachment>((resolve) => {
          resolveSecond = resolve;
        });
      },
      onStart: () => {},
      onSuccess: () => completed.push("u2"),
      onError: () => {},
    });

    expect(started).toEqual(["u1"]);
    scheduler.cancel("u1");
    expect(signals.u1.aborted).toBe(true);
    expect(started).toEqual(["u1", "u2"]);

    resolveSecond(attachmentFor("second.png"));
    await waitFor(() => expect(completed).toEqual(["u2"]));
    expect(scheduler.activeCount).toBe(0);
  });

  it("never leaks slots on synchronous onStart/run throws and cancels user uploads on forgetComposerUser", async () => {
    const scheduler = new AttachmentUploadScheduler(1);
    const errors: string[] = [];
    const completed: string[] = [];

    scheduler.enqueue({
      uploadId: "throw-start",
      userId: "u-me",
      conversationId: "c1",
      scopeKey: "c1",
      run: async () => attachmentFor("never.png"),
      onStart: () => { throw new Error("boom-start"); },
      onSuccess: () => completed.push("throw-start"),
      onError: () => errors.push("throw-start"),
    });
    scheduler.enqueue({
      uploadId: "throw-run",
      userId: "u-me",
      conversationId: "c1",
      scopeKey: "c1",
      run: () => { throw new Error("boom-run"); },
      onStart: () => {},
      onSuccess: () => completed.push("throw-run"),
      onError: () => errors.push("throw-run"),
    });
    scheduler.enqueue({
      uploadId: "ok-after-throws",
      userId: "u-me",
      conversationId: "c1",
      scopeKey: "c1",
      run: async () => attachmentFor("ok.png"),
      onStart: () => {},
      onSuccess: () => completed.push("ok-after-throws"),
      onError: () => errors.push("ok-after-throws"),
    });

    await waitFor(() => expect(completed).toEqual(["ok-after-throws"]));
    expect(errors).toEqual(["throw-start", "throw-run"]);
    expect(scheduler.activeCount).toBe(0);

    // Account sign-out / switch cleanup aborts active uploads via registerComposerCleanupHooks.
    let userSignal: AbortSignal | undefined;
    sharedAttachmentUploadScheduler.enqueue({
      uploadId: "u-logout",
      userId: "u-switching",
      conversationId: "c1",
      scopeKey: "c1",
      run: (signal) => {
        userSignal = signal;
        return new Promise<Attachment>(() => {});
      },
      onStart: () => {},
      onSuccess: () => {},
      onError: () => {},
    });
    expect(sharedAttachmentUploadScheduler.activeCount).toBe(1);
    forgetComposerUser("u-switching");
    expect(userSignal?.aborted).toBe(true);
    expect(sharedAttachmentUploadScheduler.activeCount).toBe(0);
  });
});

describe("Main composer upload cancellation and pre-flight validation", () => {
  it("aborts stuck upload #1 immediately, starts queued upload, unblocks Send, and sends only surviving files", async () => {
    const started: string[] = [];
    const signals: Record<string, AbortSignal | undefined> = {};
    const resolvers: Record<string, (value: Attachment) => void> = {};
    const uploadAttachment = vi.fn(
      (file: File, options?: { signal?: AbortSignal }) =>
        new Promise<Attachment>((resolve) => {
          started.push(file.name);
          signals[file.name] = options?.signal;
          resolvers[file.name] = resolve;
        }),
    );
    const onSend = vi.fn().mockResolvedValue(undefined);

    render(pane(conversation, { onSend, uploadAttachment, selfUserId: "u-me" }));
    const textbox = screen.getByRole("textbox");
    pasteTo(textbox, [
      sizedFile("stuck-1.png", "image/png", 1024),
      sizedFile("stuck-2.png", "image/png", 1024),
      sizedFile("queued-3.png", "image/png", 1024),
    ]);

    // Concurrency cap = 2: first two start, third waits in queue.
    expect(started).toEqual(["stuck-1.png", "stuck-2.png"]);
    expect(screen.getByRole("status", { name: "Waiting to upload: queued-3.png" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();

    // Deleting stuck #1 immediately aborts its AbortSignal and starts queued #3.
    await userEvent.click(screen.getByRole("button", { name: "Remove stuck-1.png" }));
    expect(signals["stuck-1.png"]?.aborted).toBe(true);
    expect(started).toEqual(["stuck-1.png", "stuck-2.png", "queued-3.png"]);

    // Also delete stuck #2; only queued-3 remains.
    await userEvent.click(screen.getByRole("button", { name: "Remove stuck-2.png" }));
    expect(signals["stuck-2.png"]?.aborted).toBe(true);
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();

    // Finish queued-3 -> Send unblocks and sends only queued-3.
    await act(async () => {
      resolvers["queued-3.png"]!(attachmentFor("queued-3.png"));
    });
    const sendBtn = screen.getByRole("button", { name: "Send" });
    expect(sendBtn).toBeEnabled();
    await userEvent.click(sendBtn);
    await waitFor(() =>
      expect(onSend).toHaveBeenCalledWith(
        "",
        [attachmentFor("queued-3.png")],
        undefined,
        expect.any(String),
      ),
    );
  });

  it("rejects 6 attachments in main composer without uploading and preserves draft text", async () => {
    const uploadAttachment = vi.fn();
    render(pane(conversation, { uploadAttachment, selfUserId: "u-me" }));
    const textbox = screen.getByRole("textbox");
    await userEvent.type(textbox, "keep my draft");

    const sixFiles = Array.from({ length: 6 }, (_, i) =>
      sizedFile(`doc-${i + 1}.txt`, "text/plain", 64),
    );
    pasteTo(textbox, sixFiles);

    expect(uploadAttachment).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "You can attach up to five files per message.",
    );
    expect(readComposerSnapshot(textbox).draft).toBe("keep my draft");
  });

  it("fails over-limit and empty files locally with 0 transport calls while allowing exact 10MiB PNG and 25MiB generic files", async () => {
    const uploadAttachment = vi.fn(async (file: File) =>
      attachmentFor(file.name, file.type || "application/octet-stream"),
    );
    render(pane(conversation, { uploadAttachment, selfUserId: "u-me" }));
    const textbox = screen.getByRole("textbox");
    await userEvent.type(textbox, "draft survives");

    pasteTo(textbox, [
      sizedFile("too-big.bin", "application/octet-stream", 26 * MiB),
      sizedFile("too-big.png", "image/png", 11 * MiB),
      sizedFile("empty.txt", "text/plain", 0),
    ]);

    expect(uploadAttachment).not.toHaveBeenCalled();
    expect(screen.getAllByText("File too large")).toHaveLength(2);
    expect(screen.getByText("Empty file")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(readComposerSnapshot(textbox).draft).toBe("draft survives");

    // Remove the invalid cards, then add exact-limit 10MiB PNG and 25MiB generic file -> both upload cleanly.
    await userEvent.click(screen.getByRole("button", { name: "Remove too-big.bin" }));
    await userEvent.click(screen.getByRole("button", { name: "Remove too-big.png" }));
    await userEvent.click(screen.getByRole("button", { name: "Remove empty.txt" }));

    pasteTo(textbox, [
      sizedFile("exact-image.png", "image/png", 10 * MiB),
      sizedFile("exact-file.bin", "application/octet-stream", 25 * MiB),
    ]);

    await waitFor(() => expect(uploadAttachment).toHaveBeenCalledTimes(2));
    expect(uploadAttachment.mock.calls.map(([f]) => f.name)).toEqual([
      "exact-image.png",
      "exact-file.bin",
    ]);
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
  });
});

describe("Thread column 2-concurrency upload scheduling and limits", () => {
  it("uploads 5 valid files in a thread against a strict 2-slot server with 0 429 errors", async () => {
    vi.mocked(authFetchJson).mockResolvedValue({
      root: rootMessage,
      following: false,
      items: [],
    });

    const renderThread = (uploadAttachment: (file: File, options?: { signal?: AbortSignal }) => Promise<Attachment>) =>
      render(
        withQueryClient(
          createTestQueryClient(),
          <ThreadColumn
            conversation={conversation} selfUserId="u-me" isMobile={false} rootId={rootMessage.id}
            uploadAttachment={uploadAttachment} onSent={() => {}} onClose={() => {}} mentionCandidates={[]}
            renderAvatar={(item) => <Avatar id={item.sender_user_id} size={30} />}
            renderBody={(item) => item.content} renderQuote={(item) => item.content}
          />,
        ),
      );

    let active = 0;
    let maxConcurrent = 0;
    let count429 = 0;
    const uploadAttachment = vi.fn(async (file: File) => {
      active += 1;
      maxConcurrent = Math.max(maxConcurrent, active);
      if (active > 2) {
        count429 += 1;
        active -= 1;
        throw new AttachmentUploadError("cooldown", 429, "too many concurrent uploads", 2);
      }
      await new Promise((resolve) => setTimeout(resolve, 15));
      active -= 1;
      return attachmentFor(file.name, "text/plain");
    });

    renderThread(uploadAttachment);
    const threadInput = await screen.findByRole("textbox");
    const threadEl = threadInput.closest(".chat-thread-column") as HTMLElement;
    pasteTo(threadInput, Array.from({ length: 5 }, (_, i) => sizedFile(`note-${i + 1}.txt`, "text/plain", 128)));

    await waitFor(() => expect(uploadAttachment).toHaveBeenCalledTimes(5));
    await waitFor(() => expect(within(threadEl).getByRole("button", { name: "Send" })).toBeEnabled());
    expect(maxConcurrent).toBeLessThanOrEqual(2);
    expect(count429).toBe(0);
  });

  it("aborts a removed stuck upload in thread column and fails over-limit files locally", async () => {
    vi.mocked(authFetchJson).mockResolvedValue({ root: rootMessage, following: false, items: [] });
    const signals: Record<string, AbortSignal | undefined> = {};
    const uploadAttachment = vi.fn(
      (file: File, options?: { signal?: AbortSignal }) =>
        new Promise<Attachment>(() => { signals[file.name] = options?.signal; }),
    );

    render(
      withQueryClient(
        createTestQueryClient(),
        <ThreadColumn
          conversation={conversation} selfUserId="u-me" isMobile={false} rootId={rootMessage.id}
          uploadAttachment={uploadAttachment} onSent={() => {}} onClose={() => {}} mentionCandidates={[]}
          renderAvatar={(item) => <Avatar id={item.sender_user_id} size={30} />}
          renderBody={(item) => item.content} renderQuote={(item) => item.content}
        />,
      ),
    );
    const threadInput = await screen.findByRole("textbox");
    pasteTo(threadInput, [sizedFile("oversized.png", "image/png", 11 * MiB), sizedFile("stuck-thread.png", "image/png", 512)]);
    expect(uploadAttachment).toHaveBeenCalledTimes(1);
    expect(screen.getByText("File too large")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Remove stuck-thread.png" }));
    expect(signals["stuck-thread.png"]?.aborted).toBe(true);
  });
});
