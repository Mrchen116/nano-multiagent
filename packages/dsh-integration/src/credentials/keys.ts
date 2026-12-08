import { createHash } from 'node:crypto';
import { credentialKey, type CredentialKey, type CredentialRecord } from '@deepseek-ai/dsh-credentials';
import {
  credentialDeliveryModeSchema,
  credentialTargetBindingSchema,
  type CredentialDeliveryMode,
  type CredentialTargetBinding,
} from '@nano/product-contracts';

export const NANO_CREDENTIAL_KEY_SCOPE = 'nano-cred';
export const MAX_RECENT_ATTEMPTS = 8;

export interface SlotWatermark {
  clear_seq: number;
  cleared_through_card_seq: number;
  card_seq: number;
  attempt_seq: number;
  request_id: string | null;
}

export interface SlotAttemptReceipt {
  attempt_id: string;
  request_id: string;
  card_seq: number;
  attempt_seq: number;
  committed_at_ms: number;
}

/** Pure-JSON payload stored inside one atomic DSH GrantRecord per `(agentId, consumerId, slotId)`. */
export interface SlotGrantPayload {
  version: 2;
  agent_id: string;
  consumer_id: string;
  slot_id: string;
  delivery_mode: CredentialDeliveryMode;
  target_display: string;
  target_binding: CredentialTargetBinding;
  values: Record<string, string> | null;
  cleared: boolean;
  watermark: SlotWatermark;
  last_attempt_id: string | null;
  recent_attempts: SlotAttemptReceipt[];
  updated_at: string;
}

/**
 * Encode an `(agentId, consumerId, slotId)` tuple into a collision-free DSH CredentialKey.
 *
 * Ordinary Agents share a single `'ordinary'` DSH host process and `.credentials.yaml`,
 * so `agentId` is mandatory in both the slug and SHA-256 digest to enforce strict
 * cross-agent isolation.
 *
 * Args:
 *   agentId: Owning product Agent ID.
 *   consumerId: Independent external service/consumer ID (e.g. 'mcp.amap', 'cli.ctrip').
 *   slotId: Credential slot ID within that consumer (e.g. 'api_key').
 * Returns:
 *   Branded DSH CredentialKey under the 'nano-cred' scope.
 */
export function encodeSlotCredentialKey(agentId: string, consumerId: string, slotId: string): CredentialKey {
  const slugify = (raw: string) =>
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 16) || 's';
  const digest = createHash('sha256').update(`${agentId}\0${consumerId}\0${slotId}`).digest('hex').slice(0, 16);
  const segment = `a-${slugify(agentId)}-${slugify(consumerId)}-${slugify(slotId)}-${digest}`;
  return credentialKey(NANO_CREDENTIAL_KEY_SCOPE, segment);
}

/**
 * Parse any valid Nano SlotGrantPayload from a stored DSH CredentialRecord.
 *
 * Args:
 *   record: Stored DSH CredentialRecord, if any.
 * Returns:
 *   Validated SlotGrantPayload, or undefined if absent or not a Nano v2 slot record.
 */
export function parseAnySlotGrantRecord(record: CredentialRecord | undefined): SlotGrantPayload | undefined {
  if (!record || record.kind !== 'grant' || !record.payload || typeof record.payload !== 'object') {
    return undefined;
  }
  const p = record.payload as Record<string, unknown>;
  if (
    p.version !== 2
    || typeof p.agent_id !== 'string'
    || !p.agent_id
    || typeof p.consumer_id !== 'string'
    || !p.consumer_id
    || typeof p.slot_id !== 'string'
    || !p.slot_id
    || typeof p.cleared !== 'boolean'
  ) {
    return undefined;
  }
  const deliveryParsed = credentialDeliveryModeSchema.safeParse(p.delivery_mode);
  const bindingParsed = credentialTargetBindingSchema.safeParse(p.target_binding);
  if (!deliveryParsed.success || !bindingParsed.success) return undefined;

  const w = p.watermark as Record<string, unknown> | undefined;
  if (
    !w
    || typeof w !== 'object'
    || typeof w.clear_seq !== 'number'
    || typeof w.cleared_through_card_seq !== 'number'
    || typeof w.card_seq !== 'number'
    || typeof w.attempt_seq !== 'number'
    || (w.request_id !== null && typeof w.request_id !== 'string')
  ) {
    return undefined;
  }

  let values: Record<string, string> | null = null;
  if (p.values !== null) {
    if (typeof p.values !== 'object' || Array.isArray(p.values)) return undefined;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(p.values as Record<string, unknown>)) {
      if (typeof v !== 'string') return undefined;
      out[k] = v;
    }
    values = out;
  }

  const recentRaw = Array.isArray(p.recent_attempts) ? p.recent_attempts : [];
  const recent_attempts: SlotAttemptReceipt[] = [];
  for (const item of recentRaw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (
      typeof r.attempt_id === 'string'
      && typeof r.request_id === 'string'
      && typeof r.card_seq === 'number'
      && typeof r.attempt_seq === 'number'
      && typeof r.committed_at_ms === 'number'
    ) {
      recent_attempts.push({
        attempt_id: r.attempt_id,
        request_id: r.request_id,
        card_seq: r.card_seq,
        attempt_seq: r.attempt_seq,
        committed_at_ms: r.committed_at_ms,
      });
    }
  }

  return {
    version: 2,
    agent_id: p.agent_id,
    consumer_id: p.consumer_id,
    slot_id: p.slot_id,
    delivery_mode: deliveryParsed.data,
    target_display: typeof p.target_display === 'string' ? p.target_display : '',
    target_binding: bindingParsed.data,
    values,
    cleared: p.cleared,
    watermark: {
      clear_seq: w.clear_seq,
      cleared_through_card_seq: w.cleared_through_card_seq,
      card_seq: w.card_seq,
      attempt_seq: w.attempt_seq,
      request_id: w.request_id as string | null,
    },
    last_attempt_id: typeof p.last_attempt_id === 'string' ? p.last_attempt_id : null,
    recent_attempts,
    updated_at: typeof p.updated_at === 'string' ? p.updated_at : new Date(0).toISOString(),
  };
}

/**
 * Parse and validate an authoritative disk GrantRecord payload for a specific `(agentId, consumerId, slotId)`.
 *
 * Args:
 *   record: Stored DSH CredentialRecord, if any.
 *   expectedAgentId: Owning product Agent ID.
 *   expectedConsumerId: Owning consumer ID.
 *   expectedSlotId: Owning slot ID.
 * Returns:
 *   Validated SlotGrantPayload matching all three keys, or undefined.
 */
export function parseSlotGrantRecord(
  record: CredentialRecord | undefined,
  expectedAgentId: string,
  expectedConsumerId: string,
  expectedSlotId: string,
): SlotGrantPayload | undefined {
  const parsed = parseAnySlotGrantRecord(record);
  if (!parsed) return undefined;
  if (
    parsed.agent_id !== expectedAgentId
    || parsed.consumer_id !== expectedConsumerId
    || parsed.slot_id !== expectedSlotId
  ) {
    return undefined;
  }
  return parsed;
}
