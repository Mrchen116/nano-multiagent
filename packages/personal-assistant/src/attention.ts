import { classifyChatDelivery, type AgentConfiguration, type RelayInput } from '@nano/product-contracts';

/** Determine direct addressing from trusted source facts, including IM mentions and replies. */
export function needsAttention(input: RelayInput, config: Pick<AgentConfiguration, 'agentId'>): boolean {
  const meta = input.metadata;
  if (meta.context_only || meta.personal_delivery === 'observer') return false;
  if (typeof meta.addressed_to_agent === 'boolean') return meta.addressed_to_agent;
  return meta.conversation_type !== 'group' || (Array.isArray(meta.mentioned_agent_ids) && meta.mentioned_agent_ids.includes(config.agentId))
    || meta.reply_to_agent_id === config.agentId;
}

/** Check whether an input represents a 1:1 direct message from the human owner (or bound Feishu/WeChat owner DM). */
export function isOwnerDirectMessage(input: RelayInput, ownerId: string): boolean {
  const meta = input.metadata;
  const direct = meta.conversation_type === 'direct' && meta.personal_delivery !== 'observer' && !meta.pa_observation;
  return typeof meta.owner_direct === 'boolean' ? meta.owner_direct
    : direct && input.message.sender_type === 'user' && !input.message.pa_agent_id
      && ((meta.channel === 'feishu' || meta.channel === 'wechat') ? meta.owner_user_id === ownerId : input.message.sender_user_id === ownerId);
}

/** Select a chat's admission and timing independently from command or publication authority. */
export function chatDelivery(input: RelayInput, config: AgentConfiguration, ownerId: string) {
  const meta = input.metadata;
  const direct = meta.conversation_type === 'direct' && meta.personal_delivery !== 'observer' && !meta.pa_observation;
  const ownerDirect = isOwnerDirectMessage(input, ownerId);
  const ownerInternal = meta.owner_internal === true;
  const ownerObserved = !!config.personal && meta.personal_delivery === 'observer';
  // A followed topic can wake an observer without turning observed text into an instruction.
  const addressedTopic = typeof meta.thread_root_message_id === 'string' && meta.addressed_to_agent === true;
  return classifyChatDelivery(config.collaborationScope, {
    ownerDirect,
    ownerInternal,
    projectAllowed: meta.project_allowed === true,
    ownerObserved,
    directToAgent: direct,
    addressedToAgent: addressedTopic || needsAttention(input, config),
    // Coalesce only the owner-addressed wake. Keep the actual recipient in Inbox.
    addressedToOwner: !!config.personal && meta.addressed_to_owner === true
      && !(ownerObserved && meta.personal_owner_recently_active === true),
    contextOnly: !!meta.context_only && !addressedTopic,
  });
}

/** Read a command after or before the host-resolved mention of this input's target Agent. */
export function controlText(input: RelayInput): string {
  // A represented message is conversation input, never a fresh human control command.
  if (input.message.pa_agent_id) return '';
  if (input.message.sender_type === 'system') return '';
  const text = input.message.content.trim();
  const selfUserId = input.participants?.find(member => member.type === 'agent' && member.id === input.agent_id)?.user_id
    ?? (typeof input.metadata.agent_user_id === 'string' && input.metadata.agent_user_id ? input.metadata.agent_user_id : undefined);
  const mentionedAgents = Array.isArray(input.metadata.explicit_mentioned_agent_ids)
    ? input.metadata.explicit_mentioned_agent_ids
    : Array.isArray(input.metadata.mentioned_agent_ids) ? input.metadata.mentioned_agent_ids : undefined;
  const isSelfXmlMention = (targetId: string, remaining: string): boolean => {
    if (selfUserId) return targetId === selfUserId;
    return !input.participants && !/<mention\b/.test(remaining) && (
      (mentionedAgents?.length === 1 && mentionedAgents[0] === input.agent_id)
      || (!mentionedAgents && input.metadata.addressed_to_agent === true && !input.message.reply_to && !input.message.interaction_reply)
    );
  };

  const leadingXml = /^<mention type="user" target_id="([^"<>]+)"\s*\/>\s*/.exec(text);
  if (leadingXml) {
    const rest = text.slice(leadingXml[0].length);
    return isSelfXmlMention(leadingXml[1]!, rest) ? rest.trim() : text;
  }

  const trailingStopXml = /^\/stop\s*<mention type="user" target_id="([^"<>]+)"\s*\/>$/.exec(text);
  if (trailingStopXml) {
    return isSelfXmlMention(trailingStopXml[1]!, '/stop') ? '/stop' : text;
  }

  if (input.metadata.channel === 'feishu') {
    const botMentions = Array.isArray(input.metadata.bot_mentions)
      ? input.metadata.bot_mentions
        .filter((token): token is string => typeof token === 'string' && token.startsWith('@') && token.length > 1)
        .sort((a, b) => b.length - a.length)
      : [];
    for (const token of botMentions) {
      if (text.startsWith(token)) {
        const after = text.slice(token.length);
        if (!after || /^\s/.test(after)) return after.trim();
      }
      if (text.endsWith(token)) {
        const before = text.slice(0, text.length - token.length);
        if (before === '/stop' || /^\/stop\s+$/.test(before)) return '/stop';
      }
    }
    const soleFeishuBotMention = botMentions.length === 0 && (
      input.metadata.sole_bot_mention === true
      || (mentionedAgents?.length === 1 && mentionedAgents[0] === input.agent_id && !input.metadata.mentioned_owner)
    );
    if (soleFeishuBotMention) {
      const leadingPlain = /^@\S+\s+(\/[\s\S]*)$/.exec(text);
      if (leadingPlain) return leadingPlain[1]!.trim();
      if (/^\/stop\s+@\S+$/.test(text)) return '/stop';
    }
  }

  return text;
}

/** Return the original send instant when it is known for this channel. */
export function sourceInstant(input: RelayInput): number | undefined {
  const meta=input.metadata;
  const external=(meta.channel==='feishu' || meta.channel==='wechat' || (!meta.channel && meta.trigger_source!=='im' && input.conversation_id.startsWith('external:')))
    && input.message.sender_type === 'user';
  const value='provider_source_time' in meta ? meta.provider_source_time
    : external ? Number(meta.source_timestamp) : input.message.created_at;
  if(typeof value!=='string' && typeof value!=='number')return;
  const time=typeof value==='number'?value:Date.parse(value);
  if(Number.isSafeInteger(time) && (!external || time>0) && !Number.isNaN(new Date(time).getTime()))return time;
}
