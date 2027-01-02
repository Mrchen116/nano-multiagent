import { describe, expect, it, vi } from 'vitest';
import { crewdenTool } from '@nano/product-contracts/capabilities';
import { taskHttp } from '@nano/product-contracts/im-task-http';
import { TASK_MODES, TASK_STATUSES, TASK_WAIT_KINDS } from '@nano/product-contracts/task-graphs';
import type { AgentConfiguration } from '@nano/product-contracts';
import { cliMainCatalogToolsForConfig, cliMainToolsForConfig } from '../src/runtime/catalog-inspector.js';
import { SecretRedactionCore } from '../src/credentials/redaction-core.js';
import { HostMcpGateway, type HostMcpGatewayOptions } from '../src/mcp/host-gateway.js';

function fixture(options: Partial<HostMcpGatewayOptions> = {}) {
  const onProductCall = vi.fn<HostMcpGatewayOptions['onProductCall']>().mockResolvedValue({ ok: true });
  const onToolTrace = vi.fn();
  const turn: ReturnType<HostMcpGatewayOptions['getActiveTurn']> = {
    turnId: 't', sessionId: 's', conversationId: 'c1', inputSource: 'user', interactive: true,
    isExternalEvent: false, hasDirectOwnerRequest: true, unattendedFallback: 'deny', ownerRequestRefs: new Set(),
  };
  const gateway = new HostMcpGateway({
    agentId: 'pa', sessionId: 's', mode: 'global', personal: true, agentHome: '.', workspace: '.',
    isToolAllowed: () => true, getActiveTurn: () => turn, requestHumanApproval: async () => 'rejected',
    redaction: new SecretRedactionCore(), onProductCall, onToolTrace, ...options,
  });
  const tools = gateway.listHostTools();
  const call = (name: string, args: Record<string, unknown>) =>
    gateway.dispatchToolCall(name, args, 'call1', new AbortController().signal);
  return { tools, call, onProductCall, onToolTrace, turn };
}

it('rejects host calls after the owning turn has ended', async () => {
  const {call, onProductCall} = fixture({getActiveTurn: () => undefined});
  expect(await call('task_graph', {action: 'list'})).toMatchObject({isError: true});
  expect(onProductCall).not.toHaveBeenCalled();
});

it('dispatches crewden only for an enabled main PA and a current request', async () => {
  const args = { action: 'request', operation: 'chat.set_preferences', source_message_id: 'm1', request_key: 'k1', args: { target: 'c1', pinned: true } };
  const pa = fixture();
  const tool = pa.tools.find(t => t.name === 'crewden');
  expect(tool?.description).toContain('describe');
  expect(tool?.inputSchema).toEqual(crewdenTool.inputSchema);
  expect((await pa.call('crewden', args)).isError).toBe(true);
  (pa.turn.ownerRequestRefs as Set<string>).add('m1');
  expect((await pa.call('crewden', args)).isError).toBeFalsy();
  expect(pa.onProductCall).toHaveBeenCalledExactlyOnceWith('crewden', args, 'call1', expect.any(AbortSignal));
  for (const f of [fixture({ personal: false }), fixture({ mode: 'single_thread' }), fixture({ isToolAllowed: name => name !== 'crewden' })]) {
    expect(f.tools.map(t => t.name)).not.toContain('crewden');
    expect((await f.call('crewden', { action: 'describe' })).isError).toBe(true);
    expect(f.onProductCall).not.toHaveBeenCalled();
  }
});

const create = { action: 'create', title: 'Monitor reply', request_key: 'k1', target: 'c1' };
const update = { op: 'update_task', node_id: 'n1', patch: { status: 'done' } };
const apply = { action: 'apply', request_key: 'k2', graph_id: 'g1', base_revision: 1, change_note: '', operations: [update] };

describe('CLI main task_graph', () => {
  it('exposes the IM mutation fields, editable patch, wait semantics and action requirements to MCP clients', () => {
    const schema = fixture().tools.find(t => t.name === 'task_graph')!.inputSchema;
    const props = schema.properties as Record<string, { description?: string; enum?: string[] }>;
    expect(schema.additionalProperties).toBe(false);
    expect(props.action.enum?.toSorted()).toEqual(['apply', 'create', 'delete', 'get', 'list']);
    for (const contract of [taskHttp.create, taskHttp.apply, taskHttp.delete]) {
      for (const field of Object.keys(contract.bodySchema.shape)) {
        if (!['conversation_id', 'thread_root_id'].includes(field)) expect(props).toHaveProperty(field);
      }
    }
    expect(props.status.enum).toEqual(TASK_STATUSES);
    expect(props.mode.enum).toEqual(TASK_MODES);
    const visible = JSON.stringify(schema);
    for (const term of [...TASK_WAIT_KINDS, 'member', 'asked_user_id', 'request_key', 'base_revision',
      'change_note', 'update_task', 'patch', 'set_assignee', 'client_ref', '@A', 'from', 'to']) {
      expect(visible).toContain(term);
    }
    for (const operation of taskHttp.apply.bodySchema.shape.operations.element.options) {
      const op = operation.shape.op;
      for (const name of 'options' in op ? op.options : [op.value]) expect(visible).toContain(name);
    }
    expect(visible).not.toContain('owner_agent_id');
  });

  it('puts required write fields in the short tool discovery description', () => {
    const { tools } = fixture();
    const { description } = tools.find(tool => tool.name === 'task_graph')!;
    for (const key of ['request_key', 'base_revision', 'change_note', 'update_task', 'patch']) {
      expect(description).toContain(key);
    }
  });

  it.each([
    [{ ...create, request_key: undefined, goal_summary: 'wrong' }, 'request_key'],
    [{ ...create, goal_summary: 'wrong' }, 'goal_summary'],
    [{ ...create, target: undefined }, 'target'],
    [{ ...create, status: 'waiting' }, 'wait'],
    [{ ...create, status: 'proposed', description: ' ' }, 'description'],
    [{ ...apply, base_revision: undefined }, 'base_revision'],
    [{ ...apply, change_note: undefined }, 'change_note'],
    [{ ...apply, operations: [{ op: 'update', node_id: 'n1' }] }, 'op'],
    [{ ...apply, operations: [{ ...update, patch: { assignee: null } }] }, 'patch'],
    [{ ...apply, operations: [{ ...update, patch: {} }] }, 'patch'],
    [{ ...apply, operations: [{ op: 'set_assignee', node_id: 'n1' }] }, 'assignee'],
    [{ action: 'get', graph_id: 'g1', target: 'c1' }, 'target'],
    [{ action: 'delete', graph_id: 'g1', base_revision: 0, request_key: 'k3' }, 'base_revision'],
  ] as const)('reports invalid arguments before dispatch (%s)', async (args, field) => {
    const { call, onProductCall } = fixture();
    const result = await call('task_graph', args);
    expect(onProductCall).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(JSON.parse(String(result.content[0].text))).toMatchObject({
      ok: false, error: { code: 'invalid_arguments', message: expect.stringContaining(field) },
    });
  });

  it('passes through valid actions unchanged including an empty change_note and an event cue outside the task chat', async () => {
    const { call, onProductCall } = fixture({ mode: 'single_thread' });
    for (const args of [
      { action: 'list', target: 'c1', statuses: 'waiting,doing' }, { action: 'get', graph_id: 'g1' },
      { action: 'create', title: 'Follow up', request_key: 'k1', status: 'waiting',
        wait: { reason: 'Check other chat', kind: 'event_cue', condition: 'Bob replies', source_message_ids: ['abcdef12'] } },
      { ...create, mode: 'dag', operations: [{ op: 'add_task', container_id: 'n1', client_ref: 'A', title: 'First' }] },
      apply, { action: 'delete', graph_id: 'g1', base_revision: 2, request_key: 'k3' },
    ]) {
      expect((await call('task_graph', args)).isError).toBeUndefined();
      expect(onProductCall).toHaveBeenLastCalledWith('task_graph', args, 'call1', expect.any(AbortSignal));
    }
  });

  it.each(['revision_conflict', 'invalid_arguments', 'write_outcome_unknown'])('retains %s and never resends', async code => {
    const { call, onProductCall, onToolTrace } = fixture();
    const receipt = { ok: false, error: { code, message: 'IM detail', request_key: 'k2' } };
    onProductCall.mockResolvedValue(receipt);
    const result = await call('task_graph', apply);
    expect(result.isError).toBe(true);
    expect(JSON.parse(String(result.content[0].text))).toEqual(receipt);
    expect(onToolTrace).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'end', isError: true }));
    expect(onProductCall).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, null, new Error('connection lost')])('does not synthesize write success without a receipt', async value => {
    const { call, onProductCall } = fixture();
    if (value instanceof Error) onProductCall.mockRejectedValue(value);
    else onProductCall.mockResolvedValue(value);
    const result = await call('task_graph', apply);
    expect(result.isError).toBe(true);
    expect(JSON.parse(String(result.content[0].text))).toMatchObject({
      ok: false, error: { code: 'write_outcome_unknown', request_key: 'k2' },
    });
    expect(onProductCall).toHaveBeenCalledTimes(1);
  });
});

describe('CLI main Host tool availability and receipts', () => {
  it('does not dispatch hidden tools even when a client skips tools/list', async () => {
    const { call, tools, onProductCall } = fixture({ mode: 'single_thread', personal: false });
    expect(tools.map(t => t.name).sort()).toEqual(['download_attachment', 'read_handoff', 'read_messages', 'search_messages', 'send_message', 'task_graph']);
    expect(tools.find(t => t.name === 'send_message')?.description).toContain('user:<id>');
    for (const tool of ['inbox', 'events', 'propose_event_source', 'personal_sources', 'agent_creation', 'send_user_message']) {
      expect((await call(tool, { action: 'list' })).isError).toBe(true);
    }
    expect(onProductCall).not.toHaveBeenCalled();
  });

  it.each(['held_for_revalidation', 'unknown', 'not_sent', 'thread_delegated', 'sent'])('reports message status %s exactly', async status => {
    const { call, onProductCall } = fixture();
    onProductCall.mockResolvedValue({ status, operation_id: 'receipt' });
    const result = await call('send_message', { target: 'c1', text: 'Hello' });
    expect(Boolean(result.isError)).toBe(status !== 'sent');
    expect(JSON.parse(String(result.content[0].text))).toEqual({ status, operation_id: 'receipt' });
  });

  it('does not confuse a generic acknowledgement with confirmed message delivery', async () => {
    const { call, onProductCall } = fixture();
    onProductCall.mockResolvedValue({ ok: true });
    expect((await call('send_message', { target: 'c1', text: 'hello' })).isError).toBe(true);
  });

  it('distinguishes the private Global maintenance receipt from a delivered reply', async () => {
    const onMemoryMaintenance = async () => ({ status: 'completed', changedPaths: ['MEMORY.md'] });
    for (const mode of ['global', 'single_thread'] as const) {
      const { call } = fixture({ mode, personal: mode === 'global', onMemoryMaintenance });
      const receipt = await call('memory_maintenance', { action: 'run', request_ref: 'owner' });
      expect(String(receipt.content[0].text).includes('send_message')).toBe(mode === 'global');
    }
  });

  it('retains memory skip reasons and distinguishes duplicate requests from missing authority', async () => {
    const onMemoryMaintenance = vi.fn()
      .mockResolvedValueOnce({ status: 'skipped', reason: 'invalid_request_ref' })
      .mockResolvedValueOnce({ status: 'skipped', reason: 'already_processed' });
    const { call } = fixture({ onMemoryMaintenance });
    const action = { action: 'run', request_ref: 'real-message' };
    const denied = await call('memory_maintenance', action);
    expect(denied.isError).toBe(true);
    expect(denied.content[0].text).toContain('invalid_request_ref');
    const duplicate = await call('memory_maintenance', action);
    expect(duplicate.isError).toBeUndefined();
    expect(duplicate.content[0].text).toContain('already_processed');
  });

  it('keeps credentials redacted on failed commands and preserves native MCP errors', async () => {
    const redaction = new SecretRedactionCore();
    redaction.registerValues(['fake-value']);
    const { call } = fixture({
      redaction, requestHumanApproval: async () => 'allowed-once',
      credentials: { runControlledCli: async () => ({ exit_code: 1, stderr: 'fake-value' }) } as unknown as HostMcpGatewayOptions['credentials'],
      dynamicMcp: {
        listTools: () => [{ qualifiedName: 'mcp__demo__read', description: 'demo', inputSchema: { type: 'object' } }],
        callTool: async () => ({ isError: true, content: [{ type: 'text', text: 'failed fake-value' }] }),
      } as unknown as HostMcpGatewayOptions['dynamicMcp'],
    });
    for (const result of [await call('external_credential', { action: 'run_cli' }), await call('mcp__demo__read', {})]) {
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('[redacted]');
      expect(result.content[0].text).not.toContain('fake-value');
    }
  });

  it('flags scheduler denials but preserves successfully inspected worker failure reports', async () => {
    const { call } = fixture({
      scheduler: { create: vi.fn(), view: vi.fn(), list: vi.fn(), edit: async () => ({ id: '1', code: 'schedule_conflict' }) },
      workers: { delegate: vi.fn(), read: async () => ({ worker_id: 'w1', state: 'failed' }) },
    });
    expect((await call('schedule_edit', { id: '1', action: 'pause' })).isError).toBe(true);
    expect((await call('read_worker', { worker_id: 'w1' })).isError).toBeUndefined();
  });
});

describe('Host tools/list', () => {
  const dynamicMcp = {
    listTools: () => [{ qualifiedName: 'mcp__demo__ping', inputSchema: { type: 'object' }, description: 'ping' }],
    callTool: vi.fn(),
  } as unknown as HostMcpGatewayOptions['dynamicMcp'];
  const bridges = {
    scheduler: { create: vi.fn(), view: vi.fn(), list: vi.fn(), edit: vi.fn() },
    workers: { delegate: vi.fn(), read: vi.fn() },
    onMemoryMaintenance: vi.fn(), credentials: {} as HostMcpGatewayOptions['credentials'], dynamicMcp,
  };

  it.each([
    ['global', true], ['global', false], ['single_thread', false],
  ] as const)('advertises only the configured Host tools for %s personal=%s', (mode, personal) => {
    const { tools } = fixture({ mode, personal, ...bridges });
    const expected = cliMainCatalogToolsForConfig({ mode, personal: personal ? {} : undefined } as AgentConfiguration)
      .filter(name => !['computer_use', 'read', 'skill'].includes(name));
    expect(tools.map(t => t.name).sort()).toEqual([...expected, 'mcp__demo__ping'].sort());
    for (const tool of tools) {
      expect(tool.description.trim()).not.toBe('');
      expect(tool.inputSchema.type).toBe('object');
    }
  });

  it('hides mounted tools when the proxy is disabled, including direct invocation', async () => {
    const { call, tools } = fixture({ dynamicMcp, isToolAllowed: name => name !== 'dynamic_mcp' });
    expect(tools.map(t => t.name)).not.toContain('mcp__demo__ping');
    expect((await call('mcp__demo__ping', {})).isError).toBe(true);
    expect(dynamicMcp!.callTool).not.toHaveBeenCalled();
  });

  it('describes model-supplied inputs without host-resolved URLs, rejected local files or ignored worker flags', () => {
    const { tools } = fixture(bridges);
    const props = (name: string) => tools.find(t => t.name === name)!.inputSchema.properties;
    expect(props('download_attachment')).not.toHaveProperty('attachment_url');
    expect(props('inbox')).toHaveProperty('limit.maximum', 20);
    expect(props('send_user_message')).not.toHaveProperty('local_files');
    expect(props('send_message')).toHaveProperty('task_cards.items.required', ['graph_id', 'node_id']);
    expect(props('send_message')).toHaveProperty('interactive.properties.catalog_version.enum', ['nano-iui-1']);
    expect(props('read_worker')).toMatchObject({
      action: { enum: ['list', 'summary', 'read'] },
      view: { enum: ['messages', 'activity'] },
      item_id: { description: expect.stringMatching(/item\.evidence\.command_input.*item\.exit_code.*item\.duration_ms/) },
      limit: { maximum: 30 },
      text_offset: { minimum: 0 },
    });
    expect(props('read_worker')).not.toHaveProperty('include_details');
    expect(props('propose_event_source')).toHaveProperty('draft.required', ['source_type', 'display_name']);
    expect(props('external_credential')).toHaveProperty('fields.items.properties.secret.type', 'boolean');
  });

  it('exposes node_management only to personal global roots and redacts acp_worker.env_updates values in onToolTrace', async () => {
    const traces: any[] = [];
    const pa = fixture({ personal: true, onToolTrace: ev => traces.push(ev) });
    const nonPa = fixture({ personal: false });
    const singleThread = fixture({ personal: true, mode: 'single_thread' });
    expect(pa.tools.map(t => t.name)).toContain('node_management');
    expect(nonPa.tools.map(t => t.name)).not.toContain('node_management');
    expect(singleThread.tools.map(t => t.name)).not.toContain('node_management');

    const nodeSchema = pa.tools.find(t => t.name === 'node_management')!;
    expect(nodeSchema.description).not.toContain('freely');
    const agentSchema = pa.tools.find(t => t.name === 'agent_management')!;
    expect(agentSchema.description).not.toContain('freely');
    expect((agentSchema.inputSchema.properties as any).action.enum).toEqual(
      expect.arrayContaining(['set_enabled', 'reconnect']),
    );

    (pa.turn.ownerRequestRefs as Set<string>).add('msg_1');
    const outcome = await pa.call('node_management', {
      action: 'upsert_acp_worker',
      node_id: 'node-1',
      source_message_id: 'msg_1',
      runtime_id: 'acp:kimi',
      acp_worker: {
        display_name: 'Kimi',
        command: 'kimi',
        args: ['--acp'],
        mode: 'agent',
        env_updates: [
          { key: 'KIMI_API_KEY', value: 'sk-cli-secret-999' },
          { key: 'DEL_KEY', value: null },
        ],
      },
    });
    expect(outcome.isError).toBeUndefined();
    const startTrace = traces.find(t => t.phase === 'start' && t.tool === 'node_management');
    expect(startTrace).toBeDefined();
    expect(JSON.stringify(startTrace)).not.toContain('sk-cli-secret-999');
    expect(startTrace.args.acp_worker.env_updates).toEqual([
      { key: 'KIMI_API_KEY', value: '[REDACTED]' },
      { key: 'DEL_KEY', value: null },
    ]);
  });

  it('validates dynamic_mcp(action="mount") mount_spec (mcp_http|mcp_stdio only) and target_binding via Zod and preserves ${credential:...} slim schemas', async () => {
    const dynamicMcp = {
      status: vi.fn(() => []),
      describeTool: vi.fn(() => null),
      callTool: vi.fn(async () => ({})),
      mount: vi.fn(async () => ({ server_name: 'amap', tools: [] })),
      unmount: vi.fn(async () => ({ status: 'unmounted' })),
      listTools: vi.fn(() => []),
    };
    const { tools, call } = fixture({
      personal: true,
      credentials: {} as any,
      dynamicMcp: dynamicMcp as any,
      requestHumanApproval: async () => 'allowed-once',
    });
    const byName = new Map(tools.map(t => [t.name, t]));

    // Verify ${credential:...} preserved (never ${slot:...}) and compact additionalProperties: true on folded objects
    const ext = byName.get('external_credential')!;
    const dmcp = byName.get('dynamic_mcp')!;
    expect(JSON.stringify(ext)).toContain('${credential:');
    expect(JSON.stringify(ext)).not.toContain('${slot:');
    expect(JSON.stringify(dmcp)).toContain('${credential:');
    expect(JSON.stringify(dmcp)).not.toContain('${slot:');
    expect(ext.description).toContain('target_display');
    expect((ext.inputSchema.properties as any).target_binding).toMatchObject({ type: 'object', additionalProperties: true });
    expect((ext.inputSchema.properties as any).mount_spec).toMatchObject({ type: 'object', additionalProperties: true });
    expect((dmcp.inputSchema.properties as any).mount_spec).toMatchObject({ type: 'object', additionalProperties: true });
    expect((dmcp.inputSchema.properties as any).target_binding).toMatchObject({ type: 'object', additionalProperties: true });

    const acp = (byName.get('node_management')!.inputSchema.properties as any).acp_worker;
    expect(acp).toMatchObject({ type: 'object', additionalProperties: true });
    expect(acp.description).toContain('env_updates');
    const gmailDesc = (byName.get('propose_event_source')!.inputSchema.properties as any).draft.properties.gmail.description;
    expect(gmailDesc).toContain('CATEGORY_PROMOTIONS');
    expect(gmailDesc).toContain('replaces default');

    // Invalid mount_spec: kind="cli" must be rejected by narrowed mcp_http|mcp_stdio Zod validation
    const cliMountErr = await call('dynamic_mcp', {
      action: 'mount',
      mount_spec: { kind: 'cli', validation_patterns: {} },
    });
    expect(cliMountErr.isError).toBe(true);
    expect(cliMountErr.content[0]?.text).toContain('Invalid dynamic_mcp.mount_spec');
    expect(dynamicMcp.mount).not.toHaveBeenCalled();

    // Invalid mount_spec: missing url_template for mcp_http
    const missingUrlErr = await call('dynamic_mcp', {
      action: 'mount',
      mount_spec: { kind: 'mcp_http', server_name: 'amap' },
    });
    expect(missingUrlErr.isError).toBe(true);
    expect(missingUrlErr.content[0]?.text).toContain('Invalid dynamic_mcp.mount_spec');
    expect(dynamicMcp.mount).not.toHaveBeenCalled();

    // Invalid target_binding
    const badBindingErr = await call('dynamic_mcp', {
      action: 'mount',
      mount_spec: { kind: 'mcp_http', server_name: 'amap', url_template: 'https://mcp.amap.com/mcp?key=${credential:api_key}' },
      target_binding: { kind: 'mcp_http', origin: 'not-a-url' },
    });
    expect(badBindingErr.isError).toBe(true);
    expect(badBindingErr.content[0]?.text).toContain('Invalid dynamic_mcp.target_binding');
    expect(dynamicMcp.mount).not.toHaveBeenCalled();

    // Valid mount succeeds
    const valid = await call('dynamic_mcp', {
      action: 'mount',
      mount_spec: { kind: 'mcp_http', server_name: 'amap', url_template: 'https://mcp.amap.com/mcp?key=${credential:api_key}' },
      target_binding: { kind: 'mcp_http', origin: 'https://mcp.amap.com', path_prefix: '/mcp' },
      consumer_id: 'amap-mcp',
      credential_slot: 'api_key',
    });
    expect(valid.isError).toBeUndefined();
    expect(dynamicMcp.mount).toHaveBeenCalledTimes(1);
  });
});

describe('CLI root handoff', () => {
  it.each(['single_thread', 'global'] as const)('keeps read_handoff fixed on %s and rejects forged scope before dispatch', async mode => {
    const cfg = { agentId: 'pa', revision: 'r', mode, mainRuntime: 'codex', provider: 'codex', model: '' } as const;
    for (const toolAllowlist of [[], ['task_graph']]) {
      const enabled = cliMainToolsForConfig({ ...cfg, toolAllowlist });
      expect(enabled).toContain('read_handoff');
    }
    const { tools, call, onProductCall } = fixture({ mode });
    expect(tools.find(t => t.name === 'read_handoff')?.description).toContain('historical evidence');
    for (const args of [{ sessionId: 'old' }, { target: 'c1', ref: 'H1' }, { cursor: '' }]) {
      expect((await call('read_handoff', args)).isError).toBe(true);
    }
    expect(onProductCall).not.toHaveBeenCalled();
    for (const args of [{}, { target: 'c1' }, { ref: 'H1' }, { cursor: 'p1' }]) {
      expect((await call('read_handoff', args)).isError).toBeUndefined();
      expect(onProductCall).toHaveBeenLastCalledWith('read_handoff', args, 'call1', expect.any(AbortSignal));
    }
  });

  it('attaches evidence only to the live Inbox result, without granting old authority or changing the receipt', async () => {
    const history = JSON.stringify({ messages: [{ id: 'old', sender: { type: 'user', is_owner: true } }] });
    const prepare = vi.fn().mockResolvedValue(history);
    const { call, onProductCall, onToolTrace, turn } = fixture({ prepareInboxHandoff: prepare });
    const page = { target: 'chat:topic', delivery: 'participant', messages: [
      { id: 'new', sender: { type: 'user', is_owner: true }, content: [{ type: 'text', text: '继续' }] },
      { id: 'incomplete', partial: true, part: 1, parts: 2, content: [{ type: 'text', text: '只读首段' }] },
    ] };
    onProductCall.mockResolvedValue(page);
    const result = await call('inbox', { action: 'read', target: page.target });
    expect(prepare).toHaveBeenCalledWith({ inboxTarget: page.target, inboxMessageIds: ['new'], currentBytes: Buffer.byteLength(JSON.stringify(page)), images: 0 });
    expect(JSON.parse(String(result.content[0]!.text))).toEqual({ ...page, historical_context: history });
    expect([...turn.ownerRequestRefs]).toEqual(['new']);
    expect(onToolTrace.mock.calls.at(-1)?.[0].content).toEqual([{ type: 'text', text: JSON.stringify(page) }]);
    expect(onProductCall).toHaveBeenCalledTimes(1);
    prepare.mockResolvedValueOnce('中'.repeat(4000)).mockRejectedValueOnce(new Error('read failed'));
    for (let i = 0; i < 2; i++) {
      expect((await call('inbox', { action: 'read', target: page.target })).content[0]!.text).toBe(JSON.stringify(page));
    }
  });
});
