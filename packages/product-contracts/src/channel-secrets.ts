/** Bind persistent credentials to the consumer, independently of transport and runtime epochs. */
export function channelSecretAad(ownerId: string, item: {
  node_id: string; agent_id: string; channel_id: string; provider: string;
  credential_revision: number; credential_key_id: string; config: Record<string, string>;
}) {
  return {
    version: 2, purpose: 'channel', owner_id: ownerId, node_id: item.node_id,
    key_id: item.credential_key_id, agent_id: item.agent_id, channel_id: item.channel_id,
    provider: item.provider, credential_revision: item.credential_revision, config: item.config,
  };
}

/** Bind a one-use PIN or a reissued QR reply to the active setup and exact browser reply key. */
export function wechatSetupAad(item: {
  owner_id: string; node_id: string; key_id: string; agent_id: string;
  channel_id: string; credential_revision: number; reply_public_key: string;
}, setupId: string) {
  const { owner_id,node_id,key_id,agent_id,channel_id,credential_revision,reply_public_key } = item;
  return { owner_id,node_id,key_id,agent_id,channel_id,credential_revision,reply_public_key,setup_id:setupId };
}
