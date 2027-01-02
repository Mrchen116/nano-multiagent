import { afterEach, expect, it } from 'vitest';
import type { AgentConfiguration } from '@nano/product-contracts';
import { NodeStore } from '../src/store.js';

const agent: AgentConfiguration = {
  agentId: 'a',
  workspace: '/test',
  revision: '1',
  mode: 'single_thread',
  provider: 'demo',
  model: 'test',
  mainRuntime: 'dsh',
};
const next = { ...agent, mainRuntime: 'codex' as const, revision: '2' };
const personal = { bindingId: 'pa', epoch: 1, ownerId: 'owner', conversationId: 'dm' };
let store: NodeStore;
function setup() {
  store = new NodeStore(':memory:', 'owner');
  const old = store.bind({
    sessionId: 'old',
    conversationId: 'chat',
    agentId: 'a',
    ownerId: 'owner',
    cwd: '/test',
    revision: '1',
  });
  store.markCanonical(old);
  return old;
}
afterEach(() => store.close());

it('preserves original chats across consecutive switches and replays precisely the committed roots', () => {
  const old = setup();
  store.bind({ ...old, sessionId: 'group', conversationId: 'team' });
  const plan = store.freezeRuntimeSwitch(agent, 'codex', 'first');
  const rotate = () => store.rotateAgentSessions('a', '2', { switch: plan, current: next });
  const result = rotate();
  expect(rotate()).toEqual(result);
  const middle = store.canonical('a')!;
  const last = { ...next, mainRuntime: 'acp:example' as const, revision: '3' };
  store.rotateAgentSessions('a', '3', {
    switch: store.freezeRuntimeSwitch(next, last.mainRuntime, 'second'),
    current: last,
  });
  const source = store.handoffSource(store.canonical('a')!.sessionId, 'acp:example')!;
  expect(source).toEqual({
    sessionId: middle.sessionId,
    ownerId: 'owner',
    agentId: 'a',
    conversationId: 'chat',
    runtime: 'codex',
  });
  expect(store.handoffSource(source.sessionId, source.runtime)).toEqual({
    sessionId: 'old',
    ownerId: 'owner',
    agentId: 'a',
    conversationId: 'chat',
    runtime: 'dsh',
  });
  expect(store.handoffSource(source.sessionId, 'claude')).toBeUndefined();
  expect(store.handoffSource(store.bindingFor('a', 'team')!.sessionId)?.conversationId).toBe('team');
  expect(rotate).toThrow();
  store.unlinkHandoffs('a', 'team');
  expect(store.handoffSource(store.bindingFor('a', 'team')!.sessionId)).toBeUndefined();
  const current = store.canonical('a')!;
  store.reset(current, { ...current, sessionId: 'manual' }, 'new');
  expect(store.handoffSource(current.sessionId)).toBeUndefined();
  expect(store.handoffSource('manual')).toBeUndefined();
});

it('rejects a changed frozen set and rolls back all sessions when a link conflicts', () => {
  const old = setup();
  const plan = store.freezeRuntimeSwitch(agent, 'codex', 'first');
  store.bind({ ...old, sessionId: 'group', conversationId: 'team' });
  expect(() => store.rotateAgentSessions('a', '2', { switch: plan, current: next })).toThrow();
  expect(store.canonical('a')).toEqual(old);
  const fresh = store.freezeRuntimeSwitch(agent, 'codex', 'fresh');
  store.handoffDb.exec(`CREATE TRIGGER fail_link BEFORE INSERT ON handoff_links WHEN new.old_session='group'
    BEGIN SELECT RAISE(ABORT, 'link conflict'); END`);
  expect(() => store.rotateAgentSessions('a', '2', { switch: fresh, current: next })).toThrow('link conflict');
  expect(store.bindings('a')).toHaveLength(2);
  expect(store.canonical('a')).toEqual(old);
  expect(store.handoffDb.prepare('SELECT * FROM handoff_links').all()).toHaveLength(0);
});

it.each([
  [personal, { ...personal, epoch: 2 }],
  [personal, { ...personal, bindingId: 'other' }],
  [personal, undefined],
  [undefined, personal],
  [undefined, undefined],
] as const)('rotates without ancestry on changed or missing prior identity %#', (before, after) => {
  setup();
  const plan = store.freezeRuntimeSwitch({ ...agent, personal: before }, 'codex', 'switch');
  if (!before && !after) Reflect.deleteProperty(plan, 'personal');
  const current = { ...next, personal: after };
  const [rotation] = store.rotateAgentSessions('a', '2', { switch: plan, current });
  expect(store.handoffSource(rotation!.newBinding.sessionId)).toBeUndefined();
  expect(store.rotateAgentSessions('a', '2', { switch: plan, current })).toEqual([rotation]);
});

it('checks both original and replacement session ownership and rejects a mismatched operation on replay', () => {
  setup();
  const plan = store.freezeRuntimeSwitch({ ...agent, personal }, 'codex', 'switch');
  const rotate = () => store.rotateAgentSessions('a', '2', { switch: plan, current: { ...next, personal } });
  const [{ newBinding }] = rotate();
  expect(store.handoffSource(newBinding.sessionId)?.personal).toEqual({ bindingId: 'pa', epoch: 1 });
  store.handoffDb.exec("UPDATE handoff_links SET operation_id='different'");
  expect(rotate).toThrow();
  store.handoffDb.exec("UPDATE sessions SET binding=json_set(binding,'$.ownerId','other') WHERE session_id='old'");
  expect(store.handoffSource(newBinding.sessionId)).toBeUndefined();
  store.purgeAgent('a', ['old', newBinding.sessionId]);
  expect(store.handoffDb.prepare('SELECT * FROM handoff_links').all()).toHaveLength(0);
});
