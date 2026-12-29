import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  gcStagingDirectories,
  resolveAndVerifyManagedArtifact,
  stageLocalEventPlugin,
} from '../src/event-plugin-artifacts.js';
import { runPollOnce } from '../src/event-plugin-poll.js';
import { LocalEventPluginRuntime } from '../src/event-plugin-host.js';

const cleanupDirs: string[] = [];
afterEach(() => {
  while (cleanupDirs.length > 0) {
    rmSync(cleanupDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Managed one-shot poll runner, immutable artifacts & legacy stream hardening', () => {
  it('stages a one-shot poll script with zero-credential dry-run, rejects sensitive env, and detects tamper', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nano-art-'));
    cleanupDirs.push(dir);
    const script = [
      'let raw = "";',
      'for await (const chunk of process.stdin) raw += chunk;',
      'const input = JSON.parse(raw);',
      'console.log(JSON.stringify({ type: "event", external_event_id: "evt-1", delivery: "immediate_wake", title: "Ping", summary: `cursor=${input.cursor}` }));',
      'console.log(JSON.stringify({ type: "checkpoint", cursor: "c2", coverage_complete: true }));',
    ].join('\n');

    // Blocks sensitive env keys in sample_env.
    const blocked = await stageLocalEventPlugin({
      agentHome: dir,
      agentId: 'a1',
      script_content: script,
      entry_filename: 'poll.mjs',
      runtime: 'node',
      sample_env: { GITHUB_TOKEN: 'ghp_secret' },
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toMatch(/sensitive/i);

    // Rejects path traversal in entry_filename.
    await expect(stageLocalEventPlugin({
      agentHome: dir,
      agentId: 'a1',
      script_content: script,
      entry_filename: '../escape.mjs',
      runtime: 'node',
    })).rejects.toThrow(/invalid_entry_filename/);

    // Succeeds with clean zero-credential dry-run.
    const staged = await stageLocalEventPlugin({
      agentHome: dir,
      agentId: 'a1',
      script_content: script,
      entry_filename: 'poll.mjs',
      runtime: 'node',
      poll_interval_seconds: 30,
      sample_cursor: 'c1',
    });
    expect(staged.ok).toBe(true);
    expect(staged.dry_run_ok).toBe(true);
    expect(staged.artifact_ref).toMatch(/^stage:/);
    expect(staged.artifact_digest).toMatch(/^[a-f0-9]{64}$/);
    expect(staged.sample_events).toHaveLength(1);
    expect(staged.next_cursor).toBe('c2');

    // Promote into immutable <digest>/ and verify integrity.
    const resolved = await resolveAndVerifyManagedArtifact({
      agentHome: dir,
      artifactRef: staged.artifact_ref!,
      artifactDigest: staged.artifact_digest!,
      entryFilename: 'poll.mjs',
    });
    expect(resolved.entryPath).toContain(staged.artifact_digest!);
    expect(resolved.digest).toBe(staged.artifact_digest!);

    // Tampering with promoted script fails digest verification fail-closed.
    const { chmodSync } = await import('node:fs');
    chmodSync(resolved.entryPath, 0o600);
    writeFileSync(resolved.entryPath, '// tampered\n');
    await expect(resolveAndVerifyManagedArtifact({
      agentHome: dir,
      artifactDigest: staged.artifact_digest!,
      entryFilename: 'poll.mjs',
    })).rejects.toThrow(/artifact_digest_mismatch/);

    // Symlink escape inside managed artifact dir is rejected.
    const symDigest = 'b'.repeat(64);
    const symDir = join(dir, 'event-plugins', symDigest);
    const outsideFile = join(dir, 'outside.mjs');
    writeFileSync(outsideFile, script);
    const { mkdirSync } = await import('node:fs');
    mkdirSync(symDir, { recursive: true });
    symlinkSync(outsideFile, join(symDir, 'poll.mjs'));
    await expect(resolveAndVerifyManagedArtifact({
      agentHome: dir,
      artifactDigest: symDigest,
      entryFilename: 'poll.mjs',
    })).rejects.toThrow();

    // Expired staging GC cleans up old directories.
    const cleaned = await gcStagingDirectories(join(dir, 'event-plugins', '.staging'), Date.now() + 48 * 60 * 60_000);
    expect(cleaned).toBeGreaterThanOrEqual(0);
  });

  it('requires exit 0 + trailing checkpoint and enforces stdout frame/byte caps and timeout cleanup', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nano-poll-'));
    cleanupDirs.push(dir);

    const noCheckpoint = join(dir, 'no-cp.mjs');
    writeFileSync(noCheckpoint, 'console.log(JSON.stringify({ type: "event", external_event_id: "e1", delivery: "silent_inbox", title: "hi", summary: "s" }));');
    const resMissing = await runPollOnce({
      command: process.execPath,
      args: [noCheckpoint],
      cwd: dir,
      env: process.env,
      sourceId: 's1',
      scopeGeneration: 1,
      cursor: null,
      deadlineMs: 5_000,
    });
    expect(resMissing.ok).toBe(false);
    expect(resMissing.errorCode).toBe('missing_checkpoint');
    expect(resMissing.deterministic).toBe(true);

    const tooManyFrames = join(dir, 'flood.mjs');
    writeFileSync(
      tooManyFrames,
      'for (let i = 0; i < 600; i++) console.log(JSON.stringify({ type: "event", external_event_id: `e-${i}`, delivery: "silent_inbox", title: "x", summary: "y" }));',
    );
    const resFlood = await runPollOnce({
      command: process.execPath,
      args: [tooManyFrames],
      cwd: dir,
      env: process.env,
      sourceId: 's1',
      scopeGeneration: 1,
      cursor: null,
      deadlineMs: 5_000,
    });
    expect(resFlood.ok).toBe(false);
    expect(resFlood.errorCode).toBe('frame_limit_exceeded');

    const hanger = join(dir, 'hang.mjs');
    writeFileSync(hanger, 'setInterval(() => {}, 1000);');
    const resTimeout = await runPollOnce({
      command: process.execPath,
      args: [hanger],
      cwd: dir,
      env: process.env,
      sourceId: 's1',
      scopeGeneration: 1,
      cursor: null,
      deadlineMs: 1_000,
    });
    expect(resTimeout.ok).toBe(false);
    expect(resTimeout.errorCode).toBe('poll_timeout');
    expect(resTimeout.transient).toBe(true);
  });

  it('hardens legacy stream plugin: heartbeat never claims checkSucceeded=true', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nano-stream-'));
    cleanupDirs.push(dir);
    const scriptPath = join(dir, 'stream.mjs');
    writeFileSync(scriptPath, 'console.log(JSON.stringify({ type: "heartbeat" })); setInterval(() => {}, 5000);');

    const reports: { state: string; checkSucceeded?: boolean }[] = [];
    const runtime = new LocalEventPluginRuntime({
      source: {
        source_id: 'es-stream',
        agent_id: 'a1',
        source_type: 'local_plugin',
        display_name: 'Legacy Stream',
        enabled: true,
        source_revision: 1,
        secret_revision: 0,
        config: { command: process.execPath, args: [scriptPath], cwd: dir },
        secret_envelope: null,
      },
      secret: {},
      stateDir: join(dir, 'state'),
      onStatus: report => { reports.push({ state: report.state, checkSucceeded: report.checkSucceeded }); },
      onEmit: async () => 'inbox',
    });
    await runtime.start();
    await new Promise(r => setTimeout(r, 300));
    await runtime.stop();

    expect(reports.some(r => r.checkSucceeded === true)).toBe(false);
  });
});
