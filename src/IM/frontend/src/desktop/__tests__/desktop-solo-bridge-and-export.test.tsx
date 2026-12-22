import "fake-indexeddb/auto";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { appRoutes } from "../../app/router";
import { resetComposerStores } from "../../features/chat/components/composer-draft-store";
import { setLanguage } from "../../i18n";
import { testAuthUser } from "../../test/auth-user";
import { renderRouter } from "../../test/render-router";
import type { DesktopSoloBridgeAssets } from "../desktop-api";
import { setDesktopBootContextForTest } from "../desktop-context";

const TEAM_USER = testAuthUser("u-team-1", "czj", "陈子杰", {
  membership_status: "active",
  team_role: "admin" as const, is_company_admin: true,
  default_entry_node_id: "node-team-1",
  owned_node_ids: ["node-team-1"],
});

const SOLO_OWNER = testAuthUser("u-solo-1", "local", "我", {
  team: {name:"My Crew", active_member_count:1, invite_enabled:false, public_application_enabled:false, pending_request_count:0},
  membership_status: "active",
  team_role: "owner" as const, is_company_admin: false,
  is_solo_owner: true,
  default_entry_node_id: "node-solo-1",
  owned_node_ids: ["node-solo-1"],
});

const IDLE_UPDATER = {
  current_version: "1.0.0",
  platform: "darwin-arm64",
  auto_update: true,
  phase: "idle",
  mode: null,
  target: null,
  progress: null,
  active_tasks: 0,
  just_updated_version: null,
  capsule_dismissed: false,
  active_ui_sha256: null,
  reload_generation: 0,
  error_code: null,
  last_checked_at: null,
};

function stubDesktopShellUrl(url: string, imOrigin: string, userId: string): Response | null {
  if (url.startsWith("/desktop/v1/attention")) {
    return Response.json({ ok: true, route: "/chat", navigate_to: null });
  }
  if (url.startsWith("/desktop/v1/updater")) {
    return Response.json(IDLE_UPDATER);
  }
  if (url.startsWith("/desktop/v1/read-history/state")) {
    return Response.json({ generation: "g-1", im_origin: imOrigin, user_id: userId, conversations: [], bytes: 0 });
  }
  if (url === "/im/v1/personal-agent") {
    return Response.json({ binding: null, policy: null, creation: null });
  }
  return null;
}

function makeBridgeAssets(
  ownership: DesktopSoloBridgeAssets["team_node_status"]["ownership"] = "managed_online",
): DesktopSoloBridgeAssets {
  return {
    solo_initialized: true,
    solo_default_model: "deepseek-chat",
    team_node_status: {
      ownership,
      node_id: ownership === "unbound" ? null : "node-team-1",
      node_name: "MacNode",
      running: ownership === "managed_online",
      connected: ownership === "managed_online",
    },
    model_services: [
      {
        provider_name: "deepseek",
        display_name: "DeepSeek 官方服务",
        native: false,
        protocol: "openai",
        base_url: "https://api.deepseek.com/v1",
        auth_kind: "api_key",
        credential_ready: true,
        models: [{ name: "deepseek-chat", id: "deepseek-chat", display_name: "DeepSeek Chat" }],
        already_on_team_node: false,
        matched_team_provider_name: null,
      },
    ],
    agents: [
      {
        agent_id: "writer",
        display_name: "技术写稿官",
        description: "撰写清晰的技术博文",
        avatar_variant: 3,
        work_mode: "global",
        default_model: "deepseek-chat",
        workspace_root: "/Users/czj/writer-ws",
        workspace_is_default: false,
        default_workspace_strategy: "reuse_source",
        has_memory_files: true,
        has_heartbeat: true,
        role_chars: 168,
        role_within_limit: true,
        required_providers: ["deepseek"],
        required_worker_runtimes: ["dsh"],
      },
    ],
  };
}

describe("Crewden Desktop Solo->Team asset bridge & 7x24 Docker migration export", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    setLanguage("zh");
    resetComposerStores();
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    setDesktopBootContextForTest(undefined);
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("reuses Solo model services in 1 click on Team /onboarding Step 1 and advances to Step 2", async () => {
    let modelsImported = false;
    const calls: Array<{ url: string; method?: string; body?: unknown }> = [];

    setDesktopBootContextForTest({
      imOrigin: "https://team.example.com",
      contextEpoch: 2,
      platform: "darwin-arm64",
      workspaceMode: "remote",
      storageKey: "https://team.example.com",
      soloAvailable: true,
      soloStartupState: "ready",
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method: init?.method, body });
      const base = stubDesktopShellUrl(url, "https://team.example.com", TEAM_USER.id);
      if (base) return base;
      if (url === "/desktop/v1/local-node/solo-assets") return Response.json(makeBridgeAssets("unbound"));
      if (url === "/desktop/v1/local-node/connect") {
        return Response.json({
          ok: true,
          node_id: "node-team-1",
          node_name: "MacNode",
          ready: true,
          autostart: true,
          ownership: "managed_online",
        });
      }
      if (url === "/desktop/v1/local-node/import-solo-models") {
        modelsImported = true;
        return Response.json({
          ok: true,
          imported_providers: ["deepseek"],
          imported_models: ["deepseek-chat"],
          provider_name_map: { deepseek: "deepseek" },
          model_name_map: { "deepseek-chat": "deepseek-chat" },
          hot_reloaded: true,
          default_model: "deepseek-chat",
        });
      }
      if (url === "/im/v1/onboarding") {
        return Response.json({
          nodes: [{ node_id: "node-team-1", node_name: "MacNode", alias: null, status: "online" }],
          agents: [],
          install: { available: false, origin: "https://team.example.com", command: "", script_url: "" },
        });
      }
      if (url === "/im/v1/nodes/node-team-1/setup") {
        return Response.json({
          revision: modelsImported ? "rev-2" : "rev-1",
          services: [],
          models: modelsImported
            ? [{ provider: "deepseek", model: "deepseek/deepseek-chat", display_name: "DeepSeek Chat" }]
            : [],
          catalog: [],
          main_runtimes: [
            {
              runtime: "codex",
              display_name: "Codex CLI",
              enabled: true,
              available: true,
              resolved_path: "/usr/local/bin/codex",
              detail: "ready",
              model_probe_status: "ready",
              default_model: "gpt-5.4",
              models: [{ id: "gpt-5.4", display_name: "GPT-5.4", is_default: true }],
              checked_at: "2026-12-22T00:00:00Z",
              auth_status: "authenticated",
              ready_for_main: false,
              unready_reason: "not_logged_in",
            },
          ],
          default_model: modelsImported ? "deepseek/deepseek-chat" : "",
          workspace_base: "/tmp/ws",
        });
      }
      return Response.json({ items: [] });
    }) as typeof fetch;

    const user = userEvent.setup();
    renderRouter({ routes: appRoutes, initialEntries: ["/onboarding"], auth: TEAM_USER });

    // With a CLI runtime present, explicitly select the CLI tab so step2Tab is locked to 'cli' before reusing Solo models.
    await waitFor(() =>
      expect(screen.getByTestId("onboarding-tab-cli")).toHaveAttribute("aria-selected", "true"),
    );
    await user.click(screen.getByTestId("onboarding-tab-cli"));
    const banner = await screen.findByTestId("onboarding-solo-models-banner");
    expect(banner).toHaveTextContent("检测到本机团队已配置模型服务（无需重新填写 API Key）");
    await user.click(within(banner).getByTestId("onboarding-import-solo-models-btn"));

    await waitFor(() =>
      expect(calls.some((c) => c.url === "/desktop/v1/local-node/connect")).toBe(true),
    );
    expect(calls).toContainEqual({
      url: "/desktop/v1/local-node/import-solo-models",
      method: "POST",
      body: { providers: ["deepseek"] },
    });
    expect(await screen.findByRole("heading", { name: "给你的个人助手起个名字" })).toBeInTheDocument();
    // Returning to step 2 must show the API tab selected rather than staying stuck on CLI.
    await user.click(screen.getByRole("button", { name: /上一步|返回/ }));
    expect(await screen.findByTestId("onboarding-tab-api")).toHaveAttribute("aria-selected", "true");
  });

  it("clones ordinary Solo digital employees on /settings/agents with PA privacy notice and project scope tip", async () => {
    const calls: Array<{ url: string; method?: string; body?: unknown }> = [];

    setDesktopBootContextForTest({
      imOrigin: "https://team.example.com",
      contextEpoch: 2,
      platform: "darwin-arm64",
      workspaceMode: "remote",
      storageKey: "https://team.example.com",
      soloAvailable: true,
      soloStartupState: "ready",
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method: init?.method, body });
      const base = stubDesktopShellUrl(url, "https://team.example.com", TEAM_USER.id);
      if (base) return base;
      if (url === "/desktop/v1/local-node/solo-assets") return Response.json(makeBridgeAssets("managed_online"));
      if (url === "/desktop/v1/local-node/clone-solo-agent") {
        return Response.json({
          ok: true,
          agent_id: "writer-team",
          display_name: "团队技术写稿官",
          collaboration_scope: "project",
          workspace_root: "/Users/czj/writer-ws",
          imported_providers: ["deepseek"],
          imported_models: ["deepseek-chat"],
          memory_copied: true,
          heartbeat_synced: true,
        });
      }
      if (url.split("?")[0] === "/im/v1/nodes") return Response.json([]);
      return Response.json({ items: [] });
    }) as typeof fetch;

    const user = userEvent.setup();
    renderRouter({ routes: appRoutes, initialEntries: ["/settings/agents"], auth: TEAM_USER });

    await user.click(await screen.findByTestId("agents-open-solo-bridge-btn"));
    const dialog = await screen.findByTestId("solo-to-team-bridge-dialog");
    expect(within(dialog).getByTestId("solo-bridge-pa-privacy-note")).toHaveTextContent(
      "个人专属助手与个人聊天记录仅保存在本机团队，不会导入团队。",
    );

    const nameInput = within(dialog).getByTestId("solo-bridge-agent-name-input");
    await user.clear(nameInput);
    await user.type(nameInput, "团队技术写稿官");

    await user.click(within(dialog).getByTestId("solo-bridge-scope-project"));
    expect(within(dialog).getByTestId("solo-bridge-project-scope-tip")).toHaveTextContent(
      "导入后将该助手拉入目标私密群，群内成员即可看到并与之协作。",
    );

    await user.click(within(dialog).getByTestId("solo-bridge-advanced-toggle"));
    await user.click(within(dialog).getByLabelText(/复制本机团队当前记忆快照/));
    await user.click(within(dialog).getByTestId("solo-bridge-clone-agent-btn"));

    await waitFor(() =>
      expect(calls).toContainEqual({
        url: "/desktop/v1/local-node/clone-solo-agent",
        method: "POST",
        body: {
          source_agent_id: "writer",
          display_name: "团队技术写稿官",
          collaboration_scope: "project",
          workspace_strategy: "reuse_source",
          memory_strategy: "copy_snapshot",
          auto_import_required_models: true,
        },
      }),
    );
    expect(await within(dialog).findByTestId("solo-bridge-success-banner")).toHaveTextContent(
      "已导入助手「团队技术写稿官」到当前团队节点。",
    );
  });

  it("exports 7x24 Docker migration archive on /settings/remote-access and reveals archive in Finder", async () => {
    const calls: Array<{ url: string; method?: string; body?: unknown }> = [];

    setDesktopBootContextForTest({
      imOrigin: "http://127.0.0.1:18011",
      contextEpoch: 1,
      platform: "darwin-arm64",
      workspaceMode: "solo",
      storageKey: "solo://local",
      soloAvailable: true,
      soloStartupState: "ready",
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method: init?.method, body });
      const base = stubDesktopShellUrl(url, "http://127.0.0.1:18011", SOLO_OWNER.id);
      if (base) return base;
      if (url === "/desktop/v1/solo/network") {
        return Response.json({
          lan_enabled: false,
          lan_origins: [],
          primary_lan_origin: null,
          tailscale_installed: false,
          tailscale_running: false,
          tailscale_enabled: false,
          tailscale_dns_name: null,
          tailscale_origin: null,
          tailscale_error: null,
          active_share_origin: null,
        });
      }
      if (url === "/desktop/v1/solo/docker-export") {
        return Response.json({
          ok: true,
          archive_path: "/tmp/exports/crewden-im-migration-20261211.tar.gz",
          file_name: "crewden-im-migration-20261211.tar.gz",
          size_bytes: 2_097_152,
          admin_username: "team_admin",
          public_url: "http://localhost:8011",
        });
      }
      if (url === "/desktop/v1/solo/docker-export/reveal") return Response.json({ ok: true });
      if (url === "/im/v1/auth/solo-team-hosting") {
        return Response.json({ team_hosting_enabled: false, invite_enabled: false, invite_code: null, member_count: 1 });
      }
      if (url === "/im/v1/auth/solo-devices") return Response.json({ devices: [] });
      return Response.json({ items: [] });
    }) as typeof fetch;

    const user = userEvent.setup();
    renderRouter({ routes: appRoutes, initialEntries: ["/settings/remote-access"], auth: SOLO_OWNER });

    await user.click(await screen.findByTestId("remote-access-open-docker-export-btn"));
    const dialog = await screen.findByTestId("solo-docker-export-dialog");

    const urlInput = within(dialog).getByTestId("docker-export-public-url-input");
    expect(urlInput).toHaveValue("");
    await user.click(within(dialog).getByTestId("docker-export-localhost-chip"));
    expect(urlInput).toHaveValue("http://localhost:8011");

    await user.type(within(dialog).getByTestId("docker-export-username-input"), "team_admin");
    await user.type(within(dialog).getByTestId("docker-export-password-input"), "StrongPass!2026");
    await user.click(within(dialog).getByTestId("docker-export-submit-btn"));

    expect(await within(dialog).findByTestId("docker-export-command")).toHaveTextContent(
      "tar -xzf crewden-im-migration-20261211.tar.gz && cd crewden-im-migration && docker compose up -d",
    );

    expect(within(dialog).getByText(/CREWDEN_IM_IMAGE/)).toBeVisible();
    const copy = within(dialog).getByTestId("docker-export-copy-cmd-btn");
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard")!;
    try {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
      await user.click(copy);
      expect(copy).toHaveTextContent(/^复制命令$/);
      expect(await within(dialog).findByRole("textbox", { name: /手动复制/ })).toHaveValue(
        within(dialog).getByTestId("docker-export-command").textContent,
      );
    } finally {
      Object.defineProperty(navigator, "clipboard", clipboard);
    }
    const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await user.click(copy);
    expect(write).toHaveBeenCalledWith(within(dialog).getByTestId("docker-export-command").textContent);
    expect(copy).toHaveTextContent("已复制");
    const revealBtn = within(dialog).getByTestId("docker-export-reveal-btn");
    expect(revealBtn).toHaveTextContent("在访达中显示");
    await user.click(revealBtn);
    await waitFor(() =>
      expect(calls).toContainEqual({
        url: "/desktop/v1/solo/docker-export/reveal",
        method: "POST",
        body: { file_name: "crewden-im-migration-20261211.tar.gz" },
      }),
    );
  });
});
