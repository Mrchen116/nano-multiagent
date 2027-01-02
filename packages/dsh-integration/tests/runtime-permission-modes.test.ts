import { Context } from '@deepseek-ai/cordis';
import { describe, expect, it } from 'vitest';
import { approvalDefaults } from '@nano/product-contracts';
import { NanoApproval } from '../src/policy/approval.js';
import type { AgentConfiguration } from '../src/index.js';

interface TestEvent {
  type: string;
  seq: number;
  data?: Record<string, unknown>;
}

function makeAgent(
  id: string,
  events: TestEvent[],
  origin: 'root' | 'subagent' = 'root',
) {
  const session = {
    id,
    header: { origin },
    snapshotEvents: () => events,
    history: () => events.filter(e => e.type === 'user/message').map(e => e.data),
    requestHeader: () => ({ config: { provider: 'test', model: 'test-model' } }),
  };
  return { id, session } as any;
}

function makeConfig(overrides: Partial<AgentConfiguration> = {}): AgentConfiguration {
  return {
    agentId: 'agent-1',
    displayName: 'Agent One',
    revision: 'rev-1',
    mode: 'global',
    workspace: '/tmp/ws',
    provider: 'test',
    model: 'test-model',
    modelFallbacks: [],
    features: {},
    toolAllowlist: ['bash', 'write', 'send_message', 'computer_use'],
    skillSelection: { mode: 'explicit_denylist', names: [] },
    skillRoots: [],
    approval: { ...approvalDefaults, enabled: true, rules: 'codex', localFullAuto: false },
    ...overrides,
  };
}

function humanSource(actorId: string, isOwner: boolean) {
  return {
    kind: 'user',
    actorId,
    channel: 'web',
    messageId: `msg-${actorId}`,
    sender: { type: 'user', id: actorId, is_owner: isOwner },
  };
}

function createHarness(
  initialConfig: AgentConfiguration,
  options: { boundOwners?: string[] } = {},
) {
  let activeConfig = initialConfig;
  const ctx = new Context() as any;
  const hooks = new Map<string, (...args: any[]) => any>();
  const origOn = ctx.on.bind(ctx);
  ctx.on = (event: string, fn: (...args: any[]) => any) => {
    hooks.set(event, fn);
    return origOn(event, fn);
  };
  const agentMap = new Map<string, any>();
  const auditSessions = new Map<string, any[]>();
  const auditDelegated = new Map<string, any>();
  ctx.agents = agentMap;
  ctx.approval = { overrideOf: () => 'ask' };
  ctx.nanoProduct = {
    call: async (method: string, args: any) => {
      if (method === 'send_message.context') {
        return {
          target: args.target,
          sender: { type: 'agent', agent_id: 'agent-1' },
          recipient: { kind: args.target === 'owner-dm' ? 'owner' : 'user' },
          channel: 'web',
        };
      }
      return undefined;
    },
  };
  ctx.codexApproval = {
    release: async () => {},
    review: async () => ({ decision: { behavior: 'deny', reason: 'codex-reviewer-denied' } }),
  };
  ctx.storageDomain = {
    open: async () => ({
      table: (name: string) => {
        const store = name === 'delegated' ? auditDelegated : auditSessions;
        return {
          get: (k: string) => store.get(k),
          put: async (k: string, v: any) => { store.set(k, v); },
          update: async (k: string, fn: (v: any) => any) => { store.set(k, fn(store.get(k) ?? [])); },
        };
      },
      close: async () => {},
    }),
  };
  ctx.permissionPresets = {
    registerAuto: () => {},
    catalog: () => ({ defaultPreset: 'default', defaultOptions: [{ value: 'default' }, { value: 'auto' }] }),
    set: () => {},
  };
  ctx.llm = {
    stream: async function* () {
      yield { type: 'block-end', index: 0, block: { type: 'text', text: '<block>yes</block><reason>reviewer-denied</reason>' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };
  const service = new NanoApproval(ctx, {
    configOf: () => activeConfig,
    boundOwnerIdsOf: () => options.boundOwners ?? ['owner-1'],
    productCall: async (_agentId, method, args: any) => {
      if (method === 'send_message.context') {
        return {
          target: args.target,
          sender: { type: 'agent', agent_id: 'agent-1' },
          recipient: { kind: args.target === 'owner-dm' ? 'owner' : 'user' },
          channel: 'web',
        };
      }
      return undefined;
    },
  });
  return {
    service,
    hooks,
    registerAgent: (agent: any) => agentMap.set(agent.id, agent),
    setConfig: (next: AgentConfiguration) => { activeConfig = next; },
  };
}

describe('DSH unified runtime permission modes (feat-1280)', () => {
  it('auto-allows local workspace tools in localFullAuto while preserving all safety redlines', async () => {
    const h = createHarness(
      makeConfig({
        mode: 'single_thread',
        approval: { ...approvalDefaults, enabled: true, rules: 'codex', localFullAuto: true },
      }),
    );
    const ownerEvents: TestEvent[] = [
      { type: 'turn/start', seq: 1, data: { turn: 1 } },
      { type: 'user/message', seq: 2, data: { id: 'm1', role: 'user', content: [{ type: 'text', text: 'run tests' }], source: humanSource('owner-1', true) } },
    ];
    const agent = makeAgent('sess-owner', ownerEvents);
    h.registerAgent(agent);
    const preExec = h.hooks.get('tools/pre-execute')!;
    const onSessionEvent = h.hooks.get('session/event')!;
    onSessionEvent(agent.session, ownerEvents[0]);

    const sig = new AbortController().signal;
    // Local bash is auto-allowed in localFullAuto on an interactive owner turn.
    const bashResult = await preExec({ agent, name: 'bash', callId: 'c1', signal: sig, arguments: { command: 'npm test' } }, () => ({ kind: 'allow' }));
    expect(bashResult).toEqual({ kind: 'allow' });

    // Safety redline 1: computer_use is NEVER auto-bypassed by localFullAuto.
    const cuResult = await preExec({ agent, name: 'computer_use', callId: 'c2', signal: sig, arguments: { action: 'click' } }, () => ({ kind: 'allow' }));
    expect(cuResult.kind).not.toBe('allow');

    // Safety redline 2: non-owner send_message still goes to reviewer (never bypassed).
    const msgResult = await preExec(
      { agent, name: 'send_message', callId: 'c3', signal: sig, arguments: { target: 'colleague-dm', text: 'hello' } },
      () => ({ kind: 'allow' }),
    );
    expect(msgResult.kind).toBe('deny');

    // Safety redline 3: external event turn NEVER gets localFullAuto bypass.
    const externalEvents: TestEvent[] = [
      { type: 'turn/start', seq: 1, data: { turn: 1 } },
      { type: 'user/message', seq: 2, data: { id: 'm2', role: 'user', content: [{ type: 'text', text: 'webhook' }], source: { kind: 'nano-system', channel: 'external_event', messageId: 'ext-1' } } },
    ];
    const externalAgent = makeAgent('sess-ext', externalEvents);
    h.registerAgent(externalAgent);
    onSessionEvent(externalAgent.session, externalEvents[0]);
    const extBash = await preExec({ agent: externalAgent, name: 'bash', callId: 'c4', signal: sig, arguments: { command: 'rm -rf .' } }, () => ({ kind: 'allow' }));
    expect(extBash.kind).toBe('deny');

    // Safety redline 4: unattended cron/heartbeat turn NEVER gets localFullAuto bypass.
    const cronEvents: TestEvent[] = [
      { type: 'turn/start', seq: 1, data: { turn: 1 } },
      { type: 'user/message', seq: 2, data: { id: 'm3', role: 'user', content: [{ type: 'text', text: 'cron tick' }], source: { kind: 'nano-system', channel: 'schedule', messageId: 'cron-1' } } },
    ];
    const unattendedAgent = makeAgent('sess-cron', cronEvents);
    h.registerAgent(unattendedAgent);
    onSessionEvent(unattendedAgent.session, cronEvents[0]);
    const cronBash = await preExec({ agent: unattendedAgent, name: 'bash', callId: 'c5', signal: sig, arguments: { command: 'echo hi' } }, () => ({ kind: 'allow' }));
    expect(cronBash.kind).toBe('deny');
  });

  it('distinguishes Global and PA ask owner-direct turns from non-owner, observer, and external turns', () => {
    const h = createHarness(makeConfig({ approval: { ...approvalDefaults, enabled: false } }), {
      boundOwners: ['owner-1'],
    });
    const askGlobal = makeConfig({ mode: 'global', approval: { ...approvalDefaults, enabled: false } });
    const askPa = makeConfig({
      mode: 'global',
      personal: { bindingId: 'b1', ownerId: 'owner-1', conversationId: 'conv-owner', epoch: 1 },
      approval: { ...approvalDefaults, enabled: false },
    });

    const globalOwnerAgent = makeAgent('s-g1', [
      { type: 'turn/start', seq: 1, data: { turn: 1 } },
      { type: 'user/message', seq: 2, data: { id: 'm1', role: 'user', content: [{ type: 'text', text: 'do work' }], source: humanSource('owner-1', true) } },
    ]);
    expect(h.service.isGlobalAskOwnerDirectTurn(globalOwnerAgent, askGlobal)).toBe(true);

    const globalColleagueAgent = makeAgent('s-g2', [
      { type: 'turn/start', seq: 1, data: { turn: 1 } },
      { type: 'user/message', seq: 2, data: { id: 'm2', role: 'user', content: [{ type: 'text', text: 'do work' }], source: humanSource('colleague-2', false) } },
    ]);
    expect(h.service.isGlobalAskOwnerDirectTurn(globalColleagueAgent, askGlobal)).toBe(false);

    const paOwnerAgent = makeAgent('s-p1', [
      { type: 'turn/start', seq: 1, data: { turn: 1 } },
      { type: 'user/message', seq: 2, data: { id: 'm3', role: 'user', content: [{ type: 'text', text: 'check files' }], source: humanSource('owner-1', true) } },
    ]);
    expect(h.service.isGlobalAskOwnerDirectTurn(paOwnerAgent, askPa)).toBe(true);

    // External event or schedule turn is never an ask owner-direct turn.
    const paExternalAgent = makeAgent('s-p2', [
      { type: 'turn/start', seq: 1, data: { turn: 1 } },
      { type: 'user/message', seq: 2, data: { id: 'm4', role: 'user', content: [{ type: 'text', text: 'webhook' }], source: { kind: 'nano-system', channel: 'external_event', messageId: 'ext-2' } } },
    ]);
    expect(h.service.isGlobalAskOwnerDirectTurn(paExternalAgent, askPa)).toBe(false);

    // Smart mode (enabled: true) never triggers the Global ask card path.
    const smartGlobal = makeConfig({ mode: 'global', approval: { ...approvalDefaults, enabled: true } });
    const globalSmartAgent = makeAgent('s-g-smart', [
      { type: 'turn/start', seq: 1, data: { turn: 1 } },
      { type: 'user/message', seq: 2, data: { id: 'm5', role: 'user', content: [{ type: 'text', text: 'do work' }], source: humanSource('owner-1', true) } },
    ]);
    expect(h.service.isGlobalAskOwnerDirectTurn(globalSmartAgent, smartGlobal)).toBe(false);
  });

  it('freezes turnApproval snapshot during an active turn so mid-turn mode switches take effect next turn', async () => {
    const h = createHarness(
      makeConfig({
        mode: 'single_thread',
        approval: { ...approvalDefaults, enabled: true, rules: 'codex', localFullAuto: false },
      }),
    );
    const events: TestEvent[] = [
      { type: 'turn/start', seq: 1, data: { turn: 1 } },
      { type: 'user/message', seq: 2, data: { id: 'm1', role: 'user', content: [{ type: 'text', text: 'run build' }], source: humanSource('owner-1', true) } },
    ];
    const agent = makeAgent('sess-freeze', events);
    h.registerAgent(agent);
    const onSessionEvent = h.hooks.get('session/event')!;
    const preExec = h.hooks.get('tools/pre-execute')!;

    onSessionEvent(agent.session, events[0]);

    // Switch to full-auto mid-turn -> frozen snapshot stays on smart (reviewed & denied by stub reviewer).
    h.setConfig(
      makeConfig({
        mode: 'single_thread',
        approval: { ...approvalDefaults, enabled: true, rules: 'codex', localFullAuto: true },
      }),
    );
    const sig = new AbortController().signal;
    const midTurnRes = await preExec({ agent, name: 'bash', callId: 'c1', signal: sig, arguments: { command: 'echo 1' } }, () => ({ kind: 'allow' }));
    expect(midTurnRes.kind).toBe('deny');

    // Finish turn 1 and start turn 2 -> new localFullAuto snapshot takes effect!
    events.push({ type: 'turn/end', seq: 3, data: { turn: 1 } });
    onSessionEvent(agent.session, events.at(-1));
    events.push({ type: 'turn/start', seq: 4, data: { turn: 2 } });
    events.push({ type: 'user/message', seq: 5, data: { id: 'm2', role: 'user', content: [{ type: 'text', text: 'run build again' }], source: humanSource('owner-1', true) } });
    onSessionEvent(agent.session, events[3]);
    const nextTurnRes = await preExec({ agent, name: 'bash', callId: 'c2', signal: sig, arguments: { command: 'echo 2' } }, () => ({ kind: 'allow' }));
    expect(nextTurnRes).toEqual({ kind: 'allow' });
  });
});
