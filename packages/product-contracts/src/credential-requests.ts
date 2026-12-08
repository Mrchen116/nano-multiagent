import { z } from 'zod';

/** Domain-separated HKDF info string for client-sealed protected credential handoff envelopes. */
export const CREDENTIAL_HANDOFF_HKDF_INFO = 'nano-multiagent/credential-handoff-v1';

/** Algorithm identifier for protected credential handoff envelopes. */
export const CREDENTIAL_HANDOFF_ALGORITHM = 'X25519-HKDF-SHA256-AES-256-GCM';

/** Supported external credential consumption modes (`ssh` is schema-reserved in v1). */
export const credentialDeliveryModeSchema = z.enum(['mcp', 'cli', 'ssh']);
export type CredentialDeliveryMode = z.infer<typeof credentialDeliveryModeSchema>;

/** User-facing privacy boundary tier rendered on Web/Desktop and iOS cards. */
export const credentialPrivacyNoticeKindSchema = z.enum(['host_only', 'controlled_cli', 'ssh_local']);
export type CredentialPrivacyNoticeKind = z.infer<typeof credentialPrivacyNoticeKindSchema>;

/** Map a delivery mode to its honest user-facing privacy tier. */
export function privacyNoticeKindForDeliveryMode(mode: CredentialDeliveryMode): CredentialPrivacyNoticeKind {
  if (mode === 'cli') return 'controlled_cli';
  if (mode === 'ssh') return 'ssh_local';
  return 'host_only';
}

/** Immutable target binding confirmed by the user on the card and re-verified on consumption. */
export const credentialTargetBindingSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('mcp_http'),
    origin: z.string().min(1),
    path_prefix: z.string().min(1),
  }),
  z.object({
    kind: z.literal('mcp_stdio'),
    command: z.string().min(1),
    args_prefix: z.array(z.string()).optional(),
  }),
  z.object({
    kind: z.literal('cli'),
    command: z.string().min(1),
    args_prefix: z.array(z.string()).optional(),
    delivery: z.enum(['env', 'file']),
    env_names: z.array(z.string().min(1).regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).optional(),
  }),
  z.object({
    kind: z.literal('ssh'),
    host: z.string().min(1),
    port: z.int().min(1).max(65535).optional(),
    username: z.string().min(1),
    auth_mode: z.enum(['ssh_agent', 'askpass', 'ephemeral_key']),
  }),
]);
export type CredentialTargetBinding = z.infer<typeof credentialTargetBindingSchema>;

/** Non-secret mount or validation specification persisted on IM across restarts until verification. */
export const credentialMountSpecSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('mcp_http'),
    server_name: z.string().min(1).max(48).regex(/^[a-zA-Z0-9_-]+$/),
    url_template: z.string().min(1),
    headers_template: z.record(z.string(), z.string()).optional(),
  }),
  z.object({
    kind: z.literal('mcp_stdio'),
    server_name: z.string().min(1).max(48).regex(/^[a-zA-Z0-9_-]+$/),
    command: z.string().min(1),
    args_template: z.array(z.string()).optional(),
    env_template: z.record(z.string(), z.string()).optional(),
    cwd: z.string().min(1).optional(),
  }),
  z.object({
    kind: z.literal('cli'),
    validation_patterns: z.record(z.string(), z.string()).optional(),
  }),
]);
export type CredentialMountSpec = z.infer<typeof credentialMountSpecSchema>;

export const chatCredentialFieldDescriptorSchema = z.object({
  key: z.string().min(1).max(64).regex(/^[a-zA-Z0-9_.-]+$/),
  label: z.string().min(1).max(120),
  placeholder: z.string().max(200).optional(),
  secret: z.boolean(),
  required: z.boolean().optional(),
});

export type ChatCredentialFieldDescriptor = z.infer<typeof chatCredentialFieldDescriptorSchema>;

export const chatCredentialRequestStatusSchema = z.enum(['pending', 'verified', 'cancelled', 'expired']);
export type ChatCredentialRequestStatus = z.infer<typeof chatCredentialRequestStatusSchema>;

/** Consumer-agnostic non-secret host credential card projection attached to ChatMessage.credential_requests. */
export const chatCredentialRequestSchema = z.object({
  request_id: z.string().min(1),
  owner_id: z.string().min(1),
  agent_id: z.string().min(1),
  node_id: z.string().min(1),
  consumer_id: z.string().min(1),
  credential_slot: z.string().min(1),
  delivery_mode: credentialDeliveryModeSchema.default('mcp'),
  requester_display_name: z.string().min(1).optional(),
  target_display: z.string().min(1).optional(),
  privacy_notice_kind: credentialPrivacyNoticeKindSchema.default('host_only'),
  title: z.string().min(1),
  description: z.string(),
  official_url: z.string().url().refine(url => /^https?:\/\//i.test(url), 'official_url must use http:// or https://').optional(),
  fields: z.array(chatCredentialFieldDescriptorSchema).min(1).max(8),
  status: chatCredentialRequestStatusSchema,
  expires_at: z.string().min(1),
  resolved_at: z.string().nullable(),
  credential_key_id: z.string().min(1),
  credential_public_key: z.string().min(1),
});

export type ChatCredentialRequest = z.infer<typeof chatCredentialRequestSchema>;

/** Six-field AAD bound to every client-sealed protected credential handoff envelope. */
export const credentialHandoffAadSchema = z.object({
  owner_id: z.string().min(1),
  node_id: z.string().min(1),
  agent_id: z.string().min(1),
  consumer_id: z.string().min(1),
  credential_slot: z.string().min(1),
  request_id: z.string().min(1),
});

export type CredentialHandoffAad = z.infer<typeof credentialHandoffAadSchema>;

export const credentialHandoffEnvelopeSchema = z.object({
  version: z.literal(1),
  algorithm: z.literal(CREDENTIAL_HANDOFF_ALGORITHM),
  ephemeral_public_key: z.string().min(1),
  salt: z.string().min(1),
  nonce: z.string().min(1),
  ciphertext: z.string().min(1),
});

export type CredentialHandoffEnvelope = z.infer<typeof credentialHandoffEnvelopeSchema>;

/**
 * Serialize the 6-field credential handoff AAD to canonical cross-language JSON.
 *
 * Keys are sorted in ASCII lexicographic order with no extra whitespace and
 * without escaping forward slashes, matching Node, Web/Desktop, and Swift
 * (`[.sortedKeys, .withoutEscapingSlashes]`).
 *
 * Args:
 *   aad: Six-field credential handoff AAD object.
 * Returns:
 *   Canonical UTF-8 JSON string for AES-256-GCM AAD bytes.
 */
export function canonicalCredentialAadJson(aad: CredentialHandoffAad): string {
  return JSON.stringify({
    agent_id: aad.agent_id,
    consumer_id: aad.consumer_id,
    credential_slot: aad.credential_slot,
    node_id: aad.node_id,
    owner_id: aad.owner_id,
    request_id: aad.request_id,
  });
}

/**
 * Serialize a flat string-valued credential payload to canonical cross-language JSON.
 *
 * Args:
 *   values: Flat key-value map of credential field entries.
 * Returns:
 *   Canonical UTF-8 JSON string with ASCII-sorted keys and unescaped slashes.
 */
export function canonicalCredentialPayloadJson(values: Readonly<Record<string, string>>): string {
  const ordered: Record<string, string> = {};
  for (const key of Object.keys(values).sort()) {
    ordered[key] = values[key]!;
  }
  return JSON.stringify(ordered);
}
