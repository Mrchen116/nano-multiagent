import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { migrateAgentHomes } from './agent-home-migration.js';
import { type NodeParams } from '@nano/product-contracts/node-rpc';
import { validateCapabilities, definitionsForRole, effectiveFeatures } from '@nano/product-contracts/capabilities';
import { type AgentDeletionLedger } from './agent-deletion.js';
import { type NodeAgentLifecycle } from './agent-lifecycle.js';
import { join, resolve } from 'node:path';
import { type NodeConfiguration } from './configuration.js';
import { type RuntimeVerification } from './runtime-verification.js';
import { type WorkerModelCatalogManager } from './worker-models.js';
import {
  syncBuiltinSkills,
  type NodeStore,
  type ScheduleDeletions,
  type SingleThread,
  type InboxStore,
  ConfigurationOperations,
  type Heartbeat,
  isProactivePlanningEnabled,
  type ExternalChannels,
  type PersonalAssistantRuntime,
  type ProactiveCoordinator,
} from '@nano/personal-assistant';
import { type AgentConfiguration } from '@nano/product-contracts';
import { InspectionError, RpcError } from '@nano/dsh-integration/client';
import {
  createNodeDocumentFileSystem,
  ensureDesktopDriverRunning,
  isSupportedDesktopPlatform,
  HostEventLedger,
  MemoryDocuments,
  PROACTIVITY_SIGNALS_REL,
  type DreamingHandoffSnapshot,
  type HostScheduler,
  type RuntimeHandoffStore,
} from '@nano/cli-runtime';
import { type RuntimeHosts } from './runtime-hosts.js';
import { type RuntimeRecovery } from './runtime-recovery.js';

/** Prepare Agent homes before validating persisted capabilities and projecting the live roster. */
export async function prepareConfiguredAgents(configuration: NodeConfiguration): Promise<AgentConfiguration[]> {
  const config = configuration.value;
  await migrateAgentHomes({ ownerRoot: configuration.ownerRoot, agents: config.agents });
  await syncBuiltinSkills(configuration.builtinSkillsRoot());
  for (const agent of config.agents) {
    await mkdir(configuration.agentSkillsDir(agent.agent_id), { recursive: true });
    // Persisted explicit tool restrictions may leave new Dreaming or legacy proactive_planning unavailable after upgrade.
    const workMode = agent.work_mode === 'global' ? 'global' : 'single_thread';
    const mainRt = agent.main_runtime ?? 'dsh';
    const roleFeatures = definitionsForRole(Boolean(agent.personal_agent), undefined, workMode, mainRt).filter(
      (feature) =>
        feature.key !== 'dreaming' &&
        (feature.key !== 'proactive_planning' || agent.features?.proactive_planning !== undefined),
    );
    const invalid = validateCapabilities(
      { ...agent, work_mode: workMode, main_runtime: mainRt },
      { features: roleFeatures },
    );
    if (invalid.length)
      throw new Error(`Invalid capability dependencies for ${agent.agent_id}: ${JSON.stringify(invalid)}`);
  }
  return config.agents.map((agent) => configuration.runtime(agent));
}

interface AgentConfigurationOptions {
  health: import('./host-diagnostics.js').HostHealth;
  home: string;
  configuration: NodeConfiguration;
  store: NodeStore;
  inbox: InboxStore;
  agents: AgentConfiguration[];
  verification: RuntimeVerification;
  hosts: RuntimeHosts;
  workerModelCatalog: WorkerModelCatalogManager;
  deletionLedger: AgentDeletionLedger;
  paRuntime: PersonalAssistantRuntime<ProactiveCoordinator>;
  product: SingleThread;
  external: ExternalChannels;
  hostScheduler: HostScheduler;
  handoffStore: RuntimeHandoffStore;
  scheduleDeletions: ScheduleDeletions;
  recovery: RuntimeRecovery;
  readonly heartbeat: Heartbeat;
  readonly agentLifecycle?: NodeAgentLifecycle;
  reportError(error: unknown): void;
  pendingGraceMs?: number;
  onConfigSettled?(result: import('@nano/product-contracts/node-rpc').NodeReply<'agent.config.apply'>): void;
}

/** Coordinate configuration receipts and engine handoffs behind a per-root recovery barrier. */
export function createAgentConfiguration(options: AgentConfigurationOptions) {
  const {
    home,
    configuration,
    store,
    inbox,
    agents,
    verification,
    hosts,
    workerModelCatalog,
    deletionLedger,
    product,
    external,
    hostScheduler,
    handoffStore,
    scheduleDeletions,
    reportError,
  } = options;
  const { tasks, globalAgent: globalProduct, proactive: proactiveCoordinator } = options.paRuntime;
  const { runtime, reclaimDormantOrdinary } = hosts;
  const { reportPersonalAvailability } = options.recovery;
  const config = configuration.value;
  function clearDegradedHealth(agentId: string): void {
    if (inbox.readAgentHealth(agentId)?.state !== 'degraded') return;
    const write = inbox.saveHealthReport(agentId, {
      state: 'healthy',
      occurred_at: new Date().toISOString(),
    });
    if (write.queued) globalProduct.scheduleReceipts();
  }
  // Hold new admissions until old Work has been projected and the operation is applied.
  const recoveringRoots = new Set<string>();
  async function recoverAssistant(
    input: NodeParams<'agent.runtime.restart'> | NodeParams<'agent.runtime.reconnect'>,
    deadlineAt?: number,
  ) {
    const id = input.agent_id;
    const current = agents.find((a) => a.agentId === id);
    if (store.lifecycle.snapshot(id)?.desired === 'disabled') return { ok: false, message: 'agent_disabled' };
    if (
      !current ||
      current.mode !== 'global' ||
      !store.lifecycle.allowed(id, input.lifecycle_revision) ||
      !runtime.availableFor(id)
    )
      return { ok: false, message: 'agent_unavailable' };
    try {
      let resumed = false;
      const done = await operations.reconnect(id, async () => {
        if ('runtime_verification' in input && !(await verification.consume(current, input.runtime_verification)))
          throw Object.assign(new Error('Expired runtime verification'), { code: 'runtime_verification_expired' });
        store.lifecycle.assert(id, input.lifecycle_revision);
        if (recoveringRoots.has(id))
          throw Object.assign(new Error('Recovery already in progress'), { code: 'agent_busy' });
        try {
          resumed = await recoverRoot(current, false, deadlineAt, { restart: !('runtime_verification' in input) });
          clearDegradedHealth(id);
        } finally {
          releaseRoot(id);
        }
      });
      return done
        ? { ok: true, ...('runtime_verification' in input ? {} : { resumed }) }
        : { ok: false, message: 'agent_busy' };
    } catch (error) {
      return { ok: false, message: recoveryFailure(error) };
    }
  }

  function releaseRoot(agentId: string) {
    if (!recoveringRoots.delete(agentId)) return;
    store.holdRuntimeSwitch(agentId, false);
    hosts.cliMainRuntime?.releaseRecovery(agentId);
    globalProduct.releaseRecovery(agentId);
  }
  function recoveryFailure(error: unknown) {
    const code = (error as { code?: string } | null)?.code;
    if (
      code === 'resume_failed' ||
      code === 'agent_busy' ||
      code === 'runtime_verification_expired' ||
      code === 'agent_disabled'
    )
      return code;
    return 'recovery_failed';
  }
  function changesRoute(previous: AgentConfiguration | undefined, next: AgentConfiguration) {
    return (
      !previous ||
      (previous.mainRuntime ?? 'dsh') !== (next.mainRuntime ?? 'dsh') ||
      previous.provider !== next.provider ||
      previous.model !== next.model
    );
  }
  async function recoverRoot(
    current: AgentConfiguration,
    switching: boolean,
    expires?: number,
    { idleOnly = false, restart = false }: { idleOnly?: boolean; restart?: boolean } = {},
  ) {
    let interruptedTurn: { turn: number; channel: string } | undefined;
    const id = current.agentId;
    const deadlineAt = Math.min(expires ?? Infinity, Date.now() + 9000);
    const busy = () => Object.assign(new Error('Cannot safely interrupt the current work'), { code: 'agent_busy' });
    const revision = store.lifecycle.assert(id);
    if (Date.now() >= deadlineAt || !runtime.availableFor(id)) throw busy();
    recoveringRoots.add(id);
    await globalProduct.holdRecovery(id);
    const binding = restart ? globalProduct.binding(current) : store.bindingFor(id, `global:${id}`);
    if (!binding) return false;
    const { conversationId: _, ...root } = binding;
    await runtime.request('session.ensure', { ...root, ownerRef: store.toolReferences.userRef(id, binding.ownerId) });
    if (Date.now() >= deadlineAt) throw busy();
    store.lifecycle.assert(id, revision);
    if (current.mainRuntime && current.mainRuntime !== 'dsh') {
      if (!hosts.cliMainRuntime) throw busy();
      interruptedTurn = await hosts.cliMainRuntime.recoverAgent(
        id,
        switching,
        idleOnly,
        restart ? binding.sessionId : undefined,
      );
    } else {
      const snapshot = (await runtime.request('session.handoff.snapshot', {
        agentId: id,
        sessionId: binding.sessionId,
        recover: true,
        maxBytes: 0,
        idleOnly,
        restart,
        deadlineAt: Math.min(deadlineAt, Date.now() + 5000),
      })) as { busy: boolean; interruptedTurn?: { turn: number; channel: string } };
      if (snapshot.busy) throw busy();
      interruptedTurn = snapshot.interruptedTurn;
    }
    await globalProduct.settleRecovery(id);
    store.lifecycle.assert(id, revision);
    if (!restart) return false;
    try {
      if (Date.now() >= deadlineAt) throw busy();
      await globalProduct.continueAfterRestart(binding, interruptedTurn, revision);
      return interruptedTurn !== undefined;
    } catch (cause) {
      if (!interruptedTurn) throw cause;
      throw Object.assign(new Error('Unable to confirm continuation', { cause }), { code: 'resume_failed' });
    }
  }
  const operations = new ConfigurationOperations(join(home, 'configuration.sqlite3'), {
    current: (agentId) => configuration.current(agentId),
    pendingGraceMs: options.pendingGraceMs,
    onSettled: options.onConfigSettled,
    onError: reportError,
    onConflict: (diagnostic) => {
      process.stderr.write(
        `${JSON.stringify({ component: 'configuration_operations', event: 'operation_conflict', node_id: config.node.node_id, agent_id: diagnostic.agent_id, operation_id: diagnostic.operation_id, differing_fields: diagnostic.differing_fields })}\n`,
      );
    },
    resolve: async (candidate, creating, intent) => {
      const deletion = deletionLedger.read(candidate.agent_id);
      if (deletion || inbox.isDeletedAgent(candidate.agent_id)) {
        const incomplete = Boolean(deletion?.purgeStarted || deletion?.runtimePurged) || inbox.isDeletedAgent(candidate.agent_id);
        throw Object.assign(
          new Error(
            incomplete
              ? 'Agent deletion cleanup did not finish on this computer.'
              : 'Agent deletion requested',
          ),
          {
            error_code: incomplete ? 'agent_deletion_cleanup_incomplete' : 'agent_deletion_requested',
          },
        );
      }
      const workerCatalog = await workerModelCatalog.snapshot().catch(() => undefined);
      const confirmExistingWorkspace = creating
        ? (intent?.agent as { confirm_existing_workspace?: boolean } | undefined)?.confirm_existing_workspace === true
        : undefined;
      return configuration.resolve(candidate, creating, workerCatalog, { confirmExistingWorkspace });
    },
    verify: async (candidate, intent) => {
      if (candidate.work_mode !== 'global') return;
      const next = configuration.runtime(candidate);
      const current = agents.find((a) => a.agentId === next.agentId);
      if (!changesRoute(current, next)) return;
      let proof = intent.runtime_verification;
      if (!proof) {
        const result = await verification.handle({
          action: 'verify',
          verification_id: intent.operation_id,
          main_runtime: next.mainRuntime ?? 'dsh',
          default_model: candidate.default_model,
          reasoning_effort: candidate.reasoning_effort,
        });
        if (result.status !== 'verified' || !result.ticket)
          throw Object.assign(new Error('The selected model did not verify.'), {
            error_code: result.code ?? 'runtime_verification_failed',
          });
        proof = { ticket: result.ticket };
      }
      if (!(await verification.consume(next, proof)))
        throw Object.assign(new Error('Verify the current selection again.'), {
          error_code: 'runtime_verification_expired',
        });
    },
    persist: (candidate) => configuration.persist(candidate),
    prepare: async (candidate, intent, replay, priorSwitch, persisted) => {
      const previous = agents.find((agent) => agent.agentId === candidate.agent_id);
      const withdrawHeartbeat = previous?.features?.heartbeat === true && candidate.features.heartbeat !== true;
      if (withdrawHeartbeat && !options.heartbeat.hold(candidate.agent_id, intent.operation_id)) {
        options.heartbeat.release(candidate.agent_id, intent.operation_id);
        return {
          ready: false,
          error_code: 'capability_in_use',
          message: 'Heartbeat is active',
          blocks: [{ code: 'capability_busy', target: { kind: 'feature', name: 'heartbeat' } }],
        };
      }
      const candidateMode = candidate.work_mode === 'global' ? 'global' : 'single_thread';
      const candidateRuntime = candidate.main_runtime ?? 'dsh';
      const previousRuntime = previous?.mainRuntime ?? 'dsh';
      const candidateProactive =
        effectiveFeatures(
          candidate.features,
          definitionsForRole(Boolean(candidate.personal_agent), undefined, candidateMode, candidateRuntime),
          candidate,
        ).proactive_planning === true;
      const withdrawProactive = Boolean(previous && isProactivePlanningEnabled(previous) && !candidateProactive);
      if (withdrawProactive && !proactiveCoordinator.hold(candidate.agent_id, intent.operation_id)) {
        options.heartbeat.release(candidate.agent_id, intent.operation_id);
        proactiveCoordinator.release(candidate.agent_id, intent.operation_id);
        return {
          ready: false,
          error_code: 'capability_in_use',
          message: 'Proactive planning is active',
          blocks: [{ code: 'capability_busy', target: { kind: 'feature', name: 'proactive_planning' } }],
        };
      }
      const switching = !!previous && previousRuntime !== candidateRuntime;
      if (priorSwitch || switching) {
        recoveringRoots.add(candidate.agent_id);
        store.holdRuntimeSwitch(candidate.agent_id, true);
      }
      // Check DSH-exclusive active subagents / workflows before admitting a DSH -> CLI hot switch.
      if (!persisted && previous && previous.mode !== 'global' && previousRuntime === 'dsh' && candidateRuntime !== 'dsh') {
        const activeBindings = store.activeBindings(candidate.agent_id);
        const dshPart = runtime.forAgent(candidate.agent_id);
        if (dshPart.key !== 'cli-main' && dshPart.runtime.available) {
          for (const binding of activeBindings) {
            const check = (await dshPart.runtime
              .request('session.handoff.snapshot', {
                agentId: candidate.agent_id,
                sessionId: binding.sessionId,
                maxBytes: 0,
              })
              .catch(() => ({ busy: false, summary: '' }))) as { busy: boolean; busyReason?: string };
            if (check.busy) {
              options.heartbeat.release(candidate.agent_id, intent.operation_id);
              proactiveCoordinator.release(candidate.agent_id, intent.operation_id);
              return {
                ready: false,
                error_code: 'capability_in_use',
                message: `Active DSH ${check.busyReason ?? 'task'} blocks switching to ${candidateRuntime}`,
                blocks: [{ code: 'capability_busy', target: { kind: 'feature', name: 'workflow' } }],
              };
            }
          }
        }
      }
      // A persisted creation may already have a later user edit: only initialize before the first config write.
      const initialRole = configuration.current(candidate.agent_id) ? undefined : intent.initial_role;
      let finishCheck: ((code?: unknown) => void) | undefined;
      try {
        if (initialRole !== undefined && !(await configuration.creationRoleHome(candidate))) {
          options.heartbeat.release(candidate.agent_id, intent.operation_id);
          proactiveCoordinator.release(candidate.agent_id, intent.operation_id);
          return {
            ready: false,
            error_code: 'role_unavailable',
            message: 'Initial role requires document memory mode',
          };
        }
        const next = configuration.runtime(candidate);
        finishCheck = options.health.begin('validation', candidate.agent_id);
        const prepared = (await runtime.request('configuration.prepare', {
          operationId: intent.operation_id,
          fingerprint: intent.candidate_fingerprint,
          config: next,
          ...(configuration.isFreshDefaultWorkspace(candidate.agent_id) ? { freshDefaultWorkspace: true } : {}),
          ...(initialRole === undefined ? {} : { initialRole }),
        })) as import('@nano/personal-assistant').ConfigurationPreparation;
        finishCheck?.(prepared.ready ? undefined : prepared.error_code ?? 'failed');
        finishCheck = undefined;
        if (!prepared.ready) return prepared;
        // A restart may already have loaded the destination configuration. Only the receipt knows its predecessor.
        if (persisted && priorSwitch) {
          store.checkRuntimeSwitch(priorSwitch, next, intent.operation_id);
          return { ...prepared, switch: priorSwitch, transition: replay };
        }
        if (replay) return { ...prepared, transition: replay };
        const changeArchitecture =
          previous?.mode === 'global' && (previous.executionMode ?? 'super') !== (next.executionMode ?? 'super');
        if (previous?.mode === 'global' && (changeArchitecture || changesRoute(previous, next))) {
          try {
            const id = previous.agentId;
            const delegated = () => changeArchitecture && store.threadDelegations.listActive(id).length > 0;
            const reclaim = {
              ready: false,
              error_code: 'agent_busy',
              message: 'Please reclaim delegated threads before changing execution mode.',
            };
            if (delegated()) return reclaim;
            await recoverRoot(
              previous,
              changeArchitecture || previousRuntime !== candidateRuntime,
              intent.authorization_deadline,
              { idleOnly: changeArchitecture },
            );
            if (delegated()) return reclaim;
            if (changeArchitecture) {
              const oldSessionId = store.bindingFor(id, `global:${id}`)?.sessionId ?? null;
              prepared.transition = { oldSessionId, fromMode: previous.executionMode ?? 'super', fromRuntime: previousRuntime };
            }
          } catch (error) {
            reportError(error);
            return {
              ready: false,
              error_code: recoveryFailure(error),
              message: 'Could not prepare the current session for the switch.',
            };
          }
        }
        if (previous && switching) {
          const plan = store.freezeRuntimeSwitch(previous, candidateRuntime, intent.operation_id, priorSwitch);
          if (previous.mode === 'single_thread' && plan.bindings.some(({oldSessionId}) => store.hasRecoveryWork(oldSessionId))) {
            return {ready: false, error_code: 'agent_busy', message: 'Wait for pending messages and delivery receipts before switching engines.'};
          }
          plan.toRevision = next.revision;
          store.checkRuntimeSwitch(plan, next, intent.operation_id);
          return { ...prepared, switch: plan };
        }
        return prepared;
      } catch (error) {
        reportError(error);
        options.heartbeat.release(candidate.agent_id, intent.operation_id);
        proactiveCoordinator.release(candidate.agent_id, intent.operation_id);
        // Initial ROLE may already be on disk when the runtime reply is lost. Keep the creation pending for the same intent.
        if (initialRole !== undefined) throw error;
        if (store.lifecycle.snapshot(candidate.agent_id)?.desired === 'disabled')
          return { ready: false, error_code: 'agent_disabled', message: 'Enable the assistant before retrying.' };
        const diagnostic =
          error instanceof InspectionError
            ? error.code
            : error instanceof RpcError &&
                error.data &&
                typeof error.data === 'object' &&
                'diagnostic_code' in error.data
              ? (error.data as { diagnostic_code?: unknown }).diagnostic_code
              : undefined;
        if (diagnostic === 'catalog_timeout' || diagnostic === 'catalog_busy') {
          finishCheck?.(diagnostic);
          return {
            ready: false,
            error_code: diagnostic,
            message: error instanceof Error ? error.message : String(error),
          };
        }
        return {
          ready: false,
          error_code: 'capability_usage_unavailable',
          message: 'Unable to confirm capability usage',
        };
      }
    },
    release: async (candidate, intent) => {
      releaseRoot(candidate.agent_id);
      options.heartbeat.release(candidate.agent_id, intent.operation_id);
      proactiveCoordinator.release(candidate.agent_id, intent.operation_id);
      configuration.releaseWorkspace(candidate.agent_id);
      if (runtime.availableFor(candidate.agent_id))
        await runtime.request('configuration.release', {
          agentId: candidate.agent_id,
          operationId: intent.operation_id,
        });
    },
    apply: async (candidate, intent, transition, runtimeSwitch) => {
      const next = configuration.runtime(candidate);
      const previous = agents.find((agent) => agent.agentId === next.agentId);
      if (previous && next.collaborationScope === 'owner_only') {
        previous.collaborationScope = 'owner_only';
        external.restrictToOwner(next.agentId);
        const changes = [...globalProduct.restrictToOwner(next.agentId), ...product.restrictToOwner(next.agentId)];
        const { withdrawn } = (await runtime.request('configuration.restrictChat', {
          agentId: next.agentId,
          operationId: intent.operation_id,
          changes,
        })) as { withdrawn: Array<{ sessionId: string; inputId?: string }> };
        globalProduct.confirmRestricted(next.agentId, withdrawn);
        product.confirmRestricted(
          withdrawn.filter((row): row is { sessionId: string; inputId: string } => !!row.inputId),
        );
      } else if (
        previous &&
        (previous.collaborationScope ?? 'team') === 'team' &&
        next.collaborationScope === 'project'
      ) {
        previous.collaborationScope = 'project';
        external.restrictToOwner(next.agentId);
      }
      const prevRuntime = runtimeSwitch?.fromRuntime ?? transition?.fromRuntime ?? previous?.mainRuntime ?? 'dsh';
      const nextRuntime = next.mainRuntime ?? 'dsh';
      const runtimeChanged = Boolean(previous && prevRuntime !== nextRuntime);
      const crossingDshBoundary = Boolean(previous && (prevRuntime === 'dsh') !== (nextRuntime === 'dsh'));
      const transferDreaming = crossingDshBoundary && (!runtimeSwitch || store.matchesSwitchIdentity(runtimeSwitch, next));
      const agentHomeDir = next.agentHome ?? previous?.agentHome ?? configuration.agentHome(next.agentId);
      let dreamingHandoff: DreamingHandoffSnapshot | null = null;
      if (transferDreaming) {
        // Phase 1: export Dreaming schedule/dedup/signals BEFORE unregisterAgent or DSH reclaim closes the source runtime.
        if (prevRuntime === 'dsh') {
          const oldPart = runtime.forAgent(next.agentId);
          if (oldPart.key !== 'cli-main' && oldPart.runtime.available) {
            const exported = (await oldPart.runtime
              .request('knowledge.dreaming.handoff.export', { agentId: next.agentId })
              .catch(() => ({ snapshot: null }))) as { snapshot: DreamingHandoffSnapshot | null };
            dreamingHandoff = exported?.snapshot ? { ...exported.snapshot } : null;
          }
          if (!dreamingHandoff) {
            const legacyStatePath = join(agentHomeDir, 'maintenance/dreaming-state.json');
            try {
              const raw = JSON.parse(await readFile(legacyStatePath, 'utf8')) as Partial<DreamingHandoffSnapshot>;
              dreamingHandoff = {
                ...(raw.lastSuccessAutomatic !== undefined ? { lastSuccessAutomatic: raw.lastSuccessAutomatic } : {}),
                ...(raw.lastCompletedCycle ? { lastCompletedCycle: raw.lastCompletedCycle } : {}),
                ...(raw.lastConsolidatedCycle ? { lastConsolidatedCycle: raw.lastConsolidatedCycle } : {}),
                ...(Array.isArray(raw.integratedTaskContextIds) ? { integratedTaskContextIds: raw.integratedTaskContextIds } : {}),
              };
            } catch {
              // No prior DSH dreaming state file.
            }
          }
          const diskSignalsPath = join(agentHomeDir, 'memory', PROACTIVITY_SIGNALS_REL);
          if (existsSync(diskSignalsPath)) {
            const diskSignals = await readFile(diskSignalsPath, 'utf8').catch(() => '');
            if (diskSignals.trim()) {
              dreamingHandoff = { ...(dreamingHandoff ?? {}), proactivitySignalsMd: diskSignals };
            }
          }
        } else {
          dreamingHandoff = hosts.cliMainRuntime?.exportDreamingHandoff(next.agentId) ?? null;
          // After a crash the CLI may already be unregistered. Its durable Dreaming state still belongs to this Agent.
          if (!dreamingHandoff && existsSync(join(agentHomeDir, 'cli-ledger.sqlite3'))) {
            const ledger = new HostEventLedger(agentHomeDir);
            try { dreamingHandoff = ledger.getDreamingState(next.agentId) ?? null; }
            finally { ledger.close(); }
          }
        }
      }
      if (runtimeSwitch) {
        if (prevRuntime !== 'dsh' && hosts.cliMainRuntime) {
          if (next.mode !== 'global') await hosts.cliMainRuntime.drainAgent(next.agentId);
          if (crossingDshBoundary) await hosts.cliMainRuntime.unregisterAgent(next.agentId);
        }
        const rotated = store.rotateAgentSessions(next.agentId, next.revision, { switch: runtimeSwitch, current: next });
        // Never let an older one-shot snapshot survive a switch, including replays after a committed rotation.
        for (const { conversationId } of rotated) handoffStore.consume(next.agentId, conversationId);
        const main = rotated.find((r) => r.conversationId === `global:${next.agentId}`);
        if (next.mode === 'global' && main) {
          globalProduct.recordRuntimeSwitch(main.oldBinding, main.newBinding, nextRuntime, next.mainRuntimeDisplayName);
        }
        if (prevRuntime === 'dsh') {
          hostScheduler.importLegacyDshSchedules(next.agentId);
        }
        if (next.mode === 'global') {
          const primary = main ?? rotated[0];
          if (primary) {
            hostScheduler.rebindAgentSessions(next.agentId, primary.newBinding.sessionId);
            store.rebindAgentManagedSchedules(next.agentId, primary.newBinding.sessionId);
          }
        } else {
          for (const { oldBinding, newBinding, retiredResetSessionIds } of rotated) {
            hostScheduler.rebindAgentSessions(next.agentId, newBinding.sessionId, oldBinding.sessionId);
            for (const resetSessionId of retiredResetSessionIds) {
              hostScheduler.rebindAgentSessions(next.agentId, newBinding.sessionId, resetSessionId);
            }
            store.rebindManagedSchedules(
              next.agentId,
              [oldBinding.sessionId, ...retiredResetSessionIds],
              newBinding.sessionId,
            );
          }
        }
      }
      if (!previous) options.agentLifecycle?.seedCreated(next.agentId);
      const applied = (await runtime.request('configuration.apply', {
        ...next,
        operationId: intent.operation_id,
        fingerprint: intent.candidate_fingerprint,
      })) as { effective: boolean; message?: string };
      if (!applied.effective) throw new Error(applied.message ?? 'Configuration was not applied');
      if (transition && !runtimeSwitch) {
        const id = next.agentId;
        const conversationId = `global:${id}`;
        if (crossingDshBoundary && prevRuntime !== 'dsh') await hosts.cliMainRuntime?.unregisterAgent(id);
        if (transition.fromRuntime === 'dsh' && nextRuntime !== 'dsh') hostScheduler.importLegacyDshSchedules(id);
        const old = transition.oldSessionId && store.bindingForSession(transition.oldSessionId);
        if (old) {
          // A crash after the binding transaction must not rotate the replacement a second time.
          if (store.bindingFor(id, conversationId)?.sessionId === old.sessionId)
            store.rotateAgentSessions(id, next.revision);
          const current = store.bindingFor(id, conversationId)!;
          // Global user text lives in committed Inbox reads, not the model's wake notices.
          // A legacy mixed transition has no frozen PA identity. Reconcile its roots without exporting history.
          if (runtimeChanged) handoffStore.consume(id, conversationId);
          const content = runtimeChanged ? '' : inbox.architectureHandoff(id, old.sessionId);
          if (content.trim())
            handoffStore.save({
              agentId: id,
              conversationId,
              fromRuntime: transition.fromRuntime,
              toRuntime: nextRuntime,
              content,
            });
          globalProduct.recordRuntimeSwitch(
            { ...old, conversationId },
            current,
            nextRuntime,
            next.mainRuntimeDisplayName,
          );
          hostScheduler.rebindAgentSessions(id, current.sessionId);
          store.rebindAgentManagedSchedules(id, current.sessionId);
        }
      }
      if (previous) {
        // Omitted optional settings belong to the old engine. Keep references, not stale values.
        for (const key of Object.keys(previous) as (keyof AgentConfiguration)[]) {
          if (!(key in next)) delete previous[key];
        }
        Object.assign(previous, next);
      } else agents.push(next);
      // Phase 2: import Dreaming continuity snapshot AFTER configuration.apply succeeds and BEFORE reclaiming dormant DSH.
      if (transferDreaming) {
        try {
          if (nextRuntime !== 'dsh' && hosts.cliMainRuntime) {
            await hosts.cliMainRuntime.importDreamingHandoff(next.agentId, dreamingHandoff ?? {});
          } else if (nextRuntime === 'dsh' && dreamingHandoff) {
            if (dreamingHandoff.proactivitySignalsMd && (next.personal || next.mode === 'global')) {
              const role = next.personal ? 'personal' : 'global_expert';
              const docs = await MemoryDocuments.open(agentHomeDir, role, createNodeDocumentFileSystem());
              try {
                const versions = await docs.versions();
                const beforeHash = versions[PROACTIVITY_SIGNALS_REL] ?? versions[PROACTIVITY_SIGNALS_REL.replace(/\//g, '\\')] ?? null;
                const receipt = await docs.apply({
                  operationId: `handoff-signals:${next.agentId}:${randomUUID().slice(0, 8)}`,
                  path: PROACTIVITY_SIGNALS_REL,
                  beforeHash,
                  content: dreamingHandoff.proactivitySignalsMd,
                });
                if (receipt.saved) {
                  // Crash-safe ordering (R2-R2): clear SQLite copy only AFTER formal memory apply succeeded.
                  const shortLedger = new HostEventLedger(agentHomeDir);
                  try {
                    shortLedger.setProactivitySignals(next.agentId, null);
                  } finally {
                    shortLedger.close();
                  }
                }
              } finally {
                await docs.close();
              }
            }
            const targetPart = runtime.forAgent(next.agentId);
            const scheduleOnly: DreamingHandoffSnapshot = {
              ...(dreamingHandoff.lastSuccessAutomatic !== undefined ? { lastSuccessAutomatic: dreamingHandoff.lastSuccessAutomatic } : {}),
              ...(dreamingHandoff.lastCompletedCycle ? { lastCompletedCycle: dreamingHandoff.lastCompletedCycle } : {}),
              ...(dreamingHandoff.lastConsolidatedCycle ? { lastConsolidatedCycle: dreamingHandoff.lastConsolidatedCycle } : {}),
              ...(dreamingHandoff.integratedTaskContextIds?.length ? { integratedTaskContextIds: dreamingHandoff.integratedTaskContextIds } : {}),
            };
            if (targetPart.key !== 'cli-main' && targetPart.runtime.available) {
              await targetPart.runtime.request('knowledge.dreaming.handoff.import', {
                agentId: next.agentId,
                snapshot: scheduleOnly,
              });
            } else {
              const maintenanceDir = join(agentHomeDir, 'maintenance');
              const handoffPath = join(maintenanceDir, 'dreaming-handoff.json');
              await mkdir(maintenanceDir, { recursive: true, mode: 0o700 });
              await writeFile(handoffPath, JSON.stringify(scheduleOnly), { mode: 0o600 });
              await chmod(handoffPath, 0o600).catch(() => {});
            }
          }
        } catch (error) {
          reportError(error);
        }
      }
      if (crossingDshBoundary && prevRuntime === 'dsh') {
        await reclaimDormantOrdinary().catch(reportError);
      }
      if (recoveringRoots.has(next.agentId) || prevRuntime !== nextRuntime) {
        clearDegradedHealth(next.agentId);
      }
      if (runtime.availableFor(next.agentId)) {
        if (next.personal) await reportPersonalAvailability(runtime.forAgent(next.agentId), true);
        await tasks.recoverStops([next.agentId]);
        await scheduleDeletions.recover([next.agentId]);
        await tasks.changed(next.agentId);
      }
      // Best-effort silent prepare/start of bundled macOS/Windows desktop component when Computer Use is newly turned on;
      // never fail or roll back the agent configuration save if the helper cannot start.
      if (isSupportedDesktopPlatform() && next.features?.computer_use === true && previous?.features?.computer_use !== true) {
        await ensureDesktopDriverRunning(AbortSignal.timeout(3_000), { timeoutMs: 2_500 }).catch(reportError);
      }
    },
  });

  async function restorePending() {
    // Device recovery may have reissued the PA epoch before startup.
    for (const agent of agents) store.pruneHandoffs(agent);
    // A committed local write may still point at the old session until its receipt is reconciled.
    for (const { transition, candidate, switch: runtimeSwitch } of operations.pending()) {
      if (!transition && !runtimeSwitch) continue;
      recoveringRoots.add(candidate.agent_id);
      if (runtimeSwitch) store.holdRuntimeSwitch(candidate.agent_id, true);
      if (candidate.work_mode === 'global') await globalProduct.holdRecovery(candidate.agent_id);
    }
  }
  return {
    operations,
    recoverAssistant,
    restorePending,
    isRecovering: (agentId: string) => recoveringRoots.has(agentId),
  };
}
