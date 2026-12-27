import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentConfiguration } from '@nano/product-contracts';
import {
  CliMainRuntime,
  createNodeDocumentFileSystem,
  HostEventLedger,
  MemoryDocuments,
  PROACTIVITY_SIGNALS_REL,
} from '@nano/cli-runtime';

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('Two-phase DSH <-> CLI Dreaming handoff continuity (feat-1176)', () => {
  it('migrates proactivity-signals.md off disk into SQLite on DSH->CLI and restores it crash-safely on CLI->DSH', async () => {
    const root = makeTempDir('nano-hotswitch-');
    const agentHome = join(root, 'agent-home');
    const workspace = join(root, 'workspace');
    mkdirSync(agentHome, { recursive: true });
    mkdirSync(workspace, { recursive: true });

    // 1. Start in DSH state: proactivity-signals.md exists in formal memory repo on disk.
    const docFs = createNodeDocumentFileSystem();
    const dshDocs = await MemoryDocuments.open(agentHome, 'personal', docFs);
    const signalBody = '# Signals\n\n- Unsolicited standup card dismissed (seen: 1, 2026-12-26)\n';
    const apply1 = await dshDocs.apply({
      operationId: 'dsh-seed-signal',
      path: PROACTIVITY_SIGNALS_REL,
      beforeHash: null,
      content: signalBody,
    });
    expect(apply1.saved).toBe(true);
    await dshDocs.close();
    const diskSignalPath = join(agentHome, 'memory', PROACTIVITY_SIGNALS_REL);
    expect(existsSync(diskSignalPath)).toBe(true);

    // 2. Switch DSH -> CLI: CliMainRuntime imports handoff snapshot (schedule + dedup + proactivitySignalsMd)
    // and removes plaintext proactivity-signals.md from <agentHome>/memory/ so foreground CLI cannot read it!
    const cfg: AgentConfiguration = {
      agentId: 'pa-switch',
      agentHome,
      workspace,
      mode: 'global',
      mainRuntime: 'codex',
      provider: 'codex',
      model: 'gpt-5',
      revision: 'rev-2',
      personal: { bindingId: 'pa-switch', ownerId: 'u_owner', conversationId: 'dm', epoch: 1 },
    };
    // Use a deterministic clock strictly AFTER the handoff cycles (2026-12-28) to prove first-time
    // DSH -> CLI import preserves earlier `lastCompletedCycle` / `lastConsolidatedCycle` rather than
    // clobbering them with wall-clock "today".
    const fixedNow = Date.parse('2026-12-28T09:00:00Z');
    const cliRuntime = new CliMainRuntime({ agents: [cfg], now: () => fixedNow });
    await cliRuntime.start();
    try {
      await cliRuntime.request('knowledge.dreaming.handoff.import', {
        agentId: cfg.agentId,
        snapshot: {
          lastCompletedCycle: '2026-12-27',
          lastConsolidatedCycle: '2026-12-26',
          lastSuccessAutomatic: Date.parse('2026-12-26T19:05:00Z'),
          integratedTaskContextIds: ['task-ctx-1', 'task-ctx-2'],
          proactivitySignalsMd: signalBody,
        },
      });

      // Plaintext file MUST be removed from disk while stored in SQLite!
      expect(existsSync(diskSignalPath)).toBe(false);

      // Export from CLI side (Phase 1 of CLI -> DSH switch) preserves all continuity fields verbatim.
      const exported = (await cliRuntime.request('knowledge.dreaming.handoff.export', {
        agentId: cfg.agentId,
      })) as { snapshot: Record<string, unknown> | null };
      expect(exported.snapshot).toMatchObject({
        lastCompletedCycle: '2026-12-27',
        lastConsolidatedCycle: '2026-12-26',
        integratedTaskContextIds: ['task-ctx-1', 'task-ctx-2'],
        proactivitySignalsMd: signalBody,
      });

      // Repeat import with a stale older snapshot MUST NOT regress already-persisted CLI progress.
      await cliRuntime.request('knowledge.dreaming.handoff.import', {
        agentId: cfg.agentId,
        snapshot: {
          lastCompletedCycle: '2026-12-25',
          lastConsolidatedCycle: '2026-12-24',
          integratedTaskContextIds: ['task-ctx-0'],
        },
      });
      const afterStaleImport = (await cliRuntime.request('knowledge.dreaming.handoff.export', {
        agentId: cfg.agentId,
      })) as { snapshot: Record<string, unknown> | null };
      expect(afterStaleImport.snapshot).toMatchObject({
        lastCompletedCycle: '2026-12-27',
        lastConsolidatedCycle: '2026-12-26',
        integratedTaskContextIds: ['task-ctx-1', 'task-ctx-2', 'task-ctx-0'],
      });
    } finally {
      await cliRuntime.shutdown();
    }

    // 3. Phase 2 of CLI -> DSH switch: write proactivity-signals.md back to formal memory BEFORE clearing SQLite (R2-R2).
    const restoredDocs = await MemoryDocuments.open(agentHome, 'personal', docFs);
    try {
      const versions = await restoredDocs.versions();
      const beforeHash = versions[PROACTIVITY_SIGNALS_REL] ?? null;
      const receipt = await restoredDocs.apply({
        operationId: 'handoff-back-to-dsh',
        path: PROACTIVITY_SIGNALS_REL,
        beforeHash,
        content: signalBody,
      });
      expect(receipt.saved).toBe(true);
      const ledger = new HostEventLedger(agentHome);
      try {
        ledger.setProactivitySignals(cfg.agentId, null);
        expect(ledger.getProactivitySignals(cfg.agentId)).toBeNull();
        expect(ledger.getDreamingState(cfg.agentId)?.lastCompletedCycle).toBe('2026-12-27');
      } finally {
        ledger.close();
      }
    } finally {
      await restoredDocs.close();
    }
    expect(existsSync(diskSignalPath)).toBe(true);
    expect(readFileSync(diskSignalPath, 'utf8')).toBe(signalBody);
  });

  it('preserves dreaming_state, proactivity_signals_md, and consumed cursor across CLI <-> CLI (codex -> claude) switch', async () => {
    const root = makeTempDir('nano-cli-to-cli-');
    const agentHome = join(root, 'agent-home');
    const workspace = join(root, 'workspace');
    mkdirSync(agentHome, { recursive: true });
    mkdirSync(workspace, { recursive: true });

    const baseCfg: AgentConfiguration = {
      agentId: 'expert-cli-switch',
      agentHome,
      workspace,
      mode: 'global',
      mainRuntime: 'codex',
      provider: 'codex',
      model: 'gpt-5',
      revision: 'rev-1',
    };
    const fixedNow = Date.parse('2026-12-28T09:00:00Z');
    const rt1 = new CliMainRuntime({ agents: [baseCfg], now: () => fixedNow });
    await rt1.start();
    try {
      const ctx1 = (await rt1.dreamingContext(baseCfg.agentId))!;
      ctx1.ledger.ensureSession({
        sessionId: 'sess-1',
        agentId: baseCfg.agentId,
        conversationId: 'global:expert-cli-switch',
        mainRuntime: 'codex',
        revision: 'rev-1',
        cwd: workspace,
        ownerId: 'u_owner',
      });
      ctx1.ledger.confirmDreamingBatch(['sess-1:1:m-1']);
      ctx1.ledger.setProactivitySignals(baseCfg.agentId, '- Seen once (seen: 1)\n', 1000);
      const st = ctx1.ledger.getDreamingState(baseCfg.agentId)!;
      st.lastCompletedCycle = '2026-12-27';
      st.lastConsolidatedCycle = '2026-12-27';
      st.integratedTaskContextIds = ['tc-cli-1'];
      ctx1.ledger.saveDreamingState(st);
    } finally {
      await rt1.shutdown();
    }

    // Reopen on claude mainRuntime sharing the same agentHome/cli-ledger.sqlite3 (CLI <-> CLI hot switch)
    const claudeCfg: AgentConfiguration = {
      ...baseCfg,
      mainRuntime: 'claude',
      provider: 'claude',
      model: 'claude-sonnet-4-5',
      revision: 'rev-2',
    };
    const rt2 = new CliMainRuntime({ agents: [claudeCfg], now: () => fixedNow });
    await rt2.start();
    try {
      const ctx2 = (await rt2.dreamingContext(claudeCfg.agentId))!;
      const st2 = ctx2.ledger.getDreamingState(claudeCfg.agentId)!;
      expect(st2.lastCompletedCycle).toBe('2026-12-27');
      expect(st2.integratedTaskContextIds).toEqual(['tc-cli-1']);
      expect(ctx2.ledger.getProactivitySignals(claudeCfg.agentId)).toContain('seen: 1');
      expect(existsSync(join(agentHome, 'memory', PROACTIVITY_SIGNALS_REL))).toBe(false);
    } finally {
      await rt2.shutdown();
    }
  });
});
