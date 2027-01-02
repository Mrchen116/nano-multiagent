import { createTestQueryClient, withDataRouter } from "../../../test/query-providers";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter } from "react-router-dom";
import { featureDependencies } from "@nano/product-contracts/capabilities";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { setLanguage } from "../../../i18n";
import { TEST_ACCESS_TOKEN, TEST_AUTH_USER } from "../../../test/render-router";
import { useAuthStore } from "../../auth/auth-store";
import { AgentFeatureField } from "./agent-behavior-fields";
import { AgentDetailPage } from "./agent-detail-page";

let mockAvailable = true;
let mockDraftConfig: Record<string, unknown> = {};
const promptPreviewCalls: Array<Record<string, unknown>> = [];

vi.mock("../../../realtime/user-stream", () => ({ subscribeUserStream: () => () => undefined }));
vi.mock("./agents-rail-desktop", () => ({ AgentsRailDesktop: () => null }));
vi.mock("../../personal-agent/personal-agent-settings", () => ({ PersonalAgentSettings: () => null }));
vi.mock("../nodes/browser-pairing-section", () => ({
  BrowserPairingSection: ({ nodeId }: { nodeId: string }) => <div data-testid="mock-browser-pairing">pairing:{nodeId}</div>,
}));
vi.mock("../../chat/chat-api", () => ({ createConversation: vi.fn(async () => ({ id: "conv-1" })) }));
vi.mock("./agent-lifecycle", () => ({
  useAgentLifecycle: () => ({
    query: { data: { desired: "enabled", observed: "enabled", revision: 1, applied_revision: 1 }, isError: false },
    mutation: { isError: false, isPending: false },
  }),
  AgentLifecycleStatus: () => null,
  AgentLifecycleAction: () => null,
}));
vi.mock("./agent-deletion", () => ({
  useAgentDeletion: () => ({ query: { data: null, isError: false }, mutation: { isPending: false, isError: false, reset: () => {}, mutate: () => {} } }),
  AgentDeletionCard: () => null,
  AgentDeletionDialog: () => null,
  AgentDeletionControls: () => null,
  AgentDeletionStatus: () => null,
  deletionUnavailableReason: () => null,
}));

function buildCaps() {
  return {
    node_id: "node-1",
    node_name: "MacBook",
    node_status: "online" as const,
    model_options: [],
    platform_default_model: "gpt-5.4",
    inherited_approval_rules: "codex" as const,
    default_workspace_template: "/tmp/agents/{agent_id}",
    skills: [
      { name: "custom-skill", description: "Custom skill", default_on: true, source_group: "global" as const },
      ...(mockAvailable ? [{ name: "nano-computer-use", description: "Computer use guide", default_on: false, source_group: "global" as const }] : []),
    ],
    fixed_tools: [],
    tools: [
      { name: "read", description: "Read", default_on: true },
      ...(mockAvailable ? [{ name: "computer_use", description: "Computer use", default_on: false }] : []),
    ],
    features: featureDependencies
      .filter(f => ["computer_use", "heartbeat"].includes(f.key))
      .map(f => ({
        ...f,
        label_i18n: `feature.${f.key}.label`,
        help_i18n: `feature.${f.key}.help`,
        available: f.key === "computer_use" ? mockAvailable : true,
      })),
  };
}

vi.mock("./im-agent-config-api", async importOriginal => {
  const actual = await importOriginal<typeof import("./im-agent-config-api")>();
  return {
    ...actual,
    listNodes: vi.fn(async () => [{ node_id: "node-1", node_name: "MacBook", status: "online" }]),
    getAgentDetailState: vi.fn(async () => ({
      ready: true,
      liveCapabilities: true,
      pendingOperation: false,
      owningNode: { node_id: "node-1", node_name: "MacBook", status: "online" },
      config: { ...mockDraftConfig },
      capabilities: buildCaps(),
      display: { source: "current", captured_at: "2026-12-07T00:00:00Z", data: { derived_current: true, features: [], tools: [], skills: [] }, error: null },
    })),
    getAgentCapabilityUsage: vi.fn(async () => ({ checked_at: "2026-12-07T00:00:00Z", active_tasks: 0, active_schedules: 0, busy: [] })),
    getAgentSettingsSection: vi.fn(async () => ({ source: "current", captured_at: "2026-12-07T00:00:00Z", data: [], error: null })),
    promptPreview: vi.fn(async (_agentId: string, payload: Record<string, unknown>) => {
      promptPreviewCalls.push(payload);
      return "preview ok";
    }),
    getAgentRole: vi.fn(async () => ({ content: "", version: null })),
    updateAgentConfig: vi.fn(async (_id: string, payload: Record<string, unknown>) => ({ ...mockDraftConfig, ...payload, profile_version: 2 })),
  };
});

beforeEach(() => {
  setLanguage("zh");
  useAuthStore.setState({ user: TEST_AUTH_USER, accessToken: TEST_ACCESS_TOKEN, hydrated: true });
  mockAvailable = true;
  promptPreviewCalls.length = 0;
  mockDraftConfig = {
    agent_id: "agent-cu-1",
    owner_id: TEST_AUTH_USER.owner_id,
    display_name: "Helper",
    description: "",
    node_id: "node-1",
    node_name: "MacBook",
    node_status: "online",
    work_mode: "global",
    collaboration_scope: "team",
    default_model: "gpt-5.4",
    model_fallbacks: [],
    reasoning_effort: null,
    approval_mode: null,
    workspace_root: "/tmp/helper",
    profile_version: 1,
    updated_at: "2026-12-07T00:00:00Z",
    features: { computer_use: false, heartbeat: false },
    tool_allowlist: ["read"],
    skills: [],
    skills_selection_mode: "explicit_denylist",
  };
});

describe("computer_use feature UI", () => {
  it("renders unavailable notice and locks enabling while still allowing turning off", () => {
    const onToggle = vi.fn();
    const unavailableFeature = {
      key: "computer_use",
      label_i18n: "feature.computer_use.label",
      help_i18n: "feature.computer_use.help",
      default_on: false,
      available: false,
      requires: { features: [], tools: ["computer_use"], skills: ["nano-computer-use"] },
    };
    const { rerender } = render(
      <AgentFeatureField features={[unavailableFeature]} enabled={{ computer_use: false }} capabilitiesKnown onToggle={onToggle} />,
    );
    const checkbox = screen.getByRole("checkbox") as HTMLInputElement;
    expect(checkbox.disabled).toBe(true);
    expect(document.querySelector('[data-feature-unavailable="computer_use"]')).not.toBeNull();

    rerender(
      <AgentFeatureField features={[unavailableFeature]} enabled={{ computer_use: true }} capabilitiesKnown onToggle={onToggle} />,
    );
    expect((screen.getByRole("checkbox") as HTMLInputElement).disabled).toBe(false);
  });

  it("hides nano-computer-use and pairing card when off, and shows pairing card outside the 2-col features grid when enabled", async () => {
    const user = userEvent.setup();
    const router = createMemoryRouter([{ path: "/settings/agents/:agentId", element: <AgentDetailPage /> }], {
      initialEntries: ["/settings/agents/agent-cu-1?view=abilities"],
    });
    render(withDataRouter(createTestQueryClient(), router));

    const cuCheckbox = await waitFor(() => {
      const el = document.querySelector<HTMLInputElement>('[data-feature-key="computer_use"]');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(cuCheckbox.checked).toBe(false);
    expect(screen.queryByTestId("mock-browser-pairing")).toBeNull();
    await user.click(screen.getByRole("button", {name:"管理技能"}));
    expect(screen.queryByText("nano-computer-use")).toBeNull();

    await user.click(cuCheckbox);
    await waitFor(() => expect(cuCheckbox.checked).toBe(true));
    const pairing = await screen.findByTestId("mock-browser-pairing");
    // Must sit outside `.im-settings-features` 2-col grid so it spans full width.
    expect(pairing.closest(".im-settings-features")).toBeNull();
    expect(screen.getByText("nano-computer-use")).toBeInTheDocument();
  });

  it("infers computer_use on and shows pairing card before saving for legacy agents with computer_use tool", async () => {
    mockDraftConfig = {
      ...mockDraftConfig,
      features: { heartbeat: false },
      tool_allowlist: ["read", "computer_use"],
      skills: ["custom-skill"],
      skills_selection_mode: "explicit_denylist",
    };
    const router = createMemoryRouter([{ path: "/settings/agents/:agentId", element: <AgentDetailPage /> }], {
      initialEntries: ["/settings/agents/agent-cu-1?view=abilities"],
    });
    render(withDataRouter(createTestQueryClient(), router));

    const cuCheckbox = await waitFor(() => {
      const el = document.querySelector<HTMLInputElement>('[data-feature-key="computer_use"]');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(cuCheckbox.checked).toBe(true);
    await userEvent.click(screen.getByRole("button", {name:"管理技能"}));
    expect(await screen.findByTestId("mock-browser-pairing")).toBeInTheDocument();
    expect(screen.getByText("nano-computer-use")).toBeInTheDocument();
  });
});
