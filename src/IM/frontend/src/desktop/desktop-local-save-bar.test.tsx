import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DesktopApiError } from "./desktop-api";
import { DesktopLocalSaveBar } from "./desktop-local-save-bar";
import { localizeConfigSaveError, type DesktopLocalNodeState } from "./use-desktop-local-node";

function makeLocalState(overrides: Partial<DesktopLocalNodeState> = {}): DesktopLocalNodeState {
  return {
    text: (cn: string) => cn,
    inspect: {
      ownership: "managed_online",
      node_name: "Win-Office",
      running: true,
      ready: true,
      connected: true,
      active_tasks: 0,
    },
    running: true,
    configMutation: {
      isPending: false,
      mutate: vi.fn(),
    } as unknown as DesktopLocalNodeState["configMutation"],
    selectedWorkerRuntimes: ["dsh"],
    effectiveApprovalModel: "deepseek:chat",
    envVars: [],
    dirty: true,
    saveError: null,
    setSaveError: vi.fn(),
    saveNotice: null,
    setSaveNotice: vi.fn(),
    confirmBusyCount: null,
    setConfirmBusyCount: vi.fn(),
    requiresRestart: false,
    syncDraftFromInspect: vi.fn(),
    ...overrides,
  } as unknown as DesktopLocalNodeState;
}

describe("localizeConfigSaveError", () => {
  it("explains runtime_settings_bridge_timeout clearly without claiming the local service restarted", () => {
    const err = new DesktopApiError(504, "timeout", "runtime_settings_bridge_timeout");
    const zhMsg = localizeConfigSaveError(err, true);
    expect(zhMsg).toContain("热更新响应超时");
    expect(zhMsg).toContain("未重启本机服务");

    const enMsg = localizeConfigSaveError(err, false);
    expect(enMsg).toContain("timed out");
    expect(enMsg).toContain("not restarted");
  });
});

describe("DesktopLocalSaveBar pending states", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("displays explicit restart progress copy when saving environment changes", () => {
    render(
      <DesktopLocalSaveBar
        local={makeLocalState({
          requiresRestart: true,
          configMutation: { isPending: true, mutate: vi.fn() } as unknown as DesktopLocalNodeState["configMutation"],
        })}
        writeLocked={false}
      />,
    );

    const bar = screen.getByTestId("desktop-local-save-bar");
    expect(bar).toHaveTextContent("正在重启本机服务");
    expect(bar).toHaveTextContent("约 30–60 秒");
    expect(screen.getByRole("button", { name: "正在重启…" })).toBeDisabled();
  });

  it("shows hot-apply progress immediately and escalates to a slow/fallback-restart notice after 4 seconds", () => {
    vi.useFakeTimers();
    render(
      <DesktopLocalSaveBar
        local={makeLocalState({
          requiresRestart: false,
          running: true,
          configMutation: { isPending: true, mutate: vi.fn() } as unknown as DesktopLocalNodeState["configMutation"],
        })}
        writeLocked={false}
      />,
    );

    const bar = screen.getByTestId("desktop-local-save-bar");
    expect(bar).toHaveTextContent("免重启热更新中");
    expect(screen.getByRole("button", { name: "正在保存…" })).toBeDisabled();

    act(() => {
      vi.advanceTimersByTime(4_000);
    });

    expect(bar).toHaveClass("warn");
    expect(bar).toHaveTextContent("热更新耗时较长或正在回退重启本机服务（约 1 分钟）");
    expect(screen.getByRole("button", { name: "正在应用/重启…" })).toBeDisabled();
  });

  it("suppresses stale error styling while retrying and does not flash warn after slow pending settles", () => {
    vi.useFakeTimers();
    const { rerender } = render(
      <DesktopLocalSaveBar
        local={makeLocalState({
          saveError: "本机节点热更新响应超时（未重启本机服务）",
          configMutation: { isPending: true, mutate: vi.fn() } as unknown as DesktopLocalNodeState["configMutation"],
        })}
        writeLocked={false}
      />,
    );

    const bar = screen.getByTestId("desktop-local-save-bar");
    expect(bar).not.toHaveClass("error");
    expect(bar).toHaveAttribute("role", "status");
    expect(bar).toHaveTextContent("免重启热更新中");

    act(() => {
      vi.advanceTimersByTime(4_000);
    });
    expect(bar).toHaveClass("warn");

    // When mutation settles to saved, warn class must clear on the exact settlement render without a 1-frame flash.
    rerender(
      <DesktopLocalSaveBar
        local={makeLocalState({
          dirty: false,
          saveError: null,
          saveNotice: "已免重启热更新生效。",
          configMutation: { isPending: false, mutate: vi.fn() } as unknown as DesktopLocalNodeState["configMutation"],
        })}
        writeLocked={false}
      />,
    );
    expect(bar).not.toHaveClass("warn");
    expect(bar).toHaveClass("saved");
    expect(bar).toHaveTextContent("已免重启热更新生效。");
  });

  it("latches restart progress copy across mid-restart inspect polls where running transiently flips false", () => {
    const { rerender } = render(
      <DesktopLocalSaveBar
        local={makeLocalState({
          requiresRestart: true,
          running: true,
          configMutation: { isPending: true, mutate: vi.fn() } as unknown as DesktopLocalNodeState["configMutation"],
        })}
        writeLocked={false}
      />,
    );

    const bar = screen.getByTestId("desktop-local-save-bar");
    expect(bar).toHaveTextContent("正在重启本机服务");

    // 10s inspect poll returns running=false while gateway is stopping/restarting.
    rerender(
      <DesktopLocalSaveBar
        local={makeLocalState({
          requiresRestart: false,
          running: false,
          configMutation: { isPending: true, mutate: vi.fn() } as unknown as DesktopLocalNodeState["configMutation"],
        })}
        writeLocked={false}
      />,
    );
    expect(bar).toHaveTextContent("正在重启本机服务");
    expect(screen.getByRole("button", { name: "正在重启…" })).toBeDisabled();
  });

  it("shows restart progress copy when confirming restart with active tasks", () => {
    render(
      <DesktopLocalSaveBar
        local={makeLocalState({
          confirmBusyCount: 2,
          configMutation: { isPending: true, mutate: vi.fn() } as unknown as DesktopLocalNodeState["configMutation"],
        })}
        writeLocked={false}
      />,
    );

    const bar = screen.getByTestId("desktop-local-save-bar");
    expect(bar).toHaveTextContent("正在重启本机服务");
    expect(screen.getByRole("button", { name: "正在重启…" })).toBeDisabled();
  });
});
