import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../../i18n";
import { setDesktopBootContextForTest } from "../../../desktop/desktop-context";
import {
  AgentDesktopPermissionsCard,
  desktopPermissionsBadgeKind,
  desktopPermissionsNeedAttention,
  resolveDesktopPermissionState,
} from "./agent-desktop-permissions-card";

const openDesktopPermissionsMock = vi.fn();
const ensureNodeDesktopControlMock = vi.fn();
let mockLocalNodeId: string | null = null;

vi.mock("../../../desktop/desktop-api", () => ({
  openDesktopPermissions: (...args: unknown[]) => openDesktopPermissionsMock(...args),
}));

vi.mock("../../../desktop/use-desktop-local-agents", () => ({
  useDesktopLocalNodeId: () => mockLocalNodeId,
}));

vi.mock("./im-agent-config-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./im-agent-config-api")>();
  return {
    ...actual,
    ensureNodeDesktopControl: (...args: unknown[]) => ensureNodeDesktopControlMock(...args),
  };
});

describe("AgentDesktopPermissionsCard", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh");
    openDesktopPermissionsMock.mockReset().mockResolvedValue(undefined);
    ensureNodeDesktopControlMock.mockReset().mockResolvedValue({
      node_id: "node-mac-1",
      desktop_permissions: {
        platform: "darwin",
        available: true,
        state: "ready",
        accessibility: true,
        screen_recording: true,
        app_name: "Cua Driver",
      },
      recovered: true,
    });
    mockLocalNodeId = null;
    setDesktopBootContextForTest(null);
  });

  afterEach(() => {
    cleanup();
    setDesktopBootContextForTest(null);
    vi.useRealTimers();
  });

  it("hides card quietly when desktop permissions are ready", () => {
    const perms = {
      platform: "darwin" as const,
      available: true,
      state: "ready" as const,
      accessibility: true,
      screen_recording: true,
      app_name: "Cua Driver",
    };
    expect(resolveDesktopPermissionState(perms)).toBe("ready");
    expect(desktopPermissionsNeedAttention(perms)).toBe(false);
    expect(desktopPermissionsBadgeKind(perms)).toBeNull();
    expect(
      desktopPermissionsBadgeKind({ platform: "darwin", available: true, state: "needs_permissions" }),
    ).toBe("needs_permissions");
    expect(
      desktopPermissionsBadgeKind({ platform: "win32", available: false, state: "start_failed" }),
    ).toBe("needs_recovery");
    expect(
      desktopPermissionsBadgeKind({ platform: "win32", available: false, state: "not_installed" }),
    ).toBe("needs_recovery");

    const { container } = render(
      <AgentDesktopPermissionsCard
        agentName="禅"
        nodeId="node-mac-1"
        computerName="MacBook Air"
        perms={perms}
        refreshing={false}
        onRefresh={vi.fn(async () => {})}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it("shows local Mac Open System Settings button and auto-rechecks on focus", async () => {
    vi.useFakeTimers();
    setDesktopBootContextForTest({
      imOrigin: "http://127.0.0.1:8011",
      contextEpoch: 1,
      platform: "darwin-arm64",
      seedReady: true,
      seedError: null,
      hostLogPath: "/tmp/host.log",
      pendingServerSwitch: null,
      deepLinkError: null,
    });
    mockLocalNodeId = "node-mac-1";
    const onRefresh = vi.fn(async () => {});

    render(
      <AgentDesktopPermissionsCard
        agentName="禅"
        nodeId="node-mac-1"
        computerName="MacBook Air"
        perms={{
          platform: "darwin",
          available: true,
          state: "needs_permissions",
          accessibility: false,
          screen_recording: false,
          app_name: "Cua Driver",
        }}
        refreshing={false}
        onRefresh={onRefresh}
      />,
    );

    expect(screen.getByText(/禅可以操作网页/)).toBeInTheDocument();
    expect(screen.getByText(/「屏幕录制」和「辅助功能」/)).toBeInTheDocument();
    expect(screen.getByText(/勾选「Cua Driver」/)).toBeInTheDocument();
    expect(screen.queryByText("重新检测")).not.toBeInTheDocument();

    const openBtn = screen.getByTestId("open-desktop-permissions-btn");
    await act(async () => {
      fireEvent.click(openBtn);
    });
    expect(openDesktopPermissionsMock).toHaveBeenCalledWith("screen_recording", true);

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      vi.advanceTimersByTime(450);
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("shows remote Mac guidance without local Open System Settings when viewing another Mac", () => {
    setDesktopBootContextForTest({
      imOrigin: "http://127.0.0.1:8011",
      contextEpoch: 1,
      platform: "darwin-arm64",
      seedReady: true,
      seedError: null,
      hostLogPath: "/tmp/host.log",
      pendingServerSwitch: null,
      deepLinkError: null,
    });
    mockLocalNodeId = "node-macbook-air";

    render(
      <AgentDesktopPermissionsCard
        agentName="个人助手"
        nodeId="node-mac-mini"
        computerName="Mac mini"
        perms={{
          platform: "darwin",
          available: true,
          state: "needs_permissions",
          accessibility: false,
          screen_recording: true,
          app_name: "Cua Driver",
        }}
        refreshing={false}
        onRefresh={vi.fn(async () => {})}
      />,
    );

    expect(screen.getByText(/请前往「Mac mini」开启「辅助功能」/)).toBeInTheDocument();
    expect(screen.queryByTestId("open-desktop-permissions-btn")).not.toBeInTheDocument();
    expect(screen.getByTestId("refresh-desktop-permissions-btn")).toBeInTheDocument();
  });

  it("shows Retry recovery button instead of manual install instructions when component failed to start", async () => {
    const onRefresh = vi.fn(async () => {});

    render(
      <AgentDesktopPermissionsCard
        agentName="禅"
        nodeId="node-mac-1"
        computerName="MacBook Air"
        perms={{
          platform: "darwin",
          available: false,
          state: "start_failed",
          app_name: "Cua Driver",
        }}
        refreshing={false}
        onRefresh={onRefresh}
      />,
    );

    expect(screen.getByText(/桌面控制组件暂未启动，请重试恢复/)).toBeInTheDocument();
    expect(screen.queryByText(/CuaDriver/)).not.toBeInTheDocument();

    const retryBtn = screen.getByTestId("retry-desktop-control-btn");
    await act(async () => {
      fireEvent.click(retryBtn);
    });
    expect(ensureNodeDesktopControlMock).toHaveBeenCalledWith("node-mac-1", true);
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("handles Windows ready, starting, and recovery states without macOS permission copy", async () => {
    const onRefresh = vi.fn(async () => {});
    const winReady = { platform: "win32" as const, available: true, state: "ready" as const, app_name: "Cua Driver" };
    expect(resolveDesktopPermissionState(winReady)).toBe("ready");
    expect(desktopPermissionsNeedAttention(winReady)).toBe(false);
    const { container: readyContainer } = render(
      <AgentDesktopPermissionsCard
        agentName="助手"
        nodeId="node-win-1"
        computerName="ThinkPad"
        perms={winReady}
        refreshing={false}
        onRefresh={onRefresh}
      />,
    );
    expect(readyContainer.firstChild).toBeNull();
    cleanup();

    render(
      <AgentDesktopPermissionsCard
        agentName="助手"
        nodeId="node-win-1"
        computerName=""
        perms={{ platform: "win32", available: false, state: "starting", app_name: "Cua Driver" }}
        refreshing={false}
        onRefresh={onRefresh}
      />,
    );
    expect(screen.getByText(/正在自动准备桌面控制组件/)).toBeInTheDocument();
    expect(screen.queryByText(/Mac/)).not.toBeInTheDocument();
    cleanup();

    render(
      <AgentDesktopPermissionsCard
        agentName="助手"
        nodeId="node-win-1"
        computerName=""
        perms={{ platform: "win32", available: false, state: "start_failed", app_name: "Cua Driver" }}
        refreshing={false}
        onRefresh={onRefresh}
      />,
    );
    expect(screen.getByText(/这台电脑上的桌面控制组件暂未启动/)).toBeInTheDocument();
    expect(screen.queryByTestId("open-desktop-permissions-btn")).not.toBeInTheDocument();
    const retryBtn = screen.getByTestId("retry-desktop-control-btn");
    await act(async () => {
      fireEvent.click(retryBtn);
    });
    expect(ensureNodeDesktopControlMock).toHaveBeenCalledWith("node-win-1", true);
    expect(onRefresh).toHaveBeenCalledTimes(1);

    expect(resolveDesktopPermissionState({ platform: "linux", available: false, state: "unsupported" })).toBe("unsupported");
  });
});
