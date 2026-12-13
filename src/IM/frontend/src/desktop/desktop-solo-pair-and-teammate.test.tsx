import { screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appRoutes } from "../app/router";
import { setLanguage } from "../i18n";
import { renderRouter, TEST_AUTH_USER } from "../test/render-router";
import { setDesktopBootContextForTest } from "./desktop-context";

vi.mock("../realtime/user-stream", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../realtime/user-stream")>()),
  subscribeUserStream: vi.fn(() => () => undefined),
}));

const SOLO_OWNER = {
  ...TEST_AUTH_USER,
  id: "u_solo_owner",
  username: "local",
  display_name: "JJ",
  owner_id: "u_solo_owner",
  team: {name:"My Crew", active_member_count:1, invite_enabled:false, public_application_enabled:false, pending_request_count:0},
  membership_status: "active" as const,
  team_role: "owner" as const, is_company_admin: false,
  has_password: true,
  is_solo_owner: true,
  owned_node_ids: ["node-host-1"],
};

describe("Desktop Solo /pair redemption & invited teammate isolation", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    localStorage.clear();
    setLanguage("zh");
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    setDesktopBootContextForTest(undefined);
    vi.restoreAllMocks();
  });

  it("redeems /pair?kind=node#code=... on a second Desktop and automatically connects the local managed node", async () => {
    setDesktopBootContextForTest({
      imOrigin: "https://jj-mac.tail99.ts.net",
      contextEpoch: 2,
      platform: "darwin-arm64",
      workspaceMode: "remote",
      storageKey: "https://jj-mac.tail99.ts.net",
      soloAvailable: true,
      soloStartupState: "ready",
    });

    const calls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${(init?.method ?? "GET").toUpperCase()} ${url}`);
      if (url.endsWith("/im/v1/auth/pair-redeem")) {
        return Response.json({
          access_token: "paired-owner-jwt",
          user: SOLO_OWNER,
          kind: "node",
        });
      }
      if (url === "/desktop/v1/local-node/connect") {
        return Response.json({
          ok: true,
          node_id: "node-second-mac",
          node_name: "Office Mac",
          ready: true,
          autostart: true,
          ownership: "managed_online",
        });
      }
      if (url.endsWith("/im/v1/auth/config")) {
        return Response.json({
          registration_mode: "closed", team_name: "Test Crew", public_application_enabled: true,
          email_enabled: false,
          email_verification_required: false,
          password_reset_mode: "admin",
          oauth_providers: [],
          setup_required: false,
          solo_mode: true,
          team_hosting_enabled: false,
        });
      }
      if (url.endsWith("/im/v1/personal-agent")) {
        return Response.json({
          binding: {
            binding_id: "b-pa-1",
            agent_id: "pa-1",
            owner_id: SOLO_OWNER.owner_id,
            owner_user_id: SOLO_OWNER.id,
            node_id: "node-host-1",
            node_epoch: 1,
            conversation_id: "conv-pa-1",
            display_name: "小助理",
            status: "active",
          },
          policy: { revision: 1, excluded_conversation_ids: [] },
        });
      }
      if (url.endsWith("/im/v1/conversations")) {
        return Response.json({ items: [] });
      }
      return Response.json({ items: [] });
    }) as typeof fetch;

    renderRouter({
      routes: appRoutes,
      initialEntries: ["/pair?kind=node#code=CRWD-NODE-1234-5678"],
      auth: null,
    });

    await waitFor(() => {
      expect(calls).toContain("POST /im/v1/auth/pair-redeem");
      expect(calls).toContain("POST /desktop/v1/local-node/connect");
    });
  });

  it("keeps invited teammates isolated from host-only /settings/remote-access entries while preserving their password security card", async () => {
    setDesktopBootContextForTest(undefined); // Teammate accessing from browser

    const TEAMMATE = {
      ...TEST_AUTH_USER,
      id: "u_colleague",
      username: "alex",
      display_name: "Alex",
      owner_id: "u_colleague",
      membership_status: "active" as const,
      team_role: "member" as const, is_company_admin: false,
      has_password: true,
      is_solo_owner: false,
      owned_node_ids: [],
    };

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/im/v1/auth/config")) {
        return Response.json({
          registration_mode: "invite", team_name: "Test Crew", public_application_enabled: true,
          email_enabled: false,
          email_verification_required: false,
          password_reset_mode: "admin",
          oauth_providers: [],
          setup_required: false,
          solo_mode: true,
          team_hosting_enabled: true,
        });
      }
      if (url.endsWith("/im/v1/me")) {
        return Response.json({
          id: TEAMMATE.id,
          user_id: TEAMMATE.id,
          username: TEAMMATE.username,
          display_name: TEAMMATE.display_name,
          owner_id: TEAMMATE.owner_id,
          owned_node_ids: [],
          default_entry_node_id: null,
          locale: "zh-CN",
          created_at: "2026-01-01T00:00:00.000Z",
        });
      }
      if (url.endsWith("/im/v1/me/security")) {
        return Response.json({
          email: null,
          email_verified: false,
          has_password: true,
          oauth_providers: [],
          available_oauth_providers: [],
          email_enabled: false,
        });
      }
      if (url.split("?")[0].endsWith("/im/v1/nodes")) {
        return Response.json([]);
      }
      return Response.json({ items: [] });
    }) as typeof fetch;

    renderRouter({
      routes: appRoutes,
      initialEntries: ["/settings/account"],
      auth: TEAMMATE,
    });

    expect(await screen.findByDisplayValue("Alex")).toBeInTheDocument();
    expect(screen.queryByTestId("account-remote-access-btn")).toBeNull();
    expect(await screen.findByTestId("account-security-card")).toBeInTheDocument();
  });

  it("renders localized Chinese recovery guidance when /pair receives 409 pairing_code_consumed", async () => {
    setDesktopBootContextForTest(undefined);
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/im/v1/auth/pair-redeem")) {
        return new Response(
          JSON.stringify({
            detail: {
              code: "pairing_code_consumed",
              message: "pairing code has already been used",
            },
          }),
          { status: 409, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/im/v1/auth/config")) {
        return Response.json({
          registration_mode: "closed", team_name: "Test Crew", public_application_enabled: true,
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

    renderRouter({
      routes: appRoutes,
      initialEntries: ["/pair#code=CRWD-USED-1234-5678"],
      auth: null,
    });

    const errBox = await screen.findByRole("alert");
    expect(errBox).toHaveTextContent("该一次性配对码已被使用");
    expect(errBox).not.toHaveTextContent("pairing code has already been used");
  });
});
