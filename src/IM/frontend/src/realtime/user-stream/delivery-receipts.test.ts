import { expect, it, vi } from "vitest";
import { authFetch } from "../../features/auth/auth-fetch";
import { type AuthUser, useAuthStore } from "../../features/auth/auth-store";
import { confirmMessageDelivery, confirmMessageDeliveryIds } from "./delivery-receipts";

vi.mock("../../features/auth/auth-fetch", () => ({ authFetch: vi.fn() }));

it("retries transport and temporary auth failures without replaying the message", async () => {
  vi.useFakeTimers();
  useAuthStore.setState({ user: { id: "recipient" } as AuthUser });
  const post = vi.mocked(authFetch);
  post.mockRejectedValueOnce(new TypeError("network unavailable"));
  post.mockResolvedValueOnce(new Response(null, { status: 401 }));
  post.mockResolvedValueOnce(Response.json({ok:true}));
  try {
    confirmMessageDelivery([{ id: "message", sender_user_id: "sender", receipts_requested: true }]);
    await vi.advanceTimersByTimeAsync(3000);
    const request = ["/im/v1/message-receipts", { method: "POST", headers:{"Content-Type":"application/json"}, body: '{"message_ids":["message"]}' }];
    expect(post.mock.calls).toEqual([request, request, request]);
  } finally {
    useAuthStore.getState().clear();
    vi.useRealTimers();
  }
});

it("sends the first receipt immediately and groups later frames even on a fast connection", async () => {
  vi.useFakeTimers();
  useAuthStore.setState({ user: { id: "recipient" } as AuthUser });
  const post = vi.mocked(authFetch).mockReset().mockImplementation(async () => Response.json({ ok: true }));
  try {
    const receive = (id: string) => confirmMessageDelivery([{ id, sender_user_id: "other", receipts_requested: true }]);
    receive("first");
    expect(post).toHaveBeenCalledTimes(1);
    for (const id of ["second", "third", "third"]) {
      await vi.advanceTimersByTimeAsync(5);
      receive(id);
    }
    await vi.advanceTimersByTimeAsync(200);
    expect(post.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).message_ids))
      .toEqual([["first"], ["second", "third"]]);
    receive("private");
    await vi.advanceTimersByTimeAsync(2);
    receive("pending");
    useAuthStore.getState().clear();
    await vi.advanceTimersByTimeAsync(200);
    expect(post).toHaveBeenCalledTimes(3);
  } finally {
    useAuthStore.getState().clear();
    vi.useRealTimers();
  }
});

it("confirms pending delivery IDs from sync while filtering invalid and relay IDs", async () => {
  vi.useFakeTimers();
  useAuthStore.setState({ user: { id: "recipient" } as AuthUser });
  const post = vi.mocked(authFetch).mockReset().mockImplementation(async () => Response.json({ ok: true }));
  try {
    confirmMessageDeliveryIds(["sync-1", "sync-2", "sync-1", "", "sync-3:relay:t1"]);
    await vi.advanceTimersByTimeAsync(200);
    expect(post).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(post.mock.calls[0]?.[1]?.body))).toEqual({
      message_ids: ["sync-1", "sync-2"],
    });
  } finally {
    useAuthStore.getState().clear();
    vi.useRealTimers();
  }
});
