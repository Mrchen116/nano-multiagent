import { z } from 'zod';
import { imJsonOperation } from './im-json-operation.js';

const text = z.string(), integer = z.number().int();
const browser = z.object({browser_token:text});
const credential = z.object({operation_id:text,operation_token:text,channel_v2:z.literal(true).optional()});
const sealed = z.object({ephemeral_public_key:text,salt:text,nonce:text,ciphertext:text});
const challenge = sealed.extend({aad:z.looseObject({
  purpose:z.literal('device-binding'),node_id:text,operation_id:text,epoch:integer,expires_at:z.number(),
})});
const credentialEnvelope = sealed.extend({version:integer,algorithm:text});
const preview = z.object({
  node_id:text,node_name:text,is_transfer:z.boolean(),history_transferred:z.boolean(),agents:z.array(text),
  state:z.enum(['awaiting_account','awaiting_local_confirmation','committed']),
});
const snapshot = z.looseObject({
  agent_profiles:z.array(z.looseObject({agent_id:text})),
  personal_agent_bindings:z.array(z.looseObject({agent_id:text,binding_id:text,owner_id:text,conversation_id:text,node_epoch:integer})),
  channel_manifest_heads:z.array(z.looseObject({manifest_revision:integer})),
  agent_channels:z.array(z.looseObject({owner_id:text,node_id:text,agent_id:text,channel_id:text,provider:text,credential_revision:integer,
    config_json:text,credential_envelope_json:text})),
  agent_channel_removals:z.array(z.looseObject({channel_id:text})),
  agent_config_operations:z.array(z.looseObject({operation_id:text})),
});
const awaiting = z.object({state:z.literal('awaiting_account')});
const committed = z.object({state:z.literal('committed')});
const cancelled = z.object({state:z.literal('cancelled')});
const preparing = z.discriminatedUnion('state',[awaiting,committed,z.object({
  state:z.literal('awaiting_local_confirmation'),target_name:text,target_user_id:text,target_owner:text,snapshot,
  confirmation:z.looseObject({operation_id:text,target_user_id:text,epoch:integer,snapshot_hash:text}),
})]);
const base = '/im/v1/device-binding';
export const deviceHttp = {
  start:imJsonOperation(`${base}/start`,'POST',credential.extend({browser_token:text,bind_url:text,challenge}),
    z.object({node_id:text,node_name:text,public_key:text,key_id:text})),
  inspect:imJsonOperation(`${base}/inspect`,'POST',preview,browser),
  accept:imJsonOperation(`${base}/accept`,'POST',preview,browser),
  'accept-pairing':imJsonOperation(`${base}/accept-pairing`,'POST',
    z.object({ok:z.literal(true),target_user_id:text,target_owner:text}),
    z.object({browser_token:text,pairing_code:text})),
  decline:imJsonOperation(`${base}/decline`,'POST',cancelled,browser),
  prepare:imJsonOperation(`${base}/prepare`,'POST',preparing,credential),
  prove:imJsonOperation(`${base}/prove`,'POST',awaiting,credential.extend({challenge:text})),
  commit:imJsonOperation(`${base}/commit`,'POST',committed,credential.extend({proof:text,envelopes:z.record(text,credentialEnvelope)})),
  recover:imJsonOperation(`${base}/recover`,'POST',z.looseObject({node_id:text,owner_id:text,node_epoch:integer,runtime_token:text,snapshot}),credential),
  'recover-device':imJsonOperation(`${base}/recover-device`,'POST',committed,credential),
  cancel:imJsonOperation(`${base}/cancel`,'POST',cancelled,credential),
};
export const DEVICE_BINDING_ERROR_CODES = {
  invalidOrExpired: 'binding_invalid_or_expired',
  accountLocked: 'binding_account_locked',
  alreadyCommitted: 'binding_already_committed',
  transferPaNotAllowed: 'binding_transfer_pa_not_allowed',
  transferActiveMemberRequired: 'binding_transfer_active_member_required',
} as const;
export type DeviceBindingErrorCode =
  (typeof DEVICE_BINDING_ERROR_CODES)[keyof typeof DEVICE_BINDING_ERROR_CODES];
export const DEVICE_BINDING_ERROR_CODE_VALUES: readonly DeviceBindingErrorCode[] = [
  DEVICE_BINDING_ERROR_CODES.invalidOrExpired,
  DEVICE_BINDING_ERROR_CODES.accountLocked,
  DEVICE_BINDING_ERROR_CODES.alreadyCommitted,
  DEVICE_BINDING_ERROR_CODES.transferPaNotAllowed,
  DEVICE_BINDING_ERROR_CODES.transferActiveMemberRequired,
];

export type DeviceBindingChallenge = z.output<typeof challenge>;
