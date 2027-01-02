import { randomUUID } from 'node:crypto';
import type {
  ChatEventSourceServiceCard,
  EventSourceServiceCardUpsertFrame,
  EventSourceType,
} from '@nano/product-contracts';
import { fail, now, one, transaction, type ImContext, type Row } from './context.js';
import { agentAvailable, ownerAccount } from './identity.js';

function renderServiceCardCopy(frame: EventSourceServiceCardUpsertFrame): string {
  if (frame.health_phase === 'healthy' || frame.reason_code === 'recovered') {
    return `「${frame.display_name}」监听已恢复正常。`;
  }
  if (frame.health_phase === 'auth_expired' || frame.reason_code === 'auth_expired') {
    return `「${frame.display_name}」授权已过期，监听已暂停。当前助手暂无法主动联系你，请在方便时前往事件触发设置页重新授权。`;
  }
  return `「${frame.display_name}」监听已暂停，需要你检查处理。当前助手暂无法主动联系你，请在方便时前往事件触发设置页查看状态或重试。`;
}

/**
 * Persists and updates host-emitted muted fallback service cards in the owner's 1:1 DM.
 *
 * Cards never enter Agent Inbox relay, never trigger desktop/iOS notification popups
 * (`notification_hint.eligible = false, is_muted = true`), and update in place on recovery
 * without creating duplicate messages or bumping unread counts.
 */
export class EventSourceServiceCards {
  constructor(private readonly ctx: ImContext) {}

  private toView(row: Row): ChatEventSourceServiceCard {
    return {
      card_id: String(row.card_id),
      card_key: String(row.card_key),
      agent_id: String(row.agent_id),
      source_id: String(row.source_id),
      incident_id: String(row.incident_id),
      display_name: String(row.display_name),
      source_type: row.source_type as EventSourceType,
      health_phase: row.health_phase as ChatEventSourceServiceCard['health_phase'],
      reason_code: row.reason_code as ChatEventSourceServiceCard['reason_code'],
      last_success_at: row.last_success_at ?? null,
      gap_from: row.gap_from ?? null,
      gap_to: row.gap_to ?? null,
      settings_path: String(row.settings_path),
      updated_at: String(row.updated_at),
    };
  }

  private resolveOwnerDirectChat(agentId: string, nodeId: string, epoch: number) {
    const { db, messaging } = this.ctx;
    const profile = one(db, 'SELECT * FROM agent_profiles WHERE agent_id=? AND node_id=?', agentId, nodeId);
    if (!profile || !agentAvailable(db, profile)) fail(409, 'service_card_agent_unavailable');
    if (profile.work_mode !== 'global') fail(409, 'event_sources_require_global_mode');
    const binding = one(db, 'SELECT * FROM personal_agent_bindings WHERE agent_id=?', agentId);
    if (binding && (binding.status !== 'active' || binding.owner_id !== profile.owner_id || binding.node_id !== nodeId || binding.node_epoch !== epoch)) {
      fail(409, 'personal_binding_not_authorized');
    }
    const owner = binding?.owner_user_id ?? ownerAccount(db, profile.owner_id)?.id;
    if (!owner) fail(409, 'service_card_owner_unavailable');
    const cid = binding?.conversation_id ?? messaging.resolveTarget(agentId, `user:${owner}`);
    const agentUser = messaging.agentUser(agentId).id;
    if (
      !cid
      || !one(
        db,
        `SELECT 1 FROM conversations c WHERE id=? AND type='direct' AND external_source IS NULL AND space_id=?
         AND (SELECT COUNT(*) FROM conversation_participants WHERE conversation_id=c.id)=2
         AND (SELECT COUNT(*) FROM conversation_participants WHERE conversation_id=c.id AND user_id IN (?,?))=2`,
        cid,
        profile.space_id,
        agentUser,
        owner,
      )
    ) {
      fail(409, 'service_card_owner_chat_unavailable');
    }
    return { profile, cid, owner };
  }

  /** Insert or update in place one muted host fallback service card without waking the Agent. */
  upsert(
    conn: { node_id: string; node_epoch: number },
    frame: EventSourceServiceCardUpsertFrame,
  ): { ok: true; card_id: string; message_id: string; conversation_id: string; created: boolean } {
    const { db, messaging } = this.ctx;
    const at = now();
    const copy = renderServiceCardCopy(frame);

    const outcome = transaction(db, () => {
      const { profile, cid, owner } = this.resolveOwnerDirectChat(frame.agent_id, conn.node_id, conn.node_epoch);
      const existing = one(
        db,
        'SELECT * FROM event_source_service_cards WHERE agent_id=? AND card_key=?',
        frame.agent_id,
        frame.card_key,
      );

      if (existing) {
        db.prepare(
          `UPDATE event_source_service_cards
           SET incident_id=?, display_name=?, source_type=?, health_phase=?, reason_code=?,
               last_success_at=?, gap_from=?, gap_to=?, settings_path=?, updated_at=?
           WHERE card_id=?`,
        ).run(
          frame.incident_id,
          frame.display_name,
          frame.source_type,
          frame.health_phase,
          frame.reason_code,
          frame.last_success_at ?? null,
          frame.gap_from ?? null,
          frame.gap_to ?? null,
          frame.settings_path,
          at,
          existing.card_id,
        );
        db.prepare('UPDATE messages SET content=? WHERE id=?').run(copy, existing.message_id);
        const updatedRow = one(db, 'SELECT * FROM event_source_service_cards WHERE card_id=?', existing.card_id)!;
        const serviceCard = this.toView(updatedRow);
        const hydrated = messaging.message(existing.message_id);
        const updateFrame = messaging.records.chatEvent(
          existing.conversation_id,
          existing.message_id,
          {
            type: 'event_source.service_card.updated',
            data: {
              conversation_id: existing.conversation_id,
              message_id: existing.message_id,
              service_card: serviceCard,
            },
          },
          'completed',
          false,
        );
        const completedFrame = messaging.records.chatEvent(
          existing.conversation_id,
          existing.message_id,
          { type: 'message.completed', data: hydrated },
          'completed',
          false,
        );
        return {
          card_id: String(existing.card_id),
          message_id: String(existing.message_id),
          conversation_id: String(existing.conversation_id),
          created: false,
          owner,
          frames: [updateFrame, completedFrame],
          prefUpdate: null as Row | null,
        };
      }

      const cardId = `esc_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
      const systemUserId = one(db, "SELECT id FROM users WHERE username='system'")?.id ?? owner;
      const inserted = messaging.records.insert(
        cid,
        systemUserId,
        'system',
        copy,
        [],
        null,
        'completed',
        {
          publish: false,
          system_notice: { kind: 'event_source_service_card', source_id: frame.source_id, agent_id: frame.agent_id },
        },
      );
      db.prepare(
        `INSERT INTO event_source_service_cards (
          card_id, owner_id, agent_id, node_id, source_id, card_key, incident_id,
          conversation_id, message_id, display_name, source_type, health_phase, reason_code,
          last_success_at, gap_from, gap_to, settings_path, created_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        cardId,
        profile.owner_id,
        frame.agent_id,
        conn.node_id,
        frame.source_id,
        frame.card_key,
        frame.incident_id,
        cid,
        inserted.id,
        frame.display_name,
        frame.source_type,
        frame.health_phase,
        frame.reason_code,
        frame.last_success_at ?? null,
        frame.gap_from ?? null,
        frame.gap_to ?? null,
        frame.settings_path,
        at,
        at,
      );

      // Muted unread for owner only; never relayed into Agent Inbox.
      db.prepare(
        'UPDATE conversation_participants SET unread_count=unread_count+1 WHERE conversation_id=? AND user_id=?',
      ).run(cid, owner);
      const pref = one(
        db,
        'SELECT unread_count, is_muted, is_pinned FROM conversation_participants WHERE conversation_id=? AND user_id=?',
        cid,
        owner,
      );
      const hydrated = messaging.message(inserted.id);
      const createdFrame = messaging.records.chatEvent(
        cid,
        inserted.id,
        { type: 'message.created', data: { ...hydrated, message_id: inserted.id } },
        'completed',
        false,
      );
      return {
        card_id: cardId,
        message_id: inserted.id,
        conversation_id: cid,
        created: true,
        owner,
        frames: [createdFrame],
        prefUpdate: pref
          ? {
              conversation_id: cid,
              unread_count: Number(pref.unread_count ?? 0),
              is_muted: Boolean(pref.is_muted),
              is_pinned: Boolean(pref.is_pinned),
            }
          : null,
      };
    });

    // Publish committed UI frames directly; never call messaging.publishMessages so Agent Inbox never receives it.
    for (const frame of outcome.frames) {
      messaging.publishCommitted(frame);
    }
    if (outcome.prefUpdate) {
      this.ctx.gateway.broadcast([outcome.owner], {
        op: 'event',
        event_type: 'conversation.preference_updated',
        data: outcome.prefUpdate,
      });
    }
    return {
      ok: true,
      card_id: outcome.card_id,
      message_id: outcome.message_id,
      conversation_id: outcome.conversation_id,
      created: outcome.created,
    };
  }
}
