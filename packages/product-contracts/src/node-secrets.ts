import { z } from 'zod';
import { credentialHandoffEnvelopeSchema } from './credential-requests.js';

const id = z.string().min(1);
export const secretPolicySchema = z.enum(['compatible', 'sealed-only']);
export type SecretPolicy = z.infer<typeof secretPolicySchema>;
export const secretEnvelopeSchema = credentialHandoffEnvelopeSchema.extend({
  version:z.literal(2),
  ephemeral_public_key:z.base64().length(44),
  salt:z.base64().length(44),
  nonce:z.base64().length(16),
  ciphertext:z.base64().min(24),
}).strict();
export type SecretEnvelope = z.infer<typeof secretEnvelopeSchema>;

const binding = z.object({key_id:id, node_epoch:z.int().nonnegative(), connection_id:id, challenge:id});
export const credentialTargetSchema = binding.extend({
  mode:z.literal('sealed'), node_id:id, owner_id:id, public_key:z.base64().length(44),
});
export type CredentialTarget = z.infer<typeof credentialTargetSchema>;
export const targetResponseSchema = z.union([credentialTargetSchema,z.object({mode:z.literal('legacy')}).strict()]);
export const submissionSchema = binding.extend({operation_id:id, envelope:secretEnvelopeSchema}).strict();
export type SecretSubmission = z.infer<typeof submissionSchema>;

/** Keep long-lived manifests, ephemeral operations and replies in separate domains. */
export function secretInfo(purpose:string):string {
  return 'crewden/node-secret/v1/' + purpose;
}

/** Bind the validated public input to the current connection and authenticated recipient. */
export function secretAad(purpose:string,target:CredentialTarget,operation_id:string,input:object) {
  const {node_id,owner_id,key_id,node_epoch,connection_id,challenge} = target;
  return {purpose,node_id,owner_id,key_id,node_epoch,connection_id,challenge,operation_id,input};
}
export { channelSecretAad, wechatSetupAad } from './channel-secrets.js';
