import "fake-indexeddb/auto";
import { renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useSoloWorkspaceState } from "./solo-mode";
import { useAuthStore } from "../features/auth/auth-store";
import { DEFAULT_AUTH_CONFIG, setAuthConfigCacheForTest } from "../features/auth/use-auth-config";
import { appRoutes } from "../app/router";
import {
  composerStoreFor,
  EMPTY_COMPOSER_SNAPSHOT,
  resetComposerStores,
  writeComposerSnapshot,
} from "../features/chat/components/composer-draft-store";
import { listSendAttempts, prepareSendAttempt } from "../features/chat/components/send-attempt-store";
import { setLanguage } from "../i18n";
import { testAuthUser } from "../test/auth-user";
import { renderRouter } from "../test/render-router";
import { desktopScopedKey, setDesktopBootContextForTest } from "./desktop-context";

const SOLO_USER = testAuthUser("user-solo-local", "local", "我", {
  team: {name:"My Crew", active_member_count:1, invite_enabled:false, public_application_enabled:false, pending_request_count:0},
  membership_status: "active",
  team_role: "owner" as const, is_company_admin: false,
  default_entry_node_id: "node-solo-1",
  owned_node_ids: ["node-solo-1"],
});

describe("Crewden Desktop Solo persistence & zero-login onboarding", () => {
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

  it("keeps client persistence under solo://local across dynamic loopback port fallback while isolating from remote servers", async () => {
    setDesktopBootContextForTest({
      imOrigin: "http://127.0.0.1:18011",
      contextEpoch: 1,
      platform: "darwin-arm64",
      workspaceMode: "solo",
      storageKey: "solo://local",
      soloAvailable: true,
      soloStartupState: "ready",
    });

    expect(document.documentElement.dataset.crewdenWorkspace).toBe("solo");
    expect(desktopScopedKey("im:auth:cached_profile")).toBe("im:auth:cached_profile::solo://local");

    await prepareSendAttempt(
      SOLO_USER.id,
      "conv-solo",
      { ...EMPTY_COMPOSER_SNAPSHOT, draft: "solo message", revision: "rev-1" },
      { text: "solo message", attachments: [] },
    );
    writeComposerSnapshot(composerStoreFor(SOLO_USER.id), "conv-solo", {
      ...EMPTY_COMPOSER_SNAPSHOT,
      draft: "solo draft",
    });

    // Solo IM falls back to port 18012 on next restart: storageKey remains solo://local!
    setDesktopBootContextForTest({
      imOrigin: "http://127.0.0.1:18012",
      contextEpoch: 1,
      platform: "darwin-arm64",
      workspaceMode: "solo",
      storageKey: "solo://local",
      soloAvailable: true,
      soloStartupState: "ready",
    });

    const attemptsOn18012 = await listSendAttempts(SOLO_USER.id, "conv-solo");
    expect(attemptsOn18012).toHaveLength(1);
    expect(attemptsOn18012[0]?.text).toBe("solo message");
    expect(composerStoreFor(SOLO_USER.id).get("conv-solo")?.draft).toBe("solo draft");

    // Switch to Remote team server: completely isolated from solo://local
    setDesktopBootContextForTest({
      imOrigin: "https://im.crewden.work",
      contextEpoch: 2,
      platform: "darwin-arm64",
      workspaceMode: "remote",
      storageKey: "https://im.crewden.work",
      soloAvailable: true,
      soloStartupState: "ready",
    });
    expect(await listSendAttempts(SOLO_USER.id, "conv-solo")).toHaveLength(0);
    expect(composerStoreFor(SOLO_USER.id).get("conv-solo")).toBeUndefined();
  });

  it("auto-routes fresh Solo /chat to /onboarding Step 1 (skipping Welcome & Step 0), hides scope selector, submits owner_only, and exposes immediate team switch", async () => {
    const user = userEvent.setup();
    setDesktopBootContextForTest({
      imOrigin: "http://127.0.0.1:18011",
      contextEpoch: 1,
      platform: "darwin-arm64",
      workspaceMode: "solo",
      storageKey: "solo://local",
      soloAvailable: true,
      soloStartupState: "ready",
      lastRemoteImOrigin: "https://team.example.com",
    });

    let modelConfigured = false;
    const createdPaPayloads: Record<string, unknown>[] = [];
    const probes: unknown[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/desktop/v1/attention")) {
        return Response.json({ ok: true, route: "/onboarding", navigate_to: null });
      }
      if (url.startsWith("/desktop/v1/context")) {
        return Response.json({
          im_origin: "http://127.0.0.1:18011",
          context_epoch: 1,
          platform: "darwin-arm64",
          seed_ready: true,
          seed_error: null,
          seed_error_guidance: null,
          host_log_path: "/tmp/host.log",
          pending_server_switch: null,
          deep_link_error: null,
          workspace_mode: "solo",
          storage_key: "solo://local",
          solo_available: true,
          solo_startup_state: "ready",
          solo_startup_error: null,
          last_remote_im_origin: "https://team.example.com",
        });
      }
      if (url.startsWith("/desktop/v1/updater")) {
        return Response.json({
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
        });
      }
      if (url.startsWith("/desktop/v1/read-history/state")) {
        return Response.json({
          generation: "gen-1",
          im_origin: "http://127.0.0.1:18011",
          user_id: SOLO_USER.id,
          conversations: [],
          bytes: 0,
        });
      }
      if (url === "/im/v1/personal-agent" && (!init?.method || init.method === "GET")) {
        return Response.json({ binding: null, policy: null, creation: null });
      }
      if (url === "/im/v1/personal-agent" && init?.method === "POST") {
        const body = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
        createdPaPayloads.push(body);
        return Response.json({
          binding: {
            binding_id: "bind-1",
            owner_id: SOLO_USER.id,
            owner_user_id: SOLO_USER.id,
            node_id: "node-solo-1",
            node_epoch: 1,
            agent_id: "pa-local",
            display_name: String(body.display_name ?? "小助理"),
            conversation_id: "conv-pa-1",
            status: "active",
            request_key: body.request_key,
            collaboration_scope: "owner_only",
          },
          policy: null,
          creation: null,
        });
      }
      if (url.startsWith("/im/v1/conversations")) {
        return Response.json({ items: [] });
      }
      if (url.startsWith("/im/v1/contacts") || url.startsWith("/im/v1/agents")) {
        return Response.json({ items: [] });
      }
      if (url === "/im/v1/onboarding") {
        return Response.json({
          nodes: [
            {
              node_id: "node-solo-1",
              node_name: "MacBook-Air",
              alias: "这台电脑",
              status: "online",
            },
          ],
          agents: [],
          install: {
            available: false,
            origin: "http://127.0.0.1:18011",
            command: "",
            script_url: "",
          },
        });
      }
      if (url === "/im/v1/nodes/node-solo-1/runtime-verification" && init?.method === "POST") {
        probes.push(JSON.parse(String(init.body)));
        return Response.json({ status: "verified", ticket: "solo-probe" });
      }
      if (url === "/im/v1/nodes/node-solo-1/setup") {
        return Response.json({
          revision: "1",
          services: [],
          models: modelConfigured
            ? [{ model: "deepseek/deepseek-chat", service: "deepseek", provider: "deepseek", display_name: "DeepSeek Chat" }]
            : [],
          catalog: [
            {
              provider: "openai",
              display_name: "openai",
              models: [{ id: "gpt-5", name: "Chat Latest" }],
            },
          ],
          default_model: modelConfigured ? "deepseek/deepseek-chat" : "",
          workspace_base: "/tmp/ws",
        });
      }
      return Response.json({ items: [] });
    }) as typeof fetch;

    localStorage.setItem(
      desktopScopedKey(`nano-onboarding:${SOLO_USER.id}`),
      JSON.stringify({ name: "My assistant" }),
    );

    const firstRender = renderRouter({
      routes: appRoutes,
      initialEntries: ["/chat"],
      auth: SOLO_USER,
    });

    expect(
      await screen.findByRole("heading", { name: "给助手接通一个模型" }, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.getByText("小助理")).toBeInTheDocument();
    expect(screen.queryByText("My assistant")).toBeNull();
    expect(await screen.findByRole("combobox", { name: "服务商" })).toHaveTextContent("OpenAI");
    expect(screen.queryByText("openai")).toBeNull();
    expect(screen.queryByText(/对话记录、模型凭据与工作文件均保存在这台电脑上/)).toBeNull();
    expect(screen.queryByText(/先接通一个模型即可/)).toBeNull();
    expect(screen.queryByText(/选择你已有的模型接入方式/)).toBeNull();
    expect(screen.queryByRole("button", { name: /← 返回/ })).toBeNull();
    expect(screen.queryByText("连接电脑")).toBeNull();
    expect(screen.queryByText("这台电脑")).toBeNull();
    expect(screen.queryByText("MacBook-Air")).toBeNull();
    const connectTeamBtn = screen.getByTestId("onboarding-connect-team-btn");
    expect(connectTeamBtn).toHaveTextContent("加入团队");
    await user.click(connectTeamBtn);
    const switchModal = await screen.findByTestId("desktop-workspace-switch-dialog");
    expect(within(switchModal).getByRole("heading", { name: "加入团队" })).toBeInTheDocument();
    expect(within(switchModal).queryByText(/自建/)).toBeNull();
    expect(within(switchModal).getByDisplayValue("https://team.example.com")).toBeInTheDocument();
    await user.click(within(switchModal).getByRole("button", { name: "取消" }));
    firstRender.unmount();

    modelConfigured = true;
    renderRouter({
      routes: appRoutes,
      initialEntries: ["/onboarding"],
      auth: SOLO_USER,
    });
    expect(
      await screen.findByRole("heading", { name: "给你的个人助手起个名字" }, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("怎么称呼你")).toBeInTheDocument();
    expect(screen.queryByText("协作范围")).toBeNull();
    expect(screen.queryByRole("button", { name: "团队公开" })).toBeNull();

    expect(probes).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "创建个人助手" }));
    await waitFor(() => expect(createdPaPayloads).toHaveLength(1));
    expect(probes).toEqual([expect.objectContaining({ action: "verify", main_runtime: "dsh" })]);
    expect(createdPaPayloads[0]?.runtime_verification).toEqual({ ticket: "solo-probe" });
    expect(createdPaPayloads[0]?.collaboration_scope).toBe("owner_only");
  });
});


it.each([
  { public_application_enabled: false, pending_request_count: 0, invite_enabled: false, expected: true },
  { public_application_enabled: true, pending_request_count: 0, invite_enabled: false, expected: false },
  { public_application_enabled: false, pending_request_count: 2, invite_enabled: false, expected: false },
  { public_application_enabled: false, pending_request_count: 0, invite_enabled: true, expected: false },
])("projects single-member navigation from shared team state: %j", ({expected, ...team}) => {
  setDesktopBootContextForTest(undefined);
  setAuthConfigCacheForTest({...DEFAULT_AUTH_CONFIG, solo_mode:true});
  useAuthStore.getState().setSession({access_token:"paired", user:{...SOLO_USER,
    team_role:"owner", team:{name:"My Crew", active_member_count:1, ...team}}});
  const {result, unmount} = renderHook(() => useSoloWorkspaceState());
  expect(result.current.isSoloOwnerSession).toBe(true);
  expect(result.current.isSoloPersonalOnly).toBe(expected);
  unmount();
  setAuthConfigCacheForTest(null);
});
