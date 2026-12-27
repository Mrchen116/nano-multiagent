import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { NodeStore } from '../src/store.js';
import { tokenUsage, toolPresentation } from '../src/presentation.js';
import { projectWorkEvent, workCheckpoint, workSuffix } from '../src/work-projection.js';

it('removes only the retired Agent command receipts with mixed legacy result formats', () => {
  const store = new NodeStore(':memory:', 'o');
  try {
    const keys = (agent: string, session: string) => [
      `${agent}:message-1`,`${agent}:external:${agent}:app:provider-message`,`published:${session}:1`,`interactive-delivered:${session}:1`,
      `task-approval-visible:${session}:1`,`model-placeholder:${session}:1`,`image-failed:${session}:m1`,`${session}:1:failure:2`,`${session}:1:switched`,
    ];
    const a=keys('a','session-a'), b=keys('ab','session-ab');
    for (const key of [...a,...b]) store.saveCommand(key,'Previously delivered');
    store.purgeAgent('a',['session-a']);
    expect(a.map(key=>store.command(key))).toEqual(a.map(()=>undefined));
    expect(b.map(key=>store.command(key))).toEqual(b.map(()=>'Previously delivered'));
  } finally { store.close(); }
});

it('recovers input attribution and confirmed delivery without creating a second send', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'nano-node-store-'));
  const path = join(directory, 'node.sqlite3');
  const binding = { sessionId: 's1', conversationId: 'c1', agentId: 'a1', ownerId: 'o1', cwd: directory, revision: '1' };
  const input = { relay_task_id: 'r1', agent_id: 'a1', conversation_id: 'c1', idempotency_key: 'upstream1', metadata: {}, message: {
    id: 'm1', content: 'hello', sender_user_id: 'o1', sender_type: 'user', attachments: [],
  } };
  let store = new NodeStore(path, 'o1');
  try {
    store.bind(binding);
    const inputId = store.receive('s1', input);
    store.inputEvidence(inputId, { accepted: true, turn: 1, terminal: { kind: 'completed' } });
    const send = store.prepareDelivery('s1', 1);
    store.updateDelivery(send.operationId, 'confirmed', 'im-result', 'hello back');
    store.close();
    store = new NodeStore(path, 'o1');
    expect(store.receive('s1', input)).toBe(inputId);
    expect(store.inputs('s1')).toHaveLength(1);
    expect(store.inputForTurn('s1', 1)?.id).toBe(inputId);
    expect(store.prepareDelivery('s1', 1)).toMatchObject({ operationId: send.operationId, state: 'confirmed', messageId: 'im-result' });
    expect(() => new NodeStore(path, 'another-owner')).toThrow('different owner');
  } finally { store.close(); await rm(directory, { recursive: true, force: true }); }
});

it('adds cache buckets to uncached input once and keeps unknown cache fields absent', () => {
  const event = (seq: number, type: string, data: Record<string, unknown>) => ({ seq, type, time: seq, data });
  expect(tokenUsage([
    event(0, 'request/context', { contextWindow: 1000 }),
    event(1, 'assistant/message', { turn: 1, usage: { inputTokens: 10, cacheReadTokens: 20, cacheWriteTokens: 5, outputTokens: 3, totalTokens: 38 } }),
    event(2, 'request/context', { contextWindow: 2000 }),
  ], 1)).toEqual({ context_used: 35, output: 3, total: 38, cache_read_tokens: 20, cache_total_input_tokens: 35, context_window: 1000 });
  expect(tokenUsage([event(0, 'assistant/message', { turn: 2, usage: { inputTokens: 10, outputTokens: 3 } })], 2)).toEqual({ context_used: 10, output: 3 });
});

it.each([
  {kind: 'schedule'},
  {kind: 'nano-system', channel: 'schedule', lifecycle_revision: 1},
])('projects schedule admission from $kind with its original message identity across replay', source => {
  const store = new NodeStore(':memory:', 'o');
  store.bind({ sessionId: 's', conversationId: 'chat', agentId: 'a', ownerId: 'o', cwd: '/tmp', revision: '1' });
  const message = { id: 'native-schedule-id', content: [{ type: 'text', text: 'reminder' }], source };
  const events = [{ seq: 1, time: 1, type: 'agent/inbox/spliced', data: { inserted: [message] } }];
  try {
    store.recordEvents('s', events); store.recordEvents('s', events);
    expect(store.inputs('s')).toHaveLength(1);
    expect(store.inputs('s')[0]).toMatchObject({ id: message.id, accepted: true,
      input: { conversation_id: 'chat', metadata: { runtime_input_id: message.id, origin: 'schedule' } } });
  } finally { store.close(); }
});

it.each(['List available commands', ''])('keeps Bash descriptions and command output in separate presentation fields (%s)', description => {
  const command = 'pwd; compgen -c | sort -u | head -100';
  const output = '/workspace\n' + 'available-command\n'.repeat(100);
  const call = {seq: 1, time: 1, type: 'tool/call', data: {callId: 'bash', name: 'bash', arguments: JSON.stringify({description, command})}};
  const native = {card: 'terminal', output, exitCode: 0};
  const result = {seq: 2, time: 2, type: 'tool/result', data: {
    message: {toolCallId: 'bash', content: [{type: 'text', text: output}], isError: false},
    nanoToolView: {call: {card: 'terminal', title: command, description}, result: native},
  }};
  expect(toolPresentation(call, [call])?.output).toBe(description || command);
  expect(toolPresentation(result, [call, result])).toMatchObject({output: description || command, detail: {content: output, native_view: native}});
});

it.each([
  ['read', {file_path: 'report.md'}, 'Read report.md', {card: 'read', path: 'report.md'}],
  ['write', {file_path: 'report.md'}, 'Write report.md', {card: 'diff', diffs: []}],
  ['edit', {file_path: 'report.md'}, 'Edit report.md', {card: 'diff', diffs: []}],
  ['grep', {pattern: 'report'}, 'Search report', {card: 'search', shape: 'matches', matches: [], total: 0}],
  ['web_fetch', {url: 'https://example.com'}, 'Fetch example.com', {card: 'web', kind: 'fetch', url: 'https://example.com', statusCode: 200}],
  ['subagent', {description: 'Research topic'}, 'Research topic', {card: 'generic'}],
  ['custom', {}, 'Owner tool summary', {card: 'generic'}],
] as const)('preserves %s presenter summaries separately from full detail', (name, input, title, native) => {
  const output = 'FULL_RESULT\n'.repeat(100);
  const call = {seq: 1, time: 1, type: 'tool/call', data: {callId: 'c', name, arguments: JSON.stringify(input), nanoToolView: {call: {card: 'generic', title}}}};
  const result = {seq: 2, time: 2, type: 'tool/result', data: {message: {toolCallId: 'c', content: [{type: 'text', text: output}]}, nanoToolView: {call: {card: 'generic', title}, result: native}}};
  expect(toolPresentation(call, [call])?.output).toBe(title);
  expect(toolPresentation(result, [call, result])).toMatchObject({output: title, detail: {content: output, native_view: native}});
});

it.each([
  {isError: false, surfaceOp: 'append' as const},
  {isError: true, surfaceOp: 'append' as const},
  {isError: false, surfaceOp: undefined},
  {isError: true, surfaceOp: undefined},
])('keeps original tool execution facts across context replacement and replay (%j)', ({isError, surfaceOp}) => {
  const call = {seq: 2653, time: 1793102128951, type: 'tool/call', data: {callId: 'read', name: 'read', arguments: '{"file_path":"report.md"}'}};
  const result = {seq: 2656, time: 1793102129049, type: 'tool/result', surfaceOp, data: {
    message: {toolCallId: 'read', isError, content: [{type: 'text', text: 'Original execution output'}]},
    nanoToolView: {result: {card: 'read', path: 'report.md'}},
  }};
  const replacement = {seq: 3079, time: 1793103241282, type: 'tool/result',
    surfaceOp: {op: 'replace' as const, startSeq: result.seq, endSeq: result.seq}, sourceEventSeqs: [result.seq],
    data: {message: {toolCallId: 'read', isError: false, content: [{type: 'text', text: '[pruned]'}]}}};
  const events = [call, result, {seq: 3078, time: replacement.time, type: 'compaction/prune', data: {}}, replacement];
  const original = structuredClone(events);
  const live = events.flatMap((event, index) => projectWorkEvent('s', event, events.slice(0, index + 1)) ?? []);
  const store = new NodeStore(':memory:', 'o');
  try {
    store.bind({sessionId: 's', conversationId: 'chat', agentId: 'a', ownerId: 'o', cwd: '/tmp', revision: '1'});
    store.recordEvents('s', events);
    const history = store.events('s');
    const replay = history.flatMap(event => projectWorkEvent('s', event, history) ?? []);
    expect(replay).toEqual(live);
    expect(live.map(event => event.type)).toEqual(['tool_start', 'tool_end']);
    expect(live[1]?.payload).toMatchObject({duration_ms: 98, is_error: isError,
      presentation: {detail: {content: 'Original execution output', native_view: {card: 'read', path: 'report.md'}}}});
    // The model-context replacement remains in the durable log; only Work ignores it.
    expect(history).toEqual(original);
    expect(events).toEqual(original);
  } finally { store.close(); }
});

it('bounds presenter-less summaries without losing their complete output', () => {
  const output = 'Custom tool output\n'.repeat(100);
  const call = {seq: 1, time: 1, type: 'tool/call', data: {callId: 'c', name: 'custom', arguments: '{}'}};
  const result = {seq: 2, time: 2, type: 'tool/result', data: {message: {toolCallId: 'c', content: [{type: 'text', text: output}]}}};
  expect(toolPresentation(result, [call, result])?.output).toHaveLength(80);
  expect(toolPresentation(result, [call, result])?.detail).toMatchObject({content: output});
});

it.each([
  ['Bash', {command: 'pnpm --filter @nano/im-server test\necho done'}, 'pnpm --filter @nano/im-server test'],
  ['commandExecution', {command: 'git status --short', cwd: '/repo'}, 'git status --short'],
  ['Read', {file_path: 'apps/im-server/src/server.ts'}, 'apps/im-server/src/server.ts'],
  ['fileChange', {changes: [{path: 'src/a.ts'}, {path: 'src/b.ts'}]}, 'src/a.ts, src/b.ts'],
  ['Grep', {pattern: 'latest_tool', glob: '*.ts'}, 'latest_tool (*.ts)'],
  ['inbox', {action: 'read', target: 'c_team'}, 'read c_team'],
  ['delegate_worker', {action: 'start', label: '排查限流问题', runtime: 'codex'}, 'start · 排查限流问题 · codex'],
] as const)('extracts concise argument summaries for %s CLI and host tools across start and completion', (name, input, expectedSummary) => {
  const call = {seq: 1, time: 1, type: 'tool/call', data: {callId: 'cli-1', name, arguments: JSON.stringify(input)}};
  const result = {seq: 2, time: 5, type: 'tool/result', data: {message: {toolCallId: 'cli-1', isError: false, content: [{type: 'text', text: 'VERBOSE_FILE_OR_STDOUT_BODY\n'.repeat(20)}]}}};
  expect(toolPresentation(call, [call])?.output).toBe(expectedSummary);
  expect(toolPresentation(result, [call, result])).toMatchObject({
    output: expectedSummary,
    status: 'completed',
    duration_ms: 4,
  });
});


it('projects compaction metrics even when the standalone receipt crosses pages', () => {
  const start = {seq: 1, time: 1000, type: 'compaction/start', data: {compactionId: 'compact', turn: null}};
  const summary = {seq: 2, time: 1030, type: 'compaction/summary', data: {
    compactionId: 'compact', shadowedTokenCount: 5230, summary: [{type: 'text', text: 'Private checkpoint'}],
  }};
  const checkpoint = workCheckpoint('main', 2, [start, summary]);
  expect(checkpoint.replayFrom).toBe(3);
  expect(JSON.stringify(checkpoint)).not.toContain('Private checkpoint');
  const manual = {seq: 3, time: 1042, type: 'compaction/end', data: {compactionId: 'compact', turn: null, sourceCommandId: 'cmd'}};
  const suffix = workSuffix([manual], checkpoint);
  expect(projectWorkEvent('main', manual, suffix)).toEqual({
    type: 'control_result', turn: undefined,
    payload: {command: 'compact', status: 'completed', manual: true, duration_ms: 42, replaced_tokens: 5230},
  });
  expect(workCheckpoint('main', 3, suffix).compaction).toBeUndefined();
  const automatic = {...manual, data: {compactionId: 'compact', turn: 7, error: 'interrupted'}};
  expect(projectWorkEvent('main', automatic, [start, summary, automatic])).toEqual({
    type: 'control_result', turn: 7, payload: {command: 'compact', status: 'failed', error: 'interrupted', duration_ms: 42},
  });
});

it('retains cumulative cache hit counts and denominator in Work turn usage', () => {
  const events = [
    {seq:1,time:1,type:'assistant/message',data:{turn:1,usage:{inputTokens:10,cacheReadTokens:20,outputTokens:3}}},
    {seq:2,time:2,type:'assistant/message',data:{turn:1,usage:{inputTokens:5,cacheReadTokens:15,outputTokens:2}}},
    {seq:3,time:3,type:'turn/end',data:{turn:1,reason:{kind:'completed'}}},
  ];
  expect(projectWorkEvent('main',events[2]!,events)?.payload.usage).toMatchObject({context_used:20,output:5,cache_read_tokens:35,cache_total_input_tokens:50});
});


it('maps native reasoning, model carry-forward, child messages and terminal duration', () => {
  const events = [
    {seq:1,time:1,type:'request/header',data:{header:{config:{model:'provider:model'}}}},
    {seq:2,time:10,type:'turn/start',data:{turn:2}},
    {seq:3,time:11,type:'user/message',data:{id:'child-return',source:{kind:'subagent-settled',senderSessionId:'child'},content:[{type:'text',text:'Child result'}]}},
    {seq:4,time:12,type:'assistant/message',data:{turn:2,message:{id:'answer',content:[{type:'reasoning',text:'Visible reasoning'},{type:'text',text:'Answer'}]}}},
    {seq:5,time:50,type:'turn/end',data:{turn:2,reason:{kind:'error',error:{code:'AUTH',message:'Rejected'}}}},
  ];
  expect(projectWorkEvent('main',events[1]!,events)?.payload).toMatchObject({model:'provider:model',trigger:{kind:'background_task'}});
  expect(projectWorkEvent('main',events[2]!,events)).toMatchObject({turn:2,payload:{text:'Child result',source_session_id:'child',role:'system'}});
  expect(projectWorkEvent('main',events[3]!,events)?.payload).toMatchObject({text:'Answer',reasoning_content:'Visible reasoning'});
  expect(projectWorkEvent('main',events[4]!,events)?.payload).toMatchObject({status:'failed',elapsed_ms:40,error:{code:'AUTH'}});
});
it('preserves pending native arguments and classifies native tool cancellation', () => {
  const call={seq:1,time:10,type:'tool/call',data:{callId:'c',name:'bash',arguments:'{"command":"pwd"}',nanoToolView:{call:{card:'terminal',title:'pwd',cwd:'/workspace'}}}};
  const result={seq:2,time:20,type:'tool/result',data:{error:{name:'AbortError',code:'ABORTED_BEFORE_DISPATCH'},message:{toolCallId:'c',isError:true,content:[{type:'text',text:'Cancelled'}]}}};
  expect(toolPresentation(call,[call])?.detail).toMatchObject({native_call:{title:'pwd',cwd:'/workspace'}});
  expect(toolPresentation(result,[call,result])).toMatchObject({reason:'interrupted',duration_ms:10,detail:{error:{code:'ABORTED_BEFORE_DISPATCH'}}});
});
it('distinguishes pi-ai zero cache counters from absent provider accounting', () => {
  const answers=[{seq:1,time:1,type:'assistant/message',data:{turn:1,usage:{inputTokens:10,outputTokens:2},stream:[{type:'chunk',chunk:{type:'finish',replayState:{response:{kind:'pi-ai'}}}}]}}];
  expect(tokenUsage(answers,1)).toMatchObject({cache_read_tokens:0,cache_total_input_tokens:10});
  expect(tokenUsage([{...answers[0]!,data:{...answers[0]!.data,stream:[]}}],1)).not.toHaveProperty('cache_read_tokens');
});

it('preserves native background delegation kind without declaring the child complete', () => {
  const call={seq:1,time:1,type:'tool/call',data:{callId:'child',name:'subagent',arguments:'{"prompt":"Research"}'}};
  const result={seq:2,time:2,type:'tool/result',data:{message:{toolCallId:'child',content:[{type:'text',text:'started subagent child-session'}]},nanoToolView:{childSessionId:'child-session',delegationKind:'continuable'}}};
  expect(toolPresentation(result,[call,result])).toMatchObject({status:'completed',detail:{delegation_kind:'continuable',child_session_id:'child-session',content:'started subagent child-session'}});
});

it('keeps a native worker helper result readable without a link to hidden Work', () => {
  const events = [
    {seq:1,time:1,type:'tool/call',data:{turn:1,callId:'launch',name:'subagent',arguments:'{}'}},
    {seq:2,time:2,type:'tool/result',data:{turn:1,message:{toolCallId:'launch',content:[{type:'text',text:'helper result'}]},
      nanoToolView:{childSessionId:'helper',relatedSessionId:'target'}}},
  ];
  const project = (workerParentId?:string) => projectWorkEvent('child',events[1]!,events,true,workerParentId);
  expect(project()?.payload).toMatchObject({related_session_ids:['target'],presentation:{detail:{child_session_id:'helper'}}});
  const result = project('root');
  expect(result?.payload).toMatchObject({presentation:{detail:{content:'helper result'}}});
  expect(result).not.toHaveProperty('payload.presentation.detail.child_session_id');
  expect(result).not.toHaveProperty('payload.related_session_ids');
});

it('purges agents cleanly on both fresh DBs (no schedule_runs) and legacy DBs with foreign-keyed schedule_runs rows', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const directory = await mkdtemp(join(tmpdir(), 'nano-node-purge-'));
  const freshPath = join(directory, 'fresh.sqlite3');
  const legacyPath = join(directory, 'legacy.sqlite3');
  try {
    // 1) Fresh DB does not create schedule_runs and purges without error.
    const fresh = new NodeStore(freshPath, 'owner');
    fresh.bind({ sessionId: 's-fresh', conversationId: 'c-fresh', agentId: 'agent-fresh', ownerId: 'owner', cwd: directory, revision: '1' });
    fresh.purgeAgent('agent-fresh', ['s-fresh']);
    fresh.close();
    const freshRaw = new DatabaseSync(freshPath);
    expect(freshRaw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='schedule_runs'").get()).toBeUndefined();
    freshRaw.close();

    // 2) Legacy DB with schedule_runs referencing sessions(session_id) under PRAGMA foreign_keys=ON purges cleanly.
    const legacy = new NodeStore(legacyPath, 'owner');
    legacy.bind({ sessionId: 's-legacy', conversationId: 'c-legacy', agentId: 'agent-legacy', ownerId: 'owner', cwd: directory, revision: '1' });
    legacy.close();
    const legacyRaw = new DatabaseSync(legacyPath);
    legacyRaw.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE schedule_runs (
        operation_id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        session_id TEXT NOT NULL REFERENCES sessions(session_id),
        schedule_id TEXT NOT NULL,
        result_json TEXT,
        updated_at INTEGER NOT NULL
      );
      INSERT INTO schedule_runs VALUES ('op-1', 'agent-legacy', 's-legacy', 'sched-1', '{"ok":true}', 1);
    `);
    legacyRaw.close();
    const reopened = new NodeStore(legacyPath, 'owner');
    expect(() => reopened.purgeAgent('agent-legacy', ['s-legacy'])).not.toThrow();
    reopened.close();
    const verifyRaw = new DatabaseSync(legacyPath);
    expect(verifyRaw.prepare('SELECT COUNT(*) AS count FROM schedule_runs WHERE agent_id=?').get('agent-legacy')).toEqual({ count: 0 });
    expect(verifyRaw.prepare('SELECT COUNT(*) AS count FROM sessions WHERE agent_id=?').get('agent-legacy')).toEqual({ count: 0 });
    verifyRaw.close();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('queries active single-thread work, active turn, latest trigger source, and later substantive group inputs without scanning history', () => {
  const store = new NodeStore(':memory:', 'owner');
  try {
    store.bind({ sessionId: 'st-retired', conversationId: 'history:st-retired', agentId: 'st', ownerId: 'owner', cwd: '/tmp', revision: '1' });
    store.bind({ sessionId: 'st-live', conversationId: 'group-1', agentId: 'st', ownerId: 'owner', cwd: '/tmp', revision: '2' });
    store.bind({ sessionId: 'ga-main', conversationId: 'global:ga', agentId: 'ga', ownerId: 'owner', cwd: '/tmp', revision: '1' });

    const mkInput = (agentId: string, id: string, metadata: Record<string, unknown> = {}) => ({
      relay_task_id: `r:${id}`,
      idempotency_key: id,
      agent_id: agentId,
      conversation_id: 'group-1',
      metadata,
      message: { id, content: id, sender_user_id: 'owner', sender_type: 'user' as const, attachments: [] },
    });

    const oldId = store.receive('st-retired', mkInput('st', 'old-1', { trigger_source: 'legacy' }));
    store.inputEvidence(oldId, { accepted: true, turn: 1, terminal: { kind: 'completed' } }, true);

    const gaPending = store.receive('ga-main', mkInput('ga', 'ga-1'));
    expect(gaPending).toBe('ga:ga-1');
    expect(store.hasActiveSingleThreadWork([])).toBe(false);
    expect(store.hasActiveSingleThreadWork(['st'])).toBe(false);
    expect(store.hasActiveSingleThreadWork(['ga'])).toBe(true);

    const t1 = store.receive('st-live', mkInput('st', 'm1', { trigger_source: 'user_mention', thread_root_message_id: 'root-a' }));
    expect(store.hasActiveSingleThreadWork(['st'])).toBe(true);
    store.inputEvidence(t1, { accepted: true, turn: 1 });
    expect(store.activeInputTurn('st-live')).toBe(1);
    expect(store.latestInputTriggerSource('st-live')).toBe('user_mention');
    expect(store.hasLaterSubstantiveInput('st-live', 1, 'root-a')).toBe(false);

    store.receive('st-live', mkInput('st', 'm2-ctx', { context_only: true, thread_root_message_id: 'root-a', trigger_source: 'background' }));
    store.receive('st-live', mkInput('st', 'm3-other-thread', { thread_root_message_id: 'root-b', trigger_source: 'thread_reply' }));
    expect(store.latestInputTriggerSource('st-live')).toBe('thread_reply');
    expect(store.hasLaterSubstantiveInput('st-live', 1, 'root-a')).toBe(false);

    store.receive('st-live', mkInput('st', 'm4-same-thread', { thread_root_message_id: 'root-a', trigger_source: 'followup_mention' }));
    expect(store.hasLaterSubstantiveInput('st-live', 1, 'root-a')).toBe(true);

    store.inputEvidence(t1, { accepted: true, turn: 1, terminal: { kind: 'completed' } }, true);
    for (const id of ['st:m2-ctx', 'st:m3-other-thread', 'st:m4-same-thread']) {
      store.inputEvidence(id, { accepted: true, turn: 2, terminal: { kind: 'completed' } }, true);
    }
    expect(store.activeInputTurn('st-live')).toBeUndefined();
    expect(store.hasActiveSingleThreadWork(['st'])).toBe(false);

    const delivery = store.prepareDelivery('st-live', 2);
    store.updateDelivery(delivery.operationId, 'sending', 'im-msg-2', '');
    expect(store.hasActiveSingleThreadWork(['st'])).toBe(true);
    store.updateDelivery(delivery.operationId, 'confirmed', 'im-msg-2', 'done');
    expect(store.hasActiveSingleThreadWork(['st'])).toBe(false);
  } finally {
    store.close();
  }
});
