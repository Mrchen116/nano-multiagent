import { afterEach, expect, it, vi } from "vitest";
import { authFetch } from "../../features/auth/auth-fetch";
import { type AuthUser, useAuthStore } from "../../features/auth/auth-store";
import { confirmMessageRead, resetConfirmedReadReceiptsForTests } from "./read-receipts";

vi.mock("../../features/auth/auth-fetch", () => ({ authFetch: vi.fn() }));

afterEach(() => {
  resetConfirmedReadReceiptsForTests();
  useAuthStore.getState().clear();
  vi.mocked(authFetch).mockReset();
  vi.useRealTimers();
});

it("filters, deduplicates per viewer, and posts read_message_ids with empty message_ids", async () => {
  vi.useFakeTimers();
  useAuthStore.setState({ user: { id: "reader-1" } as AuthUser });
  const post = vi.mocked(authFetch).mockImplementation(async () => Response.json({ ok: true }));

  confirmMessageRead([
    { id: "m-self", sender_user_id: "reader-1", receipts_requested: true },
    { id: "m-no-flag", sender_user_id: "sender-1", receipts_requested: false },
    { id: "m-1:relay:task-1", sender_user_id: "sender-1", receipts_requested: true },
    { id: "m-1", sender_user_id: "sender-1", receipts_requested: true },
    { id: "m-1", sender_user_id: "sender-1", receipts_requested: true },
  ]);

  await vi.advanceTimersByTimeAsync(200);
  expect(post).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledWith(
    "/im/v1/message-receipts",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ message_ids: [], read_message_ids: ["m-1"] }),
    }),
  );

  // Already-confirmed IDs for the same viewer are not resent.
  confirmMessageRead([{ id: "m-1", sender_user_id: "sender-1", receipts_requested: true }]);
  await vi.advanceTimersByTimeAsync(200);
  expect(post).toHaveBeenCalledTimes(1);

  // Switching viewer clears confirmed set so the new user can confirm the same message.
  useAuthStore.setState({ user: { id: "reader-2" } as AuthUser });
  confirmMessageRead([{ id: "m-1", sender_user_id: "sender-1", receipts_requested: true }]);
  await vi.advanceTimersByTimeAsync(200);
  expect(post).toHaveBeenCalledTimes(2);
});

it("retries network, 401, 408, 429, and 5xx errors with backoff and cancels on logout", async () => {
  vi.useFakeTimers();
  useAuthStore.setState({ user: { id: "reader-1" } as AuthUser });
  const post = vi.mocked(authFetch);
  post.mockRejectedValueOnce(new TypeError("offline"));
  post.mockResolvedValueOnce(new Response(null, { status: 401 }));
  post.mockResolvedValueOnce(new Response(null, { status: 503 }));
  post.mockResolvedValueOnce(Response.json({ ok: true }));

  confirmMessageRead([{ id: "m-retry", sender_user_id: "sender-1", receipts_requested: true }]);
  await vi.advanceTimersByTimeAsync(1000 + 2000 + 4000 + 200);
  expect(post).toHaveBeenCalledTimes(4);

  // Permanent 4xx (e.g. 403) settles without looping forever.
  post.mockClear();
  post.mockResolvedValueOnce(new Response(null, { status: 403 }));
  confirmMessageRead([{ id: "m-forbidden", sender_user_id: "sender-1", receipts_requested: true }]);
  await vi.advanceTimersByTimeAsync(5000);
  expect(post).toHaveBeenCalledTimes(1);

  // Logout cancels retry loop for pending items.
  post.mockClear();
  post.mockRejectedValue(new TypeError("offline"));
  confirmMessageRead([{ id: "m-cancelled", sender_user_id: "sender-1", receipts_requested: true }]);
  await vi.advanceTimersByTimeAsync(10);
  expect(post).toHaveBeenCalledTimes(1);
  useAuthStore.getState().clear();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(post).toHaveBeenCalledTimes(1);
});
