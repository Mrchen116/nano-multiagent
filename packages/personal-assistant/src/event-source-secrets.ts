import { eventSecretAad } from '@nano/product-contracts/event-sources';
import type { NodeParams, NodeReply } from '@nano/product-contracts/node-rpc';
import type { ChannelKey } from '@nano/channels';
import type { EventSourceManifest, ManagedEventSourceItem } from '@nano/product-contracts';

export type EventSourceKeyRing = Pick<ChannelKey, 'registration' | 'openEventSource' | 'openSecret' | 'sealSecret'>;

/** Decrypt and validate a managed event source's v1 or v2 sealed secret envelope against its manifest binding. */
export function openEventSourceSecret(
  key: EventSourceKeyRing,
  manifest: EventSourceManifest,
  item: ManagedEventSourceItem,
): Record<string, string> {
  if (!item.secret_envelope) return {};
  const binding = {
    owner_id: manifest.owner_id,
    node_id: manifest.node_id,
    agent_id: item.agent_id,
    source_id: item.source_id,
    source_type: item.source_type,
    secret_revision: item.secret_revision,
  };
  const keyId = key.registration.credential_key_id;
  if (item.secret_key_id && keyId !== item.secret_key_id) throw new Error('Event source key changed');
  if (item.secret_envelope.version === 1) return key.openEventSource(item.secret_envelope, binding);
  if (!item.secret_key_id) throw new Error('Missing event source key');
  const secret = key.openSecret(
    'event-source',
    item.secret_envelope,
    eventSecretAad(binding, keyId, item.config, item.oauth_client_id),
  );
  if (
    !Object.keys(secret).length
    || Object.entries(secret).some(([k, v]) => !k.trim() || k.length > 128 || v.length > 8192)
    || (item.source_type === 'gmail' && (!secret.refresh_token || secret.client_id !== item.oauth_client_id))
  ) {
    throw new Error('Invalid event source secret');
  }
  return secret;
}

/** Re-seal an installed local_plugin's existing secret to a newly confirmed consumer configuration. */
export function resealEventSourceSecret(
  key: EventSourceKeyRing,
  cached: EventSourceManifest | undefined,
  input: NodeParams<'node.event_source.reseal'>,
): NodeReply<'node.event_source.reseal'> {
  const item = cached?.sources.find(s => s.source_id === input.source_id && s.agent_id === input.agent_id);
  if (
    !cached
    || !item?.secret_envelope
    || item.source_type !== 'local_plugin'
    || item.source_revision !== input.source_revision
    || item.secret_revision !== input.secret_revision
    || input.key_id !== key.registration.credential_key_id
  ) {
    return {};
  }
  const secret = openEventSourceSecret(key, cached, item);
  const aad = eventSecretAad(
    {
      owner_id: cached.owner_id,
      node_id: cached.node_id,
      agent_id: item.agent_id,
      source_id: item.source_id,
      source_type: item.source_type,
      secret_revision: item.secret_revision + 1,
    },
    input.key_id,
    input.config,
  );
  return { envelope: key.sealSecret('event-source', secret, aad) };
}

export interface SecretRedactor {
  readonly active: boolean;
  text(value: string): string;
  object<T>(value: T): T;
}

/** Build a redactor that strips raw and URL-encoded secret echoes from untrusted plugin output. */
export function createSecretRedactor(secret: Record<string, string>): SecretRedactor {
  const tokens = Object.values(secret).filter(Boolean).flatMap(v => [v, encodeURIComponent(v)]);
  const redactText = (value: string): string =>
    tokens.reduce(
      (text, token) => (text === token || token.length >= 4 ? text.replaceAll(token, '[redacted]') : text),
      value,
    );
  return {
    active: tokens.length > 0,
    text: redactText,
    object<T>(value: T): T {
      if (tokens.length === 0) return value;
      return JSON.parse(
        JSON.stringify(value, (key, val) => {
          if (key && redactText(key) !== key) return undefined;
          return typeof val === 'string' ? redactText(val) : val;
        }),
      ) as T;
    },
  };
}
