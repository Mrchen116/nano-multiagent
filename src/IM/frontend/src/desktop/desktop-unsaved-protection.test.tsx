import "fake-indexeddb/auto";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { desktopWindowEvents } from "@nano/product-contracts/window-bridge";
import {
  composerStoreFor,
  EMPTY_COMPOSER_SNAPSHOT,
  threadDraftKey,
  writeComposerSnapshot,
} from "../features/chat/components/composer-draft-store";
import { AccountSecurityCard } from "../features/settings/account/account-security-card";
import { renderRouter } from "../test/render-router";
import type { DesktopNetworkProxySnapshot } from "./desktop-api";
import { setDesktopBootContextForTest } from "./desktop-context";
import { DesktopNetworkProxyEditor } from "./desktop-network-proxy-dialog";
import { makeSnapshot, registerUpdaterEnvironment } from "./desktop-updater-test-fixture";
import { DesktopRouteAttentionLayout, useDesktopAttentionReporter, useDesktopUnsavedForm } from "./use-desktop-unsaved-form";

function makeProxySnapshot(overrides: Partial<DesktopNetworkProxySnapshot> = {}): DesktopNetworkProxySnapshot {
  return {
    revision: 1,
    mode: "system",
    manual: { url: "", no_proxy: "localhost,127.0.0.1", username: "", has_password: false },
    system_observed: {
      enabled: false, http_url: null, https_url: null, socks_url: null,
      bypass_list: "", pac_detected: false, active_origin: null, has_saved_password: false,
    },
    effective: { route: "direct", display_url: null, protocol: null },
    auth_required: null,
    ...overrides,
  };
}

describe("Desktop updater unsaved-form & attention reconciler protection", () => {
  registerUpdaterEnvironment();

  it("does not let queued, uploading, or failed composer uploads block background auto-update (D2)", async () => {
    setDesktopBootContextForTest({ imOrigin: "https://im.crewden.work", contextEpoch: 2, platform: "win32-x64" });
    const attentionPayloads: Array<Record<string, unknown>> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/desktop/v1/attention" && init?.method === "POST") {
        attentionPayloads.push(JSON.parse(String(init.body ?? "{}")));
        return Response.json({ ok: true });
      }
      return Response.json(url === "/desktop/v1/network-proxy" ? makeProxySnapshot() : { ok: true });
    }) as typeof fetch;

    renderRouter({
      routes: [{
        element: <DesktopRouteAttentionLayout />,
        children: [{ path: "/chat/c1", element: <div>chat</div> }],
      }],
      initialEntries: ["/chat/c1"],
    });
    await waitFor(() => expect(attentionPayloads.at(-1)).toMatchObject({ current_route: "/chat/c1", has_unsaved_form: false }));

    const store = composerStoreFor("u1");
    const file = new File(["binary"], "report.pdf", { type: "application/pdf" });
    for (const status of ["queued", "uploading", "failed"] as const) {
      act(() => {
        writeComposerSnapshot(store, threadDraftKey("c1", "root-1"), {
          ...EMPTY_COMPOSER_SNAPSHOT, uploads: [{ id: `up-${status}`, file, status }],
        });
      });
    }

    await new Promise((r) => setTimeout(r, 20));
    expect(attentionPayloads.every((p) => p.has_unsaved_form === false)).toBe(true);
  });

  it("registers DesktopNetworkProxyEditor dirty edits and clears after save or reset", async () => {
    const user = userEvent.setup();
    setDesktopBootContextForTest({
      imOrigin: "https://im.crewden.work",
      contextEpoch: 1,
      platform: "darwin-arm64",
    });

    let proxySnap = makeProxySnapshot();
    const attentionPayloads: Array<Record<string, unknown>> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/desktop/v1/attention" && init?.method === "POST") {
        attentionPayloads.push(JSON.parse(String(init.body ?? "{}")));
        return Response.json({ ok: true });
      }
      if (url === "/desktop/v1/network-proxy" && (!init?.method || init.method === "GET")) {
        return Response.json(proxySnap);
      }
      if (url === "/desktop/v1/network-proxy" && init?.method === "PUT") {
        proxySnap = makeProxySnapshot({
          revision: 2,
          mode: "direct",
          effective: { route: "direct", display_url: null, protocol: null },
        });
        return Response.json(proxySnap);
      }
      if (url === "/desktop/v1/updater") {
        return Response.json(makeSnapshot());
      }
      return Response.json({ ok: true });
    }) as typeof fetch;

    renderRouter({
      routes: [
        {
          element: <DesktopRouteAttentionLayout />,
          children: [
            { path: "/settings/network", element: <DesktopNetworkProxyEditor variant="card" /> },
          ],
        },
      ],
      initialEntries: ["/settings/network"],
    });

    await screen.findByTestId("desktop-network-proxy-editor");
    await waitFor(() =>
      expect(attentionPayloads.at(-1)).toMatchObject({ has_unsaved_form: false }),
    );

    // Switch mode from system -> direct makes the editor dirty.
    await user.click(screen.getByTestId("desktop-proxy-mode-direct"));
    await waitFor(() =>
      expect(attentionPayloads.at(-1)).toMatchObject({ has_unsaved_form: true }),
    );

    // Reset clears dirty back to false.
    await user.click(screen.getByRole("button", { name: "还原" }));
    await waitFor(() =>
      expect(attentionPayloads.at(-1)).toMatchObject({ has_unsaved_form: false }),
    );

    // Dirty again, then Save clears dirty back to false.
    await user.click(screen.getByTestId("desktop-proxy-mode-direct"));
    await waitFor(() =>
      expect(attentionPayloads.at(-1)).toMatchObject({ has_unsaved_form: true }),
    );
    await user.click(screen.getByTestId("desktop-network-proxy-save-btn"));
    await waitFor(() =>
      expect(attentionPayloads.at(-1)).toMatchObject({ has_unsaved_form: false }),
    );
  });

  it("retries failed attention POSTs with backoff and preserves single-flight ordering across rapid false->true transitions", async () => {
    vi.useFakeTimers();
    try {
      setDesktopBootContextForTest({
        imOrigin: "https://im.crewden.work",
        contextEpoch: 3,
        platform: "win32-x64",
      });

      let resolveFirstFalse: ((res: Response) => void) | null = null;
      let truePostAttempts = 0;
      const posted: Array<{ has_unsaved_form: boolean; keepalive?: boolean }> = [];
      let concurrentInFlight = 0;
      let maxConcurrent = 0;

      globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/desktop/v1/attention" && init?.method === "POST") {
          const body = JSON.parse(String(init.body ?? "{}")) as { has_unsaved_form: boolean };
          posted.push({ has_unsaved_form: body.has_unsaved_form, keepalive: init.keepalive });

          if (!body.has_unsaved_form && !resolveFirstFalse) {
            concurrentInFlight += 1;
            maxConcurrent = Math.max(maxConcurrent, concurrentInFlight);
            return new Promise<Response>((resolve) => {
              resolveFirstFalse = (res) => {
                concurrentInFlight -= 1;
                resolve(res);
              };
            });
          }

          if (body.has_unsaved_form) {
            truePostAttempts += 1;
            concurrentInFlight += 1;
            maxConcurrent = Math.max(maxConcurrent, concurrentInFlight);
            if (truePostAttempts <= 2) {
              concurrentInFlight -= 1;
              return Promise.reject(new TypeError("loopback transiently unavailable"));
            }
            concurrentInFlight -= 1;
            return Promise.resolve(Response.json({ ok: true }));
          }
          return Promise.resolve(Response.json({ ok: true }));
        }
        if (url === "/desktop/v1/network-proxy") {
          return Promise.resolve(Response.json(makeProxySnapshot()));
        }
        return Promise.resolve(Response.json({ ok: true }));
      }) as typeof fetch;

      function ToggleDirty() {
        const [dirty, setDirty] = useState(false);
        useDesktopUnsavedForm(dirty);
        return <button type="button" onClick={() => setDirty(true)}>make-dirty</button>;
      }

      renderRouter({
        routes: [{
          element: <DesktopRouteAttentionLayout />,
          children: [{ path: "/settings/account", element: <ToggleDirty /> }],
        }],
        initialEntries: ["/settings/account"],
      });

      // Initial false POST is in flight.
      expect(posted).toEqual([{ has_unsaved_form: false, keepalive: undefined }]);

      // User immediately edits before initial false POST resolves: single-flight must NOT fire concurrently.
      fireEvent.click(screen.getByRole("button", { name: "make-dirty" }));
      expect(posted).toHaveLength(1);
      expect(maxConcurrent).toBe(1);

      // Resolve delayed false POST -> reconciler immediately dispatches true (attempt #1 fails -> schedules 300ms retry).
      await act(async () => {
        resolveFirstFalse?.(Response.json({ ok: true }));
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(posted).toHaveLength(2);
      expect(posted[1]).toEqual({ has_unsaved_form: true, keepalive: undefined });

      // After 300ms backoff -> attempt #2 fails -> schedules 600ms retry.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(posted).toHaveLength(3);

      // Before 600ms retry fires, window hides -> best-effort keepalive POST fires with has_unsaved_form: true.
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "hidden",
      });
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(posted.at(-1)).toEqual({ has_unsaved_form: true, keepalive: true });
      expect(maxConcurrent).toBe(1);
    } finally {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "visible",
      });
      vi.useRealTimers();
    }
  });

  it("resyncs immediately on context/focus/online events and protects AccountSecurityCard inline edits", async () => {
    const user = userEvent.setup();
    setDesktopBootContextForTest({
      imOrigin: "https://im.crewden.work",
      contextEpoch: 1,
      platform: "darwin-arm64",
    });

    const attentionPayloads: Array<Record<string, unknown>> = [];
    let failNextTrue = true;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/desktop/v1/attention" && init?.method === "POST") {
        const body = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
        if (body.has_unsaved_form === true && failNextTrue) {
          failNextTrue = false;
          throw new TypeError("transient drop");
        }
        attentionPayloads.push(body);
        return Response.json({ ok: true });
      }
      if (url === "/desktop/v1/network-proxy") {
        return Response.json(makeProxySnapshot());
      }
      if (url === "/im/v1/me/security") {
        return Response.json({
          email: null,
          email_verified: false,
          email_enabled: true,
          has_password: true,
          oauth_providers: [],
          available_oauth_providers: [],
        });
      }
      return Response.json({ ok: true });
    }) as typeof fetch;

    renderRouter({
      routes: [
        {
          element: <DesktopRouteAttentionLayout />,
          children: [{ path: "/settings/account", element: <AccountSecurityCard /> }],
        },
      ],
      initialEntries: ["/settings/account"],
    });

    await screen.findByTestId("account-security-card");
    await waitFor(() =>
      expect(attentionPayloads.at(-1)).toMatchObject({ has_unsaved_form: false }),
    );

    // Open inline email bind form and type an email -> first true POST fails transiently.
    await user.click(screen.getByRole("button", { name: "绑定邮箱" }));
    await user.type(screen.getByLabelText("新邮箱地址"), "alice@example.com");

    // Dispatching desktop context event immediately cancels backoff and succeeds.
    act(() => {
      window.dispatchEvent(new Event(desktopWindowEvents.context));
    });
    await waitFor(() =>
      expect(attentionPayloads.at(-1)).toMatchObject({ has_unsaved_form: true }),
    );
  });

  it("ref-counts dual reporters (AppShell + layout) and never deadlocks after unmount during in-flight POST", async () => {
    setDesktopBootContextForTest({ imOrigin: "https://im.crewden.work", contextEpoch: 4, platform: "win32-x64" });
    const posted: Array<Record<string, unknown>> = [];
    let stallFirst = true;
    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/desktop/v1/attention" && init?.method === "POST") {
        posted.push(JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>);
        if (stallFirst) { stallFirst = false; return new Promise<Response>(() => {}); }
        return Promise.resolve(Response.json({ ok: true }));
      }
      return Promise.resolve(Response.json(url === "/desktop/v1/network-proxy" ? makeProxySnapshot() : { ok: true }));
    }) as typeof fetch;

    const InnerShellReporter = () => { useDesktopAttentionReporter(); return <div data-testid="inner-shell">shell</div>; };
    const firstRender = renderRouter({
      routes: [{ element: <DesktopRouteAttentionLayout />, children: [{ path: "/chat/c1", element: <InnerShellReporter /> }] }],
      initialEntries: ["/chat/c1"],
    });
    expect(posted).toHaveLength(1);
    firstRender.unmount();

    function ToggleShell() {
      const [showShell, setShowShell] = useState(true);
      const [dirty, setDirty] = useState(false);
      useDesktopUnsavedForm(dirty);
      return (
        <>
          {showShell && <InnerShellReporter />}
          <button type="button" onClick={() => setShowShell(false)}>drop-shell</button>
          <button type="button" onClick={() => setDirty(true)}>edit-after-drop</button>
        </>
      );
    }
    renderRouter({
      routes: [{ element: <DesktopRouteAttentionLayout />, children: [{ path: "/chat/c1", element: <ToggleShell /> }] }],
      initialEntries: ["/chat/c1"],
    });
    await waitFor(() => expect(posted).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "drop-shell" }));
    fireEvent.click(screen.getByRole("button", { name: "edit-after-drop" }));
    await waitFor(() => expect(posted.at(-1)).toMatchObject({ current_route: "/chat/c1", has_unsaved_form: true }));
  });
});
