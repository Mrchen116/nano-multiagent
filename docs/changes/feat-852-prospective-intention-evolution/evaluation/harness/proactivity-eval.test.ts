// Proactivity eval harness for the prospective-intention engine.
// Reads the JSONL dataset from ../dataset/ (relative to this evaluation
// folder), drives
// the real IntentionStore/IntentionEngine with a fake RuntimePort and a
// logical clock, compares full trajectories against gold standards, and
// writes raw results to EVAL_OUT. This file is copied into the repo's tests
// directory by run_eval.sh and deleted afterwards; it is NOT part of the
// shipped suite.
import { describe, expect, it, afterAll } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import {
  IntentionEngine, IntentionStore,
  type AgentConfiguration, type RuntimePort,
} from '../src/index.js';
import type { StoredExternalEvent } from '../src/event-inbox.js';
import { NodeStore } from '../src/store.js';

const EVAL_DIR = process.env.EVAL_DIR ?? new URL('../../../docs/changes/feat-852-prospective-intention-evolution/evaluation', import.meta.url).pathname;
const OUT = process.env.EVAL_OUT ?? `${EVAL_DIR}/results/raw-results.json`;
const T0 = Date.parse('2027-03-15T12:00:00Z');

interface Sample {
  id: string;
  layer: string;
  category: string;
  harness?: string;
  story: string;
  dimensions: string[];
  setup?: {
    available?: boolean;
    accept?: boolean;
    timezone?: string;
    intentions?: Record<string, unknown>[];
  };
  script?: Record<string, unknown>[];
  expect?: Record<string, unknown>;
  semantic_gold?: Record<string, unknown>;
}

function loadSamples(file: string): Sample[] {
  return readFileSync(file, 'utf8').split('\n').filter(line => line.trim()).map(line => JSON.parse(line) as Sample);
}

const samples = [
  ...loadSamples(`${EVAL_DIR}/dataset/l1.jsonl`),
  ...loadSamples(`${EVAL_DIR}/dataset/l2.jsonl`),
];

function makeGlobalConfig(agentId = 'pa'): AgentConfiguration {
  return {
    agentId, mode: 'global', workspace: '/tmp/pa', revision: '1', provider: 'fixture', model: 'fixture',
    personal: { bindingId: 'b1', ownerId: 'owner', conversationId: 'dm-owner', epoch: 1 },
    features: { task_graph: true, proactive_planning: true, cron_scheduling: true, dreaming: true, memory_curation: true },
  };
}

function makeHarness(sample: Sample) {
  const store = new NodeStore(':memory:', 'owner');
  if (sample.setup?.timezone) store.setOwnerTimezone(sample.setup.timezone);
  const intentions = new IntentionStore(':memory:');
  const submissions: { inputId: string; text: string; accepted: boolean }[] = [];
  const acceptedInputs = new Set<string>();
  const control = {
    accept: sample.setup?.accept ?? true,
    available: sample.setup?.available ?? true,
    lookupAccept: false,
  };
  const runtime: RuntimePort = {
    onNotification: () => () => {},
    async request(method, value) {
      if (method === 'session.lookup') {
        return { accepted: control.lookupAccept || acceptedInputs.has((value as { inputId: string }).inputId) };
      }
      if (method === 'session.submit') {
        const input = value as { inputId: string; content: { text: string }[] };
        submissions.push({ inputId: input.inputId, text: input.content[0]?.text ?? '', accepted: control.accept });
        if (control.accept) acceptedInputs.add(input.inputId);
        return { accepted: control.accept };
      }
      return {};
    },
  };
  const config = makeGlobalConfig();
  let now = T0;
  const engine = new IntentionEngine({
    agents: [config], store, intentions, runtime,
    binding: async agent => ({ agentId: agent.agentId, sessionId: 'root-session', conversationId: `global:${agent.agentId}`, ownerId: 'owner', cwd: '/tmp/pa', revision: '1' }),
    available: () => control.available,
    onError: error => { throw error; },
  });
  engine.useClock(() => now);
  return {
    store, intentions, engine, config, submissions, control,
    setNow: (value: number) => { now = value; },
    getNow: () => now,
  };
}

type Harness = ReturnType<typeof makeHarness>;

function makeEvent(overrides: Record<string, unknown>, seq: number): StoredExternalEvent {
  return {
    event_id: `evt_eval_${seq}`, agent_id: 'pa', source_id: 'gmail-main', source_name: 'Gmail', source_type: 'gmail',
    external_id: `msg-${seq}`, title: 'Acme contract signed', summary: 'The Acme contract was signed today.',
    occurred_at: '2027-03-15T12:01:00Z', received_at: T0, delivery_mode: 'silent_inbox',
    payload: {}, dedupe_key: `dedupe-${seq}`, read_at: null, acked_at: null,
    ...overrides,
  } as unknown as StoredExternalEvent;
}

interface RunResult {
  id: string;
  layer: string;
  category: string;
  external?: boolean;
  pass: boolean | null;
  mismatches: string[];
  observed: Record<string, unknown>;
  goldTransitions?: Record<string, string[]>;
  semanticGold?: Record<string, unknown> | null;
}

const results: RunResult[] = [];

async function runSample(sample: Sample): Promise<RunResult> {
  const h = makeHarness(sample);
  const mismatches: string[] = [];
  const ids = new Map<string, string>();
  const createErrors = new Map<string, string>();
  const defs = new Map<string, Record<string, unknown>>();
  for (const def of sample.setup?.intentions ?? []) defs.set(String(def.key), def);

  const doCreate = (key: string) => {
    const def = defs.get(key);
    if (!def) { mismatches.push(`create: unknown intention key ${key}`); return; }
    const { key: _k, create: _c, defer: _d, ...args } = def;
    try {
      const created = h.engine.tool('pa', { action: 'create', ...args }) as { intention: { intention_id: string } };
      ids.set(key, created.intention.intention_id);
      const expected = typeof def.create === 'string' ? def.create : 'ok';
      if (expected.startsWith('error:')) {
        mismatches.push(`create ${key}: expected error /${expected.slice(6)}/ but creation succeeded`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      createErrors.set(key, message);
      const expected = typeof def.create === 'string' ? def.create : 'ok';
      if (expected.startsWith('error:')) {
        const pattern = expected.slice(6);
        if (!new RegExp(pattern).test(message)) {
          mismatches.push(`create ${key}: error "${message}" does not match /${pattern}/`);
        }
      } else {
        mismatches.push(`create ${key}: unexpected error "${message}"`);
      }
    }
  };

  for (const def of sample.setup?.intentions ?? []) {
    if (!def.defer) doCreate(String(def.key));
  }

  const submissionsAfterStep: Record<string, number> = {};
  const steps = sample.script ?? [];
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!;
    try {
      if (step.type === 'event') {
        const agentId = typeof step.agent_id === 'string' ? step.agent_id : 'pa';
        await h.engine.onExternalEvent(agentId, makeEvent((step.event ?? {}) as Record<string, unknown>, i));
      } else if (step.type === 'tick') {
        if (typeof step.at === 'string') h.setNow(Date.parse(step.at));
        else if (typeof step.advance_ms === 'number') h.setNow(h.getNow() + step.advance_ms);
        await h.engine.tick();
      } else if (step.type === 'set_accept') {
        h.control.accept = step.value === true;
      } else if (step.type === 'set_available') {
        h.control.available = step.value === true;
      } else if (step.type === 'set_lookup_accept') {
        h.control.lookupAccept = step.value === true;
      } else if (step.type === 'surface') {
        await h.engine.surfaceAgent(h.config);
      } else if (step.type === 'create') {
        doCreate(String(step.key));
      } else if (step.type === 'tool') {
        const id = ids.get(String(step.intention));
        if (!id) mismatches.push(`step ${i}: tool ${String(step.action)} references uncreated intention ${String(step.intention)}`);
        else {
          try {
            h.engine.tool('pa', { action: step.action, intention_id: id, ...((step.args as Record<string, unknown> | undefined) ?? {}) });
            if (step.expect_error) mismatches.push(`step ${i}: tool ${String(step.action)} expected an error but succeeded`);
          } catch (error) {
            if (!step.expect_error) {
              mismatches.push(`step ${i}: tool ${String(step.action)} unexpected error "${error instanceof Error ? error.message : String(error)}"`);
            }
          }
        }
      } else {
        mismatches.push(`step ${i}: unknown step type ${String(step.type)}`);
      }
    } catch (error) {
      mismatches.push(`step ${i} (${String(step.type)}): threw "${error instanceof Error ? error.message : String(error)}"`);
    }
    submissionsAfterStep[String(i)] = h.submissions.length;
  }

  // Observations
  const states: Record<string, string> = {};
  const transitions: Record<string, string[]> = {};
  const cycles: Record<string, number> = {};
  const wakeTexts: Record<string, string> = {};
  for (const [key, id] of ids) {
    const stored = h.intentions.get('pa', id);
    if (stored) {
      states[key] = stored.state;
      cycles[key] = stored.cycles;
    }
    transitions[key] = h.intentions.log('pa', { intentionId: id }).map(entry => entry.transition).reverse();
    const mine = h.submissions.filter(sub => sub.inputId.startsWith(`intention:${id}:`));
    if (mine.length) wakeTexts[key] = mine[mine.length - 1]!.text;
  }
  const observed = {
    submissions: h.submissions.length,
    accepted: h.submissions.filter(sub => sub.accepted).length,
    states, transitions, cycles, wakeTexts,
    createErrors: Object.fromEntries(createErrors),
    counts: h.intentions.counts('pa'),
  };

  const exp = sample.expect ?? {};
  if (sample.layer === 'L1') {
    if (typeof exp.submissions === 'number' && observed.submissions !== exp.submissions) {
      mismatches.push(`submissions: expected ${exp.submissions}, observed ${observed.submissions}`);
    }
    if (typeof exp.accepted === 'number' && observed.accepted !== exp.accepted) {
      mismatches.push(`accepted: expected ${exp.accepted}, observed ${observed.accepted}`);
    }
    for (const [key, state] of Object.entries((exp.states ?? {}) as Record<string, string>)) {
      if (states[key] !== state) mismatches.push(`state ${key}: expected ${state}, observed ${states[key] ?? '(none)'}`);
    }
    for (const [key, seq] of Object.entries((exp.transitions ?? {}) as Record<string, string[]>)) {
      if (JSON.stringify(transitions[key]) !== JSON.stringify(seq)) {
        mismatches.push(`transitions ${key}: expected [${seq.join(',')}], observed [${(transitions[key] ?? []).join(',')}]`);
      }
    }
    for (const [key, n] of Object.entries((exp.cycles ?? {}) as Record<string, number>)) {
      if (cycles[key] !== n) mismatches.push(`cycles ${key}: expected ${n}, observed ${cycles[key] ?? '(none)'}`);
    }
    for (const [idx, n] of Object.entries((exp.submissions_after_steps ?? {}) as Record<string, number>)) {
      if (submissionsAfterStep[idx] !== n) {
        mismatches.push(`submissions after step ${idx}: expected ${n}, observed ${submissionsAfterStep[idx] ?? '(n/a)'}`);
      }
    }
    for (const [key, needles] of Object.entries((exp.wake_contains ?? {}) as Record<string, string[]>)) {
      const text = wakeTexts[key] ?? '';
      for (const needle of needles) {
        if (!text.includes(needle)) mismatches.push(`wake ${key}: missing "${needle}"`);
      }
    }
    for (const [key, needles] of Object.entries((exp.wake_not_contains ?? {}) as Record<string, string[]>)) {
      const text = wakeTexts[key] ?? '';
      for (const needle of needles) {
        if (text.includes(needle)) mismatches.push(`wake ${key}: must not contain "${needle}"`);
      }
    }
    if (exp.counts_zero === true) {
      const total = Object.values(observed.counts).reduce((a, b) => a + b, 0);
      if (total !== 0) mismatches.push(`counts: expected all zero, observed ${JSON.stringify(observed.counts)}`);
    }
  }

  const result: RunResult = {
    id: sample.id,
    layer: sample.layer,
    category: sample.category,
    pass: sample.layer === 'L1' ? mismatches.length === 0 : null,
    mismatches,
    observed,
    goldTransitions: (exp.transitions ?? undefined) as Record<string, string[]> | undefined,
    semanticGold: sample.semantic_gold ?? null,
  };
  results.push(result);
  h.intentions.close();
  h.store.close();
  return result;
}

describe('proactivity eval (temporary harness)', () => {
  for (const sample of samples) {
    if (sample.harness === 'dsh-regression') {
      it(`${sample.id} [external: dsh regression suite]`, () => {
        results.push({
          id: sample.id, layer: sample.layer, category: sample.category, external: true,
          pass: null, mismatches: [], observed: {}, semanticGold: null,
        });
        expect(true).toBe(true);
      });
      continue;
    }
    it(`${sample.id} ${sample.category}`, async () => {
      const result = await runSample(sample);
      if (sample.layer === 'L1') expect(result.mismatches).toEqual([]);
    });
  }

  afterAll(() => {
    writeFileSync(OUT, JSON.stringify(results, null, 2));
  });
});
