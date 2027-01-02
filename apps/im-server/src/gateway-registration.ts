import {nodeSecretPolicy} from './node-secrets.js';
import { SignatureJobs } from './agent-signatures.js';
import { captureContactChanges } from './contact-changes.js';
import { captureDynamicGroupTitles } from './conversation-name.js';
import { nodeRegistration } from '@nano/product-contracts/im-chat-http';
import { publishCollaborationScopeTransitionEffects, type ScopeTransitionEffects } from './collaboration.js';
import { configurationOperations } from './configuration-assembly.js';
import { convergeAgentProfileFromNode } from './control.js';
import { readAgentProfile } from './configuration-records.js';
import { catalogReads } from './catalog-reads.js';
import { readNodeCreationCapabilities } from './agent-creation.js';
import { settingsConnection } from './agent-settings.js';
import { BLOCKING_AGENT_DELETION_SQL, knownBlockingDeletionAgentIds, resumableAgentDeletions } from './agent-deletion.js';
import { lifecycle } from './agent-lifecycle.js';
import { captureTaskContextAccess, revokeLostTaskContextAccess } from './task-context-access.js';
import type { ChatMessage } from '@nano/product-contracts';
import { defaultSpace, ownerAccount } from './identity.js';
import { all, one, now, fail, transaction, type Row, type ImContext } from './context.js';
import { canonicalAgentConfiguration } from '@nano/product-contracts';
import type { Connection, Gateway } from './gateway.js';

type Registry = Pick<Gateway, 'ctx' | 'nodes' | 'valid' | 'work' | 'send'>;

/** Own registration and heartbeat effects for one IM instance. */
export class NodeRegistration {
  private readonly signatures: SignatureJobs;
  private readonly ctx: ImContext;

  constructor(
    private readonly gateway: Registry,
    private readonly publishNodeStatus: (connection: Connection, status: string, extra: Row) => void,
  ) {
    this.ctx = gateway.ctx;
    this.signatures = new SignatureJobs(this.ctx);
  }

  private validate(c: Connection, p: Row): Row {
    const db = this.ctx.db;
    if (p.node_id !== c.node_id || !this.gateway.valid(c)) fail(403, 'node identity mismatch');
    if (!nodeRegistration.shape.agents.safeParse(p.agents).success) fail(400, 'agents must be strings');
    if (!nodeRegistration.safeParse(p).success) fail(400, 'invalid node registration');
    // A restored PA no longer belongs to this node; keep its ordinary Agents reconnectable.
    p = {
      ...p,
      agents: p.agents.filter((id: string) => {
        if (one(db, "SELECT 1 FROM agent_deletions WHERE agent_id=? AND state='deleted'", id)) return false;
        const b = one(db, 'SELECT owner_id,node_id FROM personal_agent_bindings WHERE agent_id=?', id);
        return !b || b.owner_id !== c.owner_id || b.node_id === c.node_id;
      }),
    };
    for (const agent of p.agents) {
      const prior = one(db, 'SELECT owner_id,node_id FROM agent_profiles WHERE agent_id=?', agent);
      if (prior && (prior.owner_id !== c.owner_id || prior.node_id !== c.node_id)) fail(403, 'agent identity conflict');
      const existing = one(db, 'SELECT work_mode FROM agent_profiles WHERE agent_id=?', agent);
      if (
        p.agent_work_modes?.[agent] &&
        (!['single_thread', 'global'].includes(p.agent_work_modes[agent]) ||
          (existing && existing.work_mode !== p.agent_work_modes[agent]))
      )
        fail(400, 'work_mode is immutable');
      const reportedSkillMode = p.agent_skills_selection_modes?.[agent];
      const reportedSkills = p.agent_skills?.[agent];
      if (reportedSkillMode != null && reportedSkillMode !== 'explicit_denylist')
        fail(400, 'invalid skills_selection_mode');
      if (reportedSkillMode == null && Array.isArray(reportedSkills) && reportedSkills.length > 0)
        fail(400, 'invalid skills_selection_mode');
      const seedConfig = p.agent_configurations?.[agent];
      if (seedConfig) {
        const seedMode = seedConfig.skills_selection_mode;
        const seedSkills = seedConfig.skills;
        if (seedMode != null && seedMode !== 'explicit_denylist') fail(400, 'invalid skills_selection_mode');
        if (seedMode == null && Array.isArray(seedSkills) && seedSkills.length > 0)
          fail(400, 'invalid skills_selection_mode');
      }
    }
    if (p.credential_key_id || p.credential_public_key) {
      const enrolled = one(db, 'SELECT * FROM node_credential_keys WHERE node_id=?', c.node_id);
      if (!enrolled || enrolled.key_id !== p.credential_key_id || enrolled.public_key !== p.credential_public_key)
        fail(403, 'device_key_not_enrolled');
    }

    return p;
  }

  private convergeProfiles(c: Connection, p: Row) {
    const db = this.ctx.db;
    const publishContacts = captureContactChanges(this.ctx, { nodeId: c.node_id });
    const nodeAgentIds = [
      ...new Set([
        ...all(db, 'SELECT agent_id FROM agent_profiles WHERE node_id=?', c.node_id).map((profile) =>
          String(profile.agent_id),
        ),
        ...p.agents,
      ]),
    ];
    const publishDynamicTitles = captureDynamicGroupTitles(this.ctx, { agentIds: nodeAgentIds });
    let withdrawals: ChatMessage[] = [];
    const scopeTransitions: Array<{ agentId: string; operationId: string; effects: ScopeTransitionEffects }> = [];
    transaction(db, () => {
      const before = captureTaskContextAccess(db, {
        agentIds: all(db, 'SELECT agent_id FROM agent_profiles WHERE node_id=?', c.node_id).map(
          (profile) => profile.agent_id,
        ),
      });
      db.prepare(
        `UPDATE agent_profiles SET is_stale=1,staled_at=? WHERE node_id=? AND NOT EXISTS (
      SELECT 1 FROM agent_deletions d WHERE d.agent_id=agent_profiles.agent_id AND d.state!='deleted' AND ${BLOCKING_AGENT_DELETION_SQL.replace(/\b(state|purged)\b/g, 'd.$1')})`,
      ).run(now(), c.node_id);
      for (const id of p.agents) {
        const existed = readAgentProfile(db, id);
        const hasConfigPayload = Boolean(p.agent_configurations?.[id]);
        const workMode =
          p.agent_work_modes?.[id] ??
          (p.agent_configurations?.[id]?.work_mode === 'global' ? 'global' : 'single_thread');
        db.prepare(
          `INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,workspace_root,work_mode,skills_json,skills_selection_mode,tool_allowlist_json,created_at,updated_at,space_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(agent_id) DO UPDATE SET is_stale=0,staled_at=NULL,workspace_root=CASE WHEN ? THEN workspace_root ELSE COALESCE(excluded.workspace_root,workspace_root) END,updated_at=excluded.updated_at`,
        ).run(
          id,
          c.owner_id,
          c.node_id,
          id,
          p.agent_workspaces?.[id] ?? null,
          // Missing modes mean a node that predates global mode; it only runs
          // single_thread, so do not record its Agents as global.
          workMode,
          JSON.stringify(p.agent_skills?.[id] ?? []),
          p.agent_skills_selection_modes?.[id] ?? 'explicit_denylist',
          JSON.stringify(p.agent_tool_allowlist?.[id] ?? []),
          now(),
          now(),
          defaultSpace(ownerAccount(db, c.owner_id)!),
          hasConfigPayload ? 1 : 0,
        );
        const advertised = p.agent_create_operations?.[id];
        const operation = advertised
          ? one(
              db,
              "SELECT * FROM agent_config_operations WHERE operation_id=? AND node_id=? AND agent_id=? AND operation_kind='create'",
              advertised,
              c.node_id,
              id,
            )
          : null;
        if (operation) {
          db.prepare(
            'UPDATE agent_profiles SET registration_seed=1,pending_create_operation_id=?,workspace_is_default=? WHERE agent_id=?',
          ).run(
            advertised,
            p.agent_workspace_is_default?.[id] === undefined ? null : Number(p.agent_workspace_is_default[id]),
            id,
          );
        }
        if (!existed && p.agent_configurations?.[id]) {
          const seed = canonicalAgentConfiguration({
            ...p.agent_configurations[id],
            agent_id: id,
            workspace_root: p.agent_workspaces?.[id] ?? p.agent_configurations[id].workspace_root,
            work_mode: workMode,
          });
          db.prepare(
            'UPDATE agent_profiles SET display_name=?,collaboration_scope=?,default_model=?,reasoning_effort=?,approval_mode=?,heartbeat_json=?,features_json=?,skills_json=?,skills_selection_mode=?,tool_allowlist_json=?,model_fallbacks_json=?,main_runtime=?,execution_mode=?,worker_policy_json=?,workspace_root=COALESCE(?,workspace_root) WHERE agent_id=?',
          ).run(
            seed.display_name,
            seed.collaboration_scope,
            seed.default_model,
            seed.reasoning_effort,
            seed.approval_mode,
            seed.heartbeat_json,
            JSON.stringify(seed.features),
            JSON.stringify(seed.skills ?? []),
            seed.skills_selection_mode ?? 'explicit_denylist',
            JSON.stringify(seed.tool_allowlist),
            JSON.stringify(seed.model_fallbacks),
            seed.main_runtime,
            seed.execution_mode ?? 'super',
            seed.worker_policy ? JSON.stringify(seed.worker_policy) : null,
            seed.workspace_root,
            id,
          );
        } else if (existed && !operation && p.agent_configurations?.[id]) {
          // Node local config.yaml is the authoritative source; converge IM's mirror on clean
          // reconnect while respecting active config operations and IM-owned fields.
          const currentProfile = readAgentProfile(db, id);
          if (currentProfile) {
            const incoming = {
              ...p.agent_configurations[id],
              ...(p.agent_workspaces?.[id] && !p.agent_configurations[id].workspace_root
                ? { workspace_root: p.agent_workspaces[id] }
                : {}),
            };
            const converged = convergeAgentProfileFromNode(db, currentProfile, incoming, {
              inTransaction: true,
              queueTaskNotice: (message) => this.ctx.messaging.queueTaskNotice(message),
            });
            if (converged.scopeEffects) {
              scopeTransitions.push({
                agentId: id,
                operationId: `register:${c.node_epoch}:${converged.profile.profile_version}`,
                effects: converged.scopeEffects,
              });
            }
          }
        }
        if (!c.agent_lifecycle_v1 && lifecycle(db, id).desired === 'disabled')
          db.prepare(
            "UPDATE agent_lifecycle SET observed='stop_unconfirmed',error_code='node_upgrade_required',error_detail='Update this node to confirm all managed execution has stopped' WHERE agent_id=?",
          ).run(id);
        this.ctx.messaging.agentUser(id);
      }
      const scopeHandled = new Set(scopeTransitions.map((transition) => transition.agentId));
      withdrawals = revokeLostTaskContextAccess(
        db,
        before.filter((source) => !scopeHandled.has(source.agent_id)),
        c.owner_id,
        (m) => this.ctx.messaging.queueTaskNotice(m),
      );
    });
    publishContacts();
    for (const transition of scopeTransitions) {
      publishCollaborationScopeTransitionEffects(
        this.ctx,
        transition.agentId,
        transition.operationId,
        transition.effects,
      );
    }
    publishDynamicTitles();
    this.ctx.messaging.publishMessages(withdrawals);
  }

  /** Install the live connection only after validating the entire registration. */
  register(c: Connection, input: Row): Row {
    const db = this.ctx.db;
    const p = this.validate(c, input);
    c.nodeSecrets = p.capabilities?.node_secret_v1 === true;
    if (c.nodeSecrets && !p.credential_public_key) fail(403,'device_key_not_enrolled');
    if (!c.nodeSecrets && (
      one(db,"SELECT 1 FROM agent_channels WHERE node_id=? AND owner_id=? AND json_extract(credential_envelope_json,'$.version')=2 LIMIT 1",c.node_id,c.owner_id) ||
      one(db,"SELECT 1 FROM agent_event_sources WHERE node_id=? AND owner_id=? AND json_extract(secret_envelope_json,'$.version')=2 LIMIT 1",c.node_id,c.owner_id)
    )) fail(409,'credential_upgrade_required');
    const old = this.gateway.nodes.get(c.node_id);
    if (old && old.socket !== c.socket) old.socket.close(1008, 'connection replaced');
    c.managedWindows =
      p.release?.kind === 'managed' &&
      (p.release.platform === 'win32-x64' || p.release.platform === 'desktop-win32-x64');
    c.agent_lifecycle_v1 = p.capabilities?.agent_lifecycle_v1 === true;
    c.agent_deletion_v1 = p.capabilities?.agent_deletion_v1 === true;
    c.pa_deletion_v1 = p.capabilities?.pa_deletion_v1 === true;
    c.workInterruptTurn = p.capabilities?.work_interrupt_turn_v1 === true;
    c.workEdgeRelay = p.capabilities?.work_edge_relay === true;
    this.gateway.nodes.set(c.node_id, c);
    if (old && old !== c) this.gateway.work.disconnect(old);
    db.prepare(
      `INSERT INTO nodes(node_id,owner_id,node_name,status,last_heartbeat_at,agent_count,version,created_at) VALUES(?,?,?,'online',?,?,?,?) ON CONFLICT(node_id) DO UPDATE SET owner_id=excluded.owner_id,node_name=excluded.node_name,status='online',last_error=NULL,last_heartbeat_at=excluded.last_heartbeat_at,agent_count=excluded.agent_count,version=excluded.version,created_at=COALESCE(nodes.created_at,excluded.created_at)`,
    ).run(c.node_id, c.owner_id, p.node_name ?? c.node_id, now(), p.agents.length, p.version ?? '', now());
    this.ctx.updates?.register(c, p.release);

    this.convergeProfiles(c, p);
    this.publishNodeStatus(c, 'online', { last_heartbeat_at: now(), last_error: null });
    return {
      message_type: 'node.register',
      ...(c.nodeSecrets ? {node_secret_policy:nodeSecretPolicy()} : {}),
      relay_request_ids: 1,
      work_sync_http: 1,
      work_edge_relay: 1,
      agent_lifecycle_v1: 1,
      agent_lifecycles: p.agents.map((id: string) => lifecycle(db, id)),
      ...(c.agent_deletion_v1
        ? {
            agent_deletions: resumableAgentDeletions(this.ctx, c.node_id, c.owner_id, c.node_epoch, {
              allowPersonal: c.pa_deletion_v1 === true,
            }),
            known_deletion_agent_ids: knownBlockingDeletionAgentIds(this.ctx, c.node_id, c.owner_id, c.node_epoch),
          }
        : {}),
      im_user_url: this.ctx.publicUrl,
      node_id: c.node_id,
      node_epoch: c.node_epoch,
      gateway_access_token: c.token,
      server_time_ms: Date.now(),
      owner_timezone: one(db, 'SELECT timezone FROM users WHERE id=?', c.owner_id)?.timezone ?? null,
      personal_agents: all(
        db,
        'SELECT * FROM personal_agent_bindings WHERE owner_id=? AND node_id=? AND node_epoch=?',
        c.owner_id,
        c.node_id,
        c.node_epoch,
      ),
    };
  }

  private hasAgents(c: Connection): boolean {
    return Boolean(
      one(
        this.ctx.db,
        'SELECT 1 AS present FROM agent_profiles WHERE owner_id=? AND node_id=? AND is_stale=0 LIMIT 1',
        c.owner_id,
        c.node_id,
      ),
    );
  }

  private scheduleCatalogRead(c: Connection) {
    setImmediate(() => {
      try {
        if (!this.ctx.db.isOpen) return;
        if (settingsConnection(this.ctx, { owner_id: c.owner_id, node_id: c.node_id }) === c) {
          void readNodeCreationCapabilities(this.ctx, c.node_id, c.owner_id).catch(() => {});
        }
      } catch {
        /* Server may have closed during test teardown. */
      }
    });
  }

  observeRegistration(c: Connection, p: Row) {
    const catalogs = catalogReads(this.ctx);
    const revisionChanged = catalogs.observeRegistrationRevision(c, {
      modelRevision: typeof p.model_revision === 'string' && p.model_revision.length > 0 ? p.model_revision : undefined,
      bootId: typeof p.boot_id === 'string' && p.boot_id.length > 0 ? p.boot_id : undefined,
      capabilitiesRevision: typeof p.capabilities_revision === 'number' ? p.capabilities_revision : undefined,
      version: typeof p.version === 'string' ? p.version : '',
    });
    if (p.capabilities?.model_setup !== true) return;
    // Established nodes inspect on demand; only onboarding nodes without agents prewarm creation
    // capabilities, and transient reconnects with an unchanged revision + warm cache skip re-running.
    if (
      !this.hasAgents(c) &&
      (revisionChanged ||
        !catalogs.peek({
          owner_id: c.owner_id,
          node_id: c.node_id,
          node_epoch: c.node_epoch,
          connection: c,
        }))
    ) {
      this.scheduleCatalogRead(c);
    }
  }

  capabilitiesChanged(c: Connection, p: Row) {
    const catalogs = catalogReads(this.ctx);
    const capRevision = typeof p.capabilities_revision === 'number' ? p.capabilities_revision : undefined;
    if (typeof p.agent_id === 'string' && p.agent_id) {
      const agentRow = one(
        this.ctx.db,
        'SELECT workspace_root FROM agent_profiles WHERE owner_id=? AND node_id=? AND agent_id=?',
        c.owner_id,
        c.node_id,
        p.agent_id,
      );
      catalogs.invalidateAgentScope(
        c.node_id,
        p.agent_id,
        typeof agentRow?.workspace_root === 'string' ? agentRow.workspace_root : null,
      );
      if (capRevision !== undefined) catalogs.observeCapabilitiesRevision(c, capRevision);
      return;
    }
    if (typeof p.model_revision === 'string' && p.model_revision) catalogs.observeModelRevision(c, p.model_revision);
    else catalogs.invalidateNode(c.node_id);
    if (capRevision !== undefined) catalogs.observeCapabilitiesRevision(c, capRevision);

    if (!this.hasAgents(c)) this.scheduleCatalogRead(c);
  }

  heartbeat(c: Connection, p: Row) {
    const db = this.ctx.db;
    const nextStatus = p.status ?? 'online';
    const prevNode = one(db, 'SELECT status FROM nodes WHERE node_id=?', c.node_id);
    db.prepare(
      'UPDATE nodes SET status=?,last_heartbeat_at=?,last_error=?,agent_count=COALESCE(?,agent_count) WHERE node_id=?',
    ).run(nextStatus, now(), p.last_error ?? null, p.agent_count ?? null, c.node_id);
    if (prevNode && prevNode.status !== nextStatus) {
      this.publishNodeStatus(c, nextStatus, { last_error: p.last_error ?? null });
    }
    // Pending observations survive transient review failures. Existing heartbeats retry them without a new user message.
    if (nextStatus === 'online') {
      if (p.signature_roles) void this.signatures.observe(c, p.signature_roles).catch(() => {});
      this.ctx.personal?.retryObservations(c);
      this.ctx.credentialRequests?.retryWakeups(c);
    }
    // A durable Node receipt may outlive a failed IM commit on this same connection.
    if (c.agent_deletion_v1) {
      for (const intent of resumableAgentDeletions(this.ctx, c.node_id, c.owner_id, c.node_epoch, {
        allowPersonal: c.pa_deletion_v1 === true,
      }))
        this.gateway.send(c.node_id, { type: 'agent.deletion.apply', payload: intent });
    }
  }
}

/** Keep recovery behind the registration response on the wire. */
export function resumeAfterRegistration(ctx: ImContext, c: Connection) {
  const g = ctx.gateway;
  ctx.updates?.reconnect(c);
  g.channelInitialize?.(c.node_id);
  g.eventSourceInitialize?.(c.node_id);
  ctx.messaging.workerPermissions.expire();
  g.replaySubmittedPermissions(c);
  ctx.messaging.delivery.drain(c.node_id);
  const pendingOps = all(
    ctx.db,
    "SELECT DISTINCT agent_id, owner_id FROM agent_config_operations WHERE node_id=? AND owner_id=? AND status IN ('pending','gateway_applied')",
    c.node_id,
    c.owner_id,
  );
  if (pendingOps.length) {
    const ops = configurationOperations(ctx);
    for (const op of pendingOps) {
      const agentId = String(op.agent_id);
      const ownerId = String(op.owner_id);
      void ops.serialized(agentId, () => ops.recover(agentId, ownerId)).catch(() => undefined);
    }
  }
}
