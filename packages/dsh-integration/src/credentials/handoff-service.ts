import { randomUUID } from 'node:crypto';
import { Service, type Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-credentials';
import {
  defineDomain,
  domainTable,
  type Domain,
  type DomainSpec,
  type DomainTableSpec,
} from '@deepseek-ai/dsh-storage-domain';
import type { ToolRunContext } from '@deepseek-ai/dsh-tools';
import {
  credentialDeliveryModeSchema,
  credentialMountSpecSchema,
  credentialTargetBindingSchema,
  type ChatCredentialFieldDescriptor,
  type CredentialDeliveryMode,
  type CredentialMountSpec,
  type CredentialTargetBinding,
} from '@nano/product-contracts';
import { z } from 'zod';
import type {} from '../product-bridge.js';
import type { DynamicMcpService } from '../mcp/dynamic-mcp.js';
import {
  encodeSlotCredentialKey,
  MAX_RECENT_ATTEMPTS,
  NANO_CREDENTIAL_KEY_SCOPE,
  parseAnySlotGrantRecord,
  parseSlotGrantRecord,
  type SlotGrantPayload,
} from './keys.js';
import { SecretRedactionRegistry } from './redaction.js';
import { assertTargetBindingAndMountSpec, formatTargetDisplay } from './target-binding.js';

declare module '@deepseek-ai/cordis' {
  interface Context {
    nanoCredentials: CredentialHandoffService;
  }
}

const ATTEMPT_TTL_MS = 20 * 60 * 1000;
const MAX_CLI_FIELD_LENGTH = 8192;

const submitAttemptSchema = z.object({
  submit_attempt_id: z.string(),
  agent_id: z.string(),
  request_id: z.string(),
  consumer_id: z.string(),
  credential_slot: z.string(),
  card_seq: z.number(),
  attempt_seq: z.number(),
  process_instance_id: z.string(),
  state: z.enum(['in_progress', 'verified', 'failed', 'superseded']),
  error_code: z.string().optional(),
  message: z.string().optional(),
  mounted_tools: z.array(z.string()).optional(),
  updated_at: z.number(),
});
type SubmitAttemptRow = z.infer<typeof submitAttemptSchema>;

const pendingClearSchema = z.object({
  agent_id: z.string(),
  consumer_id: z.string(),
  credential_slot: z.string(),
  clear_operation_id: z.string(),
  lifecycle_revision: z.number(),
  snapshot_card_seq: z.number(),
  clear_seq: z.number().optional(),
  cleared_through_card_seq: z.number().optional(),
  is_retry: z.boolean(),
  created_at: z.number(),
});
type PendingClearRow = z.infer<typeof pendingClearSchema>;

interface CredentialHandoffDomainSpec extends DomainSpec {
  tables: {
    attempts: DomainTableSpec<string, SubmitAttemptRow>;
    pending_clears: DomainTableSpec<string, PendingClearRow>;
  };
}

const credentialHandoffDomain: CredentialHandoffDomainSpec = defineDomain({
  name: 'nano_credential_handoff',
  version: 2,
  layout: 'per-record',
  tables: {
    attempts: domainTable(submitAttemptSchema),
    pending_clears: domainTable(pendingClearSchema),
  },
});

export interface CredentialSlotSummary {
  consumer_id: string;
  credential_slot: string;
  delivery_mode: CredentialDeliveryMode;
  target_display: string;
  configured: boolean;
  updated_at: string;
}

export interface ResolvedCredentialSlot {
  agentId: string;
  consumerId: string;
  slotId: string;
  deliveryMode: CredentialDeliveryMode;
  targetDisplay: string;
  targetBinding: CredentialTargetBinding;
  values: Readonly<Record<string, string>>;
  updatedAt: string;
}

export interface SubmitAndVerifyInput {
  agent_id: string;
  consumer_id: string;
  credential_slot: string;
  delivery_mode: CredentialDeliveryMode;
  target_display?: string;
  target_binding: CredentialTargetBinding;
  mount_spec?: CredentialMountSpec;
  request_id: string;
  submit_attempt_id: string;
  card_seq: number;
  attempt_seq: number;
  values: Readonly<Record<string, string>>;
}

export interface SubmitAndVerifyResult {
  status: 'verified' | 'failed' | 'superseded';
  error_code?: string;
  message?: string;
  mounted_tools?: string[];
}

export interface AttemptStatusInput {
  agent_id: string;
  consumer_id: string;
  credential_slot: string;
  submit_attempt_id: string;
  card_seq: number;
  attempt_seq: number;
}

export interface AttemptStatusResult {
  status: 'in_progress' | 'verified' | 'failed' | 'superseded' | 'unknown';
  error_code?: string;
  message?: string;
  mounted_tools?: string[];
}

export interface RequestHandoffInput {
  consumer_id: string;
  credential_slot: string;
  delivery_mode: CredentialDeliveryMode;
  target_binding: CredentialTargetBinding;
  mount_spec?: CredentialMountSpec;
  target_display?: string;
  title: string;
  description: string;
  official_url?: string;
  fields: readonly ChatCredentialFieldDescriptor[];
  source_message_id?: string;
}

function compareCardAttempt(
  aCardSeq: number,
  aAttemptSeq: number,
  bCardSeq: number,
  bAttemptSeq: number,
): number {
  if (aCardSeq !== bCardSeq) return aCardSeq - bCardSeq;
  return aAttemptSeq - bAttemptSeq;
}

function pendingClearKey(agentId: string, consumerId: string, slotId: string): string {
  return Buffer.from(JSON.stringify([agentId, consumerId, slotId])).toString('base64url');
}

function attemptKey(submitAttemptId: string): string {
  return Buffer.from(submitAttemptId, 'utf8').toString('base64url');
}

function validateCliDeclarativeValues(
  values: Readonly<Record<string, string>>,
  mountSpec?: CredentialMountSpec,
): void {
  const entries = Object.entries(values);
  if (entries.length === 0) {
    throw new Error('At least one credential field value is required.');
  }
  const patterns = mountSpec?.kind === 'cli' ? mountSpec.validation_patterns ?? {} : {};
  for (const [key, val] of entries) {
    if (typeof val !== 'string' || !val.trim()) {
      throw new Error(`Credential field "${key}" must not be empty.`);
    }
    if (val.length > MAX_CLI_FIELD_LENGTH) {
      throw new Error(`Credential field "${key}" exceeds maximum allowed length (${MAX_CLI_FIELD_LENGTH}).`);
    }
    if (val.includes('\0')) {
      throw new Error(`Credential field "${key}" contains illegal NUL bytes.`);
    }
    const pattern = patterns[key];
    if (pattern) {
      let regex: RegExp;
      try {
        regex = new RegExp(pattern);
      } catch {
        throw new Error(`Invalid validation pattern configured for field "${key}".`);
      }
      if (!regex.test(val)) {
        throw new Error(`Credential field "${key}" does not match the expected format.`);
      }
    }
  }
}

export interface CredentialHostBridge {
  listSlots(agentId: string, consumerId?: string): Promise<CredentialSlotSummary[]>;
  resolveSlot(agentId: string, consumerId: string, slotId: string): Promise<ResolvedCredentialSlot | undefined>;
  submitAndVerify(input: SubmitAndVerifyInput): Promise<SubmitAndVerifyResult>;
  attemptStatus(input: AttemptStatusInput): Promise<AttemptStatusResult>;
  clearSlot(agentId: string, consumerId: string, slotId: string): Promise<{ cleared: boolean; unmounted_servers?: string[] }>;
  clearFromRemote(input: {
    agentId: string;
    consumer_id: string;
    credential_slot: string;
    clear_seq: number;
    cleared_through_card_seq: number;
  }): Promise<{ status: 'cleared' | 'superseded_by_newer_credential'; unmounted_servers?: string[] }>;
}

/**
 * Consumer-agnostic protected credential store & handoff service isolated strictly by
 * `(agentId, consumerId, slotId)`.
 *
 * Supports both PA (dedicated partition) and multiple ordinary Agents sharing the `'ordinary'`
 * DSH host process. Never writes secrets to global `.credentials.yaml` `refs:`.
 */
export class CredentialHandoffService extends Service {
  static inject = ['credentials', 'storageDomain', 'nanoProduct'];

  readonly redaction = new SecretRedactionRegistry();
  readonly activeTempDirs = new Set<string>();
  private readonly processInstanceId = randomUUID();
  private readonly domain: Promise<Domain<CredentialHandoffDomainSpec>>;
  private readonly getLifecycleRevision: (agentId: string) => number;
  private readonly getDynamicMcp: () => DynamicMcpService | undefined;
  private hostBridge?: CredentialHostBridge;

  constructor(
    ctx: Context,
    options: {
      getLifecycleRevision?: (agentId: string) => number;
      getDynamicMcp?: () => DynamicMcpService | undefined;
      hostBridge?: CredentialHostBridge;
    } = {},
  ) {
    super(ctx, 'nanoCredentials');
    this.getLifecycleRevision = options.getLifecycleRevision ?? (() => 1);
    this.getDynamicMcp = options.getDynamicMcp ?? (() => ctx.get('nanoDynamicMcp'));
    this.hostBridge = options.hostBridge;
    this.domain = ctx.storageDomain.open(credentialHandoffDomain);
    ctx.effect(() => async () => {
      await (await this.domain).close();
    });
  }

  /** Attach the node-authoritative `HostCredentialVault` bridge once initialized under Nano Node. */
  setHostBridge(bridge: CredentialHostBridge): void {
    this.hostBridge = bridge;
  }

  /** List all non-secret slot metadata owned by `agentId` (optionally filtered by `consumerId`). */
  async listSlots(agentId: string, consumerId?: string): Promise<CredentialSlotSummary[]> {
    if (this.hostBridge) {
      return this.hostBridge.listSlots(agentId, consumerId);
    }
    const entries = await this.ctx.credentials.listRecords();
    const out: CredentialSlotSummary[] = [];
    for (const entry of entries) {
      if (!String(entry.key).startsWith(`${NANO_CREDENTIAL_KEY_SCOPE}/`)) continue;
      const record = await this.ctx.credentials.readRecord(entry.key);
      const parsed = parseAnySlotGrantRecord(record);
      if (!parsed || parsed.agent_id !== agentId) continue;
      if (consumerId && parsed.consumer_id !== consumerId) continue;
      const configured = !parsed.cleared && parsed.values !== null && Object.keys(parsed.values).length > 0;
      if (configured && parsed.values) {
        this.redaction.registerValues(Object.values(parsed.values));
      }
      out.push({
        consumer_id: parsed.consumer_id,
        credential_slot: parsed.slot_id,
        delivery_mode: parsed.delivery_mode,
        target_display: parsed.target_display || formatTargetDisplay(parsed.target_binding),
        configured,
        updated_at: parsed.updated_at,
      });
    }
    return out.sort((a, b) => `${a.consumer_id}:${a.credential_slot}`.localeCompare(`${b.consumer_id}:${b.credential_slot}`));
  }

  /** Resolve one configured credential slot strictly owned by `agentId` and register secrets for redaction. */
  async resolveSlot(
    agentId: string,
    consumerId: string,
    slotId: string,
  ): Promise<ResolvedCredentialSlot | undefined> {
    if (this.hostBridge) {
      const slot = await this.hostBridge.resolveSlot(agentId, consumerId, slotId);
      if (slot?.values) this.redaction.registerValues(Object.values(slot.values));
      return slot;
    }
    const key = encodeSlotCredentialKey(agentId, consumerId, slotId);
    const record = await this.ctx.credentials.readRecord(key);
    const parsed = parseSlotGrantRecord(record, agentId, consumerId, slotId);
    if (!parsed || parsed.cleared || !parsed.values || Object.keys(parsed.values).length === 0) {
      return undefined;
    }
    this.redaction.registerValues(Object.values(parsed.values));
    return {
      agentId,
      consumerId,
      slotId,
      deliveryMode: parsed.delivery_mode,
      targetDisplay: parsed.target_display || formatTargetDisplay(parsed.target_binding),
      targetBinding: parsed.target_binding,
      values: parsed.values,
      updatedAt: parsed.updated_at,
    };
  }

  /**
   * Issue a protected credential card request via `product.call('credential.handoff.create')`.
   *
   * Args:
   *   agentId: Requesting product Agent ID.
   *   input: Validated request parameters (binding, optional mount_spec, fields, titles).
   *   exec: Tool execution context for reverse product RPC correlation.
   * Returns:
   *   IM card creation response (`request_id`, `conversation_id`, optional `conversation_url`, etc.).
   */
  async requestHandoff(
    agentId: string,
    input: RequestHandoffInput,
    exec: Pick<ToolRunContext, 'agent' | 'signal' | 'callId'>,
  ): Promise<{
    request_id: string;
    message_id: string;
    conversation_id: string;
    conversation_url?: string;
    status: 'pending' | 'verified';
    card_seq: number;
    lifecycle_revision: number;
  }> {
    const deliveryMode = credentialDeliveryModeSchema.parse(input.delivery_mode);
    const targetBinding = credentialTargetBindingSchema.parse(input.target_binding);
    const mountSpec = input.mount_spec !== undefined ? credentialMountSpecSchema.parse(input.mount_spec) : undefined;
    assertTargetBindingAndMountSpec(targetBinding, mountSpec, deliveryMode);

    const targetDisplay = (input.target_display ?? '').trim() || formatTargetDisplay(targetBinding, mountSpec);
    const lifecycleRevision = this.getLifecycleRevision(agentId);

    // Flush any pending clear fence for this slot before requesting a new card.
    await this.flushPendingClearForSlot(agentId, input.consumer_id, input.credential_slot, exec);

    const result = await this.ctx.nanoProduct.call(
      'credential.handoff.create',
      {
        agent_id: agentId,
        lifecycle_revision: lifecycleRevision,
        consumer_id: input.consumer_id,
        credential_slot: input.credential_slot,
        delivery_mode: deliveryMode,
        target_display: targetDisplay,
        target_binding: targetBinding,
        ...(mountSpec ? { mount_spec: mountSpec } : {}),
        title: input.title,
        description: input.description,
        ...(input.official_url ? { official_url: input.official_url } : {}),
        fields: input.fields,
        ...(input.source_message_id ? { source_message_id: input.source_message_id } : {}),
      },
      exec,
    );
    return result as {
      request_id: string;
      message_id: string;
      conversation_id: string;
      conversation_url?: string;
      status: 'pending' | 'verified';
      card_seq: number;
      lifecycle_revision: number;
    };
  }

  /**
   * Re-verify live conversation/request authorization with IM before resuming a
   * credential-triggered CLI/MCP action after a `credential.handoff.resolved` wakeup.
   *
   * Args:
   *   agentId: Owning root Agent ID.
   *   input: Target conversation and optional original message metadata from the wakeup.
   *   exec: Tool execution context for runtime product RPC forwarding.
   * Returns:
   *   Live IM authorization decision (`authorized` + optional `reason`).
   */
  async checkResumeAuthorization(
    agentId: string,
    input: {
      consumer_id: string;
      target_conversation_id: string;
      original_message_id?: string;
    },
    exec: Pick<ToolRunContext, 'agent' | 'signal' | 'callId'>,
  ): Promise<{ authorized: boolean; reason?: string }> {
    const lifecycleRevision = this.getLifecycleRevision(agentId);
    const result = await this.ctx.nanoProduct.call(
      'credential.resume.check',
      {
        consumer_id: input.consumer_id,
        target_conversation_id: input.target_conversation_id,
        ...(input.original_message_id ? { original_message_id: input.original_message_id } : {}),
        expected_lifecycle_revision: lifecycleRevision,
      },
      exec,
    );
    return result as { authorized: boolean; reason?: string };
  }

  /**
   * Verify and atomically commit one user-submitted credential handoff payload.
   *
   * Enforces:
   * - Immediate registration of submitted values in `SecretRedactionRegistry` before any probe.
   * - Monotonic `(card_seq, attempt_seq)` & `cleared_through_card_seq` fencing.
   * - Zero-disk MCP `probeServer` verification (or declarative-only CLI validation).
   * - Atomic `GrantRecord` commit via `modifyRecord` + automatic hot-mount on `PresetScope` for MCP.
   *
   * Args:
   *   input: Decrypted handoff submission from Node gateway.
   * Returns:
   *   Authoritative verification outcome (with optional `mounted_tools` for MCP).
   */
  async submitAndVerify(input: SubmitAndVerifyInput): Promise<SubmitAndVerifyResult> {
    this.redaction.registerValues(Object.values(input.values));
    if (this.hostBridge) {
      const result = await this.hostBridge.submitAndVerify(input);
      if (result.status === 'verified' && input.delivery_mode === 'mcp' && input.mount_spec && (input.mount_spec.kind === 'mcp_http' || input.mount_spec.kind === 'mcp_stdio')) {
        const dynamicMcp = this.getDynamicMcp();
        if (dynamicMcp) {
          await dynamicMcp.mount(input.agent_id, {
            mountSpec: input.mount_spec,
            targetBinding: input.target_binding,
            targetDisplay: input.target_display,
            consumerId: input.consumer_id,
            slotId: input.credential_slot,
          }).catch(() => {});
        }
      }
      return result;
    }

    const deliveryMode = credentialDeliveryModeSchema.parse(input.delivery_mode);
    const targetBinding = credentialTargetBindingSchema.parse(input.target_binding);
    const mountSpec = input.mount_spec !== undefined ? credentialMountSpecSchema.parse(input.mount_spec) : undefined;

    if (deliveryMode === 'ssh' || targetBinding.kind === 'ssh') {
      return {
        status: 'failed',
        error_code: 'unsupported_in_v1',
        message: 'SSH credential handoff is reserved and not yet enabled in v1.',
      };
    }

    try {
      assertTargetBindingAndMountSpec(targetBinding, mountSpec);
    } catch (error) {
      return {
        status: 'failed',
        error_code: 'invalid_target_binding',
        message: this.redaction.redactText(error instanceof Error ? error.message : String(error)),
      };
    }

    const dom = await this.domain;
    const attempts = dom.table('attempts');
    const aKey = attemptKey(input.submit_attempt_id);
    const existingAttempt = attempts.get(aKey);
    if (existingAttempt && existingAttempt.agent_id === input.agent_id && existingAttempt.state !== 'in_progress') {
      return {
        status: existingAttempt.state,
        ...(existingAttempt.error_code ? { error_code: existingAttempt.error_code } : {}),
        ...(existingAttempt.message ? { message: existingAttempt.message } : {}),
        ...(existingAttempt.mounted_tools ? { mounted_tools: existingAttempt.mounted_tools } : {}),
      };
    }

    const key = encodeSlotCredentialKey(input.agent_id, input.consumer_id, input.credential_slot);
    const current = parseSlotGrantRecord(
      await this.ctx.credentials.readRecord(key),
      input.agent_id,
      input.consumer_id,
      input.credential_slot,
    );
    if (current) {
      if (input.card_seq <= current.watermark.cleared_through_card_seq) {
        return {
          status: 'superseded',
          error_code: 'credential_request_superseded',
          message: 'This credential card was superseded by a clear operation.',
        };
      }
      if (compareCardAttempt(input.card_seq, input.attempt_seq, current.watermark.card_seq, current.watermark.attempt_seq) < 0) {
        return {
          status: 'superseded',
          error_code: 'credential_request_superseded',
          message: 'A newer credential submission already superseded this attempt.',
        };
      }
    }

    await attempts.put(aKey, {
      submit_attempt_id: input.submit_attempt_id,
      agent_id: input.agent_id,
      request_id: input.request_id,
      consumer_id: input.consumer_id,
      credential_slot: input.credential_slot,
      card_seq: input.card_seq,
      attempt_seq: input.attempt_seq,
      process_instance_id: this.processInstanceId,
      state: 'in_progress',
      updated_at: Date.now(),
    });

    // Step 1: Verify BEFORE persisting anything to disk.
    if (deliveryMode === 'cli') {
      try {
        validateCliDeclarativeValues(input.values, mountSpec);
      } catch (error) {
        const message = this.redaction.redactText(error instanceof Error ? error.message : String(error));
        await attempts.put(aKey, {
          submit_attempt_id: input.submit_attempt_id,
          agent_id: input.agent_id,
          request_id: input.request_id,
          consumer_id: input.consumer_id,
          credential_slot: input.credential_slot,
          card_seq: input.card_seq,
          attempt_seq: input.attempt_seq,
          process_instance_id: this.processInstanceId,
          state: 'failed',
          error_code: 'credential_verification_failed',
          message,
          updated_at: Date.now(),
        });
        return { status: 'failed', error_code: 'credential_verification_failed', message };
      }
    } else if (deliveryMode === 'mcp' && mountSpec && (mountSpec.kind === 'mcp_http' || mountSpec.kind === 'mcp_stdio')) {
      const dynamicMcp = this.getDynamicMcp();
      if (!dynamicMcp) {
        const message = 'Dynamic MCP service is unavailable on this node.';
        await attempts.put(aKey, {
          submit_attempt_id: input.submit_attempt_id,
          agent_id: input.agent_id,
          request_id: input.request_id,
          consumer_id: input.consumer_id,
          credential_slot: input.credential_slot,
          card_seq: input.card_seq,
          attempt_seq: input.attempt_seq,
          process_instance_id: this.processInstanceId,
          state: 'failed',
          error_code: 'dynamic_mcp_unavailable',
          message,
          updated_at: Date.now(),
        });
        return { status: 'failed', error_code: 'dynamic_mcp_unavailable', message };
      }
      const probe = await dynamicMcp.probeWithValues(mountSpec, targetBinding, input.values);
      if (!probe.ok) {
        const message = this.redaction.redactText(probe.message);
        await attempts.put(aKey, {
          submit_attempt_id: input.submit_attempt_id,
          agent_id: input.agent_id,
          request_id: input.request_id,
          consumer_id: input.consumer_id,
          credential_slot: input.credential_slot,
          card_seq: input.card_seq,
          attempt_seq: input.attempt_seq,
          process_instance_id: this.processInstanceId,
          state: 'failed',
          error_code: 'credential_verification_failed',
          message,
          updated_at: Date.now(),
        });
        return { status: 'failed', error_code: 'credential_verification_failed', message };
      }
    } else {
      // Non-mount MCP submission (must still have at least one non-empty value).
      try {
        validateCliDeclarativeValues(input.values);
      } catch (error) {
        const message = this.redaction.redactText(error instanceof Error ? error.message : String(error));
        return { status: 'failed', error_code: 'credential_verification_failed', message };
      }
    }

    // Step 2: Atomically commit GrantRecord with monotonic watermark check.
    let superseded = false;
    const targetDisplay = (input.target_display ?? '').trim() || formatTargetDisplay(targetBinding, mountSpec);
    await this.ctx.credentials.modifyRecord(key, async prev => {
      const existing = parseSlotGrantRecord(prev, input.agent_id, input.consumer_id, input.credential_slot);
      if (existing) {
        if (input.card_seq <= existing.watermark.cleared_through_card_seq) {
          superseded = true;
          return undefined;
        }
        const cmp = compareCardAttempt(
          input.card_seq,
          input.attempt_seq,
          existing.watermark.card_seq,
          existing.watermark.attempt_seq,
        );
        if (cmp < 0) {
          superseded = true;
          return undefined;
        }
        if (cmp === 0 && existing.last_attempt_id === input.submit_attempt_id) {
          return undefined;
        }
      }
      const prevReceipts = existing?.recent_attempts ?? [];
      const nextReceipts = [
        ...prevReceipts.filter(r => r.attempt_id !== input.submit_attempt_id),
        {
          attempt_id: input.submit_attempt_id,
          request_id: input.request_id,
          card_seq: input.card_seq,
          attempt_seq: input.attempt_seq,
          committed_at_ms: Date.now(),
        },
      ].slice(-MAX_RECENT_ATTEMPTS);

      const nextPayload: SlotGrantPayload = {
        version: 2,
        agent_id: input.agent_id,
        consumer_id: input.consumer_id,
        slot_id: input.credential_slot,
        delivery_mode: deliveryMode,
        target_display: targetDisplay,
        target_binding: targetBinding,
        values: { ...input.values },
        cleared: false,
        watermark: {
          clear_seq: existing?.watermark.clear_seq ?? 0,
          cleared_through_card_seq: existing?.watermark.cleared_through_card_seq ?? 0,
          card_seq: input.card_seq,
          attempt_seq: input.attempt_seq,
          request_id: input.request_id,
        },
        last_attempt_id: input.submit_attempt_id,
        recent_attempts: nextReceipts,
        updated_at: new Date().toISOString(),
      };
      return { kind: 'grant', payload: nextPayload as unknown as Record<string, unknown> };
    });

    if (superseded) {
      await attempts.put(aKey, {
        submit_attempt_id: input.submit_attempt_id,
        agent_id: input.agent_id,
        request_id: input.request_id,
        consumer_id: input.consumer_id,
        credential_slot: input.credential_slot,
        card_seq: input.card_seq,
        attempt_seq: input.attempt_seq,
        process_instance_id: this.processInstanceId,
        state: 'superseded',
        error_code: 'credential_request_superseded',
        message: 'A newer clear or submission superseded this attempt.',
        updated_at: Date.now(),
      });
      return {
        status: 'superseded',
        error_code: 'credential_request_superseded',
        message: 'A newer clear or submission superseded this attempt.',
      };
    }

    // Step 3: For verified MCP slots with a mount_spec, hot-mount onto PresetScope immediately.
    let mountedTools: string[] | undefined;
    if (deliveryMode === 'mcp' && mountSpec && (mountSpec.kind === 'mcp_http' || mountSpec.kind === 'mcp_stdio')) {
      const dynamicMcp = this.getDynamicMcp();
      if (dynamicMcp) {
        try {
          const mounted = await dynamicMcp.mount(input.agent_id, {
            mountSpec,
            targetBinding,
            targetDisplay,
            consumerId: input.consumer_id,
            slotId: input.credential_slot,
          });
          mountedTools = mounted.tools;
        } catch (error) {
          this.ctx.logger.warn(
            `dynamic-mcp: post-verify mount deferred for ${input.agent_id}/${mountSpec.server_name}: ${this.redaction.redactText(String(error))}`,
          );
        }
      }
    }

    await attempts.put(aKey, {
      submit_attempt_id: input.submit_attempt_id,
      agent_id: input.agent_id,
      request_id: input.request_id,
      consumer_id: input.consumer_id,
      credential_slot: input.credential_slot,
      card_seq: input.card_seq,
      attempt_seq: input.attempt_seq,
      process_instance_id: this.processInstanceId,
      state: 'verified',
      ...(mountedTools ? { mounted_tools: mountedTools } : {}),
      updated_at: Date.now(),
    });
    this.pruneOldAttempts(attempts);

    return {
      status: 'verified',
      ...(mountedTools ? { mounted_tools: mountedTools } : {}),
    };
  }

  /** Query idempotent status of a previously submitted verification attempt. */
  async attemptStatus(input: AttemptStatusInput): Promise<AttemptStatusResult> {
    if (this.hostBridge) {
      return this.hostBridge.attemptStatus(input);
    }
    const dom = await this.domain;
    const row = dom.table('attempts').get(attemptKey(input.submit_attempt_id));
    if (row && row.agent_id === input.agent_id) {
      if (row.state === 'in_progress' && row.process_instance_id !== this.processInstanceId) {
        return {
          status: 'unknown',
          error_code: 'node_restarted_mid_verification',
          message: 'Node restarted during verification; please retry.',
        };
      }
      return {
        status: row.state,
        ...(row.error_code ? { error_code: row.error_code } : {}),
        ...(row.message ? { message: row.message } : {}),
        ...(row.mounted_tools ? { mounted_tools: row.mounted_tools } : {}),
      };
    }

    const key = encodeSlotCredentialKey(input.agent_id, input.consumer_id, input.credential_slot);
    const parsed = parseSlotGrantRecord(
      await this.ctx.credentials.readRecord(key),
      input.agent_id,
      input.consumer_id,
      input.credential_slot,
    );
    if (parsed) {
      if (parsed.recent_attempts.some(r => r.attempt_id === input.submit_attempt_id)) {
        return { status: 'verified' };
      }
      if (
        input.card_seq <= parsed.watermark.cleared_through_card_seq
        || compareCardAttempt(input.card_seq, input.attempt_seq, parsed.watermark.card_seq, parsed.watermark.attempt_seq) < 0
      ) {
        return { status: 'superseded' };
      }
    }
    return { status: 'unknown' };
  }

  /**
   * Clear a credential slot for `agentId`, unmount any dependent dynamic MCP servers,
   * and issue an idempotent clear fence to IM server.
   *
   * Args:
   *   agentId: Owning Agent ID.
   *   consumerId: Consumer ID.
   *   slotId: Slot ID.
   *   exec: Tool execution context for IM clear_fence RPC.
   * Returns:
   *   Status and list of unmounted MCP server names.
   */
  async clearSlot(
    agentId: string,
    consumerId: string,
    slotId: string,
    exec: Pick<ToolRunContext, 'agent' | 'signal' | 'callId'>,
  ): Promise<{ status: 'cleared'; unmounted_servers: string[] }> {
    const dynamicMcp = this.getDynamicMcp();
    const unmountedServers = dynamicMcp
      ? await dynamicMcp.unmountForSlot(agentId, consumerId, slotId)
      : [];

    if (this.hostBridge) {
      await this.hostBridge.clearSlot(agentId, consumerId, slotId);
    }

    const key = encodeSlotCredentialKey(agentId, consumerId, slotId);
    let snapshotCardSeq = 0;
    await this.ctx.credentials.modifyRecord(key, async prev => {
      const existing = parseSlotGrantRecord(prev, agentId, consumerId, slotId);
      if (!existing) return undefined;
      if (existing.values) {
        this.redaction.registerValues(Object.values(existing.values));
      }
      snapshotCardSeq = existing.watermark.card_seq;
      const clearedPayload: SlotGrantPayload = {
        ...existing,
        values: null,
        cleared: true,
        watermark: {
          ...existing.watermark,
          clear_seq: existing.watermark.clear_seq + 1,
          cleared_through_card_seq: Math.max(existing.watermark.cleared_through_card_seq, existing.watermark.card_seq),
        },
        updated_at: new Date().toISOString(),
      };
      return { kind: 'grant', payload: clearedPayload as unknown as Record<string, unknown> };
    });

    const clearOpId = `clr_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const lifecycleRevision = this.getLifecycleRevision(agentId);
    const dom = await this.domain;
    const pKey = pendingClearKey(agentId, consumerId, slotId);
    const row: PendingClearRow = {
      agent_id: agentId,
      consumer_id: consumerId,
      credential_slot: slotId,
      clear_operation_id: clearOpId,
      lifecycle_revision: lifecycleRevision,
      snapshot_card_seq: snapshotCardSeq,
      is_retry: false,
      created_at: Date.now(),
    };
    await dom.table('pending_clears').put(pKey, row);
    await this.flushPendingClearForSlot(agentId, consumerId, slotId, exec).catch(() => {});

    return { status: 'cleared', unmounted_servers: unmountedServers };
  }

  private async flushPendingClearForSlot(
    agentId: string,
    consumerId: string,
    slotId: string,
    exec: Pick<ToolRunContext, 'agent' | 'signal' | 'callId'>,
  ): Promise<void> {
    const dom = await this.domain;
    const table = dom.table('pending_clears');
    const pKey = pendingClearKey(agentId, consumerId, slotId);
    const pending = table.get(pKey);
    if (!pending) return;

    const result = (await this.ctx.nanoProduct.call(
      'credential.handoff.clear_fence',
      {
        agent_id: agentId,
        lifecycle_revision: pending.lifecycle_revision,
        consumer_id: consumerId,
        credential_slot: slotId,
        clear_operation_id: pending.clear_operation_id,
        snapshot_card_seq: pending.snapshot_card_seq,
        is_retry: pending.is_retry,
      },
      exec,
    )) as { clear_seq?: number; cleared_through_card_seq?: number; error_code?: string };

    if (result?.error_code === 'clear_superseded_by_newer_card') {
      await table.delete(pKey);
      return;
    }

    if (typeof result?.clear_seq === 'number' && typeof result?.cleared_through_card_seq === 'number') {
      const key = encodeSlotCredentialKey(agentId, consumerId, slotId);
      await this.ctx.credentials.modifyRecord(key, async prev => {
        const existing = parseSlotGrantRecord(prev, agentId, consumerId, slotId);
        if (!existing) return undefined;
        return {
          kind: 'grant',
          payload: {
            ...existing,
            watermark: {
              ...existing.watermark,
              clear_seq: Math.max(existing.watermark.clear_seq, result.clear_seq!),
              cleared_through_card_seq: Math.max(
                existing.watermark.cleared_through_card_seq,
                result.cleared_through_card_seq!,
              ),
            },
          } as unknown as Record<string, unknown>,
        };
      });
      await table.delete(pKey);
    } else {
      await table.put(pKey, { ...pending, is_retry: true });
    }
  }

  /**
   * Handle an inbound IM/Node `credential.handoff.clear` RPC with monotonic clear fencing.
   *
   * Args:
   *   input: Remote clear fence parameters (`agentId`, `consumer_id`, `credential_slot`, `clear_seq`, `cleared_through_card_seq`).
   * Returns:
   *   `cleared` with any unmounted MCP server names, or `superseded_by_newer_credential`.
   */
  async clearFromRemote(input: {
    agentId: string;
    consumer_id: string;
    credential_slot: string;
    clear_seq: number;
    cleared_through_card_seq: number;
  }): Promise<{ status: 'cleared' | 'superseded_by_newer_credential'; unmounted_servers?: string[] }> {
    if (this.hostBridge) {
      const res = await this.hostBridge.clearFromRemote(input);
      if (res.status === 'cleared') {
        const bridgeMcp = this.getDynamicMcp();
        const unmounted = bridgeMcp
          ? await bridgeMcp.unmountForSlot(input.agentId, input.consumer_id, input.credential_slot).catch(() => [])
          : [];
        return { ...res, ...(unmounted.length ? { unmounted_servers: unmounted } : {}) };
      }
      return res;
    }
    const key = encodeSlotCredentialKey(input.agentId, input.consumer_id, input.credential_slot);
    let superseded = false;
    await this.ctx.credentials.modifyRecord(key, async prev => {
      const existing = parseSlotGrantRecord(prev, input.agentId, input.consumer_id, input.credential_slot);
      if (!existing) return undefined;
      if (existing.watermark.card_seq > input.cleared_through_card_seq) {
        superseded = true;
        return undefined;
      }
      if (existing.values) {
        this.redaction.registerValues(Object.values(existing.values));
      }
      const nextPayload: SlotGrantPayload = {
        ...existing,
        values: null,
        cleared: true,
        watermark: {
          ...existing.watermark,
          clear_seq: Math.max(existing.watermark.clear_seq, input.clear_seq),
          cleared_through_card_seq: Math.max(
            existing.watermark.cleared_through_card_seq,
            input.cleared_through_card_seq,
          ),
        },
        updated_at: new Date().toISOString(),
      };
      return { kind: 'grant', payload: nextPayload as unknown as Record<string, unknown> };
    });

    if (superseded) {
      return { status: 'superseded_by_newer_credential' };
    }
    const dynamicMcp = this.getDynamicMcp();
    const unmountedServers = dynamicMcp
      ? await dynamicMcp.unmountForSlot(input.agentId, input.consumer_id, input.credential_slot)
      : [];
    return {
      status: 'cleared',
      ...(unmountedServers.length ? { unmounted_servers: unmountedServers } : {}),
    };
  }

  /**
   * Permanently purge all credential GrantRecords, attempt receipts, pending clears,
   * and dynamic MCP mounts owned by `agentId` (invoked during `agent.deletion.purge`).
   *
   * Args:
   *   agentId: Permanently deleted Agent ID.
   */
  async purgeAgent(agentId: string): Promise<void> {
    const dynamicMcp = this.getDynamicMcp();
    if (dynamicMcp) {
      await dynamicMcp.purgeAgent(agentId);
    }

    const entries = await this.ctx.credentials.listRecords();
    for (const entry of entries) {
      if (!String(entry.key).startsWith(`${NANO_CREDENTIAL_KEY_SCOPE}/`)) continue;
      const record = await this.ctx.credentials.readRecord(entry.key);
      const parsed = parseAnySlotGrantRecord(record);
      if (parsed && parsed.agent_id === agentId) {
        if (parsed.values) this.redaction.registerValues(Object.values(parsed.values));
        await this.ctx.credentials.deleteRecord(entry.key);
      }
    }

    const dom = await this.domain;
    const attempts = dom.table('attempts');
    const attemptKeys: string[] = [];
    for (const [k, row] of attempts.entries()) {
      if (row.agent_id === agentId) attemptKeys.push(k);
    }
    for (const k of attemptKeys) await attempts.delete(k);

    const clears = dom.table('pending_clears');
    const clearKeys: string[] = [];
    for (const [k, row] of clears.entries()) {
      if (row.agent_id === agentId) clearKeys.push(k);
    }
    for (const k of clearKeys) await clears.delete(k);
  }

  private pruneOldAttempts(table: { entries(): Iterable<[string, SubmitAttemptRow]>; delete(key: string): Promise<unknown> }): void {
    const cutoff = Date.now() - ATTEMPT_TTL_MS;
    for (const [k, row] of table.entries()) {
      if (row.updated_at < cutoff) {
        void table.delete(k).catch(() => {});
      }
    }
  }
}
