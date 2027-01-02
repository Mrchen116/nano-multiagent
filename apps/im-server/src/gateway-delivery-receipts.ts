import { receiptStatus } from '@nano/product-contracts/im-chat-http';
import { cancelChatRelay, reconcileMessageDeliveryStatus } from './collaboration.js';
import {
  desensitizedFailureNoticeContent,
  isPassiveUnaddressedGroupRelay,
  isRelayAddressedToAgent,
  recordBounceIfAllowed,
  shouldAdvanceCoalescedAnchor,
  upsertAgentHealth,
} from './agent-health.js';
import { classifyAgentFailure, type AgentFailureCategory } from '@nano/product-contracts';
import type { AgentHealthSummary, ChatMessage } from '@nano/product-contracts';
import { agentAvailable } from './identity.js';
import { syncMessageFts } from './lexical-search.js';
import { one, now, fail, transaction, type Row } from './context.js';
import type { Connection, Gateway } from './gateway.js';

type Delivery = Pick<Gateway, 'ctx' | 'requireAgent' | 'publishAgentHealth' | 'broadcast'>;

function externalReceipt(gateway: Delivery, c: Connection, p: Row) {
  const { db, messaging: s } = gateway.ctx;
  if (!receiptStatus.safeParse(p.delivery_status).success) fail(400, 'invalid_delivery_status');
  const targetAgent = gateway.requireAgent(c, String(p.agent_id ?? ''));
  const m = one(
    db,
    `SELECT m.id, m.conversation_id FROM messages m
           JOIN conversations conv ON conv.id=m.conversation_id
           WHERE m.id=? AND conv.config_agent_id=? AND conv.external_source IS NOT NULL`,
    p.external_source_message_id,
    targetAgent.agent_id,
  );
  if (!m) fail(404, 'external source message not found');
  s.access({ ...c, kind: 'gateway' }, m.conversation_id, targetAgent.agent_id);
  if (['sent', 'read'].includes(String(p.delivery_status))) {
    const tracked = one(
      db,
      `SELECT 1 FROM message_receipts r JOIN users u ON u.id=r.recipient_id
             WHERE r.message_id=? AND u.username=?`,
      m.id,
      `agent:${targetAgent.agent_id}`,
    );
    if (tracked) {
      const stage = p.delivery_status === 'read' ? 2 : 1;
      if (
        db
          .prepare(
            `
              UPDATE message_receipts SET status=?
              WHERE message_id=? AND recipient_id=(SELECT id FROM users WHERE username=?) AND status<?
            `,
          )
          .run(stage, m.id, `agent:${targetAgent.agent_id}`, stage).changes
      ) {
        s.event(m.conversation_id, null, 'message.receipts_changed', {});
      }
    }
  }
  return { external_source_message_id: m.id };
}

function publishReconciliation(gateway: Delivery, reconciledEventId: number | null, msg: ChatMessage | null) {
  if (reconciledEventId === null || !msg) return;
  gateway.broadcast('conversation-readers', {
    op: 'event',
    event_id: reconciledEventId,
    conversation_id: msg.conversation_id,
    message_id: msg.id,
    event_type: 'message.reconciled',
    delivery_status: msg.delivery_status,
    created_at: msg.created_at,
    data: { ...msg, message_id: msg.id, event_id: reconciledEventId },
  });
}

interface Settlement {
  gateway: Delivery;
  relay: Row;
  targetAgent: Row;
  p: Row;
  detail: string | null;
  occurredAt: string | undefined;
}

function settleRetry(
  { gateway, relay, targetAgent, p, detail, occurredAt }: Settlement,
  retryNoticeRow: Row,
  isInterruptedReceipt: boolean,
) {
  const { db, messaging: s } = gateway.ctx;
  const ts = now();
  let healthBroadcast: AgentHealthSummary | null = null;
  let reconciledEventId: number | null = null;
  let updatedNoticeMsg: ChatMessage | null = null;
  transaction(db, () => {
    db.prepare(
      'UPDATE relay_tasks SET status=?,receipt_status=?,receipt_detail=?,updated_at=? WHERE relay_task_id=?',
    ).run(
      p.delivery_status,
      p.delivery_status,
      isInterruptedReceipt ? String(p.error_code) : (p.detail ?? null),
      ts,
      p.relay_task_id,
    );
    const existingNoticeMsg = s.records.conversationMessage(
      String(retryNoticeRow.conversation_id),
      String(retryNoticeRow.notice_message_id),
    );
    const existingNotice = (existingNoticeMsg.system_notice ?? {}) as Record<string, unknown>;
    if (p.delivery_status === 'completed') {
      const nextNotice = { ...existingNotice, retry_state: 'recovered' };
      db.prepare('UPDATE messages SET system_notice_json=? WHERE id=?').run(
        JSON.stringify(nextNotice),
        retryNoticeRow.notice_message_id,
      );
      db.prepare(
        'UPDATE agent_failure_notices SET active_retry_relay_id=NULL,updated_at=? WHERE notice_message_id=?',
      ).run(ts, retryNoticeRow.notice_message_id);
      const hr = upsertAgentHealth(db, {
        agent_id: String(targetAgent.agent_id),
        state: 'healthy',
        occurred_at: occurredAt,
      });
      if (hr.changed) healthBroadcast = hr.record;
    } else if (isInterruptedReceipt) {
      // /stop during a retry turn must NOT degrade agent_health or overwrite the original failure cause.
      const nextNotice = { ...existingNotice, retry_state: 'failed', retry_interrupted: true };
      db.prepare('UPDATE messages SET system_notice_json=? WHERE id=?').run(
        JSON.stringify(nextNotice),
        retryNoticeRow.notice_message_id,
      );
      db.prepare(
        'UPDATE agent_failure_notices SET active_retry_relay_id=NULL,updated_at=? WHERE notice_message_id=?',
      ).run(ts, retryNoticeRow.notice_message_id);
    } else {
      const classified = classifyAgentFailure({
        code: typeof p.error_code === 'string' ? p.error_code : undefined,
        message: typeof p.detail === 'string' ? p.detail : undefined,
        model: typeof p.failed_model === 'string' ? p.failed_model : undefined,
      });
      const category = (
        typeof p.failure_category === 'string' ? p.failure_category : classified.category
      ) as AgentFailureCategory;
      const failedModel =
        typeof p.failed_model === 'string' && p.failed_model.trim()
          ? p.failed_model.trim()
          : (classified.model ?? null);
      const turnId = typeof p.turn_id === 'string' && p.turn_id.trim() ? p.turn_id.trim() : null;
      const hr =
        p.error_code === 'retry_not_read'
          ? undefined
          : upsertAgentHealth(db, {
              agent_id: String(targetAgent.agent_id),
              state: 'degraded',
              failure_category: category,
              failed_model: failedModel,
              turn_id: turnId,
              detail,
              occurred_at: occurredAt,
            });
      if (hr?.changed) healthBroadcast = hr.record;
      const nextNotice = {
        ...existingNotice,
        failure_category: category,
        failed_model: failedModel,
        turn_id: turnId,
        detail,
        failed_at: ts,
        retry_state: 'failed',
      };
      const safeContent = desensitizedFailureNoticeContent(
        String(targetAgent.display_name ?? targetAgent.agent_id),
        category,
      );
      db.prepare('UPDATE messages SET content=?,system_notice_json=? WHERE id=?').run(
        safeContent,
        JSON.stringify(nextNotice),
        retryNoticeRow.notice_message_id,
      );
      syncMessageFts(db, String(retryNoticeRow.notice_message_id));
      db.prepare(
        'UPDATE agent_failure_notices SET active_retry_relay_id=NULL,updated_at=? WHERE notice_message_id=?',
      ).run(ts, retryNoticeRow.notice_message_id);
    }
    updatedNoticeMsg = s.message(String(retryNoticeRow.notice_message_id));
    const ev = s.records.event(
      String(retryNoticeRow.conversation_id),
      String(retryNoticeRow.notice_message_id),
      'message.reconciled',
      { ...updatedNoticeMsg, message_id: retryNoticeRow.notice_message_id },
      'completed',
      false,
    );
    reconciledEventId = ev.event_id;
    reconcileMessageDeliveryStatus(db, relay.message_id);
  });
  if (healthBroadcast) {
    gateway.publishAgentHealth(String(targetAgent.agent_id), String(targetAgent.node_id), healthBroadcast);
  }

  publishReconciliation(gateway, reconciledEventId, updatedNoticeMsg);
}

function settleGlobalFailure({ gateway, relay, targetAgent, p, detail, occurredAt }: Settlement, input: Row) {
  const { db, messaging: s } = gateway.ctx;
  const ts = now();
  const classified = classifyAgentFailure({
    code: typeof p.error_code === 'string' ? p.error_code : undefined,
    message: typeof p.detail === 'string' ? p.detail : undefined,
    model: typeof p.failed_model === 'string' ? p.failed_model : undefined,
  });
  const category = (
    typeof p.failure_category === 'string' ? p.failure_category : classified.category
  ) as AgentFailureCategory;
  const failedModel =
    typeof p.failed_model === 'string' && p.failed_model.trim() ? p.failed_model.trim() : (classified.model ?? null);
  const turnId = typeof p.turn_id === 'string' && p.turn_id.trim() ? p.turn_id.trim() : null;

  let healthRecord: AgentHealthSummary | null = null;
  let createdNotice: ChatMessage | null = null;
  let reconciledNoticeMsg: ChatMessage | null = null;
  let reconciledEventId: number | null = null;
  let bounceAgentProfile: Row | null = null;
  let bounceNoticeMsg: ChatMessage | null = null;
  let bounceSourceMessageId: string | undefined;

  transaction(db, () => {
    db.prepare(
      'UPDATE relay_tasks SET status=?,receipt_status=?,receipt_detail=?,updated_at=? WHERE relay_task_id=?',
    ).run(p.delivery_status, p.delivery_status, detail ?? category, ts, p.relay_task_id);
    const hr = upsertAgentHealth(db, {
      agent_id: String(targetAgent.agent_id),
      state: 'degraded',
      failure_category: category,
      failed_model: failedModel,
      turn_id: turnId,
      detail,
      occurred_at: occurredAt,
    });
    if (hr.changed) healthRecord = hr.record;
    const existing = one(db, 'SELECT * FROM agent_failure_notices WHERE relay_task_id=?', p.relay_task_id);
    if (!existing) {
      const sourceMsg = one(
        db,
        'SELECT rowid, id, conversation_id, sender_user_id, sender_type, thread_root_id, created_at, system_notice_json FROM messages WHERE id=?',
        relay.message_id,
      );
      // Rule 1: silence unaddressed passive group messages, PA observer relays, context_only, and failure_bounce itself.
      if (isRelayAddressedToAgent(input, sourceMsg)) {
        const threadRootId = sourceMsg?.thread_root_id ? String(sourceMsg.thread_root_id) : '';
        const isCurrentlyDegraded = hr.record.state === 'degraded';
        // Healthy epochs are even (0, 2, 4...); degraded epochs are odd (1, 3, 5...).
        // Mapping a post-recovery healthy epoch E back to max(0, E - 1) coalesces late receipts
        // into the just-ended degraded epoch (or 0 before any degradation) without colliding with
        // the next future degraded epoch (E + 1).
        const noticeEpoch = isCurrentlyDegraded ? hr.record.health_epoch : Math.max(0, hr.record.health_epoch - 1);
        const senderUsername = sourceMsg
          ? one(db, 'SELECT username FROM users WHERE id=?', sourceMsg.sender_user_id)?.username
          : undefined;
        const senderAgentId =
          typeof senderUsername === 'string' && senderUsername.startsWith('agent:') ? senderUsername.slice(6) : null;
        const isAgentAuthored = sourceMsg?.sender_type === 'agent';
        const notifyAgentId =
          isAgentAuthored && senderAgentId && senderAgentId !== targetAgent.agent_id ? senderAgentId : null;
        const displayName = String(targetAgent.display_name ?? targetAgent.agent_id);

        const claimBounceForNotice = (
          noticeMessageId: string,
          noticeMsgForBounce: ChatMessage | null,
          overrideSourceId?: string,
        ) => {
          if (
            notifyAgentId &&
            isCurrentlyDegraded &&
            recordBounceIfAllowed(db, {
              conversationId: String(relay.conversation_id),
              failedAgentId: String(targetAgent.agent_id),
              notifyAgentId,
              healthEpoch: hr.record.health_epoch,
              noticeMessageId,
            })
          ) {
            bounceAgentProfile =
              one(db, 'SELECT * FROM agent_profiles WHERE agent_id=? AND is_stale=0', notifyAgentId) ?? null;
            bounceNoticeMsg = noticeMsgForBounce ?? s.message(noticeMessageId);
            bounceSourceMessageId = overrideSourceId;
          }
        };

        // Rule 2: coalesce multiple addressed relays settled in the same failed turn within the same scope.
        const existingTurnNotice = turnId
          ? one(
              db,
              `SELECT * FROM agent_failure_notices
                     WHERE conversation_id=? AND thread_root_id=? AND failed_agent_id=? AND health_epoch=? AND turn_id=?
                     LIMIT 1`,
              relay.conversation_id,
              threadRootId,
              targetAgent.agent_id,
              noticeEpoch,
              turnId,
            )
          : undefined;

        if (existingTurnNotice) {
          const existingNoticeMsg = s.records.conversationMessage(
            String(existingTurnNotice.conversation_id),
            String(existingTurnNotice.notice_message_id),
          );
          const existingNotice = (existingNoticeMsg.system_notice ?? {}) as Record<string, unknown>;
          const existingSource = one(
            db,
            'SELECT rowid, id, sender_type, created_at FROM messages WHERE id=?',
            existingTurnNotice.source_message_id,
          );
          if (
            existingNotice.retry_state === 'failed' &&
            existingTurnNotice.active_retry_relay_id === null &&
            Number(existingTurnNotice.retry_count ?? 0) === 0 &&
            shouldAdvanceCoalescedAnchor(existingSource, sourceMsg)
          ) {
            const safeContent = desensitizedFailureNoticeContent(displayName, category);
            const nextNotice = {
              ...existingNotice,
              source_message_id: String(relay.message_id),
              relay_task_id: String(p.relay_task_id),
              failure_category: category,
              failed_model: failedModel,
              detail,
              failed_at: ts,
              notify_agent_id: notifyAgentId ?? existingNotice.notify_agent_id ?? null,
            };
            db.prepare(
              'UPDATE agent_failure_notices SET relay_task_id=?, source_message_id=?, updated_at=? WHERE notice_message_id=?',
            ).run(p.relay_task_id, relay.message_id, ts, existingTurnNotice.notice_message_id);
            db.prepare('UPDATE messages SET content=?, system_notice_json=? WHERE id=?').run(
              safeContent,
              JSON.stringify(nextNotice),
              existingTurnNotice.notice_message_id,
            );
            syncMessageFts(db, String(existingTurnNotice.notice_message_id));
            reconciledNoticeMsg = s.message(String(existingTurnNotice.notice_message_id));
            const ev = s.records.event(
              String(existingTurnNotice.conversation_id),
              String(existingTurnNotice.notice_message_id),
              'message.reconciled',
              { ...reconciledNoticeMsg, message_id: existingTurnNotice.notice_message_id },
              'completed',
              false,
            );
            reconciledEventId = ev.event_id;
          }
          claimBounceForNotice(
            String(existingTurnNotice.notice_message_id),
            reconciledNoticeMsg,
            String(relay.message_id),
          );
        } else {
          // Rule 3: cap Agent-authored public notices to at most 1 per (conversation_id, failed_agent_id, health_epoch).
          const existingEpochNotice = isAgentAuthored
            ? one(
                db,
                `SELECT * FROM agent_failure_notices
                       WHERE conversation_id=? AND failed_agent_id=? AND health_epoch=?
                       LIMIT 1`,
                relay.conversation_id,
                targetAgent.agent_id,
                noticeEpoch,
              )
            : undefined;

          if (existingEpochNotice) {
            claimBounceForNotice(String(existingEpochNotice.notice_message_id), null, String(relay.message_id));
          } else {
            // Rule 4 (human explicit addressing) or first Agent-authored notice in this health_epoch.
            const noticePayload = {
              kind: 'agent_processing_failed' as const,
              agent_id: String(targetAgent.agent_id),
              agent_display_name: displayName,
              source_message_id: String(relay.message_id),
              relay_task_id: String(p.relay_task_id),
              failure_category: category,
              failed_model: failedModel,
              turn_id: turnId,
              failed_at: ts,
              retry_state: 'failed' as const,
              retry_count: 0,
              detail,
              notify_agent_id: notifyAgentId,
            };
            const safeContent = desensitizedFailureNoticeContent(displayName, category);
            const systemUserId = s.agentUser(String(targetAgent.agent_id)).id;
            createdNotice = s.insertMessage(
              relay.conversation_id,
              systemUserId,
              'system',
              safeContent,
              [],
              `agent-failure-notice:${p.relay_task_id}`,
              'completed',
              {
                system_notice: noticePayload,
                thread_root_id: sourceMsg?.thread_root_id ?? undefined,
                publish: false,
              },
            );
            db.prepare(
              `INSERT INTO agent_failure_notices(
                       relay_task_id,notice_message_id,conversation_id,source_message_id,failed_agent_id,
                       thread_root_id,turn_id,health_epoch,retry_count,active_retry_relay_id,created_at,updated_at
                     )
                     VALUES(?,?,?,?,?,?,?,?,0,NULL,?,?)`,
            ).run(
              p.relay_task_id,
              createdNotice.id,
              relay.conversation_id,
              relay.message_id,
              targetAgent.agent_id,
              threadRootId,
              turnId,
              noticeEpoch,
              ts,
              ts,
            );
            claimBounceForNotice(createdNotice.id, createdNotice);
          }
        }
      }
    }
    reconcileMessageDeliveryStatus(db, relay.message_id);
  });

  if (healthRecord) {
    gateway.publishAgentHealth(String(targetAgent.agent_id), String(targetAgent.node_id), healthRecord);
  }
  if (createdNotice) {
    s.publishMessages([createdNotice], { deferDelivery: true });
  }

  publishReconciliation(gateway, reconciledEventId, reconciledNoticeMsg);
  if (bounceAgentProfile && bounceNoticeMsg) {
    s.dispatchMessageRelays(bounceNoticeMsg, {
      agents: [bounceAgentProfile],
      keyPrefix: 'failure-bounce',
      failureBounceTargetAgentId: String((bounceAgentProfile as Row).agent_id),
      ...(bounceSourceMessageId ? { bounceSourceMessageId } : {}),
    });
  }
}

/** Settle the delivery before acknowledging. The per-recipient read stage is independent of relay completion. */
export function deliveryReceipt(gateway: Delivery, c: Connection, p: Row): Row {
  const { db, messaging: s } = gateway.ctx;
  if (typeof p.external_source_message_id === 'string') return externalReceipt(gateway, c, p);
  const relay = one(
    db,
    'SELECT * FROM relay_tasks WHERE relay_task_id=? AND target_node_id=?',
    p.relay_task_id,
    c.node_id,
  );
  if (!relay) fail(404, 'relay task not found');
  const input = JSON.parse(relay.payload_json);
  const targetAgent = gateway.requireAgent(c, input.agent_id);
  const conversation = one(db, 'SELECT type FROM conversations WHERE id=?', relay.conversation_id);
  if (!conversation || !agentAvailable(db, targetAgent)) {
    fail(404, 'conversation_id not found');
  }
  if (p.delivery_status === 'skipped') {
    transaction(db, () => cancelChatRelay(db, relay, targetAgent.agent_id, true));
    s.delivery.receipt(c.node_id, p.relay_task_id);
    return { relay_task_id: p.relay_task_id };
  }
  if (!receiptStatus.safeParse(p.delivery_status).success) fail(400, 'invalid_delivery_status');
  const scopeCancelled =
    relay.status === 'cancelled' &&
    relay.receipt_detail === 'collaboration_scope' &&
    relay.receipt_status !== 'skipped';
  if (
    input.metadata?.agent_receipt &&
    (relay.status !== 'cancelled' || scopeCancelled) &&
    ['sent', 'read'].includes(p.delivery_status)
  ) {
    const stage = p.delivery_status === 'read' ? 2 : 1;
    // The model may already have seen a batch whose ACK crossed the edit in flight.
    if (
      db
        .prepare(
          `
          INSERT INTO message_receipts(message_id,recipient_id,status) SELECT ?,id,? FROM users WHERE username=?
          ON CONFLICT(message_id,recipient_id) DO UPDATE SET status=excluded.status WHERE message_receipts.status<excluded.status
        `,
        )
        .run(relay.message_id, stage, 'agent:' + targetAgent.agent_id).changes
    )
      // A receipt refreshes the chat without changing the message version used by frozen reads.
      s.event(relay.conversation_id, null, 'message.receipts_changed', {});
  }
  if (p.delivery_status === 'read') return { relay_task_id: p.relay_task_id };
  const isPassiveObservedFailure =
    p.delivery_status === 'failed'
    && relay.status === 'completed'
    && relay.receipt_status === 'sent'
    && relay.receipt_detail === 'passive_observed';
  if (
    (!isPassiveObservedFailure && relay.status === 'completed') ||
    relay.status === 'failed' ||
    relay.receipt_status === p.delivery_status ||
    (relay.receipt_status === 'sent' && p.delivery_status === 'accepted')
  )
    return { relay_task_id: p.relay_task_id };
  if (relay.status === 'cancelled') return { relay_task_id: p.relay_task_id };
  const occurredAt = typeof p.occurred_at === 'string' ? p.occurred_at : undefined;
  // Receipt events are shared with the conversation. Only the viewer-specific notice carries the error.
  const receiptEvent = { relay_task_id: p.relay_task_id };
  const detail =
    typeof p.detail === 'string' && p.detail.trim()
      ? p.detail
      : typeof p.error_code === 'string' && p.error_code.trim()
        ? p.error_code
        : null;
  const isInterruptedReceipt =
    p.delivery_status === 'failed' &&
    (p.error_code === 'cancelled' || p.error_code === 'aborted' || p.error_code === 'interrupted');
  const retryNoticeRow = one(db, 'SELECT * FROM agent_failure_notices WHERE active_retry_relay_id=?', p.relay_task_id);

  const settlement = { gateway, relay, targetAgent, p, detail, occurredAt };
  let effectiveStatus = String(p.delivery_status);
  if (retryNoticeRow && (p.delivery_status === 'completed' || p.delivery_status === 'failed')) {
    settleRetry(settlement, retryNoticeRow, isInterruptedReceipt);
  } else if (targetAgent.work_mode === 'global' && p.delivery_status === 'failed' && !isInterruptedReceipt) {
    settleGlobalFailure(settlement, input);
  } else {
    const relayKey = String(relay.idempotency_key ?? '');
    const eligibleForPassiveSettlement =
      conversation.type === 'group'
      && targetAgent.work_mode === 'global'
      && p.delivery_status === 'sent'
      && !retryNoticeRow
      && !relayKey.startsWith('retry:')
      && !relayKey.startsWith('failure-bounce:');
    const sourceMsg = eligibleForPassiveSettlement
      ? one(db, 'SELECT sender_type, thread_root_id, system_notice_json FROM messages WHERE id=?', relay.message_id)
      : undefined;
    // Unaddressed passive group messages (attention=0) may legitimately never be opened via
    // inbox(action="read"); once model notification ('sent') is confirmed and message_receipts
    // has advanced to stage 1, settle relay_tasks to 'completed' so it never sticks in 'sent'.
    // A later 'read' receipt still advances message_receipts to stage 2 independently, and a
    // later 'failed' receipt (if the Agent opened it and crashed) still flows into failure handling.
    const settlePassiveObserved = Boolean(
      eligibleForPassiveSettlement && isPassiveUnaddressedGroupRelay(input, sourceMsg),
    );
    effectiveStatus = settlePassiveObserved ? 'completed' : String(p.delivery_status);
    db.prepare(
      'UPDATE relay_tasks SET status=?,receipt_status=?,receipt_detail=?,updated_at=? WHERE relay_task_id=?',
    ).run(
      effectiveStatus,
      p.delivery_status,
      isInterruptedReceipt ? String(p.error_code) : (settlePassiveObserved ? 'passive_observed' : (p.detail ?? null)),
      now(),
      p.relay_task_id,
    );
    reconcileMessageDeliveryStatus(db, relay.message_id);
  }
  s.event(relay.conversation_id, relay.message_id, 'relay.delivery_receipt', receiptEvent, effectiveStatus);
  s.delivery.receipt(c.node_id, p.relay_task_id);
  return { relay_task_id: p.relay_task_id };
}
