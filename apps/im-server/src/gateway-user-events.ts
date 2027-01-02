import { directoryAccess, directoryAgents } from './agent-directory.js';
import { contactsRevision } from './contact-changes.js';
import { userResync, USER_STREAM_CLOSE_CODES } from '@nano/product-contracts/im-chat-http';
import { isViewerAgentOwner, projectAgentHealthForViewer, projectFailureNoticeForViewer } from './agent-health.js';
import {
  conversationReaderIds,
  conversationRowAccess,
  directAgentOwners,
  qualifiedUser,
  readableConversationIds,
} from './conversation-access.js';
import type { AgentHealthSummary } from '@nano/product-contracts';
import { canAccessSpace, currentActorCanAccess, ownerAccount } from './identity.js';
import { all, one, type Row } from './context.js';
import { projectBroadcastNotificationHints, projectReplayNotificationHints } from './notification-projector.js';
import { attachHumanAvatars } from './human-avatar-projection.js';
import { closeUserStream, type Browser } from './gateway-user-stream.js';
import type { Gateway } from './gateway.js';

type Audience = Pick<Gateway, 'ctx' | 'browsers' | 'isOnline' | 'write' | 'validBrowserSessionIds'>;

/** Deliver live and historical events under the same recipient and projection rules. */
export class UserEvents {
  constructor(private readonly gateway: Audience) {}
  // Presence has no durable cursor or notification hint. A whole node transition
  // can share the same session and project checks without changing the wire format.
  sendAgentStatuses(
    change:
      | { kind: 'node'; nodeId: string; ownerId: string; status: string }
      | { kind: 'health'; agentId: string; nodeId: string; health: AgentHealthSummary }
      | { kind: 'runtime'; agentId: string; nodeId: string; runtimeUnavailable: boolean }
      | { kind: 'replay'; browser: Browser; viewer: Row },
  ) {
    const db = this.gateway.ctx.db;
    const replay = change.kind === 'replay';
    let browsers = replay ? [change.browser] : [...this.gateway.browsers].filter((b) => b.ready);
    if (!browsers.length) return;
    // Replay is already authenticated by the resume handler.
    if (!replay) {
      const valid = this.gateway.validBrowserSessionIds(browsers.map((b) => b.sessionId));
      browsers = browsers.filter((b) => {
        if (valid.has(b.sessionId)) return true;
        closeUserStream(b.socket, USER_STREAM_CLOSE_CODES.policyViolation);
        return false;
      });
      if (!browsers.length) return;
    }
    const viewers = replay
      ? [change.viewer]
      : all(
          db,
          `SELECT id, owner_id, membership_status FROM users
      WHERE id IN (SELECT value FROM json_each(?)) AND membership_status='active'
        AND username NOT LIKE 'agent:%' AND username NOT LIKE 'shadow:%' AND username!='system'`,
          JSON.stringify(browsers.map((b) => b.userId)),
        );
    const byId = new Map(viewers.map((v) => [v.id, v]));
    const agents = directoryAgents(db, change);
    const allowed = directoryAccess(
      db,
      agents,
      viewers.map((v) => v.id),
    );
    for (const agent of agents) {
      const nodeId = replay ? agent.node_id : change.nodeId;
      const status =
        'status' in change
          ? change.status
          : (agent.status ?? (!replay && this.gateway.isOnline(nodeId) ? 'online' : 'offline'));
      const health = 'health' in change ? change.health : agent.state ? { ...agent, state: agent.state } : null;
      const includeRuntimeUnavailable = 'runtimeUnavailable' in change || !!agent.binding_id;
      const runtimeUnavailable =
        'runtimeUnavailable' in change ? change.runtimeUnavailable : !!agent.runtime_unavailable;
      const lifecycleFlags = replay
        ? {
            lifecycle_disabled: !!agent.lifecycle_disabled,
            lifecycle_stopping: !!agent.lifecycle_stopping,
          }
        : {};
      for (const b of browsers) {
        const viewer = byId.get(b.userId);
        if (!viewer || !allowed(viewer, agent)) continue;
        const isOwner = viewer.owner_id === agent.owner_id;
        const projected = projectAgentHealthForViewer(health, isOwner, { includeHealthy: !replay });
        this.gateway.write(b.socket, {
          op: 'event',
          event_type: 'agent.status_changed',
          data: {
            agent_id: agent.agent_id,
            node_id: nodeId,
            status,
            ...lifecycleFlags,
            ...(includeRuntimeUnavailable ? { runtime_unavailable: runtimeUnavailable } : {}),
            ...(projected ? { health: projected } : {}),
          },
        });
      }
    }
  }
  broadcast(audience: string[] | 'conversation-readers', frame: Row) {
    const ready = Array.from(this.gateway.browsers).filter(
      (b) => b.ready && !(frame.event_id && frame.event_id <= b.cursor),
    );
    if (!ready.length) return;
    const db = this.gateway.ctx.db;
    const chat = audience === 'conversation-readers';
    const readers = new Set(
      chat ? conversationReaderIds(db, frame.conversation_id, new Set(ready.map((b) => b.userId))) : audience,
    );
    const recipients = ready.filter((b) => readers.has(b.userId));
    if (!recipients.length) return;

    const validSessions = this.gateway.validBrowserSessionIds([...new Set(recipients.map((b) => b.sessionId))]);
    // Membership removal/deletion notices can reach former members. Only those
    // data-only frames need a separate space check beyond conversation access.
    const space =
      !chat && !frame.conversation_id && frame.data?.conversation_id
        ? one(db, 'SELECT space_id FROM conversations WHERE id=?', frame.data.conversation_id)?.space_id
        : undefined;
    const isWorkEvent = frame.event_type === 'agent.work.updated';
    const workProfile = isWorkEvent
      ? one(db, 'SELECT * FROM agent_profiles WHERE agent_id=?', frame.data?.agent_id)
      : undefined;
    const workOwner = isWorkEvent && workProfile ? ownerAccount(db, workProfile.owner_id) : undefined;
    const workProfileAvailable = isWorkEvent
      ? !!workProfile && !workProfile.is_stale && canAccessSpace(workOwner, workProfile.space_id)
      : false;
    if (isWorkEvent && !workProfileAvailable) {
      for (const b of recipients) {
        if (!validSessions.has(b.sessionId)) closeUserStream(b.socket, USER_STREAM_CLOSE_CODES.policyViolation);
      }
      return;
    }
    const workPersonalBinding =
      isWorkEvent && workProfile
        ? one(db, 'SELECT owner_user_id FROM personal_agent_bindings WHERE agent_id=?', workProfile.agent_id)
        : undefined;

    const targetConversation =
      !chat && frame.conversation_id
        ? one(db, 'SELECT * FROM conversations WHERE id=?', frame.conversation_id)
        : undefined;
    if (!chat && frame.conversation_id && !targetConversation) {
      for (const b of recipients) {
        if (!validSessions.has(b.sessionId)) closeUserStream(b.socket, USER_STREAM_CLOSE_CODES.policyViolation);
      }
      return;
    }

    const needUsers = space !== undefined || isWorkEvent || !!targetConversation;
    const uniqueRecipientUserIds = [...new Set(recipients.map((b) => b.userId))];
    const workScope = isWorkEvent && workProfile ? (workProfile.collaboration_scope ?? 'team') : undefined;
    const workProjectViewerIds =
      isWorkEvent && workProfile && !workPersonalBinding && workScope === 'project' && uniqueRecipientUserIds.length
        ? new Set(
            all(
              db,
              `SELECT DISTINCT p_viewer.user_id
               FROM conversation_participants p_viewer
               JOIN conversations c ON c.id=p_viewer.conversation_id
               JOIN conversation_participants p_agent ON p_agent.conversation_id=c.id
               JOIN users u_agent ON u_agent.id=p_agent.user_id
               WHERE c.type='group' AND c.visibility='private' AND c.external_source IS NULL AND c.dissolved_at IS NULL
                 AND u_agent.username=?
                 AND p_viewer.user_id IN (SELECT value FROM json_each(?))`,
              `agent:${workProfile.agent_id}`,
              JSON.stringify(uniqueRecipientUserIds),
            ).map((r) => String(r.user_id)),
          )
        : undefined;
    const usersById = new Map<string, Row>();
    if (needUsers && uniqueRecipientUserIds.length) {
      for (const row of all(
        db,
        'SELECT * FROM users WHERE id IN (SELECT value FROM json_each(?))',
        JSON.stringify(uniqueRecipientUserIds),
      )) {
        usersById.set(String(row.id), row);
      }
    }
    const targetParticipantIds =
      targetConversation && uniqueRecipientUserIds.length
        ? new Set(
            all(
              db,
              'SELECT user_id FROM conversation_participants WHERE conversation_id=? AND user_id IN (SELECT value FROM json_each(?))',
              targetConversation.id,
              JSON.stringify(uniqueRecipientUserIds),
            ).map((r) => String(r.user_id)),
          )
        : undefined;
    const targetObserverOwnerIds = targetConversation ? new Set(directAgentOwners(db, targetConversation)) : undefined;
    const targetHistoricalReaderIds =
      targetConversation && uniqueRecipientUserIds.length
        ? new Set(
            all(
              db,
              'SELECT user_id FROM conversation_historical_readers WHERE conversation_id=? AND user_id IN (SELECT value FROM json_each(?))',
              targetConversation.id,
              JSON.stringify(uniqueRecipientUserIds),
            ).map((r) => String(r.user_id)),
          )
        : undefined;

    const eligibleBrowsers: Browser[] = [];
    for (const b of recipients) {
      if (!validSessions.has(b.sessionId)) {
        closeUserStream(b.socket, USER_STREAM_CLOSE_CODES.policyViolation);
        continue;
      }
      const viewer = needUsers ? usersById.get(b.userId) : undefined;
      if (space !== undefined && !currentActorCanAccess(db, viewer, space)) continue;
      if (isWorkEvent) {
        if (!viewer || viewer.username?.startsWith('agent:') || !workProfile) continue;
        if (workPersonalBinding) {
          if (workPersonalBinding.owner_user_id !== viewer.id || !canAccessSpace(viewer, workProfile.space_id))
            continue;
        } else if (viewer.owner_id === workProfile.owner_id) {
          if (!canAccessSpace(viewer, workProfile.space_id)) continue;
        } else if (
          viewer.membership_status !== 'active' ||
          workOwner?.membership_status !== 'active' ||
          (workScope === 'project' ? !workProjectViewerIds?.has(viewer.id) : workScope !== 'team')
        ) {
          continue;
        }
      }
      if (targetConversation) {
        if (!viewer) continue;
        if (viewer.username?.startsWith('agent:')) {
          if (!conversationRowAccess(db, targetConversation, b.userId)) continue;
        } else {
          const readable =
            targetParticipantIds!.has(b.userId) ||
            targetObserverOwnerIds!.has(b.userId) ||
            targetHistoricalReaderIds!.has(b.userId) ||
            (targetConversation.type === 'group' && targetConversation.visibility === 'public');
          if (!readable || !canAccessSpace(viewer, targetConversation.space_id)) continue;
        }
      }
      eligibleBrowsers.push(b);
    }
    if (!eligibleBrowsers.length) return;
    const outbound =
      frame.data && frame.event_type !== 'user.profile_updated'
        ? { ...frame, data: attachHumanAvatars(db, frame.data) }
        : frame;
    const hints = projectBroadcastNotificationHints(db, [...new Set(eligibleBrowsers.map((b) => b.userId))], frame, {
      isNodeOnline: (nodeId) => this.gateway.isOnline(nodeId),
    });
    for (const b of eligibleBrowsers) {
      if (this.isHiddenOwnerOnlyFrameForRecipient(outbound, b.userId)) continue;
      const scoped = this.scopeFrameForRecipient(outbound, b.userId);
      const hint = hints.get(b.userId);
      this.gateway.write(b.socket, hint ? { ...scoped, notification_hint: hint } : scoped);
      b.cursor = Math.max(b.cursor, frame.event_id ?? 0);
    }
  }
  private isHiddenOwnerOnlyFrameForRecipient(frame: Row, recipientUserId: string): boolean {
    if (frame.event_type !== 'message.created' && frame.event_type !== 'message.reconciled') return false;
    const notice = frame.data?.system_notice;
    if (!notice || typeof notice !== 'object') return false;
    if ((notice as { kind?: unknown }).kind !== 'agent_permission_mode_changed') return false;
    const ownerUserId = (notice as { owner_user_id?: unknown }).owner_user_id;
    return typeof ownerUserId === 'string' && ownerUserId.length > 0 && ownerUserId !== recipientUserId;
  }
  private scopeFrameForRecipient(frame: Row, recipientUserId: string): Row {
    let next = frame;
    if (
      next.event_type === 'message.created' &&
      next.data &&
      typeof next.data.client_idempotency_key === 'string' &&
      next.data.sender_user_id !== recipientUserId
    ) {
      const { client_idempotency_key: _, ...rest } = next.data;
      next = { ...next, data: rest };
    }
    if (
      (next.event_type === 'message.created' || next.event_type === 'message.reconciled') &&
      next.data?.system_notice &&
      typeof next.data.system_notice === 'object' &&
      (next.data.system_notice as { kind?: unknown }).kind === 'agent_processing_failed'
    ) {
      const projectedNotice = projectFailureNoticeForViewer(
        this.gateway.ctx.db,
        next.data.system_notice,
        recipientUserId,
      );
      next = { ...next, data: { ...next.data, system_notice: projectedNotice } };
    }
    if (
      next.event_type === 'agent.status_changed' &&
      next.data &&
      typeof next.data.agent_id === 'string' &&
      next.data.health &&
      typeof next.data.health === 'object'
    ) {
      const isOwner = isViewerAgentOwner(this.gateway.ctx.db, recipientUserId, next.data.agent_id);
      const rawHealth = next.data.health as { state?: string };
      const projectedHealth = projectAgentHealthForViewer(next.data.health, isOwner, {
        includeHealthy: rawHealth.state === 'healthy',
      });
      next = { ...next, data: { ...next.data, health: projectedHealth } };
    }
    return next;
  }
  replay(b: Browser, cursor: number, contactsAtSync?: string) {
    const db = this.gateway.ctx.db;
    const top = one(db, 'SELECT COALESCE(MAX(event_id),0) n FROM conversation_events')!.n;
    const user = qualifiedUser(db, b.userId);
    const heads =
      user && cursor < top
        ? all(
            db,
            `SELECT event_id, created_at FROM conversation_events
      WHERE conversation_id IN (SELECT value FROM json_each(?)) AND event_id>? AND event_id<=? LIMIT 2001`,
            JSON.stringify([...readableConversationIds(db, user)]),
            cursor,
            top,
          )
        : [];
    // Check the bounded visible cut before loading or ordering any event bodies.
    const cutoff = new Date(Date.now() - 15 * 60000).toISOString();
    const expired = cursor > 0 && heads.some((e) => e.created_at < cutoff);
    if (cursor > top || heads.length > 2000 || expired) {
      this.gateway.write(
        b.socket,
        userResync.frame(
          cursor > top
            ? 'cursor_ahead_of_event_store'
            : heads.length > 2000
              ? 'gap_too_large'
              : 'replay_window_expired',
        ),
      );
    } else if (heads.length) {
      const rawEvents = all(
        db,
        'SELECT * FROM conversation_events WHERE event_id IN (SELECT value FROM json_each(?)) ORDER BY event_id',
        JSON.stringify(heads.map((e) => e.event_id)),
      );
      const replayData = rawEvents.map((e) => {
        const data = JSON.parse(e.payload_json);
        return {
          ...data,
          event_id: e.event_id,
          conversation_id: e.conversation_id,
          message_id: e.message_id ?? data.message_id,
          delivery_status: e.delivery_status,
          created_at: e.event_type === 'message.reconciled' ? data.created_at : e.created_at,
        };
      });
      const hydratedData = attachHumanAvatars(db, replayData);
      const replayFrames: Row[] = rawEvents.map((e, index) => ({
        op: 'event',
        event_type: e.event_type,
        event_id: e.event_id,
        conversation_id: e.conversation_id,
        data: hydratedData[index],
      }));
      const hints = projectReplayNotificationHints(db, b.userId, replayFrames, {
        isNodeOnline: (nodeId) => this.gateway.isOnline(nodeId),
      });
      for (let i = 0; i < replayFrames.length; i++) {
        if (this.isHiddenOwnerOnlyFrameForRecipient(replayFrames[i]!, b.userId)) continue;
        const frame = this.scopeFrameForRecipient(replayFrames[i]!, b.userId);
        const hint = hints[i];
        this.gateway.write(b.socket, hint ? { ...frame, notification_hint: hint } : frame);
      }
    }
    b.cursor = top;
    b.ready = true;
    if (contactsAtSync && contactsAtSync !== contactsRevision(db)) {
      this.gateway.write(b.socket, { op: 'event', event_type: 'contacts.changed', data: {} });
    }
    // Presence is transient: close the gap between the browser's HTTP snapshot
    // and this subscription without adding status rows to the chat event cursor.
    if (
      !user ||
      user.username.startsWith('agent:') ||
      user.username.startsWith('shadow:') ||
      user.username === 'system'
    )
      return;
    const viewerOwnerId = user.owner_id;
    for (const node of all(
      db,
      'SELECT node_id,status,last_heartbeat_at,last_error FROM nodes WHERE owner_id=? AND revoked_at IS NULL',
      viewerOwnerId,
    )) {
      this.gateway.write(b.socket, { op: 'event', event_type: 'node.status_changed', data: node });
    }
    this.sendAgentStatuses({ kind: 'replay', browser: b, viewer: user });
  }
}
