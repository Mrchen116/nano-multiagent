import { createTestQueryClient, withMemoryRouter } from "../../../test/query-providers";
import { focusManager } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AccountPage } from "./account-page";
import { appRoutes } from "../../../app/router";
import { setLanguage } from "../../../i18n";
import { renderRouter } from "../../../test/render-router";
import { useAuthStore } from "../../auth/auth-store";
import { settingsNode } from "../../../test/agent-settings-fixtures";

const fetchMock = vi.fn();
globalThis.fetch = fetchMock as typeof fetch;

const SAMPLE_USER = {
  id: "user-1",
  username: "alex",
  display_name: "Alex Chen",
  owner_id: "user-1",
  locale: "en",
  default_entry_node_id: "node-app-01",
  membership_status: "active" as const,
  team_role: "admin" as const, is_company_admin: true,
  owned_node_ids: ["node-app-01", "node-app-02"],
  created_at: "2026-03-13T10:00:00Z",
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const unconfiguredUsage = {
  enabled: false, available: false, receiver: "", policy_version: "1", retention_days: 90,
  scope: "current_server_account", generation: "", suspended: false,
};

function meBody(
  overrides: Partial<typeof SAMPLE_USER> & { avatar_version?: string | null } = {},
) {
  return {
    ...SAMPLE_USER,
    user_id: SAMPLE_USER.id,
    avatar_version: null as string | null,
    ...overrides,
  };
}

function nodesBody() {
  return [
    settingsNode({ node_id: "node-app-01", owner_id: "user-1", agent_count: 2, alias: "MacBook" }),
    settingsNode({
      node_id: "node-app-02",
      owner_id: "user-1",
      node_name: "Mini",
      last_heartbeat_at: "2026-03-13T10:01:00Z",
      agent_count: 1,
      version: "1.0.1",
      alias: "Mini",
    }),
  ];
}

function mockAccountApi() {
  let stored = meBody();
  fetchMock.mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url === "/im/v1/me" && init?.method === "PATCH") {
      stored = { ...stored, ...JSON.parse(String(init.body)) };
      return jsonResponse(stored);
    }
    if (url === "/im/v1/me/avatar" && init?.method === "PUT") {
      stored = { ...stored, avatar_version: "a1b2c3d4e5f6" };
      return jsonResponse(stored);
    }
    if (url === "/im/v1/me/avatar" && init?.method === "DELETE") {
      stored = { ...stored, avatar_version: null };
      return jsonResponse(stored);
    }
    if (url.startsWith("/im/v1/users/") && url.includes("/avatar")) {
      return new Response(new Uint8Array([82, 73, 70, 70]), {
        status: 200,
        headers: { "Content-Type": "image/webp" },
      });
    }
    if (url === "/im/v1/usage/consent") return jsonResponse(unconfiguredUsage);
    if (url === "/im/v1/me") return jsonResponse(stored);
    if (url === "/im/v1/me/security") {
      return jsonResponse({
        email: null,
        email_verified: false,
        has_password: true,
        oauth_providers: [],
        available_oauth_providers: [],
        email_enabled: false,
      });
    }
    if (url.split("?")[0] === "/im/v1/nodes") return jsonResponse(nodesBody());
    if (url === "/im/v1/sync?view=cursor")
      return jsonResponse({ items: [], max_event_id: 0 });
    if (url === "/im/v1/conversations") return jsonResponse({ items: [] });
    return new Response(null, { status: 404 });
  });
}

beforeEach(() => {
  localStorage.clear();
  setLanguage("en");
  useAuthStore.getState().setSession({
    access_token: "t",
    user: SAMPLE_USER,
  });
});

afterEach(() => {
  focusManager.setFocused(undefined);
  fetchMock.mockReset();
  localStorage.clear();
  useAuthStore.getState().clear();
});

describe("account settings", () => {
  it("uses 昵称 consistently for the Chinese label and validation", async () => {
    setLanguage("zh");
    mockAccountApi();
    render(withMemoryRouter(createTestQueryClient(), <AccountPage />));
    const input = await screen.findByLabelText("昵称");
    expect(input).toHaveValue("Alex Chen");
    await userEvent.clear(input);
    expect(input).toHaveAccessibleDescription(/请输入昵称/);
  });

  it("trims, limits by code point and clears the optional signature", async () => {
    const user = userEvent.setup();
    mockAccountApi();
    render(withMemoryRouter(createTestQueryClient(), <AccountPage />));
    const field = await screen.findByLabelText("Signature");
    const value = "🌱".repeat(80);
    fireEvent.change(field, { target: { value: value + "!" } });
    const save = () => screen.getByRole("button", { name: /save/i });
    expect(save()).toBeDisabled();
    fireEvent.change(field, { target: { value: " " + value + " " } });
    await user.click(save());
    await waitFor(() => expect(field).toHaveValue(value));
    await user.clear(field);
    await user.click(save());
    await waitFor(() => expect(screen.queryByTestId("account-save-footer")).toBeNull());
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH")
      .map(([, init]) => JSON.parse(init.body).signature)).toEqual([value, ""]);
  });

  it("summarizes computers without duplicating their management and saves the profile", async () => {
    const user = userEvent.setup();
    mockAccountApi();

    renderRouter({ routes: appRoutes, initialEntries: ["/settings/account"] });

    const displayName = await screen.findByLabelText(/display name/i);
    expect(displayName).toHaveValue("Alex Chen");
    expect(screen.queryByTestId("account-save-footer")).toBeNull();
    expect(screen.queryByLabelText(/default entry node/i)).toBeNull();
    expect(
      screen.getByRole("link", { name: /manage computers/i }),
    ).toHaveAttribute("href", "/settings/nodes");
    expect(
      screen.queryByTestId("account-owned-node-node-app-01"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("account-owned-node-default-chip-node-app-01"),
    ).toBeNull();

    await user.clear(displayName);
    await user.type(displayName, "Alex Ops");
    await user.click(screen.getByRole("button", { name: /save/i }));

    await waitFor(() => {
      const patchCall = fetchMock.mock.calls.find(
        ([url, init]) =>
          url === "/im/v1/me" && (init as RequestInit)?.method === "PATCH",
      );
      expect(JSON.parse(String((patchCall?.[1] as RequestInit).body))).toEqual({
        display_name: "Alex Ops",
        default_entry_node_id: "node-app-01",
        locale: "en",
      });
    });
    expect(useAuthStore.getState().user?.display_name).toBe("Alex Ops");
  });

  it("only shows profile actions during edits and hides them on discard", async () => {
    const user = userEvent.setup();
    mockAccountApi();

    renderRouter({ routes: appRoutes, initialEntries: ["/settings/account"] });

    const displayName = await screen.findByLabelText(/display name/i);
    await user.clear(displayName);
    await user.type(displayName, "Changed");
    expect(screen.getByRole("button", { name: /save/i })).not.toBeDisabled();

    await user.click(screen.getByRole("button", { name: /discard/i }));

    expect(await screen.findByDisplayValue("Alex Chen")).toBeInTheDocument();
    expect(screen.queryByTestId("account-save-footer")).toBeNull();
  });
  it("keeps a failed edit and rejects a whitespace-only display name", async () => {
    const user = userEvent.setup();
    mockAccountApi();
    const api = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input, init) =>
      init?.method === "PATCH"
        ? Promise.resolve(jsonResponse({ detail: "unavailable" }, 503))
        : api(input, init),
    );
    renderRouter({ routes: appRoutes, initialEntries: ["/settings/account"] });
    const field = await screen.findByLabelText(/display name/i);
    await user.clear(field);
    await user.type(field, "   ");
    expect(screen.getByRole("button", { name: /save/i })).toBeDisabled();
    await user.clear(field);
    await user.type(field, "Keep this draft");
    await user.click(screen.getByRole("button", { name: /save/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /retained|kept/i,
    );
    expect(field).toHaveValue("Keep this draft");
    expect(screen.getByRole("button", { name: /save/i })).toBeEnabled();
  });

  it("keeps the name draft when the saved profile refreshes in the background", async () => {
    const user = userEvent.setup();
    mockAccountApi();
    const api = fetchMock.getMockImplementation()!;
    let background = false;
    fetchMock.mockImplementation((input, init) =>
      input === "/im/v1/me" && background
        ? Promise.resolve(
            jsonResponse(meBody({ display_name: "Background profile" })),
          )
        : api(input, init),
    );
    renderRouter({ routes: appRoutes, initialEntries: ["/settings/account"] });
    const field = await screen.findByLabelText(/display name/i);
    await user.clear(field);
    await user.type(field, "My unfinished draft");
    background = true;
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await screen.findByText("Background profile");
    expect(field).toHaveValue("My unfinished draft");
    expect(screen.getByRole("button", { name: /save/i })).toBeEnabled();
  });

  it("offers a retry after a profile load failure without hiding related settings", async () => {
    let available = false;
    fetchMock.mockImplementation(async (input) =>
      input === "/im/v1/me"
        ? jsonResponse(
            available ? meBody() : { detail: "unavailable" },
            available ? 200 : 503,
          )
        : input === "/im/v1/me/security"
          ? jsonResponse({
              email: null,
              email_verified: false,
              has_password: true,
              oauth_providers: [],
              available_oauth_providers: [],
              email_enabled: false,
            })
          : input === "/im/v1/usage/consent"
            ? jsonResponse(unconfiguredUsage)
            : jsonResponse([]),
    );
    renderRouter({ routes: appRoutes, initialEntries: ["/settings/account"] });
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /manage computers/i }),
    ).toBeInTheDocument();
    available = true;
    await userEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(await screen.findByLabelText(/display name/i)).toHaveValue(
      "Alex Chen",
    );
  });
  it.each(["PATCH", "DELETE"])("ignores a late %s after switching accounts without reloading the profile", async method => {
    mockAccountApi();
    const api = fetchMock.getMockImplementation()!;
    let finish!: (response: Response) => void;
    const next = { ...SAMPLE_USER, id: "user-2", username: "li", display_name: "Li" };
    let reads = 0;
    fetchMock.mockImplementation((input, init) => {
      if (init?.method === method) return new Promise<Response>(resolve => { finish = resolve; });
      if (input === "/im/v1/me") {
        reads++;
        return jsonResponse(reads === 1 ? meBody({ avatar_version: "a1b2c3d4e5f6" }) :
          { ...meBody(), ...next, user_id: next.id, signature: "New account" });
      }
      return api(input, init);
    });
    const client = createTestQueryClient();
    const first = render(withMemoryRouter(client, <AccountPage />));
    if (method === "PATCH") {
      fireEvent.change(await screen.findByLabelText("Signature"), {target:{value:"Old account"}});
      await userEvent.click(screen.getByRole("button", {name:/save account/i}));
    } else {
      await userEvent.click(await screen.findByTestId("account-avatar-remove-btn"));
    }
    await waitFor(() => expect(finish).toBeTypeOf("function"));
    first.unmount();
    client.clear();
    useAuthStore.getState().setSession({ access_token:"next", user:next });
    render(withMemoryRouter(client, <AccountPage />));
    const signature = await screen.findByLabelText("Signature");
    expect(signature).toHaveValue("New account");
    await act(async () => {
      finish(jsonResponse({ ...meBody(), signature: "Old account" }));
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(useAuthStore.getState().user?.display_name).toBe("Li");
    expect(signature).toHaveValue("New account");
    expect(reads).toBe(2);
  });

  it("keeps the accepted save when an earlier background read completes last", async () => {
    mockAccountApi();
    const original = meBody();
    const api = fetchMock.getMockImplementation()!;
    let reads = 0;
    let release!: (response: Response) => void;
    fetchMock.mockImplementation((input, init) => {
      if (input === "/im/v1/me" && init?.method !== "PATCH" && ++reads > 1)
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      return api(input, init);
    });
    const client = createTestQueryClient();
    render(withMemoryRouter(client, <AccountPage />));
    const user = userEvent.setup();
    const field = await screen.findByLabelText(/display name/i);
    await user.clear(field);
    await user.type(field, "Accepted save");
    let refresh!: Promise<void>;
    act(() => {
      refresh = client.refetchQueries({ queryKey: ["settings", "account"] });
    });
    await waitFor(() => expect(release).toBeTypeOf("function"));
    await user.click(screen.getByRole("button", { name: /save account/i }));
    await screen.findByText("Changes saved.");
    await act(async () => {
      release(new Response(JSON.stringify(original), { status: 200 }));
      await refresh;
    });
    await user.tab();
    expect(field).toHaveValue("Accepted save");
    expect(screen.getByText("Changes saved.")).toBeInTheDocument();
    client.clear();
  });

  it("rejects invalid or oversized avatar files, downscales >2048px sources, revokes ObjectURLs, and keeps unsaved display_name draft across upload and removal", async () => {
    const user = userEvent.setup();
    mockAccountApi();

    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => {
      const next = `blob:test-avatar-${createdUrls.length + 1}`;
      createdUrls.push(next);
      return next;
    });
    URL.revokeObjectURL = vi.fn((u: string) => {
      revokedUrls.push(u);
    });

    const drawnSizes: Array<[number, number]> = [];
    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockImplementation(function (this: HTMLCanvasElement) {
        return {
          clearRect: vi.fn(),
          drawImage: vi.fn((_src: unknown, _x: number, _y: number, w: number, h: number) => {
            drawnSizes.push([this.width, this.height]);
            void w;
            void h;
          }),
        } as unknown as CanvasRenderingContext2D;
      });
    const toBlobSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "toBlob")
      .mockImplementation((cb) => {
        cb(new Blob([new Uint8Array([1, 2, 3, 4])], { type: "image/webp" }));
      });
    const origImage = globalThis.Image;
    class MockImage {
      naturalWidth = 4096;
      naturalHeight = 3072;
      width = 4096;
      height = 3072;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    globalThis.Image = MockImage as unknown as typeof Image;

    try {
      renderRouter({ routes: appRoutes, initialEntries: ["/settings/account"] });
      const field = await screen.findByLabelText(/display name/i);
      await user.clear(field);
      await user.type(field, "Draft Name Kept");

      const trigger = screen.getByTestId("account-avatar-trigger");
      expect(trigger).toHaveAccessibleName("Upload photo");
      expect(screen.queryByTestId("account-avatar-upload-btn")).toBeNull();
      const fileInput = screen.getByTestId("account-avatar-file-input") as HTMLInputElement;

      // 1. Animated/unsupported GIF rejected inline without opening dialog or touching draft.
      const gifFile = new File([new Uint8Array([71, 73, 70])], "anim.gif", { type: "image/gif" });
      fireEvent.change(fileInput, { target: { files: [gifFile] } });
      expect(await screen.findByTestId("account-avatar-feedback")).toHaveTextContent(/static PNG, JPEG, or WebP/i);
      expect(screen.queryByTestId("avatar-crop-dialog")).toBeNull();
      expect(field).toHaveValue("Draft Name Kept");

      // 2. >5 MiB PNG rejected inline.
      const hugeFile = new File([new Uint8Array(5 * 1024 * 1024 + 16)], "huge.png", { type: "image/png" });
      fireEvent.change(fileInput, { target: { files: [hugeFile] } });
      expect(await screen.findByTestId("account-avatar-feedback")).toHaveTextContent(/5 MB/i);
      expect(screen.queryByTestId("avatar-crop-dialog")).toBeNull();

      // 3. Valid 4096x3072 PNG is pre-downscaled to 2048x1536, revokes temporary file ObjectURL immediately, and paints 480x480 preview canvas on open.
      const validFile = new File([new Uint8Array([137, 80, 78, 71])], "portrait.png", { type: "image/png" });
      fireEvent.change(fileInput, { target: { files: [validFile] } });
      expect(await screen.findByTestId("avatar-crop-dialog")).toBeInTheDocument();
      expect(drawnSizes).toContainEqual([2048, 1536]);
      expect(drawnSizes).toContainEqual([480, 480]);
      expect(revokedUrls).toContain("blob:test-avatar-1");

      // Escape closes crop dialog and returns focus to upload button.
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByTestId("avatar-crop-dialog")).toBeNull());
      expect(trigger).toHaveFocus();

      // Re-open and confirm crop -> PUT /im/v1/me/avatar, updates authStore avatar_version, preserves Draft Name Kept.
      fireEvent.change(fileInput, { target: { files: [validFile] } });
      await screen.findByTestId("avatar-crop-dialog");
      await user.click(screen.getByTestId("avatar-crop-confirm-btn"));

      await waitFor(() => {
        expect(useAuthStore.getState().user?.avatar_version).toBe("a1b2c3d4e5f6");
      });
      expect(field).toHaveValue("Draft Name Kept");
      expect(screen.getByRole("button", { name: /save account/i })).toBeEnabled();
      expect(screen.getByTestId("account-avatar-remove-btn")).toBeInTheDocument();

      expect(trigger).toHaveAccessibleName("Change photo");

      // Remove avatar -> DELETE /im/v1/me/avatar, clears avatar_version, still preserves Draft Name Kept.
      await user.click(screen.getByTestId("account-avatar-remove-btn"));
      await waitFor(() => {
        expect(useAuthStore.getState().user?.avatar_version).toBeNull();
      });
      expect(field).toHaveValue("Draft Name Kept");
      expect(screen.queryByTestId("account-avatar-remove-btn")).toBeNull();
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
      getContextSpy.mockRestore();
      toBlobSpy.mockRestore();
      globalThis.Image = origImage;
    }
  });
});
