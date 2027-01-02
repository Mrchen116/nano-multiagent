import { createTestQueryClient, withDataRouter } from "../../test/query-providers";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter } from "react-router-dom";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { RequireAuth } from "./require-auth";
import { MembershipPage } from "./membership-page";
import { LoginPage } from "./login-page";
import { useAuthStore } from "./auth-store";
import { DEFAULT_AUTH_CONFIG, setAuthConfigCacheForTest } from "./use-auth-config";
import { TEST_AUTH_USER } from "../../test/render-router";
import { CompanyMembersPage } from "../settings/company/company-members-page";
import { PoliciesPage } from "../settings/policies/policies-page";
import { setLanguage } from "../../i18n";

function mount(entry = "/chat") {
  const router = createMemoryRouter([
    { path: "/chat", element: <RequireAuth><p>Protected app</p></RequireAuth> },
    { path: "/membership", element: <MembershipPage /> },
    { path: "/login", element: <LoginPage /> },
    { path: "/settings/company", element: <CompanyMembersPage /> },
    { path: "/settings/policies", element: <PoliciesPage /> }
  ], { initialEntries: [entry] });
  render(withDataRouter(createTestQueryClient(), router));
  return router;
}
const response = (value: unknown, status = 200, headers = {}) => new Response(JSON.stringify(value), { status, headers });
const hasJsonPayload = (init?: RequestInit) =>
  new Headers(init?.headers).get("Content-Type") === "application/json" && init?.body === "{}";

describe("company access", () => {
  beforeEach(() => {
    localStorage.clear(); setLanguage("en");
    setAuthConfigCacheForTest(DEFAULT_AUTH_CONFIG);
    useAuthStore.getState().setSession({ access_token: "active-token", user: TEST_AUTH_USER });
  });
  afterEach(() => { setAuthConfigCacheForTest(null); vi.restoreAllMocks(); });

  it("does not flash cached company content before current membership is verified", async () => {
    let resolve!: (response: Response) => void;
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    mount();
    expect(screen.queryByText("Protected app")).not.toBeInTheDocument();
    resolve(response({ ...TEST_AUTH_USER, membership_status: "pending" }));
    expect(await screen.findByRole("heading", { name: "Waiting for approval" })).toBeInTheDocument();
    expect(screen.queryByText("Protected app")).not.toBeInTheDocument();
  });

  it("blocks team data while approval is pending even if a stale account status says active", async () => {
    const personal = { ...TEST_AUTH_USER, membership_status: "pending" as const, account_status: "active" as const, team_role: "member" as const, is_company_admin: false };
    useAuthStore.getState().replaceUser(personal);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(response(personal));
    mount();
    expect(await screen.findByRole("heading", {name: "Waiting for approval"})).toBeInTheDocument();
    expect(screen.queryByText("Protected app")).not.toBeInTheDocument();
  });

  it("shows the submitted application without a second join action or personal fallback", async () => {
    const applicant = { ...TEST_AUTH_USER, membership_status: "pending" as const, team_role: null };
    useAuthStore.getState().replaceUser(applicant);
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(response(applicant));
    mount("/membership");
    expect(screen.getByRole("heading", { name: "Waiting for approval" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Apply to join|Continue in personal/i })).not.toBeInTheDocument();
    expect(fetch.mock.calls.some(([,init])=>init?.method === "POST")).toBe(false);
  });

  it("does not retain company administration when a personal administrator is suspended", async () => {
    const personal = { ...TEST_AUTH_USER, membership_status: "suspended" as const, account_status: "active" as const };
    useAuthStore.getState().replaceUser(personal);
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(response(personal));
    mount("/settings/company");
    await screen.findByRole("heading", {name:"Membership suspended"});
    expect(fetch.mock.calls.some(([url]) => String(url).includes("/company/members"))).toBe(false);
  });

  it("refreshes approval and returns to the original company destination", async () => {
    useAuthStore.getState().replaceUser({ ...TEST_AUTH_USER, membership_status: "pending" });
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => response(TEST_AUTH_USER));
    mount("/membership");
    expect(screen.queryByRole("button",{name:"Refresh status"})).toBeNull();
    expect(await screen.findByText("Protected app")).toBeInTheDocument();
  });

  it("keeps entered credentials during server cooldown and disables retries", async () => {
    useAuthStore.getState().clear();
    // Consecutive clock reads can cross a millisecond during cooldown setup.
    let currentTime = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => currentTime++);
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(response({ detail: "limited" }, 429, { "Retry-After": "30" }));
    mount("/login");
    await userEvent.type(screen.getByLabelText(/username/i), "alex");
    await userEvent.type(screen.getByLabelText(/^password$/i), "kept-password");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Try again in 30 seconds/);
    expect(screen.getByLabelText(/^password$/i)).toHaveValue("kept-password");
    expect(screen.getByRole("button", { name: "Sign in" })).toBeDisabled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("ordinary members cannot load the administrator member list", async () => {
    useAuthStore.getState().replaceUser({ ...TEST_AUTH_USER, team_role: "member" as const, is_company_admin: false });
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(response({ ...TEST_AUTH_USER, team_role: "member" as const, is_company_admin: false }));
    mount("/settings/company");
    await screen.findByText("Protected app");
    expect(fetch.mock.calls.some(([url]) => String(url).includes("/company/members"))).toBe(false);
  });

  it("hides storage capacity details from ordinary members and avoids admin fetches", async () => {
    useAuthStore.getState().replaceUser({ ...TEST_AUTH_USER, team_role: "member" as const, is_company_admin: false });
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(response({}));
    mount("/settings/policies");
    expect(await screen.findByText("Only team administrators can view storage capacity.")).toBeInTheDocument();
    expect(screen.queryByRole("spinbutton")).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("identifies storage owners by display name and username, including duplicate names", async () => {
    useAuthStore.getState().replaceUser({ ...TEST_AUTH_USER, team_role: "admin" as const, is_company_admin: true });
    const usage = { used_bytes: 1048576, reserved_bytes: 0, limit_bytes: 10485760, full: false };
    vi.spyOn(globalThis, "fetch").mockImplementation(async input => response(String(input).includes("/attachments/capacity") ? {
      service: usage,
      owners: [
        { ...usage, owner_id: "u_first", display_name: "Alex", username: "alex.design" },
        { ...usage, owner_id: "u_second", display_name: "Alex", username: "alex.engineering" }
      ]
    } : { default_model: "model", audit_level: "basic", max_turn_per_run: 10, rate_limit_per_min: 60, max_attachment_size_mb: 10, retention_days: 30 }));
    mount("/settings/policies");
    expect(await screen.findByText("@alex.design")).toBeInTheDocument();
    expect(screen.getByText("@alex.engineering")).toBeInTheDocument();
    expect(screen.getAllByText("Alex")).toHaveLength(2);
    expect(screen.queryByText("u_first")).not.toBeInTheDocument();
    expect(screen.queryByText("u_second")).not.toBeInTheDocument();
  });

  it("updates admission visibly and allows cancelling suspension without changing access", async () => {
    useAuthStore.getState().replaceUser({ ...TEST_AUTH_USER, team_role: "admin" as const, is_company_admin: true });
    let member = { id: "member-1", username: "alex", display_name: "Alex", membership_status: "pending", team_role: "member" as const, is_company_admin: false, node_count: 2, agent_count: 3 };
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (String(input).endsWith("/team/settings")) return response({name:"Test Crew", public_application_enabled:false});
      if (init?.method === "POST") {
        if (!hasJsonPayload(init)) return response({ detail: "Unsupported Media Type" }, 415);
        member = { ...member, membership_status: "active" };
        return response({ ...TEST_AUTH_USER, ...member, owner_id:member.id });
      }
      return response({ members: [member], next_cursor: null });
    });
    mount("/settings/company");
    await screen.findByText("Alex");
    expect(document.querySelector(".company-member-row .chat-avatar-face")).toHaveTextContent("AL");
    await userEvent.click(await screen.findByRole("button", { name: "Approve" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Alex can now access the crew workspace.");
    await userEvent.click(await screen.findByRole("button", { name: "Suspend member" }));
    const dialog = screen.getByRole("dialog", { name: "Suspend Alex?" });
    expect(dialog).toHaveTextContent("2 nodes and 3 agents");
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(fetch.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  });

  it("does not offer to suspend the team owner to another administrator", async () => {
    useAuthStore.getState().replaceUser({ ...TEST_AUTH_USER, team_role: "admin", is_company_admin: true });
    vi.spyOn(globalThis, "fetch").mockImplementation(async input => response(String(input).endsWith("/team/settings")
      ? { name: "Test Crew", public_application_enabled: false }
      : { members: [{ ...TEST_AUTH_USER, id: "other-owner", display_name: "Crew Owner", membership_status: "active", team_role: "owner", node_count: 1, agent_count: 1 }], next_cursor: null }));
    mount("/settings/company");
    expect(await screen.findByText("Crew Owner")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Suspend member" })).not.toBeInTheDocument();
  });

  it("explains why the last administrator cannot be suspended", async () => {
    useAuthStore.getState().replaceUser({ ...TEST_AUTH_USER, team_role: "admin" as const, is_company_admin: true });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (String(input).endsWith("/team/settings")) return response({name:"Test Crew", public_application_enabled:false});
      if (init?.method !== "POST") {
        return response({ members: [{ ...TEST_AUTH_USER, team_role: "admin" as const, is_company_admin: true, node_count: 1, agent_count: 2 }], next_cursor: null });
      }
      if (!hasJsonPayload(init)) return response({ detail: "Unsupported Media Type" }, 415);
      return response({ detail: "cannot suspend the last active administrator" }, 409);
    });
    mount("/settings/company");
    await userEvent.click(await screen.findByRole("button", { name: "Suspend member" }));
    await userEvent.click(screen.getByRole("button", { name: "Confirm suspension" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The team must keep at least one active administrator.");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("saves the shared crew name, welcome note, and capped open-join policy and refreshes the current member projection", async () => {
    let settings: {
      name: string;
      welcome_note?: string | null;
      public_application_enabled: boolean;
      open_join_enabled?: boolean;
      open_join_max_members?: number | null;
    } = {
      name: "Engineering Crew",
      welcome_note: null,
      public_application_enabled: false,
      open_join_enabled: false,
      open_join_max_members: null,
    };
    useAuthStore.getState().replaceUser({
      ...TEST_AUTH_USER,
      team_role: "owner",
      team: { ...settings, active_member_count: 1, invite_enabled: false, pending_request_count: 0 },
    });
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/team/settings")) {
        if (init?.method === "PUT") settings = { ...settings, ...JSON.parse(String(init.body)) };
        return response(settings);
      }
      if (url.endsWith("/auth/me"))
        return response({
          ...TEST_AUTH_USER,
          team_role: "owner",
          team: { ...settings, active_member_count: 1, invite_enabled: false, pending_request_count: 0 },
        });
      if (url.endsWith("/auth/config"))
        return response({
          ...DEFAULT_AUTH_CONFIG,
          team_name: settings.name,
          team_welcome_note: settings.welcome_note,
          public_application_enabled: settings.public_application_enabled,
        });
      if (url.endsWith("/company/invites")) return response({ invites: [] });
      return response({ members: [], next_cursor: null });
    });
    mount("/settings/company");
    const name = await screen.findByLabelText("Crew name");
    await userEvent.clear(name);
    await userEvent.type(name, "Design Crew");
    await userEvent.type(screen.getByLabelText("Welcome note"), "Intranet playground");
    await userEvent.click(screen.getByRole("radio", { name: /Open join/i }));
    await userEvent.type(screen.getByLabelText("Auto-join member cap"), "100");
    await userEvent.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(useAuthStore.getState().user?.team?.name).toBe("Design Crew"));
    expect(useAuthStore.getState().user?.team?.public_application_enabled).toBe(true);
    expect(settings.open_join_enabled).toBe(true);
    expect(settings.open_join_max_members).toBe(100);
    expect(settings.welcome_note).toBe("Intranet playground");
    expect(fetch.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(1);
  });

  it("hides no-approval open join for local solo crews", async () => {
    useAuthStore.getState().replaceUser({
      ...TEST_AUTH_USER,
      is_solo_owner: true,
      team_role: "owner",
      team: { name: "Solo Crew", public_application_enabled: false, active_member_count: 1, invite_enabled: true, pending_request_count: 0 },
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/team/settings")) return response({ name: "Solo Crew", public_application_enabled: false });
      if (url.endsWith("/company/invites")) return response({ invites: [] });
      return response({ members: [], next_cursor: null });
    });
    mount("/settings/company");
    expect(await screen.findByLabelText("Crew name")).toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: /Open join/i })).not.toBeInTheDocument();
  });

});
