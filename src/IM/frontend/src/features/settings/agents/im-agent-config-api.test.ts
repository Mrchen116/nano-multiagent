import { describe, it, expect, vi, beforeEach } from "vitest";

import { authFetch } from "../../auth/auth-fetch";
import {
  createAgentChannel,
  getAgentConfigRequestDetail,
  isConfigApplyPendingError,
  createNodeAgent,
  deleteAgentChannel,
  getAgentConfig,
  getAgentSkillsUsage,
  listAgentChannels,
  listNodes,
  nodePromptPreview,
  reconnectAgentChannel,
  retryAgentChannelRemoval,
  normalizeAgentConfigResponse,
  normalizeModelOptions,
  updateAgentConfig,
  updateAgentChannel,
} from "./im-agent-config-api";

vi.mock("../../auth/auth-fetch", () => ({
  authFetch: vi.fn(),
}));

const BASE_RAW = {
  agent_id: "a1",
  owner_id: "o1",
  node_id: null,
  display_name: "Test",
  description: "",
  skills: [],
  tool_allowlist: [],
  collaboration_scope: "team" as const,
  default_model: null,
  reasoning_effort: null,
  workspace_root: "/tmp/ws",
  workspace_is_default: true,
  profile_version: 1,
  updated_at: null,
  features: {},
  heartbeat_json: null,
};

describe("normalizeAgentConfigResponse heartbeat cadence", () => {
  it.each([
    [{ every: "10m" }, { every: "10m" }],
    [
      { every: "1h", active_hours: { start: "09:00", end: "22:00" } },
      { every: "1h", active_hours: { start: "09:00", end: "22:00" } },
    ],
    [{ enabled: true, every: "30m" }, { every: "30m" }],
  ])("normalizes stored %o to cadence %o", (stored, expected) => {
    const result = normalizeAgentConfigResponse({
      ...BASE_RAW,
      heartbeat_json: JSON.stringify(stored),
    });

    expect(result.heartbeat).toEqual(expected);
  });

  it.each([
    ["null", BASE_RAW],
    ["absent", (({ heartbeat_json: _, ...raw }) => raw)(BASE_RAW)],
    ["enable-only", { ...BASE_RAW, heartbeat_json: JSON.stringify({ enabled: true }) }],
  ])("leaves heartbeat undefined when cadence is %s", (_case, raw) => {
    expect(normalizeAgentConfigResponse(raw).heartbeat).toBeUndefined();
  });
});

describe("normalizeAgentConfigResponse model fallbacks", () => {
  it("defaults a missing list to empty", () => {
    expect(normalizeAgentConfigResponse(BASE_RAW).model_fallbacks).toEqual([]);
  });

  it("keeps a saved ordered list", () => {
    expect(
      normalizeAgentConfigResponse({ ...BASE_RAW, model_fallbacks: ["backup", "third"] }).model_fallbacks,
    ).toEqual(["backup", "third"]);
  });
});

describe("normalizeAgentConfigResponse legacy skill selection", () => {
  it("maps absent mode with empty skills to default discovery", () => {
    expect(normalizeAgentConfigResponse(BASE_RAW).skills_selection_mode).toBe(
      "default_discovery",
    );
  });

  it("maps absent mode with names to an explicit allowlist", () => {
    expect(
      normalizeAgentConfigResponse({ ...BASE_RAW, skills: ["plan"] })
        .skills_selection_mode,
    ).toBe("explicit_allowlist");
  });

  it("maps null mirror modes from the legacy skill list", () => {
    expect(
      normalizeAgentConfigResponse({
        ...BASE_RAW,
        skills_selection_mode: null,
      }).skills_selection_mode,
    ).toBe("default_discovery");
    expect(
      normalizeAgentConfigResponse({
        ...BASE_RAW,
        skills: ["plan"],
        skills_selection_mode: null,
      }).skills_selection_mode,
    ).toBe("explicit_allowlist");
  });
});

describe("normalizeModelOptions reasoning descriptors", () => {
  it("keeps valid public descriptors and drops malformed descriptors safely", () => {
    expect(normalizeModelOptions({
      model_options: [
        {
          name: "selectable",
          provider: "provider-a",
          display_name: "Shared model",
          provider_display_name: "Team API",
          reasoning: { kind: "selectable", default: "high", levels: ["low", "high", "high", ""] },
        },
        { name: "fixed", provider: "provider-b", reasoning: { kind: "fixed" } },
        {
          name: "malformed",
          provider: "provider-c",
          reasoning: { kind: "selectable", default: "max", levels: ["low"] },
        },
      ],
    })).toEqual([
      {
        name: "selectable",
        provider: "provider-a",
        display_name: "Shared model",
        provider_display_name: "Team API",
        reasoning: { kind: "selectable", default: "high", levels: ["low", "high"] },
      },
      { name: "fixed", provider: "provider-b", reasoning: { kind: "fixed" } },
      { name: "malformed", provider: "provider-c" },
    ]);
  });
});

describe("getAgentConfig source selection", () => {
  const mockedFetch = vi.mocked(authFetch);

  beforeEach(() => {
    mockedFetch.mockReset();
    mockedFetch.mockResolvedValue(
      new Response(JSON.stringify(BASE_RAW), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
  });

  it("defaults to the mirror source", async () => {
    await getAgentConfig("a1");
    expect(mockedFetch).toHaveBeenCalledWith(
      "/im/v1/agents/a1/config?source=mirror",
      expect.objectContaining({method:"GET"}),
    );
  });

  it("requests the live source when asked", async () => {
    await getAgentConfig("a1", "live");
    expect(mockedFetch).toHaveBeenCalledWith(
      "/im/v1/agents/a1/config?source=live",
      expect.objectContaining({method:"GET"}),
    );
  });
});

describe("workspace creation transport", () => {
  const mockedFetch = vi.mocked(authFetch);

  beforeEach(() => mockedFetch.mockReset());

  it("rejects an invalid included creation catalog before publishing it to the creation cache", async () => {
    const signal = new AbortController().signal;
    const publish = vi.fn();
    mockedFetch.mockResolvedValue(Response.json([{node_id:"studio",owner_id:"owner",node_name:"Studio",status:"online",
      last_heartbeat_at:"now",agent_count:1,version:"test",relay_enabled:true,reporting_enabled:true,alias:null,last_error:null,
      creation_capabilities:{node_id:"studio",models:"renamed",skills:[],tools:[],features:[],fixed_tools:[],inherited_approval_rules:null,platform_default_model:null},
    }]));
    await expect(listNodes(publish,signal)).rejects.toThrow();
    expect(mockedFetch).toHaveBeenCalledWith("/im/v1/nodes?include=creation_capabilities",{method:"GET",signal});
    expect(publish).not.toHaveBeenCalled();
  });

  it("sends the selected node and confirmed creation settings through the product request", async () => {
    const config = {agent_id:"new",owner_id:"owner",display_name:"New agent",description:"",skills:["selected"],
      tool_allowlist:["tool"],collaboration_scope:"team" as const,default_model:"model-a",reasoning_effort:null,
      workspace_root:null,confirm_existing_workspace:false,features:{dreaming:false},work_mode:"global" as const};
    mockedFetch.mockResolvedValue(Response.json({...BASE_RAW,...config,node_id:"Studio/one"}));
    expect(await createNodeAgent("Studio/one",config)).toMatchObject({agent_id:"new",node_id:"Studio/one"});
    const [path,init]=mockedFetch.mock.calls[0]!;
    expect(path).toBe("/im/v1/nodes/Studio%2Fone/agents");
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("content-type")).toBe("application/json");
    expect(JSON.parse(String(init?.body))).toEqual(config);
  });

  it("preserves stable workspace error fields for UI branching", async () => {
    mockedFetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          code: "workspace_already_assigned",
          detail: "Workspace is already assigned.",
          agent_id: "agent-owner",
        }),
        { status: 409, headers: { "Content-Type": "application/json" } },
      ),
    );

    await expect(
      createNodeAgent("node-1", {
        agent_id: "agent-new",
        owner_id: "",
        display_name: "New",
        description: "",
        skills: [],
        tool_allowlist: [],
        collaboration_scope: "team",
        default_model: null,
        reasoning_effort: null,
        workspace_root: "/srv/shared",
        confirm_existing_workspace: false,
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: "workspace_already_assigned",
      detail: "Workspace is already assigned.",
      agentId: "agent-owner",
    });
  });

  it("forwards node-owned workspace preview intent", async () => {
    mockedFetch.mockResolvedValue(
      new Response(JSON.stringify({ prompt: "preview", section_count: 1 }), { status: 200 }),
    );

    await nodePromptPreview("node-1", {
      features: {},
      workspace_mode: "custom",
      workspace_root: "/srv/agent-new",
      agent_id_hint: "agent-new",
    });

    const body = JSON.parse(
      String((mockedFetch.mock.calls.at(-1)?.[1] as RequestInit).body),
    );
    expect(body).toMatchObject({
      workspace_mode: "custom",
      workspace_root: "/srv/agent-new",
      agent_id_hint: "agent-new",
    });
  });
});

describe("Agent configuration response errors", () => {
  it("does not expose proxy HTML as a configuration error", async () => {
    vi.mocked(authFetch).mockResolvedValue(new Response('<!DOCTYPE html><html>Cloudflare private diagnostics</html>', {
      status: 502, headers: { "Content-Type": "text/html" },
    }));
    const error = await getAgentConfig("a1").catch(error => error);
    expect(error.status).toBe(502);
    expect(getAgentConfigRequestDetail(error)).not.toMatch(/html|Cloudflare|private diagnostics/i);
    expect(getAgentConfigRequestDetail(error)).toContain("502");
  });

  it("recognizes a structured pending receipt without displaying serialized JSON", async () => {
    vi.mocked(authFetch).mockResolvedValue(new Response(JSON.stringify({ detail: {
      code: "config_apply_pending", message: "Configuration application is still being confirmed.",
    } }), { status: 503, headers: { "Content-Type": "application/json" } }));
    const error = await getAgentConfig("a1").catch(error => error);
    expect(isConfigApplyPendingError(error)).toBe(true);
    expect(error.code).toBe("config_apply_pending");
    expect(error.detail).toBe("Configuration application is still being confirmed.");
  });
});

describe("updateAgentConfig public prompt shape", () => {
  const mockedFetch = vi.mocked(authFetch);

  it("sends configuration without role or retired prompt fields", async () => {
    mockedFetch.mockResolvedValue(
      new Response(JSON.stringify(BASE_RAW), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    await updateAgentConfig("a1", {
      profile_version: 1,
      display_name: "Test",
      description: "",
      skills: [],
      tool_allowlist: [],
      collaboration_scope: "team",
      default_model: null,
      reasoning_effort: "high",
    });

    const options = mockedFetch.mock.calls.at(-1)?.[1] as RequestInit;
    const body = JSON.parse(String(options.body)) as Record<string, unknown>;
    expect(body).not.toHaveProperty("custom_prompt");
    expect(body).not.toHaveProperty("initial_role");
    expect(body.reasoning_effort).toBe("high");
    expect(body).not.toHaveProperty("system_prompt");
  });
});

describe("getAgentSkillsUsage", () => {
  const mockedFetch = vi.mocked(authFetch);

  beforeEach(() => {
    mockedFetch.mockReset();
  });

  it("requests the agent skills usage endpoint and preserves dashboard fields", async () => {
    mockedFetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          agent_id: "a1",
          node_id: "node-1",
          node_online: true,
          statistics_since: null, period_start:"2026-06-03", period_end:"2026-07-02",
          skills: [
            {
              skill_id: "deploy-check", statistics_since:null,
              name: "deploy-check",
              source: "F3",
              state: "active",
              use_count: 3,
              last_used_at: "2026-07-02T10:00:00Z",
              recent_call_keys: ["s1:tc1"],
              trend_buckets: [0, 0, 1],
            },
          ],
          heatmap_data: [0, 1, 2],
          health: {
            created_auto_total: 2,
            active_auto_total: 1,
            used_auto_total: 1,
          },
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      ),
    );

    const usage = await getAgentSkillsUsage("a1");

    expect(mockedFetch).toHaveBeenCalledWith(
      "/im/v1/agents/a1/skills/usage",
      expect.objectContaining({method:"GET"}),
    );
    expect(usage.skills[0].name).toBe("deploy-check");
    expect(usage.skills[0].use_count).toBe(3);
    expect(usage.heatmap_data).toEqual([0, 1, 2]);
    expect(usage.health.created_auto_total).toBe(2);
  });
});

const channelResponse = {
      channel_id: "channel-1",
      provider: "feishu",
      enabled: true,
      config: { app_id: "cli_test" },
      secret_configured: true,
      channel_revision: 1,
      sync_state: "pending",
      observed: null, apply_error: null,
      updated_at: "2026-07-15T06:31:00Z",
    };
const removalResponse = {resource_type:"removal",channel_id:"channel-1",provider:"feishu",display_config:{app_id_suffix:"test"},deletion_manifest_revision:2,apply_state:"pending",apply_error:null,created_at:"2026-07-15T06:31:00Z"};

describe("agent channel API", () => {
  const mockedFetch = vi.mocked(authFetch);

  beforeEach(() => mockedFetch.mockReset());

  it("uses authenticated channel lifecycle resources", async () => {
    mockedFetch
      .mockResolvedValueOnce(new Response(JSON.stringify([channelResponse]), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(channelResponse), { status: 201 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(channelResponse), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(channelResponse)))
      .mockImplementation(() => Promise.resolve(new Response(JSON.stringify(removalResponse))));

    await expect(listAgentChannels("agent/a")).resolves.toEqual([channelResponse]);
    const createPayload = {
      provider: "feishu",
      enabled: true,
      config: { app_id: "cli_test" },
      credentials: { mode: "replace" as const, app_secret: "new-secret" },
    };
    await createAgentChannel("agent/a", createPayload);
    const updatePayload = {
      channel_revision: 1,
      enabled: true,
      config: { app_id: "cli_test" },
      credentials: { mode: "keep" as const },
    };
    await updateAgentChannel("agent/a", "channel/1", updatePayload);
    await reconnectAgentChannel("agent/a", "channel/1");
    await deleteAgentChannel("agent/a", "channel/1", 1);
    await retryAgentChannelRemoval("agent/a", "channel/1");
    expect(JSON.parse(String(mockedFetch.mock.calls[1][1]?.body))).toEqual(createPayload);
    expect(JSON.parse(String(mockedFetch.mock.calls[2][1]?.body))).toEqual(updatePayload);

    expect(mockedFetch).toHaveBeenNthCalledWith(1, "/im/v1/agents/agent%2Fa/channels", expect.anything());
    expect(mockedFetch).toHaveBeenNthCalledWith(
      2,
      "/im/v1/agents/agent%2Fa/channels",
      expect.objectContaining({ method: "POST" }),
    );
    expect(mockedFetch).toHaveBeenNthCalledWith(
      3,
      "/im/v1/agents/agent%2Fa/channels/channel%2F1",
      expect.objectContaining({ method: "PATCH" }),
    );
    expect(mockedFetch).toHaveBeenNthCalledWith(
      4,
      "/im/v1/agents/agent%2Fa/channels/channel%2F1/actions/reconnect",
      expect.objectContaining({ method: "POST" }),
    );
    expect(mockedFetch).toHaveBeenNthCalledWith(
      5,
      "/im/v1/agents/agent%2Fa/channels/channel%2F1?channel_revision=1",
      expect.objectContaining({ method: "DELETE" }),
    );
    expect(mockedFetch).toHaveBeenNthCalledWith(
      6,
      "/im/v1/agents/agent%2Fa/channel-removals/channel%2F1/actions/retry",
      expect.objectContaining({ method: "POST" }),
    );
  });
});

it("preserves structured capability blocks for draft recovery", async () => {
  const blocks = [{ code: "active_tasks", target: {kind: "feature", name: "task_graph"} }];
  vi.mocked(authFetch).mockResolvedValueOnce(new Response(JSON.stringify({ detail: { code: "active_tasks", message: "Tasks still need this capability", blocks } }), { status: 409 }));
  await expect(updateAgentConfig("a1", { ...BASE_RAW, features: {task_graph: false} } as never)).rejects.toMatchObject({ code: "active_tasks", blocks });
});

it("does not declare a JSON body for bodyless channel actions", async () => {
  vi.mocked(authFetch).mockReset().mockResolvedValueOnce(new Response(JSON.stringify(channelResponse)))
    .mockImplementation(async () => new Response(JSON.stringify(removalResponse)));
  await reconnectAgentChannel("a1", "c1");
  await deleteAgentChannel("a1", "c1", 1);
  await retryAgentChannelRemoval("a1", "c1");
  for (const [, init] of vi.mocked(authFetch).mock.calls.slice(-3)) {
    expect(init?.body).toBeUndefined();
    expect(new Headers(init?.headers).has("content-type")).toBe(false);
  }
});


it("normalizes retired settings while preserving ordinary Skill choices", () => {
  const config = normalizeAgentConfigResponse({...BASE_RAW, skills:["skill-creator","other"],skills_selection_mode:"explicit_denylist",features:{dreaming:false,memory_curation:false,skill_creation:false,heartbeat:true}});
  expect(config.skills).toEqual(["other"]);
  expect(config.skills_selection_mode).toBe("explicit_denylist");
  expect(config.features).toEqual({dreaming:false,heartbeat:true});
});
