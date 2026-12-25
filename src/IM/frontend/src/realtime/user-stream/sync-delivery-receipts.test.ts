import { afterEach, expect, it, vi } from "vitest";
import { testAuthUser } from "../../test/auth-user";
import { useAuthStore } from "../../features/auth/auth-store";
import { confirmMessageDeliveryIds } from "./delivery-receipts";

vi.mock("./delivery-receipts", () => ({
  confirmMessageDelivery: vi.fn(),
  confirmMessageDeliveryIds: vi.fn(),
}));
vi.mock("./tab-coordinator", () => ({
  createBrowserTabCoordinationProvider: () => undefined,
}));
vi.mock("../../features/auth/auth-session", () => ({
  ensureFreshSession: vi.fn(async () => ({ status: "ready" as const, userId: "u-sync", accessToken: "tok-sync" })),
}));

afterEach(() => {
  useAuthStore.getState().clear();
  vi.unstubAllGlobals();
  vi.mocked(confirmMessageDeliveryIds).mockReset();
});

it("confirms pending_receipt_message_ids decoded from GET /im/v1/sync?view=cursor", async () => {
  let socketInstance: { close: () => void } | null = null;
  class StubWebSocket {
    static readonly OPEN = 1;
    readyState = 1;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(_url: string) {
      socketInstance = this;
      queueMicrotask(() => {
        this.onopen?.();
        this.onmessage?.({ data: JSON.stringify({ op: "resync_required" }) });
      });
    }
    send() {}
    close() {
      this.readyState = 3;
    }
  }
  vi.stubGlobal("WebSocket", StubWebSocket);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/im/v1/auth/ws-ticket")) {
        return Response.json({ ticket: "ticket-1", expires_in: 60 });
      }
      if (url.includes("/im/v1/sync")) {
        return Response.json({
          max_event_id: 9,
          pending_receipt_message_ids: ["m-offline-1", "m-offline-2"],
        });
      }
      return Response.json({ ok: true });
    }),
  );

  useAuthStore.getState().setSession({
    access_token: "tok-sync",
    user: testAuthUser("u-sync", "syncer", "Syncer"),
  });

  const { subscribeUserStream } = await import("./index");
  const dispose = subscribeUserStream({ onEvent: vi.fn() });
  try {
    await vi.waitFor(() => {
      expect(confirmMessageDeliveryIds).toHaveBeenCalledWith(["m-offline-1", "m-offline-2"]);
    });
    expect(socketInstance).not.toBeNull();
  } finally {
    dispose();
  }
});
