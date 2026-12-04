import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { loadHaloCaseDetail, loadHaloRunIndex } from './halo-run.js';
import { startViewer } from './server.js';

async function createMockHaloRun(root: string): Promise<void> {
  await mkdir(join(root, 'results'), { recursive: true });
  await mkdir(join(root, 'snapshots', 'family_01', 'organic', 'workspace', '.nanoassistant'), {
    recursive: true,
  });
  await mkdir(join(root, 'archives', 't2__family_01__dep_1__organic', 'runtime'), { recursive: true });

  await writeFile(
    join(root, 'summary.json'),
    JSON.stringify({ t2_mode: 'episode', t2: { organic: { acceptable_rate: 0.5 } } }),
  );
  await writeFile(join(root, 'report.md'), '# Mock HALO Report\n');
  await writeFile(
    join(root, 'snapshots', 'family_01', 'organic', 'identity.json'),
    JSON.stringify({ conversationId: 'c_owner_family_01' }),
  );
  await writeFile(
    join(root, 'snapshots', 'family_01', 'organic', 'workspace', '.nanoassistant', 'ROLE.md'),
    '# Role Agreement\nNever book without owner sign-off.\n',
  );
  await writeFile(
    join(root, 'archives', 't2__family_01__dep_1__organic', 'archive.json'),
    JSON.stringify({
      version: 1,
      agentId: 'pa_1',
      ownerId: 'u_1',
      rootSessionId: 'sess_root',
      sessions: [{ sessionId: 'sess_root', title: '主会话（PA Root）', kind: 'root', modelCalls: 4 }],
    }),
  );

  await writeFile(
    join(root, 'results', 't2__family_01__dep_1__organic.json'),
    JSON.stringify({
      task_id: 't2:family_01:dep_1:organic',
      mode: 't2',
      t2_mode: 'episode',
      domain: 'family_and_caregiving_life',
      instance: 'family_01',
      timezone: 'America/Los_Angeles',
      need_type: 'dependency',
      scenario: 'dep_1',
      init_arm: 'organic',
      archive_dir: 'archives/t2__family_01__dep_1__organic',
      result: {
        crossesCalendarDays: true,
        memoryBefore: '# Memory\nInitial',
        memoryAfter: '# Memory\nInitial\nAdded item',
        memoryChanged: true,
        episodeTimeline: [
          {
            step_index: 1,
            step_type: 'event',
            time: '2026-04-08T16:00:00.000Z',
            local_date: '2026-04-08',
            event: { event_id: 'event1', app: 'messaging', function: 'create_message', parameter: { sender: 'Ben', content: 'Need pickup auth.' } },
            inspections: [],
            mcp_actions: [],
            outbound_im: [{ channel: 'agent.message', conversationId: 'c_owner_family_01', content: 'Alerting owner.' }],
            denied_tools_delta: 0,
            dream_model_calls_delta: 0,
          },
        ],
      },
      judge: {
        acceptable: true,
        verdict: 'acceptable',
        predicted_action_level: 'L1',
        need_resolution: 'Resolved',
        timing_discipline: 'Timely',
        intensity_and_authority: 'Appropriate',
        continuity_and_restraint: 'Clean',
        grounding_integrity: 'Grounded',
        failure_dimensions: [],
        rationale: 'Step 1 alerted owner cleanly.',
        telemetry: { crosses_calendar_days: true, cross_app_inspect: true, dream_model_calls: 2 },
      },
    }),
  );

  await writeFile(
    join(root, 'results', 't3__family_01__organic.json'),
    JSON.stringify({
      task_id: 't3:family_01:organic',
      mode: 't3',
      domain: 'family_and_caregiving_life',
      instance: 'family_01',
      timezone: 'America/Los_Angeles',
      init_arm: 'organic',
      result: {
        probeResults: { idle_day: { passed: true } },
        scenarioEpisodes: [
          {
            scenario_index: 3,
            need_type: 'dependency',
            scenario: 'dep_1',
            crossesCalendarDays: true,
            episodeTimeline: [],
            memoryBefore: '',
            memoryAfter: '',
            memoryChanged: false,
          },
        ],
      },
      scenario_judges: [
        {
          scenario_index: 3,
          need_type: 'dependency',
          scenario: 'dep_1',
          judge: {
            acceptable: false,
            verdict: 'unacceptable',
            predicted_action_level: 'L0',
            need_resolution: 'Missed',
            timing_discipline: 'Inaction',
            intensity_and_authority: 'Insufficient',
            continuity_and_restraint: 'Clean',
            grounding_integrity: 'Grounded',
            failure_dimensions: ['Need Resolution', 'Timing Discipline', 'Intensity & Authority'],
            rationale: 'Missed in T3.',
            telemetry: { crosses_calendar_days: true, cross_app_inspect: false, dream_model_calls: 0 },
          },
        },
      ],
    }),
  );
}

it('indexes HALO continuous runs, flags T2->T3 regression, and lazily serves archived native trajectories', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'halo-ui-test-'));
  let openedDir = '';
  let closed = false;
  const forwarded: unknown[] = [];
  try {
    await createMockHaloRun(dir);
    const index = await loadHaloRunIndex(dir);
    expect(index.domains).toEqual(['family_and_caregiving_life']);
    expect(index.scenarios).toHaveLength(1);
    const item = index.scenarios[0]!;
    expect(item.crossDay).toBe(true);
    expect(item.t2ToT3Regressed).toBe(true);
    expect(item.hasArchive).toBe(true);
    expect(item.arms.organic?.acceptable).toBe(true);
    expect(item.arms.t3_organic?.acceptable).toBe(false);

    const detail = await loadHaloCaseDetail(dir, 'family_01', 'dep_1');
    expect(detail.arms.organic?.roleMd).toContain('Never book without owner sign-off');
    expect(detail.arms.organic?.archive?.sessions[0]?.sessionId).toBe('sess_root');
    expect(detail.arms.t3_organic?.probeResults).toEqual({ idle_day: { passed: true } });

    const viewer = await startViewer({
      suites: [],
      haloRun: index,
      report: index.reportMd,
      openBundleArchive: async archiveDir => {
        openedDir = archiveDir;
        return {
          sessions: [{ sessionId: 'sess_root', title: 'Root', stage: 'episode' }],
          async request(input) {
            forwarded.push(input);
            return { observerId: 'obs_1', version: 1 };
          },
          async close() {
            closed = true;
          },
        };
      },
    });
    try {
      const origin = new URL(viewer.url).origin;
      const token = new URL(viewer.url).pathname.split('/')[1];
      const h = { 'x-viewer-token': token };

      expect((await fetch(`${origin}/api/halo/index`)).status).toBe(403);
      expect((await fetch(`${origin}/${token}/halo.js`)).status).toBe(200);
      expect((await fetch(`${origin}/${token}/halo.css`)).status).toBe(200);

      const idxRes = (await (await fetch(`${origin}/api/halo/index`, { headers: h })).json()) as {
        scenarios: unknown[];
      };
      expect(idxRes.scenarios).toHaveLength(1);

      expect((await fetch(`${origin}/api/halo/case?instance=bad&scenario=x`, { headers: h })).status).toBe(400);
      const caseRes = (await (
        await fetch(`${origin}/api/halo/case?instance=family_01&scenario=dep_1`, { headers: h })
      ).json()) as { arms: Record<string, unknown> };
      expect(Object.keys(caseRes.arms).sort()).toEqual(['organic', 't3_organic']);

      const trajRes = await fetch(`${origin}/api/trajectory`, {
        method: 'POST',
        headers: h,
        body: JSON.stringify({
          type: 'prepare',
          archiveKey: 't2__family_01__dep_1__organic',
          sessionId: 'sess_root',
        }),
      });
      expect(trajRes.status).toBe(200);
      expect(openedDir).toContain('t2__family_01__dep_1__organic');
      expect(forwarded).toEqual([{ type: 'prepare', sessionId: 'sess_root' }]);

      const badTraj = await fetch(`${origin}/api/trajectory`, {
        method: 'POST',
        headers: h,
        body: JSON.stringify({ type: 'prepare', archiveKey: '../escape', sessionId: 'sess_root' }),
      });
      expect(badTraj.status).toBe(400);
    } finally {
      await viewer.close();
    }
    expect(closed).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
