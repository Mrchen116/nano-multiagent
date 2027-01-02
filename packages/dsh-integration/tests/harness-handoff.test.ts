import { expect, it, vi } from 'vitest';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import { installHandoff, readHandoff, registerHandoffTool } from '../src/harness-handoff.js';
import { ApprovalSources } from '../src/policy/sources.js';
import { qualifiedEvents } from '../src/knowledge/memory-source-view.js';

it('excludes prior history and read_handoff results from approval, disclosure and Dreaming evidence', async () => {
  const content = (text: string) => [{type: 'text', text}];
  const background = {id: 'h', role: 'user', source: {kind: 'nano-system', channel: 'harness-handoff'}, content: content('PREVIOUS_PERMISSION')};
  const current = {id: 'now', role: 'user', source: {kind: 'user', actorId: 'owner', channel: 'web', messageId: 'now'}, content: content('CURRENT_REQUEST')};
  const assistant = {role: 'assistant', id: 'lookup', content: [{type: 'tool-call', id: 'call', name: 'read_handoff', arguments: '{}'}]};
  const result = {role: 'tool', toolCallId: 'call', content: content('HISTORICAL_TOOL_DETAIL')};
  const events = [
    {type: 'user/message', data: background}, {type: 'user/message', data: current},
    {type: 'assistant/message', data: {message: assistant}},
    {type: 'tool/call', data: {name: 'read_handoff', callId: 'call'}},
    {type: 'tool/result', data: {message: result}},
  ].map((event, seq) => ({...event, seq})) as SessionEvent[];
  const agent = {id: 's', session: {header: {}, isOwnSeq: () => true, snapshotEvents: () => events,
    deriveMessages: () => [background, current, assistant, result]}} as unknown as Agent;
  for (const evidence of [
    await new ApprovalSources().history(agent),
    await new ApprovalSources().history(agent, undefined, false, {toolResults: true, disclosure: true}),
    qualifiedEvents(events),
  ]) {
    expect(JSON.stringify(evidence)).toContain('CURRENT_REQUEST');
    expect(JSON.stringify(evidence)).not.toMatch(/PREVIOUS_PERMISSION|HISTORICAL_TOOL_DETAIL|read_handoff/);
  }
});

it('prepares only admitted human or coalesced Inbox inputs and drops a revoked in-flight candidate', async () => {
  let step: any;
  const ctx = {on: (_: string, fn: unknown) => {step = fn;}, llm: {resolveModelInfo: async () => ({})}, get: () => undefined};
  const agent = {id: 's', session: {header: {}, snapshotEvents: () => []}};
  const signal = new AbortController().signal;
  const input = {agent, signal, modelSelection: {provider: 'local', model: 'test'}};
  const wake = {id: 'wake', source: {kind: 'nano-system', channel: 'inbox', coalescedInboxIds: ['before']}, content: [{type: 'text', text: '唤醒'}]};
  const heartbeat = {...wake, source: {kind: 'nano-system', channel: 'heartbeat'}};
  const pending = Promise.withResolvers<void>();
  let allowed = true;
  const scope = {handoffGuard: () => () => allowed, trackHandoff: vi.fn()};
  const request = vi.fn(async () => {
    pending.resolve();
    await revoked.promise;
    return {managed: true, content: 'STALE', token: 't'};
  });
  const revoked = Promise.withResolvers<void>();
  const binding = {agentId: 'a', sessionId: 's', hasHandoff: false};
  installHandoff(ctx as any, {request} as any, new Map([['s', binding]]) as any, scope as any);
  const enter = {kind: 'enter', messages: [wake]};
  expect(await step(input, async () => enter)).toBe(enter);
  binding.hasHandoff = true;
  await step(input, async () => ({kind: 'reject'}));
  await step(input, async () => ({kind: 'enter', messages: [heartbeat]}));
  await step(input, async () => ({kind: 'enter', messages: []}));
  expect(request).not.toHaveBeenCalled();
  const result = step(input, async () => enter);
  await pending.promise;
  allowed = false;
  revoked.resolve();
  expect(await result).toBe(enter);
  expect(scope.trackHandoff).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledWith('product.handoff.prepare',
    expect.objectContaining({agentId: 'a', sessionId: 's', inputIds: ['before', 'wake'], currentBytes: 6}), expect.anything());
});

it('denies explicit fork and indirect calls before reaching the host reader', async () => {
  const call = vi.fn();
  let lookup: any;
  registerHandoffTool({nanoProduct: {call}, tools: {register: (tool: any) => {lookup = tool;}}} as any);
  await expect(lookup.execute({}, {agent: {session: {header: {origin: 'subagent'}}}})).rejects.toThrow('root');
  await expect(lookup.execute({}, {parent: {}})).rejects.toThrow('root');
  expect(call).not.toHaveBeenCalled();
});

it('reads only own public events and distinguishes an executor exit from placeholders or text in stdout', async () => {
  const text = (text: string) => ({type: 'text', text});
  const command = (callId: string) => ({type: 'tool/call', data: {turn: 3, name: 'bash', callId,
    arguments: JSON.stringify({command: 'pnpm test', env: 'SECRET_ENV'})}});
  const result = (toolCallId: string, code?: string) => ({type: 'tool/result',
    data: {turn: 3, message: {toolCallId, content: [text('{"exitCode":0}')]}, error: code && {code}}});
  const events = [
    {type: 'assistant/message', data: {message: {content: [text('INHERITED')]}}},
    {type: 'turn/start', data: {turn: 3}},
    {type: 'assistant/message', data: {turn: 3, message: {content: [text('PUBLIC'), {type: 'reasoning', text: 'PRIVATE'}]}}},
    command('failure'), result('failure'),
    command('interrupted'), result('interrupted', 'TOOL_OUTCOME_UNKNOWN'),
    command('no-evidence'), result('no-evidence'),
    {type: 'tool/call', data: {turn: 3, name: 'apply_patch', callId: 'patch',
      arguments: JSON.stringify({input: '*** Begin Patch\n*** Add File: foo.txt\n+SECRET_FILE_TEXT\n*** End Patch'})}},
    {type: 'tool/call', data: {turn: 3, name: 'inbox', callId: 'read', arguments: '{"target":"abc","action":"read"}'}},
    {type: 'tool/result', data: {turn: 3, message: {toolCallId: 'read', content: [text('REVOKED_INBOX')]}}},
    {type: 'tool/call', data: {turn: 4, name: 'read_messages', callId: 'other', arguments: '{}'}},
    {type: 'assistant/message', data: {turn: 4, message: {content: [text('MIXED_SOURCE')]}}},
  ].map((data, seq) => ({...data, seq, time: 123}));
  const cut = {events, inheritedEventCount: 1, header: {id: 's', agentPreset: 'nano:a:1'}, [Symbol.dispose]() {}};
  const ctx = {sessionQuery: {observeSession: async () => cut}};
  const page = await readHandoff(ctx as any, {agentId: 'a', sessionId: 's', limit: 64}, undefined,
    async (_sessionId, event) => event.seq === 4 ?
      {...event, data: {...event.data, nanoToolView: {commandExitCode: 1}}} as SessionEvent : event);
  expect(JSON.stringify(page)).not.toMatch(/INHERITED|SECRET|PRIVATE|REVOKED_INBOX|MIXED_SOURCE/);
  expect(JSON.stringify(page)).toContain('PUBLIC');
  expect(JSON.stringify(page)).toContain('foo.txt');
  expect(page.events.find(e => e.seq === 6)?.data).toMatchObject({handoff_terminal: 'synthetic', message: {content: []}});
  expect(page.events.find(e => e.seq === 8)?.data).toMatchObject({handoff_terminal: 'synthetic'});
  expect(page.events.find(e => e.seq === 4)?.data).toMatchObject({handoff_terminal: 'result', exit_code: 1});
});
