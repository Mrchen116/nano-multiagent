import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appRoutes } from "../../../../app/router";
import { setDesktopBootContextForTest } from "../../../../desktop/desktop-context";
import { setLanguage } from "../../../../i18n";
import { renderRouter, TEST_AUTH_USER } from "../../../../test/render-router";

vi.mock("../../../../realtime/user-stream", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../realtime/user-stream")>()),
  subscribeUserStream: vi.fn(() => () => undefined),
}));

const SOLO_OWNER = {
  ...TEST_AUTH_USER,
  id: "u_solo_owner",
  username: "local",
  display_name: "JJ",
  owner_id: "u_solo_owner",
  team: {
    name: "My Crew",
    active_member_count: 1,
    invite_enabled: false,
    public_application_enabled: false,
    pending_request_count: 0,
  },
  membership_status: "active" as const,
  team_role: "owner" as const,
  is_company_admin: false,
  has_password: true,
  is_solo_owner: true,
  owned_node_ids: ["node-host-1"],
};

function makePairingPayload(kind: "client" | "node", shareOrigin: string, code: string) {
  return {
    pairing_id: `pair-${code}`,
    kind,
    code,
    share_origin: shareOrigin,
    pair_url: `${shareOrigin}/pair#code=${code}`,
    ios_deep_link: `crewden://pair?im=${encodeURIComponent(shareOrigin)}&code=${code}`,
    desktop_deep_link:
      kind === "node"
        ? `crewden-desktop://pair-node?im=${encodeURIComponent(shareOrigin)}&code=${code}`
        : null,
    cli_command:
      kind === "node"
        ? `curl -fsSL '${shareOrigin}/install.sh' | bash -s -- --pairing-code ${code}`
        : null,
    qr_svg: '<svg viewBox="0 0 10 10"><rect width="10" height="10" fill="#fff"/></svg>',
    expires_at: Math.floor(Date.now() / 1000) + 600,
  };
}

describe("RemoteAccessPage pairing invalidation & TTL guard (R3-16)", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    localStorage.clear();
    setLanguage("zh");
    setDesktopBootContextForTest({
      imOrigin: "http://127.0.0.1:18011",
      contextEpoch: 1,
      platform: "win32-x64",
      workspaceMode: "solo",
      storageKey: "solo://local",
      soloAvailable: true,
      soloStartupState: "ready",
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = originalFetch;
    setDesktopBootContextForTest(undefined);
    vi.restoreAllMocks();
  });

  it("invalidates QR and copy actions when LAN IP changes on network poll and regenerates with the same kind", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-12-29T01:00:00Z"));

    let currentLanOrigin = "http://192.168.1.25:18011";
    const pairingRequests: Array<{ kind: string; share_origin: string }> = [];
    let seq = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/desktop/v1/solo/network" && method === "GET") {
        return Response.json({
          lan_enabled: true,
          lan_origins: [currentLanOrigin],
          primary_lan_origin: currentLanOrigin,
          tailscale_installed: false,
          tailscale_running: false,
          tailscale_enabled: false,
          tailscale_dns_name: null,
          tailscale_origin: null,
          tailscale_error: null,
          active_share_origin: currentLanOrigin,
        });
      }
      if (url.endsWith("/im/v1/solo/pairings") && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        pairingRequests.push(body);
        seq += 1;
        return Response.json(
          makePairingPayload(body.kind, body.share_origin, `CRWD-LAN-${seq}`),
        );
      }
      if (url.endsWith("/im/v1/solo/devices")) return Response.json({ items: [] });
      if (url.endsWith("/im/v1/solo/team-hosting")) {
        return Response.json({ invite_enabled: false, team_hosting_enabled: false });
      }
      return Response.json({ items: [] });
    }) as typeof fetch;

    renderRouter({
      routes: appRoutes,
      initialEntries: ["/settings/remote-access"],
      auth: SOLO_OWNER,
    });

    await waitFor(() =>
      expect(screen.getByTestId("active-share-origin-pill")).toHaveTextContent(
        "http://192.168.1.25:18011",
      ),
    );

    // Generate a node pairing code bound to 192.168.1.25.
    fireEvent.click(screen.getByTestId("pair-node-btn"));
    expect(await screen.findByTestId("pairing-code-value")).toHaveTextContent("CRWD-LAN-1");
    expect(screen.getByTestId("pairing-qr-svg")).toBeInTheDocument();

    // Wi-Fi DHCP switches LAN IP to 192.168.2.37 on the next 15s networkQuery refetch.
    currentLanOrigin = "http://192.168.2.37:18011";
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_500);
    });

    await waitFor(() =>
      expect(screen.getByTestId("active-share-origin-pill")).toHaveTextContent(
        "http://192.168.2.37:18011",
      ),
    );
    const invalidBanner = await screen.findByTestId("pairing-invalid-banner");
    expect(invalidBanner).toHaveTextContent("http://192.168.2.37:18011");
    expect(invalidBanner).toHaveTextContent("http://192.168.1.25:18011");
    expect(screen.queryByTestId("pairing-qr-svg")).toBeNull();
    expect(screen.queryByTestId("copy-pair-url-btn")).toBeNull();
    expect(screen.queryByTestId("copy-cli-cmd-btn")).toBeNull();

    // Clicking Regenerate reuses `kind: "node"` with the new origin.
    fireEvent.click(screen.getByTestId("regenerate-pairing-btn"));
    expect(await screen.findByTestId("pairing-code-value")).toHaveTextContent("CRWD-LAN-2");
    expect(screen.getByTestId("pairing-qr-svg")).toBeInTheDocument();
    expect(pairingRequests).toEqual([
      { kind: "node", share_origin: "http://192.168.1.25:18011" },
      { kind: "node", share_origin: "http://192.168.2.37:18011" },
    ]);
  });

  it("expires pairing after 10-minute TTL and blocks synchronous clipboard writes past expires_at", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const t0 = new Date("2026-12-29T02:00:00Z").getTime();
    vi.setSystemTime(t0);

    const pairingRequests: Array<{ kind: string; share_origin: string }> = [];
    let seq = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/desktop/v1/solo/network" && method === "GET") {
        return Response.json({
          lan_enabled: true,
          lan_origins: ["http://192.168.1.25:18011"],
          primary_lan_origin: "http://192.168.1.25:18011",
          tailscale_installed: false,
          tailscale_running: false,
          tailscale_enabled: false,
          tailscale_dns_name: null,
          tailscale_origin: null,
          tailscale_error: null,
          active_share_origin: "http://192.168.1.25:18011",
        });
      }
      if (url.endsWith("/im/v1/solo/pairings") && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        pairingRequests.push(body);
        seq += 1;
        return Response.json(
          makePairingPayload(body.kind, body.share_origin, `CRWD-TTL-${seq}`),
        );
      }
      if (url.endsWith("/im/v1/solo/devices")) return Response.json({ items: [] });
      if (url.endsWith("/im/v1/solo/team-hosting")) {
        return Response.json({ invite_enabled: false, team_hosting_enabled: false });
      }
      return Response.json({ items: [] });
    }) as typeof fetch;

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    renderRouter({
      routes: appRoutes,
      initialEntries: ["/settings/remote-access"],
      auth: SOLO_OWNER,
    });

    await waitFor(() => expect(screen.getByTestId("pair-phone-btn")).not.toBeDisabled());
    fireEvent.click(screen.getByTestId("pair-phone-btn"));
    expect(await screen.findByTestId("pairing-code-value")).toHaveTextContent("CRWD-TTL-1");
    expect(screen.getByTestId("pairing-ttl-badge")).toHaveTextContent("10:00");

    // Simulate system sleep jumping past expires_at WITHOUT interval firing yet; clicking Copy must NOT write clipboard.
    vi.setSystemTime(t0 + 601_000);
    fireEvent.click(screen.getByTestId("copy-pair-url-btn"));
    expect(writeText).not.toHaveBeenCalled();

    const expiredBanner = await screen.findByTestId("pairing-invalid-banner");
    expect(expiredBanner).toHaveTextContent("已超过 10 分钟有效期");
    expect(screen.queryByTestId("pairing-qr-svg")).toBeNull();
    expect(screen.queryByTestId("copy-pair-url-btn")).toBeNull();

    // Regenerate reuses `kind: "client"` and produces a fresh 10-minute code.
    fireEvent.click(screen.getByTestId("regenerate-pairing-btn"));
    expect(await screen.findByTestId("pairing-code-value")).toHaveTextContent("CRWD-TTL-2");
    expect(screen.getByTestId("pairing-qr-svg")).toBeInTheDocument();
    expect(pairingRequests).toEqual([
      { kind: "client", share_origin: "http://192.168.1.25:18011" },
      { kind: "client", share_origin: "http://192.168.1.25:18011" },
    ]);

    // Normal timer expiry via 1s interval ticks past +601s also invalidates QR/copy automatically.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(601_000);
    });
    expect(await screen.findByTestId("pairing-invalid-banner")).toHaveTextContent(
      "已超过 10 分钟有效期",
    );
    expect(screen.queryByTestId("pairing-qr-svg")).toBeNull();
  });
});
