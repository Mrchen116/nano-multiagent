import type { NodeUpdateView } from "@nano/product-contracts/node-update";
import { desktopManifest } from '../test/desktop-release';
import "fake-indexeddb/auto";
import userEvent from "@testing-library/user-event";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { appRoutes } from "../app/router";
import { MePage } from "../features/me/me-page";
import { renderRouter } from "../test/render-router";
import { setDesktopBootContextForTest } from "./desktop-context";
import { DesktopCompactUpdateBox, DesktopNarrowUpdateBanner, DesktopRailUpdatePill } from "./desktop-update-pill";
import { installerActionLabel } from "./desktop-update-presentation";
import { DesktopClientUpdateCard } from "./desktop-client-update-card";
import { makeSnapshot, registerUpdaterEnvironment } from "./desktop-updater-test-fixture";
import { settingsNode } from "../test/agent-settings-fixtures";

describe("Desktop update entry points", () => {
  registerUpdaterEnvironment();

  it("uses the same English restart action on both platforms and names the manual fallback", () => {
    const english = (_zh: string, en: string) => en;
    const ready = makeSnapshot({ phase: "installer_ready", mode: "installer", platform: "darwin-arm64" });
    expect(installerActionLabel(ready, english, false)).toBe("Update & restart");
    expect(installerActionLabel({ ...ready, platform: "win32-x64" }, english, false)).toBe("Update & restart");
    expect(installerActionLabel({ ...ready, error_code: "installer_launch_failed" }, english, false)).toBe("Open installer");
  });

  it.each([
    ["settings", <DesktopClientUpdateCard />],
    ["menu", <DesktopCompactUpdateBox />],
    ["narrow", <DesktopNarrowUpdateBanner />],
    ["rail", <DesktopRailUpdatePill />],
  ] as const)("shows Setup progress without promising uninterrupted tasks in %s", async (_entry, element) => {
    setDesktopBootContextForTest({ imOrigin: "https://im.crewden.work", contextEpoch: 1, platform: "win32-x64" });
    const snap = makeSnapshot({ platform: "win32-x64", mode: "installer", phase: "switching", target: { version: "1.4.0" } });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(snap)));
    renderRouter({ routes: [{ path: "/chat", element }], initialEntries: ["/chat"] });
    expect(await screen.findByText(/正在安装/)).toBeVisible();
    expect(screen.queryByText(/不会中断|跑完|任务完成后|不会强行/)).toBeNull();
    expect(screen.queryByRole("button", { name: /取消|立即更新/ })).toBeNull();
  });

  it.each([
    ["installer_launch_failed", "安装未完成。请重试，或从当前 IM 的下载页重新安装。"],
    ["release_source_untrusted", "当前更新来源未被本机信任。若内网团队刚变更私有发布地址，请核对安装来源或重新覆盖安装对应私有安装包。"],
    ["manifest_verification_failed", "服务端发布的更新清单无效或损坏，请让 IM 管理员核对发布清单。"],
    ["verification_failed", "下载包完整性核验未通过，当前版本不受影响，点一下重试即可。"],
  ] as const)("shows the recovery for %s in Computers", async (errorCode, message) => {
    setDesktopBootContextForTest({ imOrigin: "http://192.168.1.25:8080", contextEpoch: 1, platform: "win32-x64" });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === "/desktop/v1/updater") return Response.json(makeSnapshot({ platform: "win32-x64", phase: "failed", error_code: errorCode }));
      if (String(input).split("?")[0] === "/im/v1/nodes") return Response.json([]);
      return Response.json({ ownership: "unbound", node_name: "Fixture computer" });
    }));
    renderRouter({ routes: [{ path: "/settings/nodes", element: <DesktopClientUpdateCard /> }], initialEntries: ["/settings/nodes"] });
    expect(await screen.findByText(message)).toBeVisible();
  });

  it.each([
    ["settings", <DesktopClientUpdateCard />],
    ["menu", <DesktopCompactUpdateBox />],
    ["narrow", <DesktopNarrowUpdateBanner />],
  ] as const)("offers one-click install and restart from %s", async (_entry, element) => {
    setDesktopBootContextForTest({ imOrigin: "http://192.168.1.25:8080", contextEpoch: 1, platform: "win32-x64" });
    const snap = makeSnapshot({ platform: "win32-x64", mode: "installer", phase: "installer_ready",
      error_code: null, target: {version: "1.4.0"} });
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).startsWith("/desktop/v1/updater")) return Response.json(snap);
      if (String(input).split("?")[0] === "/im/v1/nodes") return Response.json([]);
      return Response.json({ownership: "unbound", node_name: "Fixture computer"});
    });
    vi.stubGlobal("fetch", fetcher);
    renderRouter({ routes: [{path: "/chat", element}], initialEntries: ["/chat"] });
    expect(await screen.findByText("立即更新并重启")).toBeVisible();
    await userEvent.click(screen.getByRole("button", {name: "立即更新并重启"}));
    await waitFor(() => expect(fetcher.mock.calls.some(([url]) => url === "/desktop/v1/updater/open-installer")).toBe(true));
  });

  it.each([
    ["settings", <DesktopClientUpdateCard />],
    ["menu", <DesktopCompactUpdateBox />],
    ["narrow", <DesktopNarrowUpdateBanner />],
  ] as const)("retries a failed installer download directly from %s", async (_entry, element) => {
    setDesktopBootContextForTest({ imOrigin: "http://192.168.1.25:8080", contextEpoch: 1, platform: "win32-x64" });
    const snap = makeSnapshot({ platform: "win32-x64", mode: "installer", phase: "failed",
      error_code: "installer_unexpected_content", target: {version: "1.4.0"} });
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).startsWith("/desktop/v1/updater")) return Response.json(snap);
      if (String(input).split("?")[0] === "/im/v1/nodes") return Response.json([]);
      return Response.json({ownership: "unbound", node_name: "Fixture computer"});
    });
    vi.stubGlobal("fetch", fetcher);
    renderRouter({ routes: [{path: "/chat", element}], initialEntries: ["/chat"] });
    expect(await screen.findByText(/下载地址返回了网页/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", {name: /重试/}));
    await waitFor(() => expect(fetcher.mock.calls.some(([url]) => url === "/desktop/v1/updater/apply")).toBe(true));
  });

  it("renders narrow (<768px) banner on /chat, hides duplicate banner on /me, and supports manual check & auto-update toggle on MePage", async () => {
    vi.stubGlobal("innerWidth", 420);
    const user = userEvent.setup();
    setDesktopBootContextForTest({
      imOrigin: "http://192.168.1.25:8080",
      contextEpoch: 1,
      platform: "win32-x64",
    });

    let currentSnap = makeSnapshot({
      platform: "win32-x64",
      phase: "ready_to_switch",
      mode: "hot_bundle",
      target: { version: "1.4.0" },
    });
    const prefPayloads: unknown[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/desktop/v1/updater") {
        return Response.json(currentSnap);
      }
      if (url === "/desktop/v1/updater/check" && init?.method === "POST") {
        currentSnap = makeSnapshot({
          platform: "win32-x64",
          phase: "up_to_date",
          mode: null,
        });
        return Response.json(currentSnap);
      }
      if (url === "/desktop/v1/updater/preferences" && init?.method === "PUT") {
        const parsed = JSON.parse(String(init.body ?? "{}")) as { auto_update: boolean };
        prefPayloads.push(parsed);
        currentSnap = { ...currentSnap, auto_update: parsed.auto_update };
        return Response.json(currentSnap);
      }
      if (url.startsWith("/desktop/v1/local-node/inspect")) {
        return new Response(JSON.stringify({ ownership: "unbound", node_name: "Fixture computer" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.split("?")[0] === "/im/v1/nodes") {
        return Response.json([]);
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    const { unmount } = renderRouter({
      routes: [{ path: "/chat", element: <DesktopNarrowUpdateBanner /> }],
      initialEntries: ["/chat"],
    });
    expect(await screen.findByTestId("desktop-narrow-ready")).toHaveTextContent(
      "新版 v1.4.0 已备好",
    );
    unmount();

    currentSnap = makeSnapshot({ platform: "win32-x64", phase: "idle" });
    renderRouter({
      routes: [
        {
          path: "/me",
          element: (
            <div>
              <DesktopNarrowUpdateBanner />
              <MePage />
            </div>
          ),
        },
      ],
      initialEntries: ["/me"],
    });

    expect(screen.queryByTestId("desktop-narrow-ready")).not.toBeInTheDocument();
    const meBox = await screen.findByTestId("me-page-update-box");
    await user.click(within(meBox).getByTestId("me-page-update-box-check"));
    await waitFor(() =>
      expect(within(meBox).getByText(/已是最新版本 ✓/)).toBeInTheDocument(),
    );

    const toggle = within(meBox).getByTestId("me-page-update-box-auto-switch");
    expect(toggle).toHaveAttribute("aria-checked", "true");
    await user.click(toggle);
    await waitFor(() => expect(prefPayloads).toEqual([{ auto_update: false }]));
    expect(toggle).toHaveAttribute("aria-checked", "false");
  });

  it("renders DesktopClientUpdateCard on /settings/nodes for both unbound chat-only clients and bound nodes needing recovery", async () => {
    const user = userEvent.setup();
    setDesktopBootContextForTest({
      imOrigin: "https://im.crewden.work",
      contextEpoch: 1,
      platform: "darwin-arm64",
    });

    let inspectPayload: Record<string, unknown> = { ownership: "unbound", node_name: "Fixture computer" };
    let nodesPayload: unknown[] = [];
    const controlCalls: unknown[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/desktop/v1/updater") {
        return Response.json(makeSnapshot({
          phase: "available",
          mode: "hot_bundle",
          auto_update: false,
          target: { version: "1.4.0", release_notes: "未绑定节点也能直接更新桌面端" },
        }));
      }
      if (url.startsWith("/desktop/v1/local-node/inspect")) {
        return Response.json(inspectPayload);
      }
      if (url === "/desktop/v1/local-node/lifecycle" && init?.method === "POST") {
        controlCalls.push(JSON.parse(String(init.body ?? "{}")));
        return Response.json(inspectPayload);
      }
      if (url.split("?")[0] === "/im/v1/nodes") {
        return Response.json(nodesPayload);
      }
      return Response.json({ items: [], max_event_id: 0 });
    }) as typeof fetch;

    const { unmount } = renderRouter({ routes: appRoutes, initialEntries: ["/settings/nodes"] });

    // Unbound pure-chat Desktop still renders top DesktopClientUpdateCard above bind onboarding card!
    const clientCard = await screen.findByTestId("desktop-client-update-card");
    expect(within(clientCard).getByText("Crewden 桌面端")).toBeInTheDocument();
    expect(within(clientCard).getByText("✨ 发现新版本 v1.4.0")).toBeInTheDocument();
    expect(within(clientCard).getByTestId("desktop-client-apply-btn")).toHaveTextContent("立即更新");
    expect(await screen.findByTestId("desktop-bind-fresh")).toBeInTheDocument();
    unmount();

    // Now test bound local node with remote relay_gated recovery_required
    inspectPayload = {
      ownership: "managed_stopped",
      node_id: "node-1",
      node_name: "MacBook-Pro",
      owner_id: "user-1",
      version: "1.3.2",
      desktop_managed: true,
      running: false,
      ready: false,
      connected: false,
    };
    const update: NodeUpdateView = {
      installation: "managed",
      current: { kind:"managed", version: "1.3.2", platform: "desktop-darwin-arm64" },
      target: desktopManifest("1.4.0"),
      available: true,
      reason: "available",
      operation: {
        id: "op-1", node_id:"node-1", owner_id:"user-1", node_epoch:1, target:desktopManifest("1.4.0"), updated_at:"2026-11-20T00:00:00Z",
        state: "interrupted",
        cancel_requested: false,
        relay_gated: true,
        request_id: "req-1",
      },
      install_command: "",
    };
    nodesPayload = [
      settingsNode({
        owner_id: "user-1",
        node_name: "MacBook-Pro",
        status: "offline",
        last_heartbeat_at: "",
        agent_count: 1,
        version: "1.3.2",
        update,
      }),
    ];

    renderRouter({ routes: appRoutes, initialEntries: ["/settings/nodes"] });
    const recoveryCard = await screen.findByTestId("desktop-client-update-card");
    const recoverBtn = await within(recoveryCard).findByTestId("desktop-client-recover-btn");
    expect(within(recoveryCard).getByText("需要重启恢复")).toBeInTheDocument();
    await user.click(recoverBtn);
    await waitFor(() => expect(controlCalls).toEqual([{ action: "restart" }]));
  });

  it("distinguishes release_source_untrusted from manifest_verification_failed in zh and en copy", async () => {
    const { localizeUpdaterError } = await import("./desktop-update-presentation");
    const base = {
      current_version: "0.4.9",
      platform: "darwin-arm64" as const,
      auto_update: true,
      phase: "failed" as const,
      mode: null,
      target: null,
      progress: null,
      active_tasks: 0,
      just_updated_version: null,
      capsule_dismissed: false,
      active_ui_sha256: null,
      reload_generation: 1,
      last_checked_at: null,
    };
    const untrustedZh = localizeUpdaterError({ ...base, error_code: "release_source_untrusted" }, true);
    const untrustedEn = localizeUpdaterError({ ...base, error_code: "release_source_untrusted" }, false);
    const invalidZh = localizeUpdaterError({ ...base, error_code: "manifest_verification_failed" }, true);
    const invalidEn = localizeUpdaterError({ ...base, error_code: "manifest_verification_failed" }, false);

    expect(untrustedZh).toContain("未被本机信任");
    expect(untrustedZh).not.toContain("让 IM 管理员核对发布清单");
    expect(untrustedEn).toContain("not trusted by Desktop");
    expect(invalidZh).toContain("无效或损坏");
    expect(invalidEn).toContain("invalid or corrupted");
  });
});
