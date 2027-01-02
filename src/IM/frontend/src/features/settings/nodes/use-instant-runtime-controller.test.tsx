import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as desktopApi from "../../../desktop/desktop-api";
import { setDesktopBootContextForTest } from "../../../desktop/desktop-context";
import { DesktopLocalComputerCard } from "../../../desktop/desktop-local-computer-card";
import { setLanguage } from "../../../i18n";
import { TEST_AUTH_USER } from "../../../test/render-router";
import { useAuthStore } from "../../auth/auth-store";

type InspectSnapshot = Awaited<ReturnType<typeof desktopApi.inspectDesktopLocalNode>>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeInspect(enabled: ("dsh" | "codex")[], approval: string | null): InspectSnapshot {
  return {
    ownership: "managed_online",
    node_name: "My Mac",
    node_id: "node-1",
    owner_id: "owner-1",
    desktop_managed: true,
    running: true,
    ready: true,
    connected: true,
    active_tasks: 0,
    version: "source",
    autostart: true,
    worker_runtime: enabled[0] ?? "dsh",
    worker_runtimes: enabled,
    workers: [
      {
        runtime: "dsh",
        available: true,
        resolved_path: "/usr/local/bin/node",
        detail: "Ready",
        model_probe_status: "ready",
        default_model: "deepseek:chat",
        models: [{ id: "deepseek:chat", is_default: true }],
        checked_at: null,
      },
      {
        runtime: "codex",
        available: true,
        resolved_path: "/usr/local/bin/codex",
        detail: "Ready",
        model_probe_status: "ready",
        default_model: "gpt-5.4",
        models: [{ id: "gpt-5.4", is_default: true }],
        checked_at: null,
      },
    ],
    proxy: { enabled: false, url: "", no_proxy: "localhost,127.0.0.1,::1" },
    tool_approval_model: approval,
    registered_models: [{ name: "deepseek:chat", display_name: "DeepSeek Chat" }],
    environment: [{ key: "KEEP_ME", value: "1" }],
    agents: [],
    logs: [],
  };
}

const proxySnapshot: desktopApi.DesktopNetworkProxySnapshot = {
  revision: 1,
  mode: "system",
  manual: { url: "", no_proxy: "localhost,127.0.0.1,::1", has_password: false },
  system_observed: {
    enabled: false,
    http_url: null,
    https_url: null,
    socks_url: null,
    bypass_list: "",
    pac_detected: false,
    active_origin: null,
    has_saved_password: false,
  },
  effective: { route: "direct", display_url: null, protocol: null },
  auth_required: null,
};

function renderDesktopCard() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <DesktopLocalComputerCard
          nodes={[]}
          onSaveAlias={async () => {}}
          aliasSaving={false}
          aliasError={false}
          onResetAliasError={() => {}}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("useInstantRuntimeController sibling reconciliation & error localization guards (F-01 / F-02)", () => {
  beforeEach(() => {
    setLanguage("zh");
    useAuthStore.getState().setSession({
      access_token: "tok",
      user: { ...TEST_AUTH_USER, is_company_admin: true, membership_status: "active" },
    });
    setDesktopBootContextForTest({
      imOrigin: "https://im.example.test",
      contextEpoch: 1,
      platform: "darwin-arm64",
      shellProtocol: 17,
      workspaceMode: "remote",
    });
    vi.spyOn(desktopApi, "getDesktopNetworkProxy").mockResolvedValue(proxySnapshot);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setDesktopBootContextForTest(undefined);
  });

  it("F-01: releases sibling reconciling lock when a concurrent orthogonal mutation fails with a definite rejection and allows manual Recheck", async () => {
    const user = userEvent.setup();
    const heldInspect = deferred<InspectSnapshot>();

    vi.spyOn(desktopApi, "inspectDesktopLocalNode")
      .mockResolvedValueOnce(makeInspect(["dsh"], null))
      .mockImplementationOnce(() => heldInspect.promise)
      .mockResolvedValueOnce(makeInspect(["dsh"], "deepseek:chat"));

    vi.spyOn(desktopApi, "saveDesktopLocalNodeConfig")
      .mockRejectedValueOnce(
        new desktopApi.DesktopApiError(503, "Bridge receipt lost", "runtime_settings_bridge_receipt_lost"),
      )
      .mockRejectedValueOnce(
        new desktopApi.DesktopApiError(422, "Invalid worker runtimes", "invalid_worker_runtimes"),
      );

    renderDesktopCard();
    const guardrailCard = await screen.findByTestId("desktop-guardrail-model-section");
    const select = within(guardrailCard).getByLabelText("安全审核模型");
    await user.selectOptions(select, "deepseek:chat");

    // Guardrail is now uncertain + reconciling.
    await waitFor(() => expect(select).toBeDisabled());

    // User toggles Codex BEFORE heldInspect resolves, and Codex returns definite 422 rejection.
    const codexSwitch = screen.getByRole("switch", { name: "Codex" });
    await user.click(codexSwitch);
    await screen.findByTestId("desktop-engine-save-error");

    // Guardrail MUST NOT remain deadlocked in reconciling=true; its Recheck button must be clickable.
    const recheckBtn = await within(guardrailCard).findByTestId("guardrail-recheck-btn");
    await waitFor(() => expect(recheckBtn).toBeEnabled());
    expect(select).toBeEnabled();

    // Resolving the cancelled stale inspect has no effect; clicking manual Recheck recovers cleanly.
    heldInspect.resolve(makeInspect(["dsh"], null));
    await user.click(recheckBtn);
    await waitFor(() => expect(within(guardrailCard).queryByTestId("guardrail-save-error")).not.toBeInTheDocument());
    expect(select).toHaveValue("deepseek:chat");
  });

  it("F-01b: concurrent manual Recheck on both uncertain slots never deadlocks the first slot and reconciles both on success", async () => {
    const user = userEvent.setup();
    const heldFirstRecheck = deferred<InspectSnapshot>();

    vi.spyOn(desktopApi, "inspectDesktopLocalNode")
      .mockResolvedValueOnce(makeInspect(["dsh"], null))
      // Auto-recheck after guardrail 503 fails -> guardrail stays uncertain with Recheck button
      .mockRejectedValueOnce(new TypeError("offline-1"))
      // Auto-recheck after Codex 503 fails -> engines stays uncertain with Recheck button
      .mockRejectedValueOnce(new TypeError("offline-2"))
      // Manual Recheck #1 (guardrail) hangs
      .mockImplementationOnce(() => heldFirstRecheck.promise)
      // Manual Recheck #2 (engines) succeeds with both committed
      .mockResolvedValueOnce(makeInspect(["dsh", "codex"], "deepseek:chat"));

    vi.spyOn(desktopApi, "saveDesktopLocalNodeConfig")
      .mockRejectedValueOnce(
        new desktopApi.DesktopApiError(503, "Bridge receipt lost", "runtime_settings_bridge_receipt_lost"),
      )
      .mockRejectedValueOnce(
        new desktopApi.DesktopApiError(503, "Bridge receipt lost", "runtime_settings_bridge_receipt_lost"),
      );

    renderDesktopCard();
    const guardrailCard = await screen.findByTestId("desktop-guardrail-model-section");
    await user.selectOptions(within(guardrailCard).getByLabelText("安全审核模型"), "deepseek:chat");
    const guardrailRecheck = await within(guardrailCard).findByTestId("guardrail-recheck-btn");
    await waitFor(() => expect(guardrailRecheck).toBeEnabled());

    await user.click(screen.getByRole("switch", { name: "Codex" }));
    const engineRecheck = await screen.findByTestId("desktop-engine-recheck-btn");
    await waitFor(() => expect(engineRecheck).toBeEnabled());

    // Click Recheck on guardrail (hangs), then immediately click Recheck on engines (succeeds).
    await user.click(guardrailRecheck);
    await user.click(engineRecheck);

    // Both uncertain banners clear cleanly; neither slot is stuck in reconciling=true.
    await waitFor(() => {
      expect(screen.queryByTestId("desktop-engine-save-error")).not.toBeInTheDocument();
      expect(within(guardrailCard).queryByTestId("guardrail-save-error")).not.toBeInTheDocument();
    });
    expect(within(guardrailCard).getByLabelText("安全审核模型")).toBeEnabled();
    expect(screen.getByRole("switch", { name: "Codex" })).toHaveAttribute("aria-checked", "true");
    heldFirstRecheck.resolve(makeInspect(["dsh"], null));
  });

  it("F-02: Desktop sibling not-applied reconciliation shows localized Chinese copy and never leaks raw 'not_applied'", async () => {
    const user = userEvent.setup();
    const heldInspect = deferred<InspectSnapshot>();

    vi.spyOn(desktopApi, "inspectDesktopLocalNode")
      .mockResolvedValueOnce(makeInspect(["dsh"], null))
      .mockImplementationOnce(() => heldInspect.promise);

    vi.spyOn(desktopApi, "saveDesktopLocalNodeConfig")
      // 1. Guardrail fails with 503 receipt_lost and did NOT actually commit on host (still null).
      .mockRejectedValueOnce(
        new desktopApi.DesktopApiError(503, "Bridge receipt lost", "runtime_settings_bridge_receipt_lost"),
      )
      // 2. Concurrent Codex toggle succeeds and returns authoritative snapshot with tool_approval_model=null.
      .mockResolvedValueOnce({ ...makeInspect(["dsh", "codex"], null), restarted: false });

    renderDesktopCard();
    const guardrailCard = await screen.findByTestId("desktop-guardrail-model-section");
    await user.selectOptions(within(guardrailCard).getByLabelText("安全审核模型"), "deepseek:chat");
    await within(guardrailCard).findByTestId("guardrail-save-error");

    await user.click(screen.getByRole("switch", { name: "Codex" }));
    const errorBanner = await within(guardrailCard).findByTestId("guardrail-save-error");
    await waitFor(() => expect(errorBanner).toHaveTextContent(/修改未生效/));
    expect(errorBanner.textContent).not.toContain("not_applied");
    expect(within(guardrailCard).getByLabelText("安全审核模型")).toBeEnabled();
    heldInspect.resolve(makeInspect(["dsh"], null));
  });
});
