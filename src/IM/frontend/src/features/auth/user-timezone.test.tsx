import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useAuthStore, type BrowserSession } from "./auth-store";
import { useUserTimezone } from "./user-timezone";

afterEach(() => { useAuthStore.getState().clear(); vi.restoreAllMocks(); vi.clearAllMocks(); });

it("reports each foreground activation even when the local timezone is unchanged", async () => {
  let visibility: DocumentVisibilityState = "hidden";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  const zone = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions")
    .mockReturnValue({ timeZone: "Asia/Shanghai" } as Intl.ResolvedDateTimeFormatOptions);
  useAuthStore.getState().setSession({ access_token: "token", user: { id: "u", timezone: null } } as BrowserSession);
  const send = vi.spyOn(globalThis,"fetch").mockImplementation(async (_url,init) => Response.json(JSON.parse(String(init?.body))));
  const { unmount } = renderHook(() => useUserTimezone());
  expect(send).not.toHaveBeenCalled();
  visibility = "visible";
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  await waitFor(() => expect(useAuthStore.getState().user?.timezone).toBe("Asia/Shanghai"));
  expect(send).toHaveBeenCalledTimes(1);
  act(() => window.dispatchEvent(new Event("focus")));
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  await act(async () => {});
  zone.mockReturnValue({ timeZone: "Asia/Tokyo" } as Intl.ResolvedDateTimeFormatOptions);
  visibility = "hidden";
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(send).toHaveBeenCalledTimes(2);
  visibility = "visible";
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  await waitFor(() => expect(useAuthStore.getState().user?.timezone).toBe("Asia/Tokyo"));
  expect(send).toHaveBeenLastCalledWith("/im/v1/me/timezone", expect.objectContaining({
    method: "PATCH", body: JSON.stringify({ timezone: "Asia/Tokyo" }),
  }));
  unmount();
});
