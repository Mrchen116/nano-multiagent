import { type AgentDeletionLedger } from './agent-deletion.js';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  FeishuConnection,
  WeChatConnection,
  WeChatLoginCoordinator,
  isWeChatChannelRevokedOnDisk,
  purgeWeChatChannelState,
  type ChannelKey,
} from '@nano/channels';
import {
  type NodeStore,
  type SingleThread,
  type EventInboxStore,
  ManagedEventSources,
  GmailEventSourceDriver,
  ExternalChannels,
  ManagedChannels,
  needsAttention,
  type GlobalAgent,
} from '@nano/personal-assistant';
import { type AgentConfiguration, type GmailEventSourceConfig } from '@nano/product-contracts';
import { createLocalPluginRuntime } from './event-plugin-host.js';
import { bindStageLocalPlugin, gcManagedArtifacts } from './event-plugin-artifacts.js';
import { mergeCliEnvironment } from '@nano/cli-runtime';
import { type NodeConfigurationFile } from './configuration.js';
import { type RelaySession } from './relay-session.js';

interface ChannelOptions {
  home: string;
  env: NodeJS.ProcessEnv;
  config: NodeConfigurationFile;
  agents: AgentConfiguration[];
  store: NodeStore;
  connection: RelaySession;
  channelKey: ChannelKey;
  deletionLedger: AgentDeletionLedger;
  eventInbox: EventInboxStore;
  readonly product: SingleThread;
  readonly globalProduct: GlobalAgent;
  fetchAttachmentBytes?: (url: string, agentId: string) => Promise<{ data: Buffer; mediaType: string; fileName?: string }>;
  admitted<T>(action: () => Promise<T>): Promise<T>;
  reportError(error: unknown): void;
}

/** Bind managed channels and event sources to the same delivery, credentials and retirement state. */
export function createChannelHost(options: ChannelOptions) {
  const { home, env, config, agents, store, channelKey, deletionLedger, eventInbox, fetchAttachmentBytes, admitted, reportError } = options;
  const { relay, im } = options.connection;
  const wechatStateRoot = join(home, 'wechat-state');
  const external = new ExternalChannels(join(home, 'external.sqlite3'), {
    nodeId: config.node.node_id,
    ownerId: config.node.user_id,
    store,
    relay,
    agentName: (id) => agents.find((agent) => agent.agentId === id)?.displayName,
    collaborationScope: (id) => agents.find((agent) => agent.agentId === id)?.collaborationScope ?? 'team',
    ownerOnly: (id) => (agents.find((agent) => agent.agentId === id)?.collaborationScope ?? 'team') !== 'team',
    personalAgent: (id) => !!agents.find((agent) => agent.agentId === id)?.personal,
    globalAgent: (id) => agents.some((agent) => agent.agentId === id && agent.mode === 'global' && !agent.personal),
    personalDelivery: (delivery) => options.globalProduct.externalDelivery(delivery),
    ...(fetchAttachmentBytes ? { fetchAttachmentBytes } : {}),
    onError: (error) => reportError(error),
    runtimeFooter: (provider) =>
      (provider === 'wechat'
        ? config.display?.platforms?.wechat?.runtime_footer?.enabled
        : config.display?.platforms?.feishu?.runtime_footer?.enabled) ??
      config.display?.runtime_footer?.enabled ??
      false,
    attention: (input) => needsAttention(input, agents.find((agent) => agent.agentId === input.agent_id)!),
    receive: (input) =>
      admitted(() =>
        agents.find((agent) => agent.agentId === input.agent_id)?.mode === 'global'
          ? options.globalProduct.receive(input)
          : options.product.receive(input),
      ),
    permission: (payload) => options.product.permission(payload),
    im,
  });
  const managed = new ManagedChannels(join(home, 'channels.sqlite3'), {
    nodeId: config.node.node_id,
    ownerId: config.node.user_id,
    key: channelKey,
    relay,
    hasAgent: (id) => agents.some((agent) => agent.agentId === id),
    retired: (id) => !!deletionLedger.read(id),
    onError: reportError,
    remove: (agentId, provider) => external.remove(agentId, provider),
    onRevoke: (): Promise<void> => wechatLogin.stop(),
    purgeChannel: async ({ channelId, provider }) => {
      if (provider === 'wechat') await purgeWeChatChannelState(wechatStateRoot, channelId);
    },
    create: (channel, secret, callbacks) => {
      if (channel.provider === 'wechat') {
        const connection = new WeChatConnection(
          {
            channelId: channel.channel_id,
            botId: channel.config.bot_id!,
            botToken: secret.bot_token!,
            ownerUserId: channel.config.owner_user_id!,
            baseUrl: channel.config.base_url,
            stateRoot: wechatStateRoot,
            credentialRevision: channel.credential_revision,
            env: mergeCliEnvironment(process.env, env),
          },
          {
            receive: (message) => external.receive(channel.agent_id, message, 'wechat'),
            onError: (error) => reportError(error),
            status: (state) => {
              callbacks.status(state);
              const summary = typeof state === 'string' ? state : `${state.state}:${state.code ?? ''}`;
              process.stderr.write(`WeChat ${channel.agent_id}: ${summary}\n`);
            },
          },
        );
        external.add(channel.agent_id, connection, 'wechat');
        return connection;
      }
      const connection = new FeishuConnection(
        {
          appId: channel.config.app_id!,
          appSecret: secret.app_secret!,
          botOpenId: channel.provider_runtime.bot_open_id,
          ownerOpenId: channel.provider_runtime.owner_open_id,
        },
        {
          receive: (message) => external.receive(channel.agent_id, message, 'feishu'),
          card: (value) => external.card(channel.agent_id, value),
          onError: reportError,
          metadata: callbacks.metadata,
          status: (state) => {
            callbacks.status(state);
            const summary = typeof state === 'string' ? state : `${state.state}:${state.code ?? state.diagnosticsState ?? ''}`;
            process.stderr.write(`Feishu ${channel.agent_id}: ${summary}\n`);
          },
        },
      );
      external.add(channel.agent_id, connection, 'feishu');
      return connection;
    },
  });
  const eventSourceStateRoot = join(home, 'event-source-state');
  const managedEventSources = new ManagedEventSources(join(home, 'event-sources.sqlite3'), {
    nodeId: config.node.node_id,
    ownerId: config.node.user_id,
    key: channelKey,
    relay,
    eventInbox,
    hasAgent: (id) =>
      agents.some((agent) => agent.agentId === id && agent.mode === 'global') && !deletionLedger.read(id),
    isAgentEnabled: (id) => store.lifecycle.allowed(id),
    onError: (error) => reportError(error),
    purgeSource: async ({ agentId, sourceId }) => {
      eventInbox.purgeSource(agentId, sourceId);
      await rm(join(eventSourceStateRoot, sourceId), { recursive: true, force: true });
      const agentHome = agents.find((agent) => agent.agentId === agentId)?.agentHome ?? join(home, 'agents', agentId);
      await gcManagedArtifacts(agentHome, managedEventSources.activeArtifactDigests(agentId)).catch(() => {});
    },
    onEvent: async (source, event) =>
      options.globalProduct.ingestExternalEvent({
        agent_id: source.agent_id,
        source_id: source.source_id,
        source_type: source.source_type,
        source_name: source.display_name,
        scope_generation:
          typeof source.config?.scope_generation === 'number' && Number.isInteger(source.config.scope_generation)
            ? source.config.scope_generation
            : 1,
        external_event_id: event.external_event_id,
        delivery_mode: event.delivery,
        title: event.title,
        summary: event.summary ?? '',
        payload: event.payload,
        occurred_at: event.occurred_at ?? new Date().toISOString(),
      }),
    onPollBatchImmediateWake: (agentId) => options.globalProduct.wakeExternalEventsForAgent(agentId),
    onSourceFailure: (diagnostic) => options.globalProduct.notifyEventSourceFailure(diagnostic.agent_id),
    create: (source, secret, callbacks) => {
      const stateDir = join(eventSourceStateRoot, source.source_id);
      if (source.source_type === 'local_plugin') {
        const agentHome =
          agents.find((agent) => agent.agentId === source.agent_id)?.agentHome
          ?? join(home, 'agents', source.agent_id);
        return createLocalPluginRuntime({
          source,
          secret,
          stateDir,
          agentHome,
          baseEnv: mergeCliEnvironment(process.env, env),
          callbacks,
          onError: (error) => reportError(error),
        });
      }
      if (source.source_type === 'gmail') {
        return new GmailEventSourceDriver({
          sourceId: source.source_id,
          stateDir,
          config: source.config as GmailEventSourceConfig,
          secret,
          oauthTokenUrl: process.env.NANO_GOOGLE_OAUTH_TOKEN_URL || env.NANO_GOOGLE_OAUTH_TOKEN_URL,
          gmailApiBaseUrl: process.env.NANO_GMAIL_API_BASE_URL || env.NANO_GMAIL_API_BASE_URL,
          onStatus: callbacks.status,
          onEmit: callbacks.emit,
        });
      }
      return null;
    },
  });
  const wechatLogin = new WeChatLoginCoordinator({
    env: mergeCliEnvironment(process.env, env),
    resolveLocalCredentials: (channelId, agentId) => {
      const opened = managed.openCachedChannel(channelId, agentId, 'wechat');
      if (!opened || !opened.secret.bot_token) return undefined;
      return {
        bot_token: opened.secret.bot_token,
        bot_id: opened.channel.config.bot_id ?? '',
        owner_user_id: opened.channel.config.owner_user_id ?? '',
        base_url: opened.channel.config.base_url ?? '',
        revoked: isWeChatChannelRevokedOnDisk(wechatStateRoot, channelId, opened.channel.credential_revision),
      };
    },
    listLocalTokens: () =>
      managed
        .listCachedSecrets('wechat')
        .filter(
          (item) =>
            !isWeChatChannelRevokedOnDisk(wechatStateRoot, item.channel.channel_id, item.channel.credential_revision),
        )
        .map((item) => item.secret.bot_token ?? '')
        .filter(Boolean),
  });
  // Disabled local placeholders have no provider identity to enroll.
  managed.seed(
    (config.channels ?? [])
      .filter((channel) => channel.name.startsWith('feishu:') && (channel.enabled !== false || channel.settings.appId))
      .map((channel) => ({
        agentId: channel.name.slice(7),
        enabled: channel.enabled !== false,
        appId: channel.settings.appId!,
        appSecret: channel.settings.appSecret!,
        botOpenId: channel.settings.botOpenId,
        ownerOpenId: channel.settings.ownerOpenId,
      })),
  );

  const stageLocalPlugin = bindStageLocalPlugin(
    (agentId) => agents.find((a) => a.agentId === agentId)?.agentHome ?? join(home, 'agents', agentId),
    mergeCliEnvironment(process.env, env),
  );

  return { external, managed, managedEventSources, stageLocalPlugin, wechatLogin };
}
