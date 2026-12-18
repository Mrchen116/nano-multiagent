import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAuthStore } from "../../features/auth/auth-store";
import { openDesktopMail, previewDesktopAttachment, saveDesktopAttachment } from "../desktop-api";
import { setDesktopBootContextForTest } from "../desktop-context";

const origin = "https://team.example.org";
const boot = { imOrigin: origin, contextEpoch: 2, platform: "darwin-arm64" as const };
const context = {
  im_origin: origin, storage_key: origin, context_epoch: 3, workspace_mode: "remote", platform: boot.platform,
  seed_ready: true, seed_error: null, seed_error_guidance: null, host_log_path: "log",
  pending_server_switch: null, deep_link_error: null, solo_available: true,
  solo_startup_state: "ready", solo_startup_error: null, last_remote_im_origin: null,
};
const request = { request_id: "one", path: "/im/v1/conversations/c/images/a", file_name: "a.jpg" };
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  setDesktopBootContextForTest(boot);
  vi.stubGlobal("fetch", fetchMock.mockReset());
});

afterEach(() => {
  setDesktopBootContextForTest(undefined);
  vi.unstubAllGlobals();
});

it("uses the live epoch after a new login and preserves the host cancellation code", async () => {
  fetchMock.mockResolvedValueOnce(Response.json(context)).mockResolvedValueOnce(
    Response.json({ detail: "cancelled", code: "download_cancelled" }, { status: 409 }),
  );
  await expect(saveDesktopAttachment(request)).rejects.toMatchObject({ code: "download_cancelled" });
  expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({ ...request, context_epoch: 3 });
});

it("never posts after the host switches service or the account changes during the lookup", async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ ...context, im_origin: "https://other.example.org" }));
  await expect(saveDesktopAttachment(request)).rejects.toMatchObject({ code: "desktop_session_changed" });
  fetchMock.mockResolvedValueOnce(Response.json(context));
  const mail = openDesktopMail("mailto:test@example.org");
  useAuthStore.setState((state) => ({ revision: state.revision + 1 }));
  await expect(mail).rejects.toMatchObject({ code: "desktop_session_changed" });
  expect(fetchMock.mock.calls.map(([path]) => path)).toEqual(["/desktop/v1/context", "/desktop/v1/context"]);
});

it("validates the local preview response and preserves missing file status for fallback", async () => {
  const preview = () => previewDesktopAttachment(request.path, "receipt", "text", new AbortController().signal);
  const local = new Response("saved", {
    headers: { "content-type": "application/octet-stream", "x-crewden-file-size": "5" },
  });
  fetchMock.mockResolvedValueOnce(Response.json(context)).mockResolvedValueOnce(local);
  expect(await (await preview()).text()).toBe("saved");
  fetchMock.mockResolvedValueOnce(Response.json(context)).mockResolvedValueOnce(Response.json({ ok: true }));
  await expect(preview()).rejects.toThrow();
  fetchMock.mockResolvedValueOnce(Response.json(context)).mockResolvedValueOnce(new Response(null, {status:409}));
  expect((await preview()).status).toBe(409);
});
