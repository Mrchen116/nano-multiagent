import { expect, it } from "vitest";
import { projectCapabilities } from "../src/capabilities.js";
import type { NodeConfigurationFile } from "../src/configuration.js";
it("exposes selectable effort and native Workflow commands without a duplicate slash", () => {
  const catalog = {
    tools: [{ name: "workflow", description: "workflow" }, {name: "expense_summary", description: "Expenses", source_group: "workspace" as const, enabled: true}],
    skills: [
      {name: 'nano-ecosystem', description: '统一官方外部生态目录', source: 'builtin'},
      {name: 'nano-agent-creation', description: '仅主 PA 创建长期 Agent', source: 'builtin'},
      {name: 'nano-agent-management', description: 'PA 管理名下独立 Agent', source: 'builtin'},
      {name: 'conversation-skill-distiller', description: 'Legacy single-thread distiller', source: 'builtin'},
      {name: 'agent-private-skill', description: 'Agent private ecosystem skill', source: 'agent'},
      {name: 'other-skill', description: 'Optional', source: 'builtin'},
    ],
    workflows: [{ name: "saved", description: "Saved workflow" }],
  };
  const node = {
    llm: {
      default_model: "test",
      providers: [
        {
          name: "fixture",
          models: [{ name: "test", reasoning: { levels: ["low", "xhigh"] } }],
        },
      ],
    },
  } as NodeConfigurationFile;
  const agent = {
    agentId: "a",
    revision: "1",
    provider: "fixture",
    model: "test",
    toolAllowlist: ["workflow"],
  };
  const capabilities = projectCapabilities(catalog, node, agent);
  // SingleThread hides nano-ecosystem and keeps conversation-skill-distiller; non-PA hides PA-only default_on.
  expect(capabilities.skills.find(skill => skill.name === 'nano-ecosystem')).toBeUndefined();
  expect(capabilities.skills.find(skill => skill.name === 'conversation-skill-distiller')).toMatchObject({source_group: 'global', default_on: true});
  expect(capabilities.skills.find(skill => skill.name === 'nano-agent-creation')).toMatchObject({source_group: 'global', default_on: false});
  expect(capabilities.skills.find(skill => skill.name === 'nano-agent-management')).toMatchObject({source_group: 'global', default_on: false});
  expect(capabilities.skills.find(skill => skill.name === 'agent-private-skill')).toMatchObject({source_group: 'workspace', default_on: true});
  // Global non-PA enables nano-ecosystem, hides conversation-skill-distiller, keeps PA-only skills default_on=false.
  const globalCaps = projectCapabilities(catalog, node, {...agent, mode:'global'});
  expect(globalCaps.skills.find(skill => skill.name === 'nano-ecosystem')).toMatchObject({source_group: 'global', default_on: true});
  expect(globalCaps.skills.find(skill => skill.name === 'conversation-skill-distiller')).toBeUndefined();
  expect(globalCaps.skills.find(skill => skill.name === 'nano-agent-creation')?.default_on).toBe(false);
  expect(globalCaps.skills.find(skill => skill.name === 'nano-agent-management')?.default_on).toBe(false);
  // Node-level creation catalog defaults to Global: enables nano-ecosystem, hides conversation-skill-distiller.
  const nodeCaps = projectCapabilities(catalog, node);
  expect(nodeCaps.skills.find(skill => skill.name === 'nano-ecosystem')?.default_on).toBe(true);
  expect(nodeCaps.skills.find(skill => skill.name === 'conversation-skill-distiller')).toBeUndefined();
  expect(nodeCaps.skills.find(skill => skill.name === 'nano-agent-creation')?.default_on).toBe(false);
  expect(nodeCaps.skills.find(skill => skill.name === 'nano-agent-management')?.default_on).toBe(false);
  // PA root enables nano-ecosystem and PA-only skills, hides conversation-skill-distiller.
  const paCaps = projectCapabilities(catalog, node, {...agent, mode:'global', personal:{bindingId:'b',ownerId:'owner',conversationId:'dm',epoch:1}});
  expect(paCaps.skills.find(skill => skill.name === 'nano-ecosystem')?.default_on).toBe(true);
  expect(paCaps.skills.find(skill => skill.name === 'nano-agent-creation')?.default_on).toBe(true);
  expect(paCaps.skills.find(skill => skill.name === 'nano-agent-management')?.default_on).toBe(true);
  expect(paCaps.skills.find(skill => skill.name === 'conversation-skill-distiller')).toBeUndefined();
  expect(capabilities.skills.find(skill => skill.name === 'other-skill')).toMatchObject({source_group: 'global', default_on: true});
  expect(capabilities.tools.find(tool => tool.name === "expense_summary")).toMatchObject({source_group: "workspace", enabled: true, default_on: false});
  expect(capabilities.features.find(feature => feature.key === "intelligent_ui")).toMatchObject({default_on: true, requires: {features: [], tools: ["send_message", "skill"], skills: ["nano-interactive-ui"]}, available: false});
  const commands = capabilities.commands;
  expect(commands.map((command) => command.name)).toEqual([
    "new",
    "stop",
    "compact",
    "effort",
    "workflows",
    "config",
    "saved",
  ]);
  expect(
    commands.find((command) => command.name === "effort")?.description,
  ).toContain("ultracode");
  const disabled = projectCapabilities(catalog, node, {
    ...agent,
    toolAllowlist: [],
  }).commands;
  expect(disabled.map((command) => command.name)).toEqual([
    "new",
    "stop",
    "compact",
    "effort",
  ]);
  expect(
    disabled.find((command) => command.name === "effort")?.description,
  ).not.toContain("ultracode");
});

it("lists fork, Plan exit and Goal tools as individually selectable defaults without a feature", () => {
  const tools = ['subagent_fork', 'exit_plan_mode', 'create_goal', 'get_goal', 'update_goal'];
  const node = {llm: {default_model: 'test', providers: []}} as unknown as NodeConfigurationFile;
  const capabilities = projectCapabilities({tools: tools.map(name => ({name, description: name})), skills: []}, node,
    {agentId: 'a', revision: '1', provider: 'test', model: 'test', toolAllowlist: tools});
  expect(capabilities.features.some(feature => feature.key === 'dsh_goal')).toBe(false);
  expect(capabilities.tools.map(tool => tool.name)).toEqual(tools);
  expect(capabilities.tools.every(tool => tool.default_on === false)).toBe(true);
});


it('reports dependency resources independently from the selected allowlist', () => {
  const node = {llm: {default_model: 'test', providers: []}} as unknown as NodeConfigurationFile;
  const available = projectCapabilities({tools: ['send_message', 'skill'].map(name => ({name, description: name})), skills: [{name: 'nano-interactive-ui', description: 'UI'}]}, node,
    {agentId: 'a', revision: '1', provider: 'test', model: 'test', mode: 'global', toolAllowlist: []});
  expect(available.features.find(feature => feature.key === 'intelligent_ui')).toMatchObject({available: true});
  expect(available.features.find(feature => feature.key === 'task_graph')).toMatchObject({available: false});
  expect(available.fixed_tools).toContain('delegate_worker');
  expect(available.fixed_tools).toContain('read_worker');
});

it('hides retired memory controls without changing stored legacy tool choices and exposes plugin_management plus inspect tools', () => {
  const node = {llm:{default_model:'test',providers:[]}} as unknown as NodeConfigurationFile;
  const agent = {agentId:'a',revision:'1',provider:'test',model:'test',toolAllowlist:['memory','read']};
  const catalog = {
    tools:[
      ...['memory','read','memory_maintenance','plugin_manager','cordis_inspect_list','cordis_inspect_query'].map(name=>({name,description:name})),
      {name:'notes',description:'Notes',source_group:'workspace' as const,enabled:true,plugin_bundle:'dsh-agent-context',plugin_title:{zh:'上下文整理',en:'Context management'}},
    ],
    skills:[{name:'nano-plugin-development',description:'Plugin dev'}],
  };
  const projected = projectCapabilities(catalog,node,agent);
  expect(projected.tools.map(tool=>tool.name)).toEqual(['read','memory_maintenance','plugin_manager','cordis_inspect_list','cordis_inspect_query','notes']);
  expect(projected.tools.find(tool=>tool.name==='cordis_inspect_list')?.default_on).toBe(true);
  expect(projected.tools.find(tool=>tool.name==='notes')).toMatchObject({source_group:'workspace',plugin_bundle:'dsh-agent-context',plugin_title:{zh:'上下文整理',en:'Context management'}});
  expect(projected.features.find(feature=>feature.key==='plugin_management')).toMatchObject({default_on:true,available:true});
  expect(agent.toolAllowlist).toEqual(['memory','read']);
});

it('exposes proactive_planning and default_on nano-proactive-care for node and global catalogs while hiding both on single_thread', () => {
  const node = {llm: {default_model: 'test', providers: []}} as unknown as NodeConfigurationFile;
  const catalog = {
    tools: ['task_graph', 'schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit'].map(name => ({name, description: name})),
    skills: [{name: 'nano-proactive-care', description: 'Proactive care', source: 'builtin'}],
  };

  const nodeLevel = projectCapabilities(catalog, node);
  expect(nodeLevel.features.find(f => f.key === 'proactive_planning')).toMatchObject({
    modes: ['global'],
    default_on: true,
    available: true,
  });
  expect(nodeLevel.skills.find(s => s.name === 'nano-proactive-care')).toMatchObject({ default_on: true });

  const globalLevel = projectCapabilities(catalog, node, {
    agentId: 'g1', revision: '1', provider: 'test', model: 'test', mode: 'global',
  });
  expect(globalLevel.features.some(f => f.key === 'proactive_planning')).toBe(true);
  expect(globalLevel.skills.find(s => s.name === 'nano-proactive-care')).toMatchObject({ default_on: true });

  const singleThreadLevel = projectCapabilities(catalog, node, {
    agentId: 's1', revision: '1', provider: 'test', model: 'test', mode: 'single_thread',
  });
  expect(singleThreadLevel.features.some(f => f.key === 'proactive_planning')).toBe(false);
  expect(singleThreadLevel.skills.some(s => s.name === 'nano-proactive-care')).toBe(false);
});

it('projects computer_use feature as default_on=false with default_on=false nano-computer-use skill', () => {
  const node = { llm: { default_model: 'test', providers: [] } } as unknown as NodeConfigurationFile;
  const full = projectCapabilities(
    {
      tools: [{ name: 'computer_use', description: 'Computer control' }],
      skills: [{ name: 'nano-computer-use', description: 'Computer use guide', source: 'builtin' }],
    },
    node,
  );
  expect(full.features.find(f => f.key === 'computer_use')).toMatchObject({
    default_on: false,
    available: true,
    requires: { features: [], tools: ['computer_use'], skills: ['nano-computer-use'] },
  });
  expect(full.skills.find(s => s.name === 'nano-computer-use')).toMatchObject({ default_on: false, source_group: 'global' });

  const missingSkill = projectCapabilities(
    {
      tools: [{ name: 'computer_use', description: 'Computer control' }],
      skills: [],
    },
    node,
  );
  expect(missingSkill.features.find(f => f.key === 'computer_use')).toMatchObject({ default_on: false, available: false });
});

it('projects custom reasoning_efforts and runtime catalog model_reasoning fallback into models and /effort', () => {
  const node = {
    llm: {
      default_model: 'openai/o3',
      providers: [
        {
          name: 'openai',
          native: true,
          models: [{ name: 'openai/o3', id: 'o3' }],
        },
        {
          name: 'custom-anth',
          protocol: 'anthropic-messages' as const,
          base_url: 'https://claude.example',
          models: [{ name: 'custom-anth/claude-4', id: 'claude-4', reasoning_efforts: { off: null, low: 'low', high: 'max' } }],
        },
      ],
    },
  } as NodeConfigurationFile;

  const catalog = {
    tools: [],
    skills: [],
    model_reasoning: {
      'openai\u0000o3': { default: 'medium', levels: ['low', 'medium', 'high'] },
    },
  };

  const projected = projectCapabilities(catalog, node, {
    agentId: 'a1',
    revision: '1',
    provider: 'openai',
    model: 'o3',
    toolAllowlist: [],
  });
  expect(projected.models).toEqual([
    {
      name: 'openai/o3',
      provider: 'openai',
      display_name: 'o3',
      provider_display_name: 'openai',
      reasoning: { kind: 'selectable', default: 'medium', levels: ['low', 'medium', 'high'] },
    },
    {
      name: 'custom-anth/claude-4',
      provider: 'custom-anth',
      display_name: 'claude-4',
      provider_display_name: 'custom-anth',
      reasoning: { kind: 'selectable', default: 'high', levels: ['off', 'low', 'high'] },
    },
  ]);
  expect(projected.commands.find(c => c.name === 'effort')?.description).toContain('low, medium, high');

  const customAgent = projectCapabilities(catalog, node, {
    agentId: 'a2',
    revision: '1',
    provider: 'custom-anth',
    model: 'claude-4',
    toolAllowlist: [],
  });
  expect(customAgent.commands.find(c => c.name === 'effort')?.description).toContain('off, low, high');
});

it('forwards optional read-only desktop_permissions snapshot when provided', () => {
  const node = { llm: { default_model: 'test', providers: [] } } as unknown as NodeConfigurationFile;
  const projected = projectCapabilities(
    { tools: [], skills: [] },
    node,
    { agentId: 'a1', revision: '1', provider: 'test', model: 'test', toolAllowlist: [] },
    undefined,
    {
      platform: 'darwin',
      available: false,
      accessibility: false,
      screen_recording: true,
      message: 'Accessibility permission is required',
    },
  );
  expect(projected.desktop_permissions).toEqual({
    platform: 'darwin',
    available: false,
    accessibility: false,
    screen_recording: true,
    message: 'Accessibility permission is required',
  });
});
