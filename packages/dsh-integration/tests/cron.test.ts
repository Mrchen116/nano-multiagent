import { submitOwnerText } from './helpers/native-session.js';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { nativeRuntimeHome } from './helpers/native-runtime-home.js';
import { prepareProfile, RuntimeClient } from '../lib/client.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';

function onceAfterRRule(ms: number): string {
  const iso = new Date(Date.now() + ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  return `DTSTART:${iso}\nRRULE:FREQ=DAILY;COUNT=1`;
}

it('keeps tool-only schedules alive across restart, fences Cron shutdown against active (not paused) schedules, and exempts view during hold', async () => {
  const { home, startClient, removeHome, installTestPlugin } = await nativeRuntimeHome('nano-schedule-test-');
  let client: RuntimeClient | undefined;
  const off = { intelligent_ui: false, task_graph: false, memory_curation: false, skill_creation: false, cron_scheduling: false, heartbeat: false };
  const agent = {
    knowledge: { memoryMode: 'legacy' },
    agentId: 'a',
    workspace: home,
    revision: '1',
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    features: off,
    toolAllowlist: ['schedule_create', 'task_graph', 'skill_manage', 'memory'],
  };
  const binding = { sessionId: 'session-a', agentId: 'a', revision: '1', ownerId: 'owner', cwd: home };
  const start = async () => {
    client = startClient();
    registerNoopTaskHosts(client);
    await client.rpc.request('initialize', { protocol: 1, agents: [agent], bindings: [binding] });
    await client.rpc.request('session.ensure', binding);
  };
  try {
    await installTestPlugin('tool-only', 'fixture.mjs', `export const name='tool-only'; export const inject=['llm'];
export function apply(ctx) { const steps=new Map(); ctx.on('llm/stream', async function*(o) {
  const human=o.messages.findLast(message=>message.role==='user' && message.source?.kind==='user');
  const key=human?.id; const step=steps.get(key)||0; steps.set(key,step+1);
  if(key==='tool-only' && step<3) {
    const soon=new Date(Date.now()+1500).toISOString().replace(/[-:]/g,'').replace(/\\.\\d{3}Z$/,'Z');
    const calls=[['memory',{action:'add',target:'memory',content:'Environment fact from an explicit tool call.'}],
      ['skill_manage',{action:'create',name:'tool-only-method',content:'---\\nname: tool-only-method\\ndescription: Explicit tool call\\n---\\nCheck the result.'}],
      ['schedule_create',{title:'Tool only',prompt:'Tool-only reminder',rrule:'DTSTART:'+soon+'\\nRRULE:FREQ=DAILY;COUNT=1'}]];
    const [name,args]=calls[step]; yield {type:'block-end',index:0,block:{type:'tool-call',id:'tool-only-'+step,name,arguments:JSON.stringify(args)}};
    yield {type:'finish',reason:{kind:'tool-calls'}};
  } else { yield {type:'block-end',index:0,block:{type:'text',text:'done'}}; yield {type:'finish',reason:{kind:'stop'}}; }
}); }`);
    await start();
    const view = await client!.rpc.request('session.capabilities', { sessionId: binding.sessionId }) as { tools: string[]; prompt: { sections: { name: string }[] } };
    expect(view.tools).toEqual(expect.arrayContaining(['schedule_create', 'task_graph', 'skill_manage', 'memory']));
    expect(view.tools).not.toContain('schedule_list');
    expect(JSON.stringify(view.prompt)).not.toContain('nano-cron');
    expect(JSON.stringify(view.prompt)).not.toContain('nano-task-graphs');
    expect(JSON.stringify(view.prompt)).toContain('verified errors or missing steps');
    await submitOwnerText(client!, binding.sessionId, 'tool-only', 'Call the three selected tools');
    await expect.poll(async () => (await client!.rpc.request('schedule.command', { agentId: 'a', action: 'catalog' }) as unknown[]).length).toBe(1);
    const [task] = await client!.rpc.request('schedule.command', { agentId: 'a', action: 'catalog' }) as { id: string }[];
    expect(await readFile(join(home, '.nanoassistant/memory-legacy/MEMORY.md'), 'utf8')).toContain('Environment fact');
    expect(await readFile(join(home, '.agents/skills/tool-only-method/SKILL.md'), 'utf8')).toContain('Check the result');
    expect(await client!.rpc.request('knowledge.facts', {})).toMatchObject({ reviews: [] });
    await expect.poll(async () => await client!.rpc.request('schedule.evidence', { sessionId: binding.sessionId }), { timeout: 6000 })
      .toEqual(expect.arrayContaining([expect.objectContaining({ scheduleId: task!.id, accepted: true })]));

    const future = await client!.rpc.request('schedule.command', {
      agentId: 'a',
      sessionId: binding.sessionId,
      action: 'create',
      args: { title: 'Future', prompt: 'Future', rrule: onceAfterRRule(3_600_000) },
    }) as { id: string; status: string };
    expect(future.status).toBe('active');
    expect(await client!.rpc.request('schedule.wait.inspect', { agentId: 'a', sessionId: binding.sessionId, scheduleId: future.id })).toMatchObject({ valid: true });
    await client!.shutdown(); client = undefined; await start();
    expect(await client!.rpc.request('schedule.command', { agentId: 'a', action: 'catalog' }))
      .toEqual(expect.arrayContaining([expect.objectContaining({ id: future.id, status: 'active' })]));

    const cronTools = ['schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit'];
    const enabled = { ...agent, revision: '2', features: { ...off, cron_scheduling: true }, toolAllowlist: [...agent.toolAllowlist, ...cronTools] };
    expect(await client!.rpc.request('configuration.apply', enabled)).toMatchObject({ effective: true });

    // Active schedule blocks closing Cron.
    const candidate = { ...agent, revision: '3' };
    expect(await client!.rpc.request('configuration.prepare', { operationId: 'blocked', fingerprint: '3', config: candidate }))
      .toMatchObject({ ready: false, blocks: [{ code: 'active_schedules' }] });
    expect(await client!.rpc.request('configuration.usage', { agentId: 'a' })).toMatchObject({ active_schedules: 1 });

    // Pausing the schedule unblocks Cron shutdown (only active schedules block) AND wait.inspect reports invalid.
    const paused = await client!.rpc.request('schedule.command', {
      agentId: 'a',
      sessionId: binding.sessionId,
      action: 'edit',
      args: { id: future.id, action: 'update', active: false },
    }) as { id: string; status: string };
    expect(paused.status).toBe('paused');
    expect(await client!.rpc.request('schedule.wait.inspect', { agentId: 'a', sessionId: binding.sessionId, scheduleId: future.id })).toMatchObject({ valid: false });
    expect(await client!.rpc.request('configuration.usage', { agentId: 'a' })).toMatchObject({ active_schedules: 0 });
    expect(await client!.rpc.request('configuration.prepare', { operationId: 'close', fingerprint: '3', config: candidate })).toMatchObject({ ready: true });

    // While configuration.prepare holds mutations, read-only `view` remains allowed while `create`/`edit` are rejected.
    expect(await client!.rpc.request('schedule.command', {
      agentId: 'a',
      sessionId: binding.sessionId,
      action: 'view',
      args: { id: future.id },
    })).toMatchObject({ id: future.id, status: 'paused' });
    await expect(client!.rpc.request('schedule.command', {
      agentId: 'a',
      sessionId: binding.sessionId,
      action: 'create',
      args: { title: 'Race', prompt: 'Race', rrule: onceAfterRRule(60_000) },
    })).rejects.toThrow('reserved');
    await expect(client!.rpc.request('schedule.enabled', { agentId: 'a', enabled: false })).rejects.toThrow('configuration.prepare');
    await expect(client!.rpc.request('configuration.features', { agentId: 'a', features: off })).rejects.toThrow('configuration.prepare');

    expect(await client!.rpc.request('configuration.apply', { ...candidate, operationId: 'close', fingerprint: '3' })).toMatchObject({ effective: true });
    expect((await client!.rpc.request('session.capabilities', { sessionId: binding.sessionId }) as { tools: string[] }).tools).toContain('schedule_create');
    await client!.shutdown(); client = undefined;
  } finally { await removeHome(client, 'SIGKILL'); }
}, 30_000);

it('recovers admitted schedule identity when the process dies before the timer receipt commits', async () => {
  const { home, startClient, removeHome } = await nativeRuntimeHome('nano-cron-gap-');
  let client: RuntimeClient | undefined;
  const agent = { agentId: 'gap', revision: '1', provider: 'deepseek-official', model: 'deepseek-flash', features: { cron_scheduling: true } };
  const binding = { sessionId: 'gap-session', agentId: 'gap', revision: '1', ownerId: 'owner', cwd: home };
  try {
    const fault = join(home, 'flush-fault.mjs');
    await writeFile(fault, `import {writeFileSync} from 'node:fs'; export const name='flush-fault'; export function apply(ctx) {
      ctx.on('session/flush', session => {
        if (!session.snapshotEvents().some(event => event.type==='agent/inbox/spliced' && event.data.inserted.some(message => message.source?.kind==='schedule'))) return;
        const original=session.snapshotEvents().filter(event=>event.type==='agent/inbox/spliced').flatMap(event=>event.data.inserted).find(message=>message.source?.kind==='schedule');
        if(original)writeFileSync(process.env.DSH_HOME+'/original-admission',original.id);
        return new Promise(() => setTimeout(() => {
          writeFileSync(process.env.DSH_HOME+'/kill-pid', String(process.pid));
          process.kill(process.pid, 'SIGKILL');
        }, 100));
      });
    }`);
    await prepareProfile(home, [{ insert: [{ id: 'flush-fault', name: fault }] }]);
    client = startClient();
    registerNoopTaskHosts(client);
    await client.rpc.request('initialize', { protocol: 1, agents: [agent], bindings: [binding] });
    await client.rpc.request('session.ensure', binding);
    const task = await client.rpc.request('schedule.command', {
      agentId: 'gap',
      sessionId: binding.sessionId,
      action: 'create',
      args: { title: 'gap', prompt: 'gap', rrule: onceAfterRRule(1500) },
    }) as { id: string };
    const exit = await client.exited;
    // A self-issued SIGKILL on Windows reports TerminateProcess's status, without a signal.
    expect(await readFile(join(home, 'kill-pid'), 'utf8')).toBe(String(client.process.pid));
    expect(exit).toEqual(process.platform === 'win32' ? { code: 1, signal: null } : { code: null, signal: 'SIGKILL' });
    client = undefined;
    await prepareProfile(home); agent.features.cron_scheduling = false;
    client = startClient();
    registerNoopTaskHosts(client);
    await client.rpc.request('initialize', { protocol: 1, agents: [agent], bindings: [binding] });
    await client.rpc.request('session.ensure', binding);
    const catalog = await client.rpc.request('schedule.command', { agentId: 'gap', action: 'catalog' });
    expect(catalog).toMatchObject([{ id: task.id }]);
    const evidence = await client.rpc.request('schedule.evidence', { sessionId: binding.sessionId });
    const original = await readFile(join(home, 'original-admission'), 'utf8');
    expect(evidence).toEqual(expect.arrayContaining([expect.objectContaining({ scheduleId: task.id, messageId: original, trigger: 'timed', accepted: true })]));
    expect((evidence as { messageId: string }[])[0]!.messageId).toBeTruthy();
    await client.shutdown(); client = undefined;
  } finally { await removeHome(client, 'SIGKILL'); }
}, 20_000);

it('exposes aligned DSH 4-tool surface without target, enforces main-session isolation, and hides all 4 schedule_* tools from ordinary child subagents', async () => {
  const { home, startClient, removeHome, installTestPlugin } = await nativeRuntimeHome('nano-cron-surface-');
  let client: RuntimeClient | undefined;
  const agent = {
    agentId: 'main',
    workspace: home,
    mode: 'single_thread' as const,
    revision: '1',
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    features: { cron_scheduling: true, task_graph: false, heartbeat: false, dreaming: false },
    toolAllowlist: ['subagent', 'schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit'],
    approval: { dangerouslySkipPermissions: true },
  };
  const rootBinding = { sessionId: 'root-main', agentId: 'main', revision: '1', ownerId: 'owner', cwd: home };
  const otherBinding = { sessionId: 'other-main', agentId: 'main', revision: '1', ownerId: 'owner', cwd: home };
  try {
    await installTestPlugin('surface-probe', 'probe.mjs', `import { appendFileSync } from 'node:fs';
export const name = 'surface-probe';
export const inject = ['llm'];
export function apply(ctx) {
  let rootStep = 0;
  ctx.on('llm/stream', async function* (o) {
    appendFileSync(process.env.DSH_HOME + '/calls.jsonl', JSON.stringify({
      sessionId: o.sessionId,
      tools: (o.tools || []).map(t => ({ name: t.name, description: t.description, parameters: t.parameters })),
    }) + '\\n');
    if (o.sessionId === 'root-main' && rootStep === 0) {
      rootStep++;
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'spawn-child', name: 'subagent',
        arguments: JSON.stringify({ prompt: 'Report your available tools.', description: 'Check child tools' }) } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
}`);
    client = startClient();
    registerNoopTaskHosts(client);
    await client.rpc.request('initialize', { protocol: 1, agents: [agent], bindings: [rootBinding, otherBinding] });
    await client.rpc.request('session.ensure', rootBinding);
    await client.rpc.request('session.ensure', otherBinding);

    // Trigger root turn that spawns an ordinary child subagent (isOrdinaryChild).
    await submitOwnerText(client, 'root-main', 'check-surface', 'Spawn a child subagent.');
    type CallEntry = {
      sessionId: string;
      tools: { name: string; description: string; parameters: { properties?: Record<string, unknown> } }[];
    };
    const readCalls = async (): Promise<CallEntry[]> => {
      const raw = await readFile(join(home, 'calls.jsonl'), 'utf8').catch(() => '');
      return raw.trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as CallEntry);
    };
    await expect.poll(async () => (await readCalls()).some(c => c.sessionId !== 'root-main'), { timeout: 10_000 }).toBe(true);
    await expect.poll(async () => (await client!.rpc.request('session.lookup', {
      sessionId: 'root-main', inputId: 'check-surface',
    }) as { terminal?: unknown }).terminal, { timeout: 10_000 }).toBeTruthy();

    const calls = await readCalls();
    const rootCall = calls.find(c => c.sessionId === 'root-main')!;
    const childCall = calls.find(c => c.sessionId !== 'root-main')!;
    expect(childCall).toBeDefined();

    // 1) Root sees exactly the 4 aligned tools (no legacy names, no target parameter, full RRULE_HELP).
    const rootSchedTools = rootCall.tools.filter(t => t.name.startsWith('schedule_'));
    expect(rootSchedTools.map(t => t.name).sort()).toEqual(['schedule_create', 'schedule_edit', 'schedule_list', 'schedule_view']);
    const createTool = rootSchedTools.find(t => t.name === 'schedule_create')!;
    expect(Object.keys(createTool.parameters.properties ?? {}).sort()).toEqual(['prompt', 'rrule', 'title']);
    expect(JSON.stringify(createTool.parameters.properties?.rrule)).toContain('RFC 5545');
    expect(JSON.stringify(createTool.parameters.properties?.rrule)).toContain('COUNT=1');
    expect(createTool.parameters.properties).not.toHaveProperty('target');
    const listTool = rootSchedTools.find(t => t.name === 'schedule_list')!;
    expect(listTool.description).toContain('this main Session');
    const editTool = rootSchedTools.find(t => t.name === 'schedule_edit')!;
    expect(editTool.parameters.properties).not.toHaveProperty('target');

    // 2) Ordinary child subagent (isOrdinaryChild) has ZERO schedule_* tools visible.
    expect(childCall.tools.filter(t => t.name.startsWith('schedule_'))).toEqual([]);

    // 3) Cross-session isolation: schedule created in root-main is invisible & uneditable from other-main.
    const created = await client.rpc.request('schedule.command', {
      agentId: 'main',
      sessionId: 'root-main',
      action: 'create',
      args: { title: 'Root secret', prompt: 'Only root', rrule: onceAfterRRule(3_600_000) },
    }) as { id: string; scheduledAtLocal: string; updatedAt: string; status: string };
    expect(created.status).toBe('active');
    expect(created.scheduledAtLocal).toBeTruthy();
    expect(created.updatedAt).toBeTruthy();

    expect(await client.rpc.request('schedule.command', {
      agentId: 'main', sessionId: 'other-main', action: 'list', args: {},
    })).toMatchObject({ items: [], shown: 0, total: 0 });
    expect(await client.rpc.request('schedule.command', {
      agentId: 'main', sessionId: 'other-main', action: 'view', args: { id: created.id },
    })).toEqual({ id: created.id, code: 'schedule_not_found' });
    expect(await client.rpc.request('schedule.command', {
      agentId: 'main', sessionId: 'other-main', action: 'edit', args: { id: created.id, action: 'update', title: 'Hijack' },
    })).toEqual({ id: created.id, code: 'schedule_not_found' });
    expect(await client.rpc.request('schedule.command', {
      agentId: 'main', sessionId: 'other-main', action: 'delete', args: { id: created.id },
    })).toEqual({ id: created.id, deleted: false, code: 'schedule_not_found' });

    // 4) Optimistic concurrency on edit & delete + jobs 3-state status projection.
    expect(await client.rpc.request('schedule.command', {
      agentId: 'main', sessionId: 'root-main', action: 'edit',
      args: { id: created.id, action: 'update', title: 'Stale', expectedUpdatedAt: '1999-01-01T00:00:00.000Z' },
    })).toEqual({ id: created.id, code: 'schedule_conflict' });
    expect(await client.rpc.request('schedule.command', {
      agentId: 'main', sessionId: 'root-main', action: 'delete',
      args: { id: created.id, expectedUpdatedAt: '1999-01-01T00:00:00.000Z' },
    })).toEqual({ id: created.id, deleted: false, code: 'schedule_conflict' });

    const jobs = await client.rpc.request('schedule.command', { agentId: 'main', action: 'jobs' }) as Array<{ id: string; status: string; enabled: boolean }>;
    expect(jobs).toEqual([expect.objectContaining({ id: created.id, status: 'active', enabled: true })]);

    expect(await client.rpc.request('schedule.command', {
      agentId: 'main', sessionId: 'root-main', action: 'delete',
      args: { id: created.id, expectedUpdatedAt: created.updatedAt },
    })).toEqual({ id: created.id, deleted: true });

    await client.shutdown(); client = undefined;
  } finally { await removeHome(client, 'SIGKILL'); }
}, 30_000);
