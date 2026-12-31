import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useAuthStore } from "../../auth/auth-store";
import { CompanyInvitesCard } from "./company-invites-card";

function jsonRes(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("CompanyInvitesCard frictionless 1-click invite UX", () => {
  let clipboardSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    useAuthStore.setState({
      token: "admin-jwt",
      initialized: true,
      user: {
        id: "u-admin",
        username: "admin",
        display_name: "Admin",
        owner_id: "o-admin",
        email: null,
        email_verified: false,
        has_password: true,
        team_role: "admin" as const, is_company_admin: true,
        membership_status: "active",
      },
    } as any);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps delegated invitations out of default copy and only claims one on owner action", async () => {
    const user = userEvent.setup();
    const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    const url = "https://example.test/register?invite=sample";
    const protectedPath = "/im/v1/company/protected-invites";
    const invite = { id: "private", note: "Design", status: "active", can_claim: true, created_by: "u-admin",
      max_uses: 2, use_count: 1, expires_at: null, revoked_at: null, created_at: "2026-12-01T00:00:00Z" };
    vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
      const path = String(input);
      if (path.endsWith(protectedPath)) return jsonRes(200, { invites: [
        invite, { ...invite, id: "other", note: "Other", can_claim: false, created_by: "someone" },
      ] });
      if (path.endsWith(protectedPath + "/private/claim")) return jsonRes(200, {invite_url: url});
      if (path.endsWith("/im/v1/company/invites")) return jsonRes(200, {invites: []});
      return jsonRes(404, {});
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><MemoryRouter><CompanyInvitesCard /></MemoryRouter></QueryClientProvider>);
    expect(await screen.findByText("Design")).toBeVisible();
    expect(screen.getByText("Other")).toBeVisible();
    expect(screen.getByTestId("company-invite-quick-create")).toBeVisible();
    expect(copy).not.toHaveBeenCalled();
    const buttons = screen.getAllByRole("button", {name: /领取并复制|Claim and copy/i});
    expect(buttons).toHaveLength(1);
    await user.click(buttons[0]!);
    await waitFor(() => expect(copy).toHaveBeenCalledWith(url));
    expect(document.body.textContent).not.toContain(url);
    expect(JSON.stringify(client.getQueriesData({queryKey: ["company"]}))).not.toContain(url);
  });

  it("generates an unlimited invite link and copies it in 1 click without showing any input form, and supports optional preset limits", async () => {
    const user = userEvent.setup();
    clipboardSpy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    let invites: any[] = [
      {
        id: "inv_revoked",
        code: "OLD0-0001",
        invite_url: "https://team.crewden.work/register?invite=OLD0-0001",
        note: "old batch",
        created_by: "u-admin",
        max_uses: 5,
        use_count: 2,
        expires_at: null,
        revoked_at: "2026-12-01T00:00:00Z",
        created_at: "2026-11-30T00:00:00Z",
        status: "revoked",
      },
    ];
    const createdPayloads: any[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      if (url.endsWith("/im/v1/auth/config")) {
        return jsonRes(200, {
          registration_mode: "invite", team_name: "Test Crew", public_application_enabled: true,
          email_enabled: false,
          email_verification_required: false,
          password_reset_mode: "admin_link",
          oauth_providers: [],
        });
      }
      if (url.endsWith("/im/v1/company/invites") && method === "GET") {
        return jsonRes(200, { invites });
      }
      if (url.endsWith("/im/v1/company/invites") && method === "POST") {
        const rawBody = init?.body ?? (input instanceof Request ? await input.text() : "{}");
        const body = JSON.parse(String(rawBody || "{}"));
        createdPayloads.push(body);
        const code = createdPayloads.length === 1 ? "FAST-8888" : "ONCE-7DAY";
        const item = {
          id: `inv_${createdPayloads.length}`,
          code,
          invite_url: `https://team.crewden.work/register?invite=${code}`,
          note: body.note ?? "",
          created_by: "u-admin",
          max_uses: body.max_uses ?? null,
          use_count: 0,
          expires_at: body.expires_in_hours
            ? new Date(Date.now() + body.expires_in_hours * 3_600_000).toISOString()
            : null,
          revoked_at: null,
          created_at: new Date().toISOString(),
          status: "active",
        };
        invites = [item, ...invites];
        return jsonRes(201, item);
      }
      return jsonRes(404, { detail: "not found" });
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <CompanyInvitesCard />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // No input fields shown initially; inactive history is collapsed; 1-click button is ready.
    const quickBtn = await screen.findByTestId("company-invite-quick-create");
    expect(screen.queryByTestId("company-invite-custom-form")).not.toBeInTheDocument();
    expect(screen.getByTestId("company-invite-history")).toBeInTheDocument();

    // 1 click creates unlimited link with zero required fields and copies it straight to clipboard!
    await user.click(quickBtn);
    await waitFor(() => {
      expect(createdPayloads).toHaveLength(1);
    });
    expect(createdPayloads[0]).toEqual({});
    expect(await screen.findByTestId("company-invite-primary-url")).toHaveTextContent(
      "https://team.crewden.work/register?invite=FAST-8888",
    );
    expect(clipboardSpy).toHaveBeenCalledWith(
      "https://team.crewden.work/register?invite=FAST-8888",
    );

    // Progressive disclosure: creating a 1-person / 7-day restricted link uses preset pills without manual hour math.
    await user.click(screen.getByTestId("company-invite-toggle-custom"));
    const customForm = await screen.findByTestId("company-invite-custom-form");
    expect(customForm).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /1 person|1 人/i }));
    await user.click(screen.getByTestId("company-invite-custom-submit"));

    await waitFor(() => {
      expect(createdPayloads).toHaveLength(2);
    });
    expect(createdPayloads[1]).toEqual({
      max_uses: 1,
      expires_in_hours: 168,
    });
    expect(clipboardSpy).toHaveBeenLastCalledWith(
      "https://team.crewden.work/register?invite=ONCE-7DAY",
    );
    expect(await screen.findByTestId("company-invite-extra-list")).toHaveTextContent("ONCE-7DAY");
  });
});
