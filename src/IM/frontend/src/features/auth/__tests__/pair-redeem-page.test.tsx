import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { appRoutes } from "../../../app/router";
import { setDesktopBootContextForTest } from "../../../desktop/desktop-context";
import { setLanguage } from "../../../i18n";
import { createTestQueryClient, withQueryClient } from "../../../test/query-providers";
import { renderRouter, TEST_AUTH_USER } from "../../../test/render-router";
import { useAuthStore } from "../auth-store";
import { resetPairRedeemFlowForTest } from "../pair-redeem-page";

vi.mock("../../../realtime/user-stream", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../realtime/user-stream")>()),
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

function setupRemoteDesktopContext(imOrigin = "http://192.168.1.25:18011") {
  setDesktopBootContextForTest({
    imOrigin,
    contextEpoch: 2,
    platform: "win32-x64",
    workspaceMode: "remote",
    storageKey: imOrigin,
    soloAvailable: true,
    soloStartupState: "ready",
  });
}

describe("PairRedeemPage resilience (R3-15)", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    localStorage.clear();
    setLanguage("zh");
    resetPairRedeemFlowForTest();
    useAuthStore.getState().clear();
    window.history.replaceState(null, "", "/");
  });

  afterEach(() => {
    resetPairRedeemFlowForTest();
    useAuthStore.getState().clear();
    globalThis.fetch = originalFetch;
    setDesktopBootContextForTest(undefined);
    vi.restoreAllMocks();
  });

  it("retries ONLY connectDesktopLocalNode when bind fails after redeem succeeds (1 redeem, 2 binds)", async () => {
    setupRemoteDesktopContext("http://192.168.1.25:18011");

    let redeemCalls = 0;
    let connectCalls = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/im/v1/auth/pair-redeem")) {
        redeemCalls += 1;
        if (redeemCalls > 1) {
          return new Response(
            JSON.stringify({ detail: { code: "pairing_code_consumed", message: "consumed" } }),
            { status: 409, headers: { "Content-Type": "application/json" } },
          );
        }
        return Response.json({
          access_token: "paired-owner-jwt",
          user: SOLO_OWNER,
          kind: "node",
          lan_im_id: "11111111-2222-4333-8444-555555555555",
        });
      }
      if (url === "/desktop/v1/local-node/connect") {
        connectCalls += 1;
        if (connectCalls === 1) {
          return new Response(JSON.stringify({ detail: "本机节点正在重启，暂时不可用" }), {
            status: 503,
            headers: { "Content-Type": "application/json" },
          });
        }
        return Response.json({
          ok: true,
          node_id: "node-second-pc",
          node_name: "Office PC",
          ready: true,
          autostart: true,
          ownership: "managed_online",
        });
      }
      if (url.endsWith("/im/v1/auth/config")) {
        return Response.json({
          registration_mode: "closed",
          email_enabled: false,
          email_verification_required: false,
          password_reset_mode: "admin",
          oauth_providers: [],
          setup_required: false,
          solo_mode: true,
          team_hosting_enabled: false,
        });
      }
      if (url.endsWith("/im/v1/conversations")) {
        return Response.json({ items: [] });
      }
      return Response.json({ items: [] });
    }) as typeof fetch;

    const user = userEvent.setup();
    renderRouter({
      routes: appRoutes,
      initialEntries: ["/pair?kind=node#code=CRWD-ONCE-1234-5678"],
      auth: null,
    });

    // Phase 1 succeeded, Phase 2 failed -> shows dedicated bind_failed recovery panel.
    expect(await screen.findByTestId("pair-bind-failed-panel")).toBeInTheDocument();
    expect(screen.getByTestId("pair-signed-in-notice")).toHaveTextContent("账号已免密登录成功");
    expect(screen.getByRole("alert")).toHaveTextContent("本机节点正在重启");
    expect(redeemCalls).toBe(1);
    expect(connectCalls).toBe(1);
    expect(window.location.hash).toBe("");
    expect(window.location.search).not.toContain("code=");

    // Clicking Retry invokes ONLY connectDesktopLocalNode (never pair-redeem) and finishes to /chat.
    await user.click(screen.getByTestId("pair-retry-bind-btn"));
    await waitFor(() => {
      expect(connectCalls).toBe(2);
      expect(screen.queryByTestId("pair-redeem-page")).toBeNull();
    });
    expect(redeemCalls).toBe(1);
  });

  it("allows skipping to /chat when local node bind fails after sign-in", async () => {
    setupRemoteDesktopContext("https://jj-mac.tail99.ts.net");

    let redeemCalls = 0;
    let connectCalls = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/im/v1/auth/pair-redeem")) {
        redeemCalls += 1;
        return Response.json({ access_token: "paired-jwt", user: SOLO_OWNER, kind: "node" });
      }
      if (url === "/desktop/v1/local-node/connect") {
        connectCalls += 1;
        return new Response(JSON.stringify({ detail: "node offline" }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/im/v1/auth/config")) {
        return Response.json({
          registration_mode: "closed",
          email_enabled: false,
          email_verification_required: false,
          password_reset_mode: "admin",
          oauth_providers: [],
          setup_required: false,
          solo_mode: true,
          team_hosting_enabled: false,
        });
      }
      return Response.json({ items: [] });
    }) as typeof fetch;

    const user = userEvent.setup();
    renderRouter({
      routes: appRoutes,
      initialEntries: ["/pair?kind=node#code=CRWD-SKIP-1234-5678"],
      auth: null,
    });

    await screen.findByTestId("pair-bind-failed-panel");
    await user.click(screen.getByTestId("pair-skip-to-chat-btn"));
    await waitFor(() => {
      expect(screen.queryByTestId("pair-redeem-page")).toBeNull();
    });
    expect(redeemCalls).toBe(1);
    expect(connectCalls).toBe(1);
  });

  it("survives AccountAvatarDirectory key={user?.id} remount on setSession without firing a duplicate pair-redeem", async () => {
    setupRemoteDesktopContext("http://192.168.1.25:18011");

    let redeemCalls = 0;
    let connectCalls = 0;
    let resolveConnect!: (res: Response) => void;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/im/v1/auth/pair-redeem")) {
        redeemCalls += 1;
        return Response.json({
          access_token: "paired-owner-jwt",
          user: SOLO_OWNER,
          kind: "node",
          lan_im_id: "22222222-3333-4444-8555-666666666666",
        });
      }
      if (url === "/desktop/v1/local-node/connect") {
        connectCalls += 1;
        return await new Promise<Response>((resolve) => {
          resolveConnect = resolve;
        });
      }
      if (url.endsWith("/im/v1/auth/me")) {
        return Response.json(useAuthStore.getState().user);
      }
      if (url.endsWith("/im/v1/auth/config")) {
        return Response.json({
          registration_mode: "closed",
          email_enabled: false,
          email_verification_required: false,
          password_reset_mode: "admin",
          oauth_providers: [],
          setup_required: false,
          solo_mode: true,
          team_hosting_enabled: false,
        });
      }
      return Response.json({ items: [] });
    }) as typeof fetch;

    const queryClient = createTestQueryClient();
    const router = createMemoryRouter(appRoutes, {
      initialEntries: ["/pair?kind=node#code=CRWD-REMOUNT-1234"],
    });

    // Mirror providers.tsx:38 `<AvatarIdentities key={user?.id ?? ""}>` remounting the router tree.
    function RemountingShell() {
      const userId = useAuthStore((s) => s.user?.id ?? "");
      return (
        <div key={userId} data-testid={`avatar-boundary-${userId || "anon"}`}>
          <RouterProvider router={router} />
        </div>
      );
    }

    render(withQueryClient(queryClient, <RemountingShell />));

    // After redeem calls setSession, the boundary key switches from anon -> u_solo_owner,
    // remounting PairRedeemPage while connectDesktopLocalNode is still in flight.
    expect(await screen.findByTestId("avatar-boundary-u_solo_owner")).toBeInTheDocument();
    expect(await screen.findByTestId("pair-redeem-progress")).toHaveTextContent(
      "已验证配对码，正在绑定并启动本机节点",
    );
    expect(redeemCalls).toBe(1);
    expect(connectCalls).toBe(1);

    resolveConnect(
      Response.json({
        ok: true,
        node_id: "node-second-pc",
        node_name: "Office PC",
        ready: true,
        autostart: true,
        ownership: "managed_online",
      }),
    );

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/chat");
    });
    expect(redeemCalls).toBe(1);
    expect(connectCalls).toBe(1);
  });

  it("drops stale redeem completion when Desktop switches workspace mid-flight", async () => {
    setupRemoteDesktopContext("http://192.168.1.25:18011");

    let resolveRedeem!: (res: Response) => void;
    let connectCalls = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/im/v1/auth/pair-redeem")) {
        return await new Promise<Response>((resolve) => {
          resolveRedeem = resolve;
        });
      }
      if (url === "/desktop/v1/local-node/connect") {
        connectCalls += 1;
        return Response.json({ ok: true });
      }
      return Response.json({ items: [] });
    }) as typeof fetch;

    renderRouter({
      routes: appRoutes,
      initialEntries: ["/pair?kind=node#code=CRWD-SWITCH-9999"],
      auth: null,
    });

    await waitFor(() => expect(resolveRedeem).toBeDefined());

    // User switches Desktop workspace to a different server/epoch before redeem completes.
    setDesktopBootContextForTest({
      imOrigin: "https://other-team.example.com",
      contextEpoch: 9,
      platform: "win32-x64",
      workspaceMode: "remote",
      storageKey: "https://other-team.example.com",
      soloAvailable: true,
      soloStartupState: "ready",
    });

    resolveRedeem(
      Response.json({
        access_token: "stale-server-jwt",
        user: SOLO_OWNER,
        kind: "node",
      }),
    );
    await new Promise((r) => setTimeout(r, 20));

    expect(useAuthStore.getState().user).toBeNull();
    expect(connectCalls).toBe(0);
  });
});
