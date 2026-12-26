import { screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { appRoutes } from "../../../app/router";
import { setLanguage } from "../../../i18n";
import { renderRouter, TEST_AUTH_USER } from "../../../test/render-router";

const fetchMock = vi.fn();
globalThis.fetch = fetchMock as typeof fetch;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function mockCapacity(failCapacity = false) {
  fetchMock.mockImplementation(async (input) => {
    const url = String(input);
    if (url === "/im/v1/attachments/capacity") {
      return failCapacity
        ? json({}, 503)
        : json({
            service: { used_bytes: 100, reserved_bytes: 20, limit_bytes: 1024, full: false },
            owners: [],
          });
    }
    if (url.startsWith("/im/v1/nodes")) return json([]);
    if (url === "/im/v1/usage/consent") {
      return json({
        enabled: false,
        available: false,
        receiver: "",
        policy_version: "1",
        retention_days: 90,
        scope: "current_server_account",
        generation: "",
        suspended: false,
        summary_available: false,
      });
    }
    if (url === "/im/v1/sync?view=cursor") return json({ items: [], max_event_id: 0 });
    if (url === "/im/v1/conversations") return json({ items: [] });
    return json({}, 404);
  });
}

beforeEach(() => setLanguage("en"));
afterEach(() => {
  fetchMock.mockReset();
});

describe("storage capacity page (formerly policies page)", () => {
  it("renders actual attachment storage capacity for admins without the 6 retired placeholder policy fields", async () => {
    mockCapacity(false);
    renderRouter({ routes: appRoutes, initialEntries: ["/settings/policies"] });
    expect(await screen.findByRole("meter")).toHaveAttribute("aria-valuetext", "120 B / 1 KiB");
    expect(screen.getByRole("heading", { name: "Storage capacity" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Default Model")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Audit Level")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Max Turn Per Run")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save Policies" })).not.toBeInTheDocument();
  });

  it("shows an explicit admin-only notice for regular members and skips the capacity request", async () => {
    mockCapacity(false);
    renderRouter({
      routes: appRoutes,
      initialEntries: ["/settings/policies"],
      auth: { ...TEST_AUTH_USER, team_role: "member", is_company_admin: false },
    });
    expect(await screen.findByTestId("storage-admin-only")).toHaveTextContent(
      /Only team administrators can view storage capacity/i,
    );
    expect(screen.queryByRole("meter")).not.toBeInTheDocument();
    expect(
      fetchMock.mock.calls.some(([url]) => String(url) === "/im/v1/attachments/capacity"),
    ).toBe(false);
  });

  it("handles capacity load errors cleanly without showing fake policy inputs", async () => {
    mockCapacity(true);
    renderRouter({ routes: appRoutes, initialEntries: ["/settings/policies"] });
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.queryByRole("meter")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Default Model")).not.toBeInTheDocument();
  });
});
