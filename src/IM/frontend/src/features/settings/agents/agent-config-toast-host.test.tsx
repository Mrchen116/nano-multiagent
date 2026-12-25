import { act, render, screen } from "@testing-library/react";
import { createMemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLanguage } from "../../../i18n";
import { createTestQueryClient, withDataRouter } from "../../../test/query-providers";
import type { UserStreamSubscriber } from "../../../realtime/user-stream";
import { AgentConfigToastHost } from "./agent-config-toast-host";
import { useAgentConfigToastStore } from "./agent-config-toast-store";

const stream = vi.hoisted(() => ({ subscribers: new Set<UserStreamSubscriber>() }));
vi.mock("../../../realtime/user-stream", () => ({
  retryUserStreamNow: vi.fn(),
  subscribeUserStream: (subscriber: UserStreamSubscriber) => {
    stream.subscribers.add(subscriber);
    return () => stream.subscribers.delete(subscriber);
  },
}));

function emitConfigUpdated(payload: Record<string, unknown>) {
  for (const subscriber of stream.subscribers) {
    subscriber.onEvent({ eventType: "agent.config.updated", payload });
  }
}

describe("AgentConfigToastHost settlement copy", () => {
  beforeEach(() => {
    setLanguage("zh");
    useAgentConfigToastStore.setState({
      toasts: [],
      activeView: null,
      lastOutcomesByOp: {},
      desktopContextByAgent: {},
    });
  });

  afterEach(() => {
    stream.subscribers.clear();
  });

  function renderHost() {
    const queryClient = createTestQueryClient();
    const router = createMemoryRouter(
      [{ path: "/chat", element: <AgentConfigToastHost /> }],
      { initialEntries: ["/chat"] },
    );
    return render(withDataRouter(queryClient, router));
  }

  it("omits device name on ordinary capability success while preserving agent and capability", async () => {
    useAgentConfigToastStore.getState().setDesktopContext("zen-1", {
      computerName: "MacBook-Air",
      desktopPermissions: {
        platform: "darwin",
        available: true,
        accessibility: false,
        screen_recording: true,
      },
    });
    renderHost();

    await act(async () => {
      emitConfigUpdated({
        agent_id: "zen-1",
        display_name: "禅",
        operation_id: "op-toast-dreaming",
        status: "committed",
        changed_keys: ["feature:dreaming"],
      });
    });

    const toast = await screen.findByTestId("agent-config-toast-op-toast-dreaming");
    expect(toast).toHaveClass("is-committed");
    expect(toast).toHaveTextContent("禅");
    expect(toast).toHaveTextContent("已生效");
    expect(toast).not.toHaveTextContent("MacBook-Air");
    expect(toast).not.toHaveTextContent("已同步到");
  });

  it("distinguishes allowed from ready and names the computer when computer_use lacks macOS permissions", async () => {
    const store = useAgentConfigToastStore.getState();
    store.setDesktopContext("zen-1", {
      computerName: "MacBook-Air",
      desktopPermissions: {
        platform: "darwin",
        available: true,
        accessibility: false,
        screen_recording: true,
      },
    });
    store.recordDesiredComputerUse("zen-1", true);
    renderHost();

    await act(async () => {
      emitConfigUpdated({
        agent_id: "zen-1",
        display_name: "禅",
        operation_id: "op-toast-cu-perm",
        status: "committed",
        changed_keys: ["feature:computer_use"],
      });
    });

    const toast = await screen.findByTestId("agent-config-toast-op-toast-cu-perm");
    expect(toast).toHaveClass("is-needs-permission");
    expect(toast).toHaveTextContent("禅 已允许「电脑操作」");
    expect(toast).toHaveTextContent("还需在 MacBook-Air 上为「Cua Driver」开启系统权限（辅助功能）");
  });

  it("uses plain green success without device name when computer_use is enabled and permissions are ready", async () => {
    const store = useAgentConfigToastStore.getState();
    store.setDesktopContext("zen-1", {
      computerName: "MacBook-Air",
      desktopPermissions: {
        platform: "darwin",
        available: true,
        accessibility: true,
        screen_recording: true,
      },
    });
    store.recordDesiredComputerUse("zen-1", true);
    renderHost();

    await act(async () => {
      emitConfigUpdated({
        agent_id: "zen-1",
        display_name: "禅",
        operation_id: "op-toast-cu-ready",
        status: "committed",
        changed_keys: ["feature:computer_use"],
      });
    });

    const toast = await screen.findByTestId("agent-config-toast-op-toast-cu-ready");
    expect(toast).toHaveClass("is-committed");
    expect(toast).toHaveTextContent("禅 的「电脑操作」已生效");
    expect(toast).not.toHaveTextContent("MacBook-Air");
  });
});
