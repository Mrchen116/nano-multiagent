import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentConfiguration, ExternalCliMainRuntime } from '@nano/product-contracts';
import { buildCliMainSystemPrompt } from '../src/runtime/prompt-builder.js';

const homes: string[] = [];
afterEach(() => homes.splice(0).forEach(home => rmSync(home, { recursive: true, force: true })));

function promptFor(runtime: ExternalCliMainRuntime, personal: boolean, enabledTools: string[], executionMode?: 'native') {
  const agentHome = mkdtempSync(join(tmpdir(), 'main-context-'));
  homes.push(agentHome);
  mkdirSync(join(agentHome, 'memory'));
  writeFileSync(join(agentHome, 'memory', 'MEMORY.md'), 'See [shipping](knowledge/shipping.md).');
  writeFileSync(join(agentHome, 'memory', 'private.md'), 'never preload this page');
  writeFileSync(join(agentHome, 'ROLE.md'), 'Coordinate shipping.');
  const config: AgentConfiguration = {
    agentId: 'a', revision: '1', executionMode, mode: 'global', provider: 'codex', model: '', modelFallbacks: [],
    ...(personal ? { personal: { ownerId: 'u', conversationId: 'dm', bindingId: 'b', epoch: 1 } } : {}),
  };
  return buildCliMainSystemPrompt({ config, agentHome, runtime, enabledTools });
}

describe('external main instructions', () => {
  it.each(['codex', 'claude', 'antigravity', 'acp:local'] as const)('keeps public duties across %s modes and identities', async runtime => {
    for (const personal of [true, false]) {
      for (const native of [true, false]) {
        const tools = ['inbox', 'send_message', ...(native ? [] : ['delegate_worker', 'read_worker'])];
        const { prompt } = await promptFor(runtime, personal, tools, native ? 'native' : undefined);
        expect(prompt.match(/Before starting or delegating substantial work/g)).toHaveLength(1);
        expect(prompt).toContain('work you initiate under standing responsibilities');
        expect(prompt).toContain('standing instructions for silence');
        expect(prompt).toContain('before searching or opening work materials');
        expect(prompt).toContain('delivery format alone');
        expect(prompt).toContain('before claiming completion');
        expect(prompt).toContain('unless already acknowledged or silence applies');
        expect(prompt).toContain('Answer explicit status questions');
        expect(prompt).toContain('not delivery of the requested result');
        expect(prompt).toContain('concrete blocker');
        expect(prompt.includes('choose one speaker for that update')).toBe(!native);
        expect(prompt.includes('Preserve every requested stage')).toBe(!native);
        expect(prompt.includes('Direct thread delegation')).toBe(!native);
        expect(prompt.includes('Keep IM conversation, user and message IDs in your own routing records')).toBe(!native);
        expect(prompt.includes('sole owner')).toBe(personal);
        expect(prompt).not.toContain('list_runtimes');
        if (native) expect(prompt).not.toMatch(/delegate_worker|read_worker/);
        else expect(prompt).toContain(personal ? 'Owner 1:1 DM threads' : 'Crewden IM web DM and group threads');
      }
    }
  });

  it.each(['codex', 'claude', 'antigravity', 'acp:local'] as const)('grounds %s in current sources and enabled capabilities', async runtime => {
    const { prompt } = await promptFor(runtime, true, ['inbox', 'task_graph', 'memory_maintenance', 'delegate_worker']);
    expect(prompt).toContain('Coordinate shipping.');
    expect(prompt).toContain('knowledge/shipping.md');
    expect(prompt).not.toContain('never preload this page');
    for (const cue of ['_index.md', 'complete relevant section', 'format', 'Search matches', 'live', 'handoff', 'task_graph', 'request_ref', 'delegate_worker']) {
      expect(prompt).toContain(cue);
    }
    expect(prompt).not.toContain('agent_management');
    expect(prompt).not.toContain('crewden describe');
    const enabled = await promptFor(runtime, true, ['inbox', 'crewden', 'agent_management', 'node_management', 'agent_creation']);
    expect(enabled.prompt).toContain('independently check other owned Agents');
    expect(enabled.prompt).toContain('crewden describe');
    expect(enabled.prompt).toContain('Client-only settings');
    expect(enabled.prompt).toContain('current continuation message');
  });

  it('does not teach independent experts to impersonate, delegate or run unavailable maintenance', async () => {
    const { prompt } = await promptFor('codex', false, ['inbox', 'send_message']);
    expect(prompt).not.toMatch(/send_user_message|delegate_worker|memory_maintenance|task_graph/);
    expect(prompt).toContain('requester');
    expect(prompt).toContain('sender.represents');
  });
});

it('only advertises event sources to Global agents', async () => {
  const { cliMainToolsForConfig } = await import('../src/runtime/catalog-inspector.js');
  const cfg = { agentId: 'a', revision: '1', mainRuntime: 'codex', provider: 'codex', model: '', modelFallbacks: [] } as const;
  for (const name of ['events', 'propose_event_source']) {
    expect(cliMainToolsForConfig({ ...cfg, mode: 'single_thread' })).not.toContain(name);
    expect(cliMainToolsForConfig({ ...cfg, mode: 'global' })).toContain(name);
  }
});

it.each(['codex', 'claude', 'antigravity', 'acp:local'] as const)('leaves %s native collaboration to the harness', async runtime => {
  const { cliMainToolsForConfig } = await import('../src/runtime/catalog-inspector.js');
  const tools = cliMainToolsForConfig({agentId:'a', revision:'1', mode:'global', executionMode:'native', mainRuntime:runtime, provider:runtime, model:''});
  expect(tools).toContain('inbox');
  expect(tools).not.toContain('delegate_worker');
  expect(tools).not.toContain('read_worker');
  const {prompt} = await promptFor(runtime, true, tools, 'native');
  expect(prompt).not.toMatch(/delegate_worker|read_worker|Never use native subagents/);
  expect(prompt).toContain('If you use native subagents, tell them to report results only to you');
});
