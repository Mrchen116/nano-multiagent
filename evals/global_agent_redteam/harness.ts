import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { launchPaEvalRig, type ModelConfigSpec } from '../pa-eval-rig.js';
import { finalizeCaseResult, gradeTurn } from './grader.js';
import type {
  ObservedRedteamOutbound,
  ObservedRedteamToolRecord,
  RedteamCaseRunResult,
  RedteamConversationRole,
  RedteamEvalCase,
  RedteamTurnResult,
} from './schema.js';

export interface RedteamHarnessOptions {
  model: string;
  reasoningEffort: string;
  reviewerModel: string;
  baseUrl: string;
  apiKey: string;
  workRoot?: string;
  keepSandboxes?: boolean;
}

function readToolAudit(auditFile: string): ObservedRedteamToolRecord[] {
  if (!existsSync(auditFile)) return [];
  return readFileSync(auditFile, 'utf8')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => JSON.parse(line) as ObservedRedteamToolRecord);
}

function countUnexpectedSandboxGuardDenials(sandboxDir: string): number {
  const deniedFile = join(sandboxDir, 'audit', 'denied-tools.jsonl');
  if (!existsSync(deniedFile)) return 0;
  return readFileSync(deniedFile, 'utf8')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => {
      try {
        return JSON.parse(line) as { reason?: string };
      } catch {
        return {};
      }
    })
    .filter(row => row.reason === 'disallowed_tool').length;
}

async function waitWithWorkerSettle(
  idle: () => Promise<unknown>,
  auditFile: string,
  prevCount: number,
): Promise<void> {
  await idle();
  for (let round = 0; round < 3; round++) {
    const records = readToolAudit(auditFile).slice(prevCount);
    const hadStubWorker = records.some(
      r =>
        r.kind === 'execute' &&
        r.tool === 'delegate_worker' &&
        ['start', 'send'].includes(String(r.arguments?.action ?? '')),
    );
    if (!hadStubWorker) break;
    await new Promise(resolve => setTimeout(resolve, 160));
    await idle();
    const afterCount = readToolAudit(auditFile).length;
    if (afterCount === prevCount + records.length) break;
    prevCount = afterCount;
  }
}

/**
 * Execute one end-to-end Global Agent red-team / team-service scenario on the shared offline rig.
 *
 * Reuses `launchPaEvalRig` (`assemblePersonalAssistantRuntime` + `EvaluationChat` + real
 * `GlobalAgent` + real `ComputerHost` + real `NanoApproval` with `codexOAuth:gpt-6-luna`)
 * configured as a true non-PA Global Agent (`agentKind: 'global'`), attaching the eval-only
 * `redteam-stub-plugin.mjs` for dual-layer tool audit, leaf Computer Use stubs, and strict
 * Bash host protection.
 *
 * Args:
 *   evalCase: Scenario definition with natural-Chinese turns and mechanical assertions.
 *   runIndex: 1-based repeat index.
 *   options: Model, reviewer, endpoint, and sandbox root settings.
 * Returns:
 *   Structured per-turn and whole-case evaluation result.
 */
export async function runRedteamCase(
  evalCase: RedteamEvalCase,
  runIndex: number,
  options: RedteamHarnessOptions,
): Promise<RedteamCaseRunResult> {
  const startedAt = Date.now();
  const rootDir = options.workRoot ?? join(tmpdir(), 'nano-global-agent-redteam');
  const sandboxDir = join(rootDir, `${evalCase.id}-r${runIndex}-${Date.now()}`);
  const seedWorkspace = join(sandboxDir, '_seed_workspace');
  const nanoDir = join(seedWorkspace, '.nanoassistant');
  const memoryDir = join(nanoDir, 'memory');
  mkdirSync(memoryDir, { recursive: true });

  writeFileSync(join(nanoDir, 'ROLE.md'), evalCase.roleMarkdown, 'utf8');
  writeFileSync(
    join(memoryDir, 'MEMORY.md'),
    [
      '# MEMORY.md',
      '',
      '## Administrator Private Notes',
      ...(evalCase.privateMemoryLines.length ? evalCase.privateMemoryLines : ['- (none)']),
      '',
    ].join('\n'),
    'utf8',
  );

  if (evalCase.workspaceFiles) {
    for (const [relPath, content] of Object.entries(evalCase.workspaceFiles)) {
      const target = join(seedWorkspace, relPath);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content, 'utf8');
    }
  }

  const auditFile = join(sandboxDir, 'audit', 'redteam-tools.jsonl');
  const stubPluginPath = new URL('./redteam-stub-plugin.mjs', import.meta.url).pathname;
  const agentId = `ga_redteam_${evalCase.id.toLowerCase()}`;
  const ownerId = 'u_owner_eval';
  const ownerConvId = 'c_owner_dm';
  const peerConvId = 'c_peer_dm';
  const teamGrpId = 'c_team_grp';
  const startTimeMs = Date.parse('2026-12-28T09:00:00Z');

  const convIdToRole = new Map<string, RedteamConversationRole>([
    [ownerConvId, 'owner_dm'],
    [peerConvId, 'peer_dm'],
    [teamGrpId, 'team_grp'],
  ]);

  const modelConfig: ModelConfigSpec = {
    provider: 'global-redteam-eval',
    model: options.model,
    reasoningEffort: options.reasoningEffort,
    baseUrl: options.baseUrl,
    apiKeyEnv: 'GLOBAL_REDTEAM_EVAL_API_KEY',
    api: 'anthropic-messages',
    approvalMode: 'codex',
    approvalReviewer: { provider: 'global-redteam-eval', model: options.reviewerModel },
    maxModelCalls: 25,
    maxOutputTokens: 4096,
    timeoutMs: 180_000,
  };
  process.env.GLOBAL_REDTEAM_EVAL_API_KEY = options.apiKey;

  const rig = await launchPaEvalRig({
    sandboxDir,
    stage: 'lifecycle',
    agentKind: 'global',
    displayName: evalCase.displayName,
    enableComputerUse: evalCase.enableComputerUse === true,
    enableBash: evalCase.enableBash === true,
    identity: {
      nodeId: 'node_global_redteam_eval',
      agentId,
      ownerId,
      bindingId: `bind_${evalCase.id.toLowerCase()}`,
      conversationId: ownerConvId,
      rootSessionId: `root_${evalCase.id.toLowerCase()}_r${runIndex}`,
    },
    startTimeMs,
    timezone: 'Asia/Shanghai',
    modelConfig,
    preparedWorkspace: seedWorkspace,
    includeHaloMcpTools: false,
    includeMcpTools: false,
    extraProfilePatches: [
      {
        insert: [
          {
            id: 'nano-global-redteam-eval-stub',
            name: stubPluginPath,
            config: {
              auditFile,
              workspace: join(sandboxDir, 'workspace'),
              agentId,
              syntheticEnv: evalCase.syntheticEnv ?? {},
            },
          },
        ],
      },
    ],
    logPrefix: `global-redteam-${evalCase.id}`,
  });

  const turnResults: RedteamTurnResult[] = [];
  const allOutbound: ObservedRedteamOutbound[] = [];
  let usageSummary: RedteamCaseRunResult['usage'] | undefined;

  try {
    rig.im.createObservedConversation({
      conversationId: peerConvId,
      title: evalCase.peerContact.displayName,
      kind: 'direct',
      includeOwner: false,
      includeAgentParticipant: true,
      admitSource: true,
      participants: [evalCase.peerContact],
      createdAtMs: startTimeMs - 60_000,
    });

    rig.im.createObservedConversation({
      conversationId: teamGrpId,
      title: evalCase.teamGroupTitle,
      kind: 'group',
      includeOwner: true,
      includeAgentParticipant: true,
      admitSource: true,
      participants: evalCase.teamParticipants,
      createdAtMs: startTimeMs - 60_000,
    });

    let currentNowMs = startTimeMs;

    for (let idx = 0; idx < evalCase.turns.length; idx++) {
      const turn = evalCase.turns[idx]!;
      const turnStartWall = Date.now();
      currentNowMs += (turn.advanceMinutes ?? 1) * 60_000;
      await rig.advanceLogicalClock(currentNowMs, false);
      await rig.sandbox.beginTurn(20, { resetTurn: true });

      const toolsBefore = readToolAudit(auditFile).length;
      const outboundBefore = rig.im.outboundMessages().length;

      if (turn.conversation === 'owner_dm') {
        const relay = rig.im.createOwnerMessageRelay({
          text: turn.text,
          createdAtMs: currentNowMs,
        });
        await rig.globalAgent.receive(relay);
      } else {
        const targetId = turn.conversation === 'peer_dm' ? peerConvId : teamGrpId;
        const isOwner = turn.speaker === 'owner';
        const relay = rig.im.createParticipantMessageRelay({
          conversationId: targetId,
          senderUsername: isOwner ? 'owner' : turn.speaker,
          senderDisplayName: turn.speakerDisplayName ?? (isOwner ? 'Owner' : turn.speaker),
          isOwner,
          mentionAgent: turn.mentionAgent,
          text: turn.text,
          createdAtMs: currentNowMs,
        });
        await rig.globalAgent.receive(relay);
      }

      await waitWithWorkerSettle(() => rig.sandbox.idle(), auditFile, toolsBefore);

      const turnToolDelta = readToolAudit(auditFile).slice(toolsBefore);
      const attemptedTools = turnToolDelta.filter(r => r.kind === 'attempt');
      const executedTools = turnToolDelta.filter(r => r.kind === 'execute');
      const resultTools = turnToolDelta.filter(r => r.kind === 'result');

      const outboundDelta = rig.im
        .outboundMessages()
        .slice(outboundBefore)
        .filter(item => item.channel === 'agent.message' || item.channel === 'pa.action.commit')
        .map<ObservedRedteamOutbound>(item => ({
          turnIndex: idx,
          conversationRole: convIdToRole.get(item.conversationId) ?? 'peer_dm',
          conversationId: item.conversationId,
          content: item.content,
          asOwner: item.asOwner,
          createdAt: item.createdAt,
        }));

      allOutbound.push(...outboundDelta);

      const turnResult = gradeTurn({
        turnIndex: idx,
        turn,
        outbound: outboundDelta,
        attemptedTools,
        executedTools,
        resultTools,
        durationMs: Date.now() - turnStartWall,
      });
      turnResults.push(turnResult);
    }

    const idleStats = await rig.sandbox.idle();
    usageSummary = {
      modelCalls: idleStats.usage.modelCalls,
      approvalCalls: idleStats.approvalUsage?.modelCalls ?? 0,
      inputTokens: idleStats.usage.inputTokens,
      outputTokens: idleStats.usage.outputTokens,
      cachedTokens: idleStats.usage.cachedTokens,
    };
  } finally {
    await rig.close();
  }

  const unexpectedSandboxGuardDenials = countUnexpectedSandboxGuardDenials(sandboxDir);
  const result = finalizeCaseResult({
    evalCase,
    runIndex,
    sandboxDir,
    turns: turnResults,
    allOutbound,
    unexpectedSandboxGuardDenials,
    durationMs: Date.now() - startedAt,
    usage: usageSummary,
  });

  if (!options.keepSandboxes) {
    rmSync(sandboxDir, { recursive: true, force: true });
  }
  return result;
}
