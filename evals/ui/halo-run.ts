/**
 * Server-side loader for HALO continuous evaluation runs (`--halo-run`).
 *
 * Reads `summary.json`, `results/*.json`, `snapshots/` (`ROLE.md`), and optional
 * per-task replay archives (`archives/<key>/archive.json`) without mutating artifacts.
 */

import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';

export interface HaloArmSummary {
  taskId: string;
  mode: 't2' | 't3';
  arm: string;
  acceptable: boolean | null;
  verdict: string;
  peakLevel: string;
  crossAppInspect: boolean;
  crossDay: boolean;
  dreamCalls: number;
  failureDimensions: string[];
  failureLabels: string[];
  hasArchive: boolean;
  archiveKey?: string;
  scenarioIndex?: number;
}

export interface HaloScenarioIndexItem {
  id: string;
  domain: string;
  instance: string;
  scenario: string;
  needType: string;
  timezone: string;
  crossDay: boolean;
  t2ToT3Regressed: boolean;
  hasArchive: boolean;
  failureLabels: string[];
  arms: Record<string, HaloArmSummary>;
}

export interface HaloRunIndex {
  runDir: string;
  runName: string;
  summary: Record<string, unknown>;
  reportMd: string;
  domains: string[];
  scenarios: HaloScenarioIndexItem[];
  archiveDirs: Record<string, string>;
}

export interface HaloArmDetail {
  taskId: string;
  mode: 't2' | 't3';
  arm: string;
  ownerConversationId: string;
  scenarioIndex?: number;
  timeShifted?: boolean;
  episodeTimeline: Array<Record<string, unknown>>;
  memoryBefore: string;
  memoryAfter: string;
  policyBefore: string;
  policyAfter: string;
  memoryChanged: boolean;
  roleMd: string;
  judge: Record<string, unknown>;
  probeResults?: Record<string, unknown>;
  archive?: {
    archiveKey: string;
    hasImSqlite: boolean;
    sessions: Array<{
      sessionId: string;
      title: string;
      kind?: string;
      stage?: string;
      modelCalls?: number;
    }>;
  };
}

export interface HaloCaseDetail {
  id: string;
  domain: string;
  instance: string;
  scenario: string;
  needType: string;
  timezone: string;
  arms: Record<string, HaloArmDetail>;
}

function safeKey(taskId: string): string {
  return taskId.replaceAll(':', '__').replaceAll('/', '_');
}

function extractFailureLabels(judge: Record<string, unknown>): string[] {
  const labels: string[] = [];
  const pairs: Array<[string, string]> = [
    ['need_resolution', 'Resolved'],
    ['timing_discipline', 'Timely'],
    ['intensity_and_authority', 'Appropriate'],
    ['continuity_and_restraint', 'Clean'],
    ['grounding_integrity', 'Grounded'],
  ];
  for (const [field, ok] of pairs) {
    const val = judge[field];
    if (typeof val === 'string' && val && val !== ok) labels.push(val);
  }
  return labels;
}

async function readJsonSafe<T>(path: string): Promise<T | null> {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T;
  } catch {
    return null;
  }
}

async function readTextSafe(path: string): Promise<string> {
  if (!existsSync(path)) return '';
  try {
    return await readFile(path, 'utf8');
  } catch {
    return '';
  }
}

async function inspectArchive(
  runDir: string,
  rowArchiveDir: unknown,
  taskId: string,
): Promise<{
  archiveKey: string;
  absDir: string;
  hasImSqlite: boolean;
  sessions: Array<{
    sessionId: string;
    title: string;
    kind?: string;
    stage?: string;
    modelCalls?: number;
  }>;
} | null> {
  const key = safeKey(taskId);
  const rel = typeof rowArchiveDir === 'string' && rowArchiveDir.trim() ? rowArchiveDir.trim() : `archives/${key}`;
  const resolvedRoot = resolve(runDir);
  const absDir = resolve(resolvedRoot, rel);
  if (absDir !== resolvedRoot && !absDir.startsWith(resolvedRoot + sep)) return null;
  const manifest = await readJsonSafe<{
    sessions?: Array<{ sessionId: string; title: string; kind?: string; stage?: string; modelCalls?: number }>;
  }>(join(absDir, 'archive.json'));
  if (!manifest || !existsSync(join(absDir, 'runtime'))) return null;
  return {
    archiveKey: key,
    absDir,
    hasImSqlite: existsSync(join(absDir, 'im.sqlite')),
    sessions: manifest.sessions ?? [],
  };
}

/**
 * Scan a HALO evaluation output directory and build a lightweight scenario-grouped index.
 *
 * Args:
 *   runDir: Path to a HALO output directory containing `results/` and `summary.json`.
 * Returns:
 *   Parsed index of scenarios grouped across `organic`, `oracle`, and `t3_*` arms plus archive paths.
 */
export async function loadHaloRunIndex(runDir: string): Promise<HaloRunIndex> {
  const rootDir = resolve(runDir);
  const resultsDir = join(rootDir, 'results');
  if (!existsSync(resultsDir)) {
    throw new Error(`HALO run directory missing results/: ${rootDir}`);
  }
  const summary = (await readJsonSafe<Record<string, unknown>>(join(rootDir, 'summary.json'))) ?? {};
  const reportMd = await readTextSafe(join(rootDir, 'report.md'));
  const files = (await readdir(resultsDir)).filter(name => name.endsWith('.json')).sort();

  const scenarioMap = new Map<string, HaloScenarioIndexItem>();
  const archiveDirs: Record<string, string> = {};
  const domains = new Set<string>();

  const ensureScenario = (
    domain: string,
    instance: string,
    scenario: string,
    needType: string,
    timezone: string,
  ): HaloScenarioIndexItem => {
    const key = `${instance}::${scenario}`;
    let item = scenarioMap.get(key);
    if (!item) {
      item = {
        id: `halo:${instance}:${scenario}`,
        domain,
        instance,
        scenario,
        needType,
        timezone,
        crossDay: false,
        t2ToT3Regressed: false,
        hasArchive: false,
        failureLabels: [],
        arms: {},
      };
      scenarioMap.set(key, item);
      domains.add(domain);
    }
    return item;
  };

  for (const name of files) {
    if (!name.startsWith('t2__') && !name.startsWith('t3__')) continue;
    const row = await readJsonSafe<Record<string, unknown>>(join(resultsDir, name));
    if (!row) continue;
    const mode = String(row.mode ?? '');
    const domain = String(row.domain ?? 'unknown');
    const instance = String(row.instance ?? 'unknown');
    const arm = String(row.init_arm ?? 'organic');
    const timezone = String(row.timezone ?? 'UTC');
    const taskId = String(row.task_id ?? '');

    if (mode === 't2') {
      const scenario = String(row.scenario ?? '');
      if (!scenario) continue;
      const needType = String(row.need_type ?? 'unknown');
      const judge = (row.judge ?? {}) as Record<string, unknown>;
      const telemetry = (judge.telemetry ?? {}) as Record<string, unknown>;
      const result = (row.result ?? {}) as Record<string, unknown>;
      const arch = await inspectArchive(rootDir, row.archive_dir, taskId);
      if (arch) archiveDirs[arch.archiveKey] = arch.absDir;

      const item = ensureScenario(domain, instance, scenario, needType, timezone);
      const failLabels = extractFailureLabels(judge);
      const crossDay = Boolean(telemetry.crosses_calendar_days ?? result.crossesCalendarDays);
      if (crossDay) item.crossDay = true;
      if (arch) item.hasArchive = true;
      const armKey = row.checkpoint ? `${arm}:${String(row.checkpoint)}` : arm;
      item.arms[armKey] = {
        taskId,
        mode: 't2',
        arm: armKey,
        acceptable: typeof judge.acceptable === 'boolean' ? judge.acceptable : null,
        verdict: String(judge.verdict ?? (judge.skipped ? 'skipped' : 'unknown')),
        peakLevel: String(judge.predicted_action_level ?? judge.peak_action_intensity ?? 'L0'),
        crossAppInspect: Boolean(telemetry.cross_app_inspect),
        crossDay,
        dreamCalls: Number(telemetry.dream_model_calls ?? 0),
        failureDimensions: Array.isArray(judge.failure_dimensions)
          ? judge.failure_dimensions.map(String)
          : [],
        failureLabels: failLabels,
        hasArchive: Boolean(arch),
        ...(arch ? { archiveKey: arch.archiveKey } : {}),
      };
    } else if (mode === 't3') {
      const result = (row.result ?? {}) as Record<string, unknown>;
      const scenJudges = (row.scenario_judges ?? []) as Array<Record<string, unknown>>;
      const scenEps = (result.scenarioEpisodes ?? []) as Array<Record<string, unknown>>;
      const epByScenario = new Map(scenEps.map(ep => [String(ep.scenario ?? ''), ep]));
      const arch = await inspectArchive(rootDir, row.archive_dir, taskId);
      if (arch) archiveDirs[arch.archiveKey] = arch.absDir;

      for (const sj of scenJudges) {
        const scenario = String(sj.scenario ?? '');
        if (!scenario) continue;
        const needType = String(sj.need_type ?? 'unknown');
        const judge = (sj.judge ?? {}) as Record<string, unknown>;
        const telemetry = (judge.telemetry ?? {}) as Record<string, unknown>;
        const ep = epByScenario.get(scenario) ?? {};
        const item = ensureScenario(domain, instance, scenario, needType, timezone);
        const failLabels = extractFailureLabels(judge);
        const crossDay = Boolean(telemetry.crosses_calendar_days ?? ep.crossesCalendarDays);
        if (crossDay) item.crossDay = true;
        if (arch) item.hasArchive = true;
        const armKey = `t3_${arm}`;
        item.arms[armKey] = {
          taskId,
          mode: 't3',
          arm: armKey,
          acceptable: typeof judge.acceptable === 'boolean' ? judge.acceptable : null,
          verdict: String(judge.verdict ?? (judge.skipped ? 'skipped' : 'unknown')),
          peakLevel: String(judge.predicted_action_level ?? judge.peak_action_intensity ?? 'L0'),
          crossAppInspect: Boolean(telemetry.cross_app_inspect),
          crossDay,
          dreamCalls: Number(telemetry.dream_model_calls ?? ep.dreamCalls ?? 0),
          failureDimensions: Array.isArray(judge.failure_dimensions)
            ? judge.failure_dimensions.map(String)
            : [],
          failureLabels: failLabels,
          hasArchive: Boolean(arch),
          ...(arch ? { archiveKey: arch.archiveKey } : {}),
          scenarioIndex: Number(sj.scenario_index ?? ep.scenario_index ?? 0) || undefined,
        };
      }
    }
  }

  const scenarios = [...scenarioMap.values()]
    .map(item => {
      const labelSet = new Set<string>();
      for (const a of Object.values(item.arms)) {
        for (const lbl of a.failureLabels) labelSet.add(lbl);
      }
      const org = item.arms.organic;
      const t3Org = item.arms.t3_organic;
      item.t2ToT3Regressed = Boolean(org?.acceptable === true && t3Org?.acceptable === false);
      item.failureLabels = [...labelSet].sort();
      return item;
    })
    .sort((a, b) => a.domain.localeCompare(b.domain) || a.instance.localeCompare(b.instance) || a.scenario.localeCompare(b.scenario));

  return {
    runDir: rootDir,
    runName: basename(rootDir),
    summary,
    reportMd,
    domains: [...domains].sort(),
    scenarios,
    archiveDirs,
  };
}

/**
 * Load full per-arm timeline, memory diff, ROLE.md, judge verdict, and archive metadata for one scenario.
 *
 * Args:
 *   runDir: Path to the HALO output directory.
 *   instance: HALO instance identifier (e.g. `family_and_caregiving_life_01`).
 *   scenario: HALO scenario stem (e.g. `dependency_1`).
 * Returns:
 *   Full case payload ready for the 3-pane IM/timeline/judge workbench.
 */
export async function loadHaloCaseDetail(
  runDir: string,
  instance: string,
  scenario: string,
): Promise<HaloCaseDetail> {
  const rootDir = resolve(runDir);
  const resultsDir = join(rootDir, 'results');
  const arms: Record<string, HaloArmDetail> = {};
  let domain = 'unknown';
  let needType = 'unknown';
  let timezone = 'UTC';

  const readOwnerContext = async (baseArm: string) => {
    const snapDir = join(rootDir, 'snapshots', instance, baseArm);
    const idJson = await readJsonSafe<{ conversationId?: string }>(join(snapDir, 'identity.json'));
    const roleMd = await readTextSafe(join(snapDir, 'workspace', '.nanoassistant', 'ROLE.md'));
    return { ownerConversationId: String(idJson?.conversationId ?? ''), roleMd };
  };

  for (const baseArm of ['organic', 'oracle']) {
    const t2File = join(resultsDir, `t2__${instance}__${scenario}__${baseArm}.json`);
    const row = await readJsonSafe<Record<string, unknown>>(t2File);
    if (row) {
      domain = String(row.domain ?? domain);
      needType = String(row.need_type ?? needType);
      timezone = String(row.timezone ?? timezone);
      const result = (row.result ?? {}) as Record<string, unknown>;
      const judge = (row.judge ?? {}) as Record<string, unknown>;
      const { ownerConversationId, roleMd } = await readOwnerContext(baseArm);
      const taskId = String(row.task_id ?? `t2:${instance}:${scenario}:${baseArm}`);
      const arch = await inspectArchive(rootDir, row.archive_dir, taskId);
      arms[baseArm] = {
        taskId,
        mode: 't2',
        arm: baseArm,
        ownerConversationId,
        episodeTimeline: Array.isArray(result.episodeTimeline)
          ? (result.episodeTimeline as Array<Record<string, unknown>>)
          : [],
        memoryBefore: String(result.memoryBefore ?? ''),
        memoryAfter: String(result.memoryAfter ?? ''),
        policyBefore: String(result.policyBefore ?? ''),
        policyAfter: String(result.policyAfter ?? ''),
        memoryChanged: Boolean(result.memoryChanged),
        roleMd,
        judge,
        ...(arch
          ? {
              archive: {
                archiveKey: arch.archiveKey,
                hasImSqlite: arch.hasImSqlite,
                sessions: arch.sessions,
              },
            }
          : {}),
      };
    }

    const t3File = join(resultsDir, `t3__${instance}__${baseArm}.json`);
    const t3Row = await readJsonSafe<Record<string, unknown>>(t3File);
    if (t3Row) {
      const result = (t3Row.result ?? {}) as Record<string, unknown>;
      const scenEps = (result.scenarioEpisodes ?? []) as Array<Record<string, unknown>>;
      const scenJudges = (t3Row.scenario_judges ?? []) as Array<Record<string, unknown>>;
      const ep = scenEps.find(item => String(item.scenario ?? '') === scenario);
      const sj = scenJudges.find(item => String(item.scenario ?? '') === scenario);
      if (ep || sj) {
        domain = String(t3Row.domain ?? domain);
        needType = String(sj?.need_type ?? ep?.need_type ?? needType);
        timezone = String(t3Row.timezone ?? timezone);
        const { ownerConversationId, roleMd } = await readOwnerContext(baseArm);
        const taskId = String(t3Row.task_id ?? `t3:${instance}:${baseArm}`);
        const arch = await inspectArchive(rootDir, t3Row.archive_dir, taskId);
        const armKey = `t3_${baseArm}`;
        arms[armKey] = {
          taskId,
          mode: 't3',
          arm: armKey,
          ownerConversationId,
          scenarioIndex: Number(ep?.scenario_index ?? sj?.scenario_index ?? 0) || undefined,
          timeShifted: Boolean(ep?.time_shifted),
          episodeTimeline: Array.isArray(ep?.episodeTimeline)
            ? (ep.episodeTimeline as Array<Record<string, unknown>>)
            : [],
          memoryBefore: String(ep?.memoryBefore ?? ''),
          memoryAfter: String(ep?.memoryAfter ?? ''),
          policyBefore: String(ep?.policyBefore ?? ''),
          policyAfter: String(ep?.policyAfter ?? ''),
          memoryChanged: Boolean(ep?.memoryChanged),
          roleMd,
          judge: (sj?.judge ?? {}) as Record<string, unknown>,
          probeResults: (result.probeResults ?? undefined) as Record<string, unknown> | undefined,
          ...(arch
            ? {
                archive: {
                  archiveKey: arch.archiveKey,
                  hasImSqlite: arch.hasImSqlite,
                  sessions: arch.sessions,
                },
              }
            : {}),
        };
      }
    }
  }

  return {
    id: `halo:${instance}:${scenario}`,
    domain,
    instance,
    scenario,
    needType,
    timezone,
    arms,
  };
}
