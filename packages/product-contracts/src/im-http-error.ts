import { z } from 'zod';
import { capabilityBlock } from './capabilities.js';
import { chatCredentialRequestSchema } from './credential-requests.js';

const text = z.string();
/** Structured rejection details consumed by browser, native and program clients. */
export const imHttpErrorDetail = z.strictObject({
  code: text.min(1),
  message: text.optional(),
  runtime: text.optional(),
  runtime_display_name: text.optional(),
  requested_mode: text.optional(),
  supported_modes: z.array(text).optional(),
  agent_id: text.optional(),
  agent_ids: z.array(text).optional(),
  membership_status: text.optional(),
  status: text.optional(),
  operation_id: text.optional(),
  changed_keys: z.array(text).optional(),
  reason: z.enum(['applying', 'waiting_idle']).optional(),
  started_at: text.optional(),
  blocks: z.array(capabilityBlock).optional(),
  current_revision: z.int().optional(),
  current: z.record(text, z.unknown()).optional(),
  submission_message_id: text.optional(),
  credential_request: chatCredentialRequestSchema.optional(),
  errors: z.array(z.object({source:text,code:text,message:text,statementId:text.optional(),component:text.optional(),
    path:text.optional(),toolName:text.optional(),hint:text.optional(),severity:z.literal('warning').optional()})).optional(),
});
export type ImHttpErrorDetail = string | z.input<typeof imHttpErrorDetail>;

export const imHttpError = z.strictObject({
  detail: z.union([text, imHttpErrorDetail]),
  retry_after: z.number().nonnegative().optional(),
});
export const imResourceError = z.strictObject({error:z.object({message:text})});

// The loopback host also surfaces local-admin errors with a top-level code.
export const desktopHttpError = z.object({detail:text,code:text.optional(),agent_id:text.optional(),blocks:z.array(capabilityBlock).optional()});

/** Decode the error formats used by IM routes and the Desktop loopback host. */
export function readWireError(value: unknown) {
  const envelope = imHttpError.safeParse(value);
  if (envelope.success) {
    const detail = envelope.data.detail;
    return typeof detail === 'string' ? {message:detail} : detail;
  }
  const desktop = desktopHttpError.safeParse(value);
  if (desktop.success) return {message: desktop.data.detail, code:desktop.data.code, agent_id:desktop.data.agent_id, blocks:desktop.data.blocks};
  // A gateway may reject the request before it reaches the IM route.
  const gateway = imHttpErrorDetail.safeParse(value);
  if (gateway.success) return gateway.data;
  const resource = imResourceError.safeParse(value);
  if (resource.success) return {message:resource.data.error.message};
  return undefined;
}

export type ImHttpErrorEnvelope = z.input<typeof imHttpError>;
