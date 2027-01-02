import { chatRelayHttp } from '@nano/product-contracts/im-chat-http';
import { mediaHttp } from '@nano/product-contracts/im-media-http';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, extname, isAbsolute } from 'node:path';
import type { FeishuConfiguration, FeishuMessage, FeishuOutboundFile, ProtocolFrame, WeChatInboundMessage } from '@nano/channels';
import { FeishuFileValidationError, FeishuPermissionError, RelayDeliveryError } from '@nano/channels';
import {
  decodeAgentPublication,
  decodeChatStream,
  formatLocalTime,
  isRasterImageMime,
  nativeAttachmentMimeType,
  type ChatAttachment,
  type ChatStreamFact,
  type RelayInput,
  type TaskCardRef,
} from '@nano/product-contracts';
import {
  ExternalStore,
  type ExternalChat,
  type ExternalInbound,
  type ExternalOutput,
  type ExternalProvider,
  type ExternalStoredMessage,
} from './external-store.js';
import { controlText } from './attention.js';
import { NodeStore } from './store.js';

const WINDOWS_DEVICE_NAMESPACE_RE = /^[\\/]{2}\.[\\/]/;
const WINDOWS_NT_PREFIX_RE = /^[\\/]{2}\?[\\/]/;
const WINDOWS_VERBATIM_DRIVE_RE = /^\\\\\?\\[A-Za-z]:\\.+/;
const WINDOWS_VERBATIM_UNC_RE = /^\\\\\?\\UNC\\[^\\/]+\\([^\\/]+)\\.+/i;
const WINDOWS_UNC_SHARE_RE = /^[\\/]{2}[^\\/]+[\\/]+([^\\/]+)(?:[\\/]|$)/;
const WINDOWS_BLOCKED_SHARES_RE = /^(?:pipe|mailslot)$/i;
const WINDOWS_RESERVED_DEVICE_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** Reject Windows device/named-pipe paths before `open()` where `O_NONBLOCK` is unavailable.
 *
 * Args:
 *   filePath: Absolute local path supplied for outbound external media/file staging.
 *   platform: Platform override for deterministic cross-platform tests.
 * Returns:
 *   The validated path when it does not target a Windows device, mailslot, or named pipe.
 */
export function assertSafeLocalOutboundPath(filePath: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32') return filePath;
  if (WINDOWS_DEVICE_NAMESPACE_RE.test(filePath)) {
    throw new Error('Use a regular local file path, not a Windows device or named pipe');
  }
  if (WINDOWS_NT_PREFIX_RE.test(filePath)) {
    const uncMatch = WINDOWS_VERBATIM_UNC_RE.exec(filePath);
    if (uncMatch) {
      if (WINDOWS_BLOCKED_SHARES_RE.test(uncMatch[1]!)) {
        throw new Error('Use a regular local file path, not a Windows device or named pipe');
      }
    } else if (!WINDOWS_VERBATIM_DRIVE_RE.test(filePath)) {
      throw new Error('Use a regular local file path, not a Windows device or named pipe');
    }
  } else {
    const uncShare = WINDOWS_UNC_SHARE_RE.exec(filePath)?.[1];
    if (uncShare && WINDOWS_BLOCKED_SHARES_RE.test(uncShare)) {
      throw new Error('Use a regular local file path, not a Windows device or named pipe');
    }
  }
  const withoutVerbatim = filePath.replace(/^\\\\\?\\(?:UNC\\)?/i, '');
  const normalized = withoutVerbatim.replace(/\\/g, '/');
  const leaf = normalized.split('/').filter(Boolean).at(-1) ?? '';
  const withoutStream = leaf.split(':')[0] ?? '';
  const firstSegment = (withoutStream.split('.')[0] ?? '').trim();
  if (WINDOWS_RESERVED_DEVICE_RE.test(firstSegment)) {
    throw new Error('Use a regular local file path, not a Windows reserved device name');
  }
  return filePath;
}

type CompletedMessage = Extract<ChatStreamFact, { kind: 'message_completed' }>;

interface Connection {
  supportsReactions?: boolean;
  supportsCards?: boolean;
  config: Pick<FeishuConfiguration, 'appId' | 'botOpenId' | 'ownerOpenId'>;
  send(
    chatId: string,
    text: string,
    operationId: string,
    card?: Record<string, unknown>,
    images?: { data: Buffer; mediaType: string }[],
    files?: FeishuOutboundFile[],
  ): Promise<string>;
  setTyping?(chatId: string, active: boolean): Promise<void> | void;
  reaction(messageId: string, reactionId?: string, emoji?: string): Promise<string | undefined>;
  quotedSender?(chatId: string, messageId: string): Promise<string | undefined>;
  image(messageId: string, key: string): Promise<{ data: Buffer; mediaType: string }>;
  file?(messageId: string, key: string): Promise<{ data: Buffer; mediaType: string }>;
  updateCard(messageId: string, card: Record<string, unknown>): Promise<void>;
}

export interface VerifiedExternalAttachment {
  url: string;
  sha256?: string;
  content_type: string;
  file_name: string;
  isImage: boolean;
  /** Set only when IM server classified destination as owner_private after a local owner_recipient miss. */
  ownerPrivateFallback?: boolean;
}

export interface ApprovedPublication {
  content:string;
  transport:{kind:string;destination:{app_id?:string;bot_id?:string;chat_id:string;source_id:string}};
  attachment_snapshots: Array<VerifiedExternalAttachment & {image?:boolean}>;
}
type DispatchOptions={bypassPersonalReview?:boolean;approved?:ApprovedPublication};

export interface ExternalDelivery {
  provider: ExternalProvider;
  agentId: string;
  target: string;
  shadowId?: string;
  appId: string;
  sourceId: string;
  chatId: string;
  text: string;
  card?: Record<string, unknown>;
  attachments?: Array<ChatAttachment & { local_path?: string }>;
  taskCards?: TaskCardRef[];
  operationId: string;
  incidentRef?: string;
  dispatch(
    text: string,
    card?: Record<string, unknown>,
    verifiedAttachments?: VerifiedExternalAttachment[],
  ): Promise<string>;
}

export type ResolvedExternalAttachment =
  | { source: 'staged'; data: Buffer; mediaType: string; fileName?: string }
  | { source: 'mirrored'; canonicalUrl: string; mediaType: string; fileName?: string };

interface Options {
  nodeId: string;
  ownerId: string;
  store: NodeStore;
  runtimeFooter?: boolean | ((provider: ExternalProvider) => boolean);
  agentName?(agentId: string): string | undefined;
  personalAgent?(agentId: string): boolean;
  globalAgent?(agentId: string): boolean;
  personalDelivery?(delivery: ExternalDelivery): Promise<string | undefined>;
  fetchAttachmentBytes?(url: string, agentId: string): Promise<{ data: Buffer; mediaType: string; fileName?: string }>;
  collaborationScope?(agentId: string): 'team' | 'project' | 'owner_only' | undefined;
  ownerOnly?(agentId: string): boolean;
  attention?(input: RelayInput): boolean;
  relay: { readonly ready: boolean; request(type: string, payload: Record<string, unknown>, options?: {priority?:'control'|'normal'; timeoutMs?:number}): Promise<ProtocolFrame> };
  im(path: string, options?: RequestInit): Promise<unknown>;
  receive(input: RelayInput): Promise<void>;
  permission(payload: Record<string, unknown>): Promise<void>;
  onError(error: unknown): void;
}

const PROVIDERS: readonly ExternalProvider[] = ['feishu', 'wechat'];

function chatProvider(chat: Pick<ExternalChat, 'provider' | 'sourceId'>): ExternalProvider {
  if (chat.provider === 'wechat' || chat.sourceId.startsWith('wechat:')) return 'wechat';
  return 'feishu';
}

function connKey(provider: ExternalProvider, agentId: string): string {
  return `${provider}:${agentId}`;
}

/** Platform execution continues offline; IM catches up from its own durable projection outbox. */
export class ExternalChannels {
  private readonly state: ExternalStore;
  private readonly connections = new Map<string, Connection>();
  private readonly restrictionEpoch = new Map<string, number>();
  private readonly admissions = new Map<string, Promise<void>>();
  private readonly recovering = new Map<string, Promise<void>>();
  private readonly retry = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly retryDelay = new Map<string, number>();
  private stopping = false;
  private readonly dispatches = new Map<string, Promise<ChatAttachment[] | undefined>>();
  private flushing?: Promise<void>;
  private flushAgain = false;

  constructor(path: string, private readonly options: Options) {
    this.state = new ExternalStore(path);
    const relay = options.relay;
    const im = options.im;
    this.options = {
      ...options,
      relay: {
        get ready() { return relay.ready; },
        request: (type, payload, requestOptions) => {
          const admitted = type === 'node.delivery_receipt' ? payload : options.store.executionPayload(payload);
          return requestOptions ? relay.request(type, admitted, requestOptions) : relay.request(type, admitted);
        },
      },
      im: (path, request) => {
        const identity = options.store.lifecycle.current();
        if (!identity) return im(path, request);
        const revision = options.store.lifecycle.assert(identity.agentId, identity.revision);
        const headers = new Headers(request?.headers);
        headers.set('x-agent-lifecycle-revision', String(revision));
        let body = request?.body;
        if (typeof body === 'string' && headers.get('content-type') === 'application/json') {
          body = JSON.stringify({ ...JSON.parse(body), lifecycle_revision: revision });
        }
        return im(path, { ...request, headers, body });
      },
    };
  }

  historyConversation(agentId: string, source: string, chatId: string): string | undefined {
    if (source !== 'feishu' && source !== 'wechat') return;
    return this.state.chatForSource(agentId, chatId)?.id;
  }

  get ready() { return this.options.relay.ready; }

  add(agentId: string, connection: Connection, provider: ExternalProvider = 'feishu'): void {
    this.connections.set(connKey(provider, agentId), {
      supportsReactions: connection.supportsReactions,
      supportsCards: connection.supportsCards,
      config: connection.config,
      send: (...args) => { this.options.store.lifecycle.assert(agentId); return connection.send(...args); },
      setTyping: connection.setTyping
        ? (...args) => { this.options.store.lifecycle.assert(agentId); return connection.setTyping!(...args); }
        : undefined,
      reaction: (...args) => { this.options.store.lifecycle.assert(agentId); return connection.reaction(...args); },
      quotedSender: connection.quotedSender
        ? (...args) => { this.options.store.lifecycle.assert(agentId); return connection.quotedSender!(...args); }
        : undefined,
      image: (...args) => { this.options.store.lifecycle.assert(agentId); return connection.image(...args); },
      ...(connection.file ? { file: (...args: Parameters<NonNullable<Connection['file']>>) => { this.options.store.lifecycle.assert(agentId); return connection.file!(...args); } } : {}),
      updateCard: (...args) => { this.options.store.lifecycle.assert(agentId); return connection.updateCard(...args); },
    });
  }

  remove(agentId: string, provider?: ExternalProvider): void {
    if (provider) {
      this.connections.delete(connKey(provider, agentId));
      return;
    }
    for (const p of PROVIDERS) this.connections.delete(connKey(p, agentId));
  }

  /** Cancel active external approvals and transient recovery timers when an Agent is disabled. */
  cancelAgent(agentId: string): void {
    clearTimeout(this.retry.get(agentId));
    this.retry.delete(agentId);
    this.retryDelay.delete(agentId);
    this.state.closeApprovalsForAgent(agentId);
    for (const chat of this.state.chats()) {
      if (chat.agentId === agentId) {
        void this.stopTyping(chat).catch(this.options.onError);
      }
    }
  }

  /** Purge local copies without contacting the external platform. */
  purgeAgent(agentId: string): void {
    this.cancelAgent(agentId);
    this.remove(agentId);
    this.state.purgeAgent(agentId);
  }

  available(agentId: string, provider?: ExternalProvider): boolean {
    if (provider) return this.connections.has(connKey(provider, agentId));
    return PROVIDERS.some(p => this.connections.has(connKey(p, agentId)));
  }

  /** A replacement App/Bot cannot resume a conversation owned by its predecessor. */
  canRecoverConversation(agentId: string, conversationId: string): boolean {
    const chat = this.state.chatById(conversationId);
    if (!chat || chat.agentId !== agentId) return false;
    const provider = chatProvider(chat);
    const connection = this.connections.get(connKey(provider, agentId));
    return !!connection && chat.appId === connection.config.appId;
  }

  receive(
    agentId: string,
    message: FeishuMessage | WeChatInboundMessage,
    provider: ExternalProvider = 'feishu',
  ): Promise<void> {
    const connection = this.connections.get(connKey(provider, agentId));
    const app = connection?.config.appId;
    if (!app) throw new Error('No channel for Agent');
    const eventKey = provider === 'feishu'
      ? `external:${agentId}:${app}:${message.messageId}`
      : `external:${agentId}:${provider}:${app}:${message.messageId}`;
    const previous = this.state.inbound(eventKey);
    if (previous) {
      this.options.store.lifecycle.assert(agentId, previous.input.lifecycle_revision ?? 1);
      return this.admitOnce(previous.id);
    }
    return this.receiveNew(agentId, message, provider, this.options.store.lifecycle.assert(agentId));
  }

  private async receiveNew(
    agentId: string,
    rawMessage: FeishuMessage | WeChatInboundMessage,
    provider: ExternalProvider,
    revision: number,
  ): Promise<void> {
    const connection = this.connections.get(connKey(provider, agentId));
    if (!connection) throw new Error('No channel for Agent');
    const appId = connection.config.appId;
    const sourceId = `${provider}:${appId}:${rawMessage.isGroup ? `group:${rawMessage.chatId}` : `dm:${rawMessage.senderId}`}`;
    const id = `external:${agentId}:${sourceId}`;
    const eventId = provider === 'feishu'
      ? `external:${agentId}:${appId}:${rawMessage.messageId}`
      : `external:${agentId}:${provider}:${appId}:${rawMessage.messageId}`;
    const active = this.admissions.get(eventId);
    if (active) return active;

    const previous = this.state.chat(id);
    this.state.saveChat({
      id,
      agentId,
      appId,
      chatId: rawMessage.chatId,
      sourceId,
      isGroup: rawMessage.isGroup,
      ...previous,
      provider,
      ...('chatName' in rawMessage && rawMessage.chatName ? { name: rawMessage.chatName } : {}),
    });

    // Persist inline binary parts (e.g. WeChat decrypted images/files) before stripping Buffer fields for SQLite JSON.
    for (const part of rawMessage.parts) {
      if (part.type === 'image' && 'data' in part && Buffer.isBuffer(part.data)) {
        const url = `${eventId}:${part.key}`;
        if (!this.state.imageMeta(url, agentId)) {
          this.state.saveImage(url, agentId, part.data, part.mediaType, 'fileName' in part ? part.fileName : undefined, eventId);
        }
      } else if (part.type === 'file' && 'data' in part && Buffer.isBuffer(part.data)) {
        const url = `${eventId}:${part.key}`;
        if (!this.state.imageMeta(url, agentId)) {
          this.state.saveImage(url, agentId, part.data, part.mediaType, part.fileName, eventId);
        }
      }
    }

    const storedMessage: ExternalStoredMessage = {
      messageId: rawMessage.messageId,
      chatId: rawMessage.chatId,
      senderId: rawMessage.senderId,
      isGroup: rawMessage.isGroup,
      mentioned: rawMessage.mentioned,
      time: rawMessage.time,
      ...('parentId' in rawMessage && rawMessage.parentId ? { parentId: rawMessage.parentId } : {}),
      ...('mentionIds' in rawMessage && rawMessage.mentionIds ? { mentionIds: rawMessage.mentionIds } : {}),
      ...('botMentions' in rawMessage && rawMessage.botMentions?.length ? { botMentions: rawMessage.botMentions } : {}),
      ...('senderName' in rawMessage && rawMessage.senderName ? { senderName: rawMessage.senderName } : {}),
      ...('chatName' in rawMessage && rawMessage.chatName ? { chatName: rawMessage.chatName } : {}),
      ...('contextOnly' in rawMessage && rawMessage.contextOnly ? { contextOnly: rawMessage.contextOnly } : {}),
      parts: rawMessage.parts.map(part => {
        if (part.type === 'text') return { type: 'text', text: part.text };
        if (part.type === 'image') {
          return { type: 'image', key: part.key, ...('fileName' in part && part.fileName ? { fileName: part.fileName } : {}) };
        }
        return {
          type: 'file',
          key: part.key,
          fileName: part.fileName,
          ...('mediaType' in part && part.mediaType ? { mediaType: part.mediaType } : {}),
        };
      }),
    };

    const text = storedMessage.parts
      .filter(part => part.type === 'text')
      .map(part => part.text)
      .join(provider === 'wechat' ? '\n\n' : '');
    const attachments = storedMessage.parts
      .filter((part): part is Extract<typeof part, { type: 'image' | 'file' }> => part.type === 'image' || part.type === 'file')
      .map(part => ({
        url: `${eventId}:${part.key}`,
        content_type: part.type === 'file' ? (part.mediaType ?? 'application/octet-stream') : 'image/png',
        file_name: part.type === 'file' ? part.fileName : (part.fileName ?? part.key),
      }));

    const ownerDirect = !storedMessage.isGroup && storedMessage.senderId === connection.config.ownerOpenId;
    const epoch = this.restrictionEpoch.get(agentId);
    const nonTeamAtArrival = this.isNonTeamScope(agentId);

    let quoted: string | undefined;
    if (storedMessage.parentId && !storedMessage.contextOnly) {
      const parentKey = provider === 'feishu'
        ? `external:${agentId}:${appId}:${storedMessage.parentId}`
        : `external:${agentId}:${provider}:${appId}:${storedMessage.parentId}`;
      const original = this.state.inbound(parentKey);
      if (original?.chatId === id) quoted = original.message.senderId;
      else if (this.state.sentInChat(id, storedMessage.parentId)) quoted = connection.config.botOpenId;
      else {
        try { quoted = await connection.quotedSender?.(storedMessage.chatId, storedMessage.parentId); }
        catch (error) { this.options.onError(error); }
      }
    }
    const repliedToBot = !!quoted && quoted === connection.config.botOpenId;
    const addressedToOwner = !!connection.config.ownerOpenId
      && storedMessage.senderId !== connection.config.ownerOpenId
      && (storedMessage.mentionIds?.includes(connection.config.ownerOpenId) || quoted === connection.config.ownerOpenId);

    const instant = /^\d+$/.test(storedMessage.time) ? Number(storedMessage.time) : NaN;
    const time = Number.isSafeInteger(instant) && instant > 0 && instant <= 8.64e15 ? new Date(instant).toISOString() : null;

    const soleBotMention = storedMessage.mentioned
      && (!storedMessage.mentionIds?.length || storedMessage.mentionIds.every(memberId => memberId === connection.config.botOpenId));

    let input: RelayInput = {
      lifecycle_revision: revision,
      relay_task_id: eventId,
      idempotency_key: eventId,
      agent_id: agentId,
      conversation_id: id,
      metadata: {
        conversation_type: storedMessage.isGroup ? 'group' : 'direct',
        mentioned_agent_ids: storedMessage.mentioned ? [agentId] : [],
        owner_direct: ownerDirect,
        addressed_to_agent: !storedMessage.isGroup || storedMessage.mentioned || repliedToBot,
        replied_to_owner: !!quoted && quoted === connection.config.ownerOpenId,
        addressed_to_owner: !!addressedToOwner,
        explicit_mentioned_agent_ids: storedMessage.mentioned ? [agentId] : [],
        ...(storedMessage.botMentions?.length ? { bot_mentions: storedMessage.botMentions } : {}),
        ...(soleBotMention ? { sole_bot_mention: true } : {}),
        ...(repliedToBot ? { reply_to_agent_id: agentId } : {}),
        provider_source_time: time,
        mentioned_owner: (storedMessage.mentionIds ?? []).includes(connection.config.ownerOpenId ?? ''),
        scope_skipped: !ownerDirect && (nonTeamAtArrival || this.restrictionEpoch.get(agentId) !== epoch || this.isNonTeamScope(agentId)),
        external_reply: eventId,
        source_timestamp: storedMessage.time,
        channel: provider,
        sender_display_name: storedMessage.senderName,
        ...(storedMessage.contextOnly ? { context_only: true } : {}),
        ...(storedMessage.senderId === connection.config.ownerOpenId ? { owner_user_id: this.options.ownerId } : {}),
        content_parts: storedMessage.parts.map(part =>
          part.type === 'text'
            ? part
            : { type: part.type === 'image' ? 'image' : 'attachment', url: `${eventId}:${part.key}` },
        ),
      },
      message: {
        id: eventId,
        content: text,
        sender_type: 'user',
        sender_user_id: storedMessage.senderId,
        attachments,
        created_at: time ?? new Date().toISOString(),
        ...(storedMessage.senderId === connection.config.ownerOpenId && this.options.store.ownerTimezone
          ? { timezone: this.options.store.ownerTimezone }
          : {}),
      },
    };

    if ((connection.supportsReactions !== false || ownerDirect) && this.options.globalAgent?.(agentId) && this.attention(input, storedMessage)) {
      input.metadata.agent_receipt = true;
    }

    const trimmedControl = controlText(input);
    const authorizedGroupControl = !input.metadata.scope_skipped
      && storedMessage.mentioned
      && (!connection.config.ownerOpenId || storedMessage.senderId === connection.config.ownerOpenId);
    if ((ownerDirect || authorizedGroupControl) && (trimmedControl === '/stop' || trimmedControl === '/new')) {
      this.state.closeApprovalsForChat(id);
    }

    const isPlainSingleWeChat = provider === 'wechat'
      && ownerDirect
      && !this.options.personalAgent?.(agentId)
      && !this.options.globalAgent?.(agentId)
      && 'plainSingleText' in rawMessage
      && rawMessage.plainSingleText === true;
    const approvalCmd = isPlainSingleWeChat ? parseWeChatApprovalCommand(text) : undefined;
    const activeApproval = approvalCmd ? this.state.latestActiveApprovalForChat(id) : undefined;

    if (approvalCmd && activeApproval) {
      // Mirror the owner's reply to the IM shadow conversation without starting a model turn.
      input.metadata.scope_skipped = true;
      input = this.options.store.admitInput(input);
      this.state.saveInbound(eventId, id, storedMessage, input);
      await this.admitOnce(eventId);

      if (activeApproval.settled) {
        await connection.send(
          rawMessage.chatId,
          '该工具审批已处理，无需重复确认。',
          `approval-dup:${rawMessage.messageId}`,
        ).catch(this.options.onError);
        return;
      }

      const approvalOutput = this.state.output(activeApproval.outputId);
      this.state.settleApproval(activeApproval.requestId, 'wechat');
      await this.options.permission({
        request_id: activeApproval.requestId,
        decision: approvalCmd.decision,
        ...(approvalCmd.reason ? { reason: approvalCmd.reason } : {}),
        agent_id: agentId,
        lifecycle_revision: approvalOutput?.lifecycle_revision ?? revision,
      });
      await connection.send(
        rawMessage.chatId,
        approvalCmd.decision === 'allow_once' ? '已允许本次工具操作，继续执行中。' : '已拒绝本次工具操作。',
        `approval-ack:${activeApproval.requestId}`,
      ).catch(this.options.onError);
      return;
    }

    input = this.options.store.admitInput(input);
    this.state.saveInbound(eventId, id, storedMessage, input);
    return this.admitOnce(eventId);
  }

  private admitOnce(id: string): Promise<void> {
    const active = this.admissions.get(id);
    if (active) return active;
    const task = this.admit(id).finally(() => this.admissions.delete(id));
    this.admissions.set(id, task);
    return task;
  }

  private async admit(id: string) {
    const row = this.state.inbound(id)!;
    if (row.accepted) return;
    if (!this.options.store.lifecycle.allowed(row.input.agent_id, row.input.lifecycle_revision ?? 1)) return;
    return this.options.store.lifecycle.run(row.input.agent_id, row.input.lifecycle_revision ?? 1, () => this.admitInput(row));
  }

  private attention(input: RelayInput, message: ExternalStoredMessage): boolean {
    return !input.metadata.scope_skipped && !message.contextOnly && (this.options.attention?.(input) ?? (!message.isGroup || message.mentioned));
  }

  private async admitInput(row: ExternalInbound) {
    const id = row.id;
    const chat = this.state.chat(row.chatId)!;
    const provider = chatProvider(chat);
    const connection = this.connections.get(connKey(provider, chat.agentId));
    if (!connection) throw new Error('External connection is unavailable');

    if (connection.supportsReactions !== false && !row.reaction && !row.input.metadata.agent_receipt && this.attention(row.input, row.message)) {
      try {
        const reaction = await connection.reaction(row.message.messageId);
        if (reaction) this.state.reaction(id, reaction);
      } catch (error) {
        this.options.onError(error);
      }
    }
    if (connection.setTyping && !row.input.metadata.scope_skipped && !row.message.contextOnly) {
      void Promise.resolve(connection.setTyping(chat.chatId, true)).catch(this.options.onError);
    }

    // Refresh scope_skipped before downloading any external media so skipped messages never leak errors or waste bandwidth.
    if (this.state.inbound(id)?.input.metadata.scope_skipped) row.input.metadata.scope_skipped = true;
    const scopeSkipped = Boolean(row.input.metadata.scope_skipped);
    const contextOnly = Boolean(row.message.contextOnly);
    const backgroundGroupMessage = Boolean(
      contextOnly || (row.message.isGroup && row.input.metadata.addressed_to_agent === false),
    );
    let skippedOrDegradedMedia = false;

    // Persist actual image/file bytes before admitting the input so restart never changes its content.
    for (const part of row.message.parts) {
      if (part.type === 'image') {
        const url = `${id}:${part.key}`;
        if (this.state.imageMeta(url, chat.agentId)) continue;
        if (scopeSkipped) {
          skippedOrDegradedMedia = true;
          continue;
        }
        try {
          const image = await connection.image(row.message.messageId, part.key);
          this.state.saveImage(url, chat.agentId, image.data, image.mediaType, part.fileName, id);
        } catch (error) {
          const deterministicMessage = formatDeterministicInboundMediaError(error, 'image', part.fileName);
          if (!deterministicMessage) throw error;
          if (backgroundGroupMessage) {
            // Historical or unmentioned group images that fail deterministically degrade quietly without spamming the group or dropping text context.
            skippedOrDegradedMedia = true;
            this.options.onError(error);
            continue;
          }
          await this.reportInboundMediaFailure(row, chat, deterministicMessage);
          return;
        }
      } else if (part.type === 'file') {
        const url = `${id}:${part.key}`;
        if (this.state.imageMeta(url, chat.agentId)) continue;
        if (scopeSkipped || contextOnly || !connection.file) {
          skippedOrDegradedMedia = true;
          continue;
        }
        try {
          const downloaded = await connection.file(row.message.messageId, part.key);
          let resolvedMime = downloaded.mediaType && downloaded.mediaType !== 'application/octet-stream'
            ? downloaded.mediaType
            : nativeAttachmentMimeType(extname(part.fileName));
          if (isRasterImageMime(resolvedMime) && (downloaded.data.length > 10 * 1024 * 1024 || !inspectRasterImageBuffer(downloaded.data))) {
            resolvedMime = 'application/octet-stream';
          }
          this.state.saveImage(url, chat.agentId, downloaded.data, resolvedMime, part.fileName, id);
        } catch (error) {
          const deterministicMessage = formatDeterministicInboundMediaError(error, 'file', part.fileName);
          if (!deterministicMessage) throw error;
          if (backgroundGroupMessage) {
            // Unmentioned group files that fail deterministically degrade quietly without spamming the group.
            skippedOrDegradedMedia = true;
            this.options.onError(error);
            continue;
          }
          await this.reportInboundMediaFailure(row, chat, deterministicMessage);
          return;
        }
      }
    }
    row.input.message.attachments = row.input.message.attachments.filter(attachment => {
      const meta = this.state.imageMeta(attachment.url, chat.agentId);
      if (!meta) return false;
      attachment.content_type = meta.mediaType;
      return true;
    });
    const retainedAttachmentUrls = new Set(row.input.message.attachments.map(attachment => attachment.url));
    if (Array.isArray(row.input.metadata.content_parts)) {
      const retainedParts = (row.input.metadata.content_parts as Array<{ type: string; text?: string; url?: string }>)
        .filter(part => part.type === 'text' || (typeof part.url === 'string' && retainedAttachmentUrls.has(part.url)));
      if (retainedParts.length) {
        row.input.metadata.content_parts = retainedParts;
      } else {
        delete row.input.metadata.content_parts;
      }
    }
    this.options.store.lifecycle.assert(chat.agentId);
    if (this.state.inbound(id)?.input.metadata.scope_skipped) row.input.metadata.scope_skipped = true;
    if (skippedOrDegradedMedia && !row.input.message.content.trim() && row.input.message.attachments.length === 0) {
      // No text or downloadable attachment survived skip/degradation; mirror a readable placeholder without waking PA or feeding an empty turn.
      row.input.metadata.scope_skipped = true;
    }
    this.state.updateInput(id, row.message, row.input);

    if (this.options.personalAgent?.(chat.agentId)) {
      if (!this.ready) throw new Error('Personal source authority requires the center');
      // The durable IM source event is the PA's sole ingress; output projection is independent.
      await this.mirrorInput(row);
    } else if (!row.input.metadata.scope_skipped) {
      await this.options.receive(row.input);
    }
    this.state.accept(id);
    this.state.releaseInboundBlobsForInbound(id);
    void this.flush().catch(this.options.onError);
  }

  /** Resolve an Agent-owned external attachment into local staged bytes or its mirrored canonical IM URL.
   *
   * Args:
   *   url: External attachment identifier (`external:<agentId>:...`).
   *   agentId: Requesting Agent identity checked against `ExternalStore` ownership.
   * Returns:
   *   Staged bytes before IM mirroring completes, or the canonical `/im/v1/conversations/...` URL afterward.
   */
  resolveAttachment(url: string, agentId: string): ResolvedExternalAttachment {
    const record = this.state.attachmentRecord(url, agentId);
    if (!record) throw new Error('Image is outside the authenticated external input');
    if (record.source === 'mirrored') {
      return {
        source: 'mirrored',
        canonicalUrl: record.canonicalUrl,
        mediaType: record.mediaType,
        ...(record.fileName ? { fileName: record.fileName } : {}),
      };
    }
    return {
      source: 'staged',
      data: record.data,
      mediaType: record.mediaType,
      ...(record.fileName ? { fileName: record.fileName } : {}),
    };
  }

  image(url: string, agentId: string): { data: Buffer; mediaType: string } {
    const image = this.state.image(url, agentId);
    if (!image) throw new Error('Image is outside the authenticated external input');
    return image;
  }

  attachment(url: string, agentId: string): { data: Buffer; mediaType: string; fileName?: string } {
    const item = this.state.image(url, agentId);
    if (!item) throw new Error('Image is outside the authenticated external input');
    return {
      data: item.data,
      mediaType: item.mediaType,
      ...(item.fileName ? { fileName: item.fileName } : {}),
    };
  }

  /** Stages a validated local raster image (`1B..10 MiB`, `<= 4096x4096`) in `ExternalStore` for offline-capable external delivery and later IM shadow upload. */
  async stageOutboundImage(input: {
    agentId: string;
    conversationId: string;
    operationId: string;
    index: number;
    path: string;
    lifecycleRevision: number;
    signal: AbortSignal;
  }): Promise<ChatAttachment> {
    if (!isAbsolute(input.path)) throw new Error('Use an absolute local image path');
    this.options.store.lifecycle.assert(input.agentId, input.lifecycleRevision);
    const url = `external:out:${input.operationId}:${input.index}`;
    const name = basename(input.path);
    const existing = this.state.imageMeta(url, input.agentId);
    if (existing) {
      return { url, content_type: existing.mediaType, file_name: existing.fileName ?? name };
    }

    const file = await open(assertSafeLocalOutboundPath(input.path), constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    let bytes: Buffer;
    try {
      const stat = await file.stat();
      if (!stat.isFile() || !stat.size || stat.size > 10 * 1024 * 1024) {
        throw new Error('Use a non-empty regular image file up to 10 MiB');
      }
      const scratch = Buffer.allocUnsafe(stat.size + 1);
      const { bytesRead } = await file.read(scratch, 0, scratch.length, 0);
      if (bytesRead !== stat.size) throw new Error('The image changed while reading it');
      bytes = scratch.subarray(0, bytesRead);
    } finally {
      await file.close();
    }

    const detected = inspectRasterImageBuffer(bytes);
    if (!detected) {
      throw new Error('Outbound external image must be a valid PNG, JPEG, GIF, or WebP file');
    }
    if (detected.width > 4096 || detected.height > 4096) {
      throw new Error('Outbound external image dimensions must not exceed 4096x4096');
    }

    this.state.saveImage(url, input.agentId, bytes, detected.mime, name);
    return { url, content_type: detected.mime, file_name: name };
  }

  /** Stages a validated local generic file (`1B..25 MiB`, or raster image `<= 10 MiB` & `<= 4096x4096`) for external delivery and later IM shadow upload. */
  async stageOutboundFile(input: {
    agentId: string;
    conversationId: string;
    operationId: string;
    index: number;
    path: string;
    lifecycleRevision: number;
    signal: AbortSignal;
  }): Promise<ChatAttachment> {
    if (!isAbsolute(input.path)) throw new Error('Use an absolute local file path');
    this.options.store.lifecycle.assert(input.agentId, input.lifecycleRevision);
    const url = `external:out:${input.operationId}:file:${input.index}`;
    const name = basename(input.path);
    const existing = this.state.imageMeta(url, input.agentId);
    if (existing) {
      return { url, content_type: existing.mediaType, file_name: existing.fileName ?? name };
    }

    const mime = nativeAttachmentMimeType(extname(name));
    const isImage = isRasterImageMime(mime);
    const maxBytes = isImage ? 10 * 1024 * 1024 : 25 * 1024 * 1024;
    const file = await open(assertSafeLocalOutboundPath(input.path), constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    let bytes: Buffer;
    try {
      const stat = await file.stat();
      if (!stat.isFile() || !stat.size || stat.size > maxBytes) {
        const limitMb = Math.round(maxBytes / (1024 * 1024));
        throw new Error(`Use a non-empty regular ${isImage ? 'image ' : ''}file up to ${limitMb} MiB`);
      }
      const scratch = Buffer.allocUnsafe(stat.size + 1);
      const { bytesRead } = await file.read(scratch, 0, scratch.length, 0);
      if (bytesRead !== stat.size) throw new Error('The file changed while reading it');
      bytes = scratch.subarray(0, bytesRead);
    } finally {
      await file.close();
    }

    let finalMime = mime;
    if (isImage) {
      const detected = inspectRasterImageBuffer(bytes);
      if (!detected) {
        throw new Error('Image file content does not match its declared raster image type');
      }
      if (detected.width > 4096 || detected.height > 4096) {
        throw new Error('Outbound external image dimensions must not exceed 4096x4096');
      }
      finalMime = detected.mime;
    }

    this.state.saveImage(url, input.agentId, bytes, finalMime, name);
    return { url, content_type: finalMime, file_name: name };
  }

  private async reportInboundMediaFailure(row: ExternalInbound, chat: ExternalChat, reason: string): Promise<void> {
    const noticeOp = `inbound-file-error:${row.id}`;
    const revision = row.input.lifecycle_revision ?? 1;
    // Strip undownloaded media attachments and record a human-readable inbound placeholder so the shadow history stays coherent.
    const fileNames = row.message.parts
      .filter((part): part is Extract<typeof part, { type: 'file' }> => part.type === 'file')
      .map(part => part.fileName);
    const hasImages = row.message.parts.some(part => part.type === 'image');
    row.input.message.attachments = [];
    if (!row.input.message.content.trim()) {
      row.input.message.content = fileNames.length
        ? fileNames.map(name => `[文件: ${name}]`).join(' ')
        : hasImages
          ? '[图片]'
          : '[附件]';
    }
    // Gateway terminally handled this failed inbound message; mark scope_skipped so IM shadow mirroring never extra-wakes PA.
    row.input.metadata.scope_skipped = true;
    this.state.deleteInboundStagingImages(row.id);
    this.state.updateInput(row.id, row.message, row.input);
    this.state.accept(row.id);

    const output = this.state.prepare(chat.id, noticeOp, row.id, revision);
    try {
      // Gateway-authored deterministic inbound failure notices contain no owner private data and must not be dropped by PA review or pending shadowId sync.
      await this.publish(output, reason, undefined, undefined, undefined, { bypassPersonalReview: true });
    } catch (error) {
      this.options.onError(error);
    }
    // Mirror the deterministic failure notice as a non-waking `inbound_media_rejected` system notice so neither
    // ordinary-Agent shadows nor PA group/non-owner shadows wake PA or fail `personal_reviewed_delivery_required`.
    this.state.frame(output.id, {
      lifecycle_revision: revision,
      kind: 'system_notice',
      conversation_id: chat.id,
      agent_id: chat.agentId,
      idempotency_key: output.operationId,
      text: reason,
      system_notice: { kind: 'inbound_media_rejected', source_agent_id: chat.agentId },
    });
    await this.removeReaction(row.id);
    await this.stopTyping(chat);
    void this.flush().catch(this.options.onError);
  }

  restrictToOwner(agentId: string): void {
    this.restrictionEpoch.set(agentId, (this.restrictionEpoch.get(agentId) ?? 0) + 1);
    this.state.restrictToOwner(agentId);
  }

  async recover(agentId?: string): Promise<void> {
    if (this.stopping) return;
    const agents = agentId === undefined ? new Set(this.state.pendingAdmissions().map(row => row.agentId)) : [agentId];
    await Promise.all([...agents].map(id => this.recoverAgent(id)));
    if (!this.stopping) await this.flush();
  }

  private recoverAgent(agentId: string): Promise<void> {
    const active = this.recovering.get(agentId);
    if (active) return active;
    if (this.stopping || !this.available(agentId) || !this.options.store.lifecycle.allowed(agentId)) return Promise.resolve();
    const task = (async () => {
      for (const row of this.state.pendingAdmissions(agentId)) {
        if (this.stopping || !this.available(agentId)) return;
        const inbound = this.state.inbound(row.id);
        const chat = inbound ? this.state.chat(inbound.chatId) : undefined;
        if (chat && !this.available(agentId, chatProvider(chat))) continue;
        await this.admitOnce(row.id);
      }
      clearTimeout(this.retry.get(agentId));
      this.retry.delete(agentId);
      this.retryDelay.delete(agentId);
    })().catch(error => {
      this.options.onError(error);
      if (this.stopping || this.retry.has(agentId)) return;
      const delay = this.retryDelay.get(agentId) ?? 1000;
      this.retryDelay.set(agentId, Math.min(delay * 2, 30_000));
      const timer = setTimeout(() => {
        this.retry.delete(agentId);
        void this.recoverAgent(agentId).catch(this.options.onError);
      }, delay);
      timer.unref();
      this.retry.set(agentId, timer);
    }).finally(() => this.recovering.delete(agentId));
    this.recovering.set(agentId, task);
    return task;
  }

  async request(type: string, payload: Record<string, unknown>, options?: {priority?:'control'|'normal'; timeoutMs?:number}): Promise<ProtocolFrame> {
    if (type === 'node.delivery_receipt') return this.requestAdmitted(type, payload, options);
    const output = this.state.output(String(payload.message_id));
    const agentId = output
      ? this.state.chat(output.chatId)!.agentId
      : typeof payload.agent_id === 'string'
        ? payload.agent_id
        : typeof payload.from_session_id === 'string'
          ? payload.from_session_id.split('|')[0]
          : this.options.store.lifecycle.current()?.agentId;
    if (!agentId) return this.requestAdmitted(type, payload, options);
    const revision = output?.lifecycle_revision ?? (typeof payload.lifecycle_revision === 'number' ? payload.lifecycle_revision : undefined);
    return this.options.store.lifecycle.run(agentId, revision, () => this.requestAdmitted(type, this.options.store.executionPayload(payload), options));
  }

  private async requestAdmitted(type: string, payload: Record<string, unknown>, options?: {priority?:'control'|'normal'; timeoutMs?:number}): Promise<ProtocolFrame> {
    if (type === 'node.delivery_receipt' && typeof payload.external_source_message_id === 'string') {
      const status = String(payload.delivery_status);
      const source = typeof payload.agent_id === 'string' ? this.state.inboundByMirror(payload.external_source_message_id, payload.agent_id) : undefined;
      if (source && ['completed', 'failed'].includes(status)) {
        await this.removeReaction(source.id);
        const chat = this.state.chat(source.chatId);
        if (chat) await this.stopTyping(chat);
      }
      if (['sent', 'read'].includes(status)) {
        return this.options.relay.request(type, payload);
      }
      return ack(type);
    }
    if (type === 'node.delivery_receipt' && String(payload.relay_task_id).startsWith('external:')) {
      const id = String(payload.relay_task_id);
      const status = String(payload.delivery_status);
      const row = this.state.inbound(id);
      if (row?.input.metadata.agent_receipt) {
        if (['sent', 'read'].includes(status)) {
          await this.showReceipt(row, status === 'read' ? 'read' : 'received');
          if (row.input.metadata.owner_direct && row.input.metadata.conversation_type === 'direct') {
            this.state.recordImReceiptStage(id, status === 'read' ? 'read' : 'sent');
            void this.flush().catch(this.options.onError);
          }
        } else if (['completed', 'failed'].includes(status)) {
          const chat = this.state.chat(row.chatId);
          if (chat) await this.stopTyping(chat);
        }
      } else if (['completed', 'failed'].includes(status)) {
        await this.removeReaction(id);
        if (row) {
          const chat = this.state.chat(row.chatId);
          if (chat) await this.stopTyping(chat);
        }
      }
      return ack(type);
    }
    if (type === 'node.system_message') {
      const target = String(payload.conversation_id);
      const chat = target.startsWith('external:') ? this.state.chat(target) : undefined;
      if (chat) {
        const notice = payload.system_notice as { source_agent_id: string };
        if (notice.source_agent_id !== chat.agentId) throw new Error('Knowledge notice belongs to another Agent');
        const output = this.state.prepare(chat.id, String(payload.idempotency_key), 'explicit', Number(payload.lifecycle_revision ?? 1));
        await this.publish(output, String(payload.text));
        this.state.frame(output.id, { ...payload, kind: 'system_notice' });
        void this.flush().catch(this.options.onError);
        return ack(type, { message_id: this.state.output(output.id)!.platformId });
      }
    }
    if (['pa.source.admit', 'pa.incident.report'].includes(type) && String(payload.source_message_id).startsWith('external:')) {
      const source = typeof payload.source_message_id === 'string' ? this.state.inbound(payload.source_message_id) : undefined;
      const chat = source && source.input.agent_id === payload.agent_id ? this.state.chat(source.chatId) : undefined;
      if (!source?.mirror || !chat?.shadowId) throw new Error('Personal source is not yet synchronized');
      return this.options.relay.request(type, { ...payload, source_message_id: source.mirror, conversation_id: chat.shadowId });
    }
    if (type === 'task.execution.pause' && String(payload.control_message_id).startsWith('external:')) {
      const source = typeof payload.control_message_id === 'string' ? this.state.inbound(payload.control_message_id) : undefined;
      const chat = source && source.input.agent_id === payload.agent_id ? this.state.chat(source.chatId) : undefined;
      if (!source || !chat) {
        return {
          type: 'task.execution.pause.result',
          payload: {
            request_id: payload.request_id,
            ok: false,
            error: { code: 'invalid_human_control', message: 'Unknown external stop input' },
          },
        };
      }
      if (!this.ready) {
        if (!chat.shadowId && !this.options.globalAgent?.(chat.agentId) && !this.options.personalAgent?.(chat.agentId)) {
          return {
            type: 'task.execution.pause.result',
            payload: { request_id: payload.request_id, ok: true, result: { paused: 0, offline_unmirrored: true } },
          };
        }
        throw new Error('External stop requires center synchronization');
      }
      if (!source.mirror) await this.mirrorInput(source);
      const refreshedSource = this.state.inbound(source.id);
      const refreshedChat = this.state.chat(chat.id);
      if (!refreshedSource?.mirror || !refreshedChat?.shadowId) {
        throw new Error('External stop input has not been mirrored');
      }
      return this.options.relay.request(type, {
        ...payload,
        control_message_id: refreshedSource.mirror,
        ...(payload.conversation_id !== undefined || (!this.options.globalAgent?.(chat.agentId) && !this.options.personalAgent?.(chat.agentId))
          ? { conversation_id: payload.conversation_id ?? refreshedChat.shadowId }
          : {}),
      });
    }
    if (type === 'agent.message.status' && typeof payload.agent_id === 'string' && typeof payload.operation_id === 'string') {
      const existing = this.state.outputByOperation(`${payload.agent_id}|tool_call:${payload.operation_id}`);
      if (existing) {
        const chat = this.state.chat(existing.chatId);
        if (chat?.agentId === payload.agent_id) {
          if (existing.state === 'confirmed' && (existing.platformId || existing.imId)) {
            return ack(type, {
              found: true,
              message_id: existing.platformId ?? existing.imId,
              conversation_id: existing.reply ? chat.id : (chat.shadowId ?? chat.id),
            });
          }
          return ack(type, { found: false });
        }
      }
    }
    if (type === 'task_graph.command' && ['create', 'apply', 'delete'].includes(String(payload.action)) && String(payload.source_message_id).startsWith('external:')) {
      const source = typeof payload.source_message_id === 'string' ? this.state.inbound(payload.source_message_id) : undefined;
      if (!source?.mirror || source.input.agent_id !== payload.agent_id) {
        return {
          type: 'task_graph.result',
          payload: {
            request_id: payload.request_id,
            ok: false,
            error: { code: 'source_unavailable', message: 'The external source message has not been mirrored to IM.' },
          },
        };
      }
      return this.options.relay.request(type, { ...payload, source_message_id: source.mirror });
    }
    if (type === 'conversation.query') {
      const local = this.query(payload);
      if (local) return { type: 'conversation.query.result', payload: { request_id: payload.request_id, ok: true, result: local } };
      if (payload.target && (payload.action === 'search' || (payload.action === 'read' && (payload.message_id || payload.around_message_id)))) {
        const target = String(payload.target).replace(/^conversation:/, '');
        const chat = this.state.chatsForTargets(String(payload.agent_id), [target])[0];
        if (chat) {
          if (!chat.shadowId) return { type: 'conversation.query.result', payload: { request_id: payload.request_id, ok: false, error: 'External source is not synchronized to IM' } };
          return this.options.relay.request(type, { ...payload, target: chat.shadowId });
        }
      }
    }
    if (type === 'agent.message') {
      const publication = decodeAgentPublication(payload);
      const target = String(publication.to).replace(/^conversation:/, '');
      const chat = this.state.chat(target);
      if (chat) {
        if (publication.reply_to_message_id !== undefined) throw new Error('Quoted replies require a Crewden IM destination');
        const agentId = String(publication.from_session_id).split('|')[0];
        if (chat.agentId !== agentId) throw new Error('External target belongs to another Agent');
        this.assertOutboundScopeAllowed(agentId, chat);
        const replyMode = publication.internal_shadow_only ? undefined : 'explicit';
        const output = this.state.prepare(chat.id, String(publication.from_session_id), replyMode, Number(publication.lifecycle_revision ?? 1));
        this.state.frame(output.id, { lifecycle_revision: output.lifecycle_revision, kind: 'turn_start', conversation_id: chat.id, agent_id: agentId, idempotency_key: output.operationId });
        const rawAttachments = Array.isArray(payload.attachments)
          ? (payload.attachments as Array<ChatAttachment & { local_path?: string }>)
          : publication.attachments;
        const sanitizedAttachments = publication.attachments?.length ? stripLocalPaths(publication.attachments) : undefined;
        const complete: CompletedMessage = {
          lifecycle_revision: output.lifecycle_revision,
          kind: 'message_completed',
          message_id: output.id,
          final_content: publication.text,
          ...(sanitizedAttachments?.length ? { attachments: sanitizedAttachments } : {}),
          pa_incident_ref: publication.pa_incident_ref,
          delivery_status: 'completed',
        };
        await this.finish(output, complete, publication.task_cards, rawAttachments);
        if (publication.internal_shadow_only) {
          await this.flush();
          const settled = this.state.output(output.id)!;
          if (settled.imId) this.state.settle(output.id, 'confirmed', settled.imId);
          return ack(type, { message_id: settled.imId ?? output.id, conversation_id: chat.shadowId ?? chat.id });
        }
        void this.flush().catch(this.options.onError);
        return ack(type, { message_id: output.platformId ?? this.state.output(output.id)!.platformId, conversation_id: chat.id });
      }
      if (target.startsWith('external:')) {
        const agentId = String(publication.from_session_id).split('|')[0];
        if (this.isNonTeamScope(agentId)) {
          const message = this.outboundScopeErrorMessage(agentId);
          throw Object.assign(new RelayDeliveryError(message, 'rejected', 'collaboration_scope_restricted'), {
            detail: { code: 'collaboration_scope_restricted', message },
          });
        }
      }
      return this.options.relay.request(type, { ...publication });
    }
    if (type !== 'node.streaming_delta') return options
      ? this.options.relay.request(type, payload, options)
      : this.options.relay.request(type, payload);
    const stream = decodeChatStream(payload);
    if (stream.kind === 'run_terminal_reconcile' || stream.kind === 'worker_permission_request') return this.forwardStream(stream);
    if (stream.kind === 'turn_start') {
      const chat = this.state.chat(String(stream.conversation_id));
      if (!chat) return this.forwardStream(stream);
      this.assertOutboundScopeAllowed(String(stream.agent_id ?? chat.agentId), chat);
      const output = this.state.prepare(
        chat.id,
        String(stream.idempotency_key),
        typeof stream.external_reply === 'string' ? stream.external_reply : undefined,
        Number(stream.lifecycle_revision ?? 1),
      );
      this.state.frame(output.id, stream);
      void this.flush().catch(this.options.onError);
      return ack(type, { message_id: output.id, conversation_id: chat.id });
    }
    const output = this.state.output(String(stream.message_id));
    if (!output) return this.forwardStream(stream);
    if (stream.kind === 'message_completed') {
      const source = stream.external_reply;
      if (typeof source === 'string' && this.state.inbound(source)?.chatId !== output.chatId) {
        throw new Error('External reply source belongs to another conversation');
      }
      const final = source === undefined ? output : this.state.finalReply(output, source);
      this.state.closeApprovalsForOutput(output.id);
      if (final.id !== output.id) this.state.closeApprovalsForOutput(final.id);
      await this.finish(final, stream);
      if (final.reply) await this.removeReaction(final.reply);
      if (output.reply && output.reply !== final.reply) await this.removeReaction(output.reply);
    } else {
      this.state.frame(output.id, stream);
      if (stream.kind === 'message_discarded') {
        this.state.closeApprovalsForOutput(output.id);
        const chat = this.state.chat(output.chatId);
        if (chat) await this.stopTyping(chat);
      }
    }
    if (stream.kind === 'permission_request' && output.reply) await this.approval(output, stream);
    if (stream.kind === 'permission_resolved') await this.resolveApproval(String(stream.permission_request?.request_id ?? stream.request_id), String(stream.decision));
    void this.flush().catch(this.options.onError);
    return ack(type);
  }
  private isNonTeamScope(agentId: string): boolean {
    const scope = this.options.collaborationScope?.(agentId);
    if (scope !== undefined) return scope !== 'team';
    return this.options.ownerOnly?.(agentId) === true;
  }
  private outboundScopeErrorMessage(agentId: string): string {
    return this.options.collaborationScope?.(agentId) === 'project'
      ? "This assistant is set to Project scope and can only communicate within shared private groups, active project members, and its owner's bound external direct chat."
      : "This assistant is set to Private and can only communicate with its owner and the owner's own assistants.";
  }
  private assertOutboundScopeAllowed(agentId: string, chat: ExternalChat): void {
    if (!this.isNonTeamScope(agentId)) return;
    const provider = chatProvider(chat);
    const ownerOpenId = this.connections.get(connKey(provider, agentId))?.config.ownerOpenId;
    const isOwnerDm = !chat.isGroup && !!ownerOpenId && chat.sourceId === `${provider}:${chat.appId}:dm:${ownerOpenId}`;
    if (!isOwnerDm) {
      const message = this.outboundScopeErrorMessage(agentId);
      throw Object.assign(new RelayDeliveryError(message, 'rejected', 'collaboration_scope_restricted'), {
        detail: { code: 'collaboration_scope_restricted', message },
      });
    }
  }

  private forwardStream(payload: ChatStreamFact): Promise<ProtocolFrame> {
    return this.options.relay.request('node.streaming_delta', { ...payload });
  }

  private async stopTyping(chat: ExternalChat): Promise<void> {
    const provider = chatProvider(chat);
    const connection = this.connections.get(connKey(provider, chat.agentId));
    if (!connection?.setTyping) return;
    await Promise.resolve(connection.setTyping(chat.chatId, false)).catch(this.options.onError);
  }

  private footerEnabled(provider: ExternalProvider): boolean {
    if (typeof this.options.runtimeFooter === 'function') return this.options.runtimeFooter(provider);
    return Boolean(this.options.runtimeFooter);
  }

  private pruneSettledOutboundAttachments(
    outputId: string,
    agentId: string,
    attachments?: readonly ChatAttachment[],
    frameMirrored = true,
  ): void {
    if (!frameMirrored || !attachments?.length) return;
    const current = this.state.output(outputId);
    if (!current) return;
    if (current.reply && current.state !== 'confirmed' && current.state !== 'unknown') return;
    for (const att of attachments) {
      if (att.url?.startsWith('external:out:')) {
        this.state.deleteOutboundStagingImage(att.url, agentId);
      }
    }
  }

  /** Resolve only known, synchronized provider chats under the current agent account. */
  approvalDestination(agentId:string,target:string){
    const chat=this.state.chat(target);
    if(!chat)return;
    if(chat.agentId!==agentId||chat.isGroup||!chat.shadowId)throw new RelayDeliveryError('External destination unavailable','not-sent');
    this.assertOutboundScopeAllowed(agentId,chat);
    const kind=chatProvider(chat);
    return {conversation_id:chat.shadowId,transport:{kind,destination:{
      ...(kind==='wechat'?{bot_id:chat.appId}:{app_id:chat.appId}),source_id:chat.sourceId,chat_id:chat.chatId}}};
  }

  /** Resume a frozen delivery using the existing output and verified attachment path. */
  async resumeApproved(agentId:string,target:string,proposal:string,revision:number,approved:ApprovedPublication){
    const current=this.approvalDestination(agentId,target);
    const chat=this.state.chat(target),{kind,destination}=approved.transport;
    if(!current||!chat||chat.shadowId!==target||current.transport.kind!==kind||chat.appId!==(destination.app_id??destination.bot_id)||
        chat.sourceId!==destination.source_id||chat.chatId!==destination.chat_id)
      throw new RelayDeliveryError('External destination changed','not-sent');
    const output=this.state.prepare(chat.id,agentId+'|approved|'+proposal,'explicit',revision);
    if(output.state!=='prepared')throw new RelayDeliveryError('Delivery already claimed','unknown');
    this.state.frame(output.id,{lifecycle_revision:revision,kind:'turn_start',conversation_id:chat.id,agent_id:agentId,idempotency_key:output.operationId});
    await this.finish(output,{lifecycle_revision:revision,kind:'message_completed',message_id:output.id,final_content:approved.content,delivery_status:'completed'},undefined,undefined,{approved});
    const settled=this.state.output(output.id);
    if(!settled?.platformId)throw new RelayDeliveryError('Provider receipt unavailable','unknown');
    return settled.platformId;
  }

  private async finish(
    output: ExternalOutput,
    payload: CompletedMessage,
    taskCards?: TaskCardRef[],
    rawDeliveryAttachments?: Array<ChatAttachment & { local_path?: string }>,
    options?: DispatchOptions,
  ): Promise<void> {
    const chat = this.state.chat(output.chatId)!;
    const provider = chatProvider(chat);
    const sanitizedPayload: CompletedMessage = payload.attachments?.length
      ? { ...payload, attachments: stripLocalPaths(payload.attachments) }
      : payload;
    let shadowPayload = this.extractInlineDataImages(output, chat.agentId, sanitizedPayload);
    // Feishu renders inline Markdown data:image/ directly inside a single post/card via renderFeishuImages(),
    // preserving interleaved text-image order; WeChat lacks inline image posts and sends standalone attachments.
    const keepInlineImagesForPlatform = provider === 'feishu' && !this.options.personalAgent?.(chat.agentId);
    const platformPayload: CompletedMessage = keepInlineImagesForPlatform
      ? { ...shadowPayload, final_content: sanitizedPayload.final_content, attachments: sanitizedPayload.attachments }
      : shadowPayload;
    try {
      let stagedShadowAttachments: ChatAttachment[] | undefined;
      if (output.reply && (String(platformPayload.final_content ?? '').trim() || platformPayload.attachments?.length || taskCards?.length)) {
        stagedShadowAttachments = await this.publish(
          output,
          String(platformPayload.final_content ?? ''),
          platformPayload,
          taskCards,
          rawDeliveryAttachments,
          options,
        );
      }
      if (stagedShadowAttachments?.length) {
        shadowPayload = { ...shadowPayload, attachments: stripLocalPaths(stagedShadowAttachments) };
      }
      const completedFrame = this.state.frame(output.id, shadowPayload);
      this.pruneSettledOutboundAttachments(output.id, chat.agentId, shadowPayload.attachments, completedFrame.mirrored);
      await this.stopTyping(chat);
    } catch (error) {
      await this.stopTyping(chat);
      if (error instanceof RelayDeliveryError && error.delivery === 'not-sent') {
        this.state.discardUnmirroredOutput(output.id);
        for (const att of shadowPayload.attachments ?? []) {
          if (att.url?.startsWith('external:out:')) {
            this.state.deleteOutboundStagingImage(att.url, chat.agentId);
          }
        }
        if (output.reply) await this.removeReaction(output.reply);
        throw error;
      }
      if (error instanceof RelayDeliveryError && error.delivery === 'unknown') {
        const providerLabel = provider === 'wechat' ? '微信' : '飞书';
        const failedFrame = this.state.frame(output.id, {
          ...shadowPayload,
          delivery_status: 'failed',
          external_delivery_status: 'unknown',
          final_content: `${shadowPayload.final_content ?? ''}\n\n${providerLabel}发送结果未知，未自动重发。`,
        });
        this.pruneSettledOutboundAttachments(output.id, chat.agentId, shadowPayload.attachments, failedFrame.mirrored);
        if (output.reply) await this.removeReaction(output.reply);
        void this.flush().catch(this.options.onError);
      }
      throw error;
    }
  }
  private extractInlineDataImages(output: ExternalOutput, agentId: string, payload: CompletedMessage): CompletedMessage {
    const rawText = payload.final_content ?? '';
    if (!rawText.includes('data:image/')) return payload;
    const existing = payload.attachments ?? [];
    const inlineAttachments: ChatAttachment[] = [];
    const pieces = rawText.split(/(```[\s\S]*?```|`[^`\n]*`)/g);
    for (let pieceIdx = 0; pieceIdx < pieces.length; pieceIdx += 2) {
      const segment = pieces[pieceIdx]!;
      const strippedSpans: [number, number][] = [];
      const dataUriRe = /!\[[^\]\n]*\]\((data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=\s]+))\)/gi;
      let match: RegExpExecArray | null;
      while ((match = dataUriRe.exec(segment)) !== null) {
        if (existing.length + inlineAttachments.length >= 5) break;
        const b64 = match[3]!.replace(/\s+/g, '');
        const buf = Buffer.from(b64, 'base64');
        if (buf.length === 0 || buf.length > 10 * 1024 * 1024) continue;
        const detected = inspectRasterImageBuffer(buf);
        if (!detected || detected.width > 4096 || detected.height > 4096) continue;
        const idx = inlineAttachments.length;
        const ext = detected.mime === 'image/jpeg' ? '.jpg' : `.${detected.mime.slice(6)}`;
        const fileName = `inline-${idx + 1}${ext}`;
        const url = `external:out:${output.operationId}:inline:${idx}`;
        this.state.saveImage(url, agentId, buf, detected.mime, fileName);
        inlineAttachments.push({ url, content_type: detected.mime, file_name: fileName });
        strippedSpans.push([match.index, match.index + match[0].length]);
      }
      if (strippedSpans.length) {
        let rebuilt = '';
        let cursor = 0;
        for (const [start, end] of strippedSpans) {
          rebuilt += segment.slice(cursor, start);
          cursor = end;
        }
        rebuilt += segment.slice(cursor);
        pieces[pieceIdx] = rebuilt;
      }
    }
    if (!inlineAttachments.length) return payload;
    const cleanedText = pieces.join('').replace(/\n{3,}/g, '\n\n').trim();
    return {
      ...payload,
      final_content: cleanedText,
      attachments: [...existing, ...inlineAttachments],
    };
  }

  private async publish(
    output: ExternalOutput,
    text: string,
    metadata?: CompletedMessage,
    taskCards?: TaskCardRef[],
    rawDeliveryAttachments?: Array<ChatAttachment & { local_path?: string }>,
    options?: DispatchOptions,
  ): Promise<ChatAttachment[] | undefined> {
    const agentId = this.state.chat(output.chatId)!.agentId;
    return this.options.store.lifecycle.run(agentId, output.lifecycle_revision, () =>
      this.publishAdmitted(output, text, metadata, taskCards, rawDeliveryAttachments, options),
    );
  }

  private async publishAdmitted(
    output: ExternalOutput,
    text: string,
    metadata?: CompletedMessage,
    taskCards?: TaskCardRef[],
    rawDeliveryAttachments?: Array<ChatAttachment & { local_path?: string }>,
    options?: DispatchOptions,
  ): Promise<ChatAttachment[] | undefined> {
    const active = this.dispatches.get(output.id);
    if (active) return active;
    const task = (async (): Promise<ChatAttachment[] | undefined> => {
      const current = this.state.output(output.id)!;
      if (current.state === 'confirmed') return undefined;
      if (current.state === 'unknown') {
        throw new RelayDeliveryError('External send outcome is unknown; it will not be automatically repeated', 'unknown');
      }
      const chat = this.state.chat(output.chatId)!;
      const provider = chatProvider(chat);
      const connection = this.connections.get(connKey(provider, chat.agentId));
      if (!connection || connection.config.appId !== chat.appId) {
        throw new RelayDeliveryError('External app is unavailable', 'not-sent', 'external_app_unavailable');
      }

      const useFooter = this.footerEnabled(provider) && !!metadata;
      const card = useFooter && connection.supportsCards !== false && metadata ? runtimeCard(text, metadata) : undefined;
      const bodyWithFooter = useFooter && connection.supportsCards === false && metadata
        ? appendPlainRuntimeFooter(text, metadata)
        : text;

      const stagedImages: { data: Buffer; mediaType: string }[] = [];
      const stagedFiles: FeishuOutboundFile[] = [];
      for (const att of metadata?.attachments ?? []) {
        const attUrl = att.url;
        if (attUrl?.startsWith('external:')) {
          const blob = this.state.image(attUrl, chat.agentId);
          if (!blob) continue;
          if (isOutboundFileStagingUrl(attUrl)) {
            stagedFiles.push({
              data: blob.data,
              mediaType: blob.mediaType,
              fileName: att.file_name || blob.fileName || 'attachment.bin',
            });
          } else {
            stagedImages.push({ data: blob.data, mediaType: blob.mediaType });
          }
        }
      }

      let resolvedShadowAttachments: ChatAttachment[] | undefined;
      const dispatch = async (
        body: string,
        frozenCard?: Record<string, unknown>,
        verifiedAttachments?: VerifiedExternalAttachment[],
      ) => {
        this.options.store.lifecycle.assert(chat.agentId, output.lifecycle_revision);
        let dispatchImages = stagedImages;
        let dispatchFiles = stagedFiles;
        const verifiedStagingUrls: string[] = [];
        const cleanupVerifiedStaging = () => {
          for (const url of verifiedStagingUrls) {
            this.state.deleteOutboundStagingImage(url, chat.agentId);
          }
          verifiedStagingUrls.length = 0;
        };
        if (verifiedAttachments?.length) {
          if (!this.options.fetchAttachmentBytes) {
            throw new RelayDeliveryError('Attachment byte fetcher is unavailable for reviewed external delivery', 'not-sent', 'attachment_fetch_unavailable');
          }
          dispatchImages = [];
          dispatchFiles = [];
          const shadowCopies: ChatAttachment[] = [];
          try {
            for (const [index, snap] of verifiedAttachments.entries()) {
              const fetched = await this.options.fetchAttachmentBytes(snap.url, chat.agentId);
              if (!snap.ownerPrivateFallback) {
                if (!snap.sha256) {
                  throw new RelayDeliveryError('Reviewed attachment snapshot missing sha256', 'not-sent', 'attachment_snapshot_changed');
                }
                const actualSha = createHash('sha256').update(fetched.data).digest('hex');
                if (actualSha !== snap.sha256) {
                  throw new RelayDeliveryError('Reviewed attachment bytes changed before external dispatch', 'not-sent', 'attachment_snapshot_changed');
                }
              }
              const fileName = snap.file_name || fetched.fileName || (snap.isImage ? 'image.png' : 'attachment.bin');
              const mediaType = snap.content_type || fetched.mediaType || 'application/octet-stream';
              // Persist verified bytes into ExternalStore before sending so crash recovery mirrors cleanly to shadowId without local_path.
              const stagingUrl = snap.isImage
                ? `external:out:${output.operationId}:verified:${index}`
                : `external:out:${output.operationId}:file:verified:${index}`;
              this.state.saveImage(stagingUrl, chat.agentId, fetched.data, mediaType, fileName);
              verifiedStagingUrls.push(stagingUrl);
              shadowCopies.push({ url: stagingUrl, content_type: mediaType, file_name: fileName });
              if (snap.isImage) {
                dispatchImages.push({ data: fetched.data, mediaType });
              } else {
                dispatchFiles.push({ data: fetched.data, mediaType, fileName });
              }
            }
          } catch (error) {
            cleanupVerifiedStaging();
            throw error;
          }
          resolvedShadowAttachments = shadowCopies;
        }
        this.state.settle(output.id, 'sending');
        try {
          const id = await connection.send(
            chat.chatId,
            body,
            output.operationId,
            frozenCard,
            dispatchImages.length ? dispatchImages : undefined,
            dispatchFiles.length ? dispatchFiles : undefined,
          );
          this.state.settle(output.id, 'confirmed', id);
          return id;
        } catch (error) {
          if (error instanceof RelayDeliveryError && error.delivery === 'not-sent') {
            cleanupVerifiedStaging();
            throw error;
          }
          this.state.settle(output.id, 'unknown');
          throw new RelayDeliveryError('External send outcome is unknown; it will not be automatically repeated', 'unknown');
        }
      };
      if(options?.approved){
        const {content,attachment_snapshots}=options.approved;
        await dispatch(content,undefined,attachment_snapshots.map(s=>({...s,isImage:s.image===true})));
      }else if (this.options.personalAgent?.(chat.agentId) && !options?.bypassPersonalReview) {
        if (!this.options.personalDelivery) throw new Error('Personal delivery adapter unavailable');
        const deliveryAttachments = rawDeliveryAttachments?.length ? rawDeliveryAttachments : metadata?.attachments;
        const id = await this.options.personalDelivery({
          provider,
          agentId: chat.agentId,
          target: chat.id,
          shadowId: chat.shadowId,
          appId: chat.appId,
          sourceId: chat.sourceId,
          chatId: chat.chatId,
          text: bodyWithFooter,
          card,
          ...(deliveryAttachments?.length ? { attachments: deliveryAttachments } : {}),
          ...(taskCards?.length ? { taskCards } : {}),
          operationId: output.operationId,
          incidentRef: typeof metadata?.pa_incident_ref === 'string' ? metadata.pa_incident_ref : undefined,
          dispatch,
        });
        if (!id) throw new Error('Personal delivery has no provider receipt');
        this.state.settle(output.id, 'confirmed', id);
      } else {
        await dispatch(bodyWithFooter, card);
      }
      return resolvedShadowAttachments;
    })().finally(() => this.dispatches.delete(output.id));
    this.dispatches.set(output.id, task);
    return task;
  }

  private async showReceipt(row: ExternalInbound, stage: 'received' | 'read'): Promise<void> {
    if (row.reactionStage === stage || row.reactionStage === 'read') return;
    const { agent_id: agentId, lifecycle_revision: revision } = row.input;
    if (!this.options.store.lifecycle.allowed(agentId, revision ?? 1)) return;
    const chat = this.state.chat(row.chatId);
    if (!chat) return;
    const provider = chatProvider(chat);
    const connection = this.connections.get(connKey(provider, agentId));
    if (connection?.supportsReactions === false) return;
    if (!connection || connection.config.appId !== chat.appId) {
      throw new RelayDeliveryError('External app is unavailable', 'not-sent');
    }
    await this.options.store.lifecycle.run(agentId, revision, async () => {
      if (row.reaction) {
        await connection.reaction(row.message.messageId, row.reaction);
        this.state.reaction(row.id, null);
      }
      const reaction = await connection.reaction(row.message.messageId, undefined, stage === 'read' ? 'Get' : 'CRY');
      if (!reaction) throw new Error('Feishu returned no reaction identity');
      this.state.reaction(row.id, reaction, stage);
    });
  }

  private async removeReaction(id: string): Promise<void> {
    const row = this.state.inbound(id);
    if (!row?.reaction || row.input.metadata.agent_receipt) return;
    const chat = this.state.chat(row.chatId);
    const provider = chat ? chatProvider(chat) : 'feishu';
    const connection = this.connections.get(connKey(provider, row.input.agent_id));
    if (!connection || connection.supportsReactions === false || !this.options.store.lifecycle.allowed(row.input.agent_id, row.input.lifecycle_revision ?? 1)) return;
    try {
      await connection.reaction(row.message.messageId, row.reaction);
      this.state.reaction(id, null);
    } catch (error) {
      this.options.onError(error);
    }
  }

  private query(payload: Record<string, unknown>): Record<string, unknown> | undefined {
    const describe = (chat: ExternalChat) => {
      const provider = chatProvider(chat);
      const connection = this.connections.get(connKey(provider, chat.agentId));
      const owner = connection?.config.appId === chat.appId ? connection.config.ownerOpenId : undefined;
      return {
        target: chat.id,
        id: chat.id,
        name: chatTitle(chat, this.options.agentName),
        type: chat.isGroup ? 'group' : 'direct',
        channel: provider,
        owner_recipient: !!owner && !chat.isGroup && chat.sourceId === `${provider}:${chat.appId}:dm:${owner}`,
      };
    };
    if (payload.action === 'describe' && Array.isArray(payload.targets) && payload.targets.every(target => typeof target === 'string')) {
      const chats = this.state.chatsForTargets(String(payload.agent_id), payload.targets);
      if (payload.targets.every(target => chats.some(chat => chat.id === target || chat.shadowId === target))) {
        return { conversations: chats.map(describe) };
      }
    }
    const chat = this.state.chat(String(payload.target).replace(/^conversation:/, ''), String(payload.target));
    if (!chat || chat.agentId !== payload.agent_id) return;
    const provider = chatProvider(chat);
    if (payload.action === 'info') return describe(chat);
    if (payload.action === 'read' && !payload.message_id && !payload.around_message_id) {
      return {
        ...describe(chat),
        history_scope: 'external_cache',
        messages: this.state.recentInbound(chat.id).map(row => ({
          ...row.input.message,
          ...(row.input.message.created_at ? { created_at: formatLocalTime(row.input.message.created_at, row.input.message.timezone) } : {}),
          sender: { name: row.message.senderName, kind: 'external', channel: provider, source_id: row.message.senderId },
          source: { target: chat.id, name: chatTitle(chat, this.options.agentName), ...(row.mirror ? { message_id: row.mirror } : {}) },
          partial: { status: 'unknown' },
        })),
      };
    }
  }

  private flush(): Promise<void> {
    if (!this.ready) return Promise.resolve();
    this.flushAgain = true;
    if (this.flushing) return this.flushing;
    const task = (async () => {
      let firstTransientMirrorError: unknown;
      while (this.flushAgain) {
        this.flushAgain = false;
        for (const row of this.state.pendingMirrors()) {
          try {
            await this.mirrorInput(row);
          } catch (error) {
            if (isTerminalMirrorHttpError(error)) {
              this.state.failMirrorInput(row.id, error instanceof Error ? error.message : String(error));
              this.options.onError(error);
            } else if (firstTransientMirrorError === undefined) {
              firstTransientMirrorError = error;
            } else {
              this.options.onError(error);
            }
          }
        }
        for (const row of this.state.pendingImReceipts()) {
          const stage = row.imReceiptStage;
          if (!stage || !row.mirror || !this.options.store.lifecycle.allowed(row.input.agent_id, row.input.lifecycle_revision ?? 1)) continue;
          try {
            await this.options.store.lifecycle.run(row.input.agent_id, row.input.lifecycle_revision ?? 1, async () => {
              await this.options.relay.request('node.delivery_receipt', {
                node_id: this.options.nodeId,
                agent_id: row.input.agent_id,
                external_source_message_id: row.mirror,
                delivery_status: stage,
              });
              this.state.confirmImReceipt(row.id, stage);
            });
          } catch (error) {
            if (error instanceof RelayDeliveryError && error.delivery === 'rejected'
              && /scope_not_allowed|agent_not_accessible|conversation_id not found|external source message not found|node_not_registered|gateway_owner_mismatch/.test(error.code ?? '')) {
              this.state.confirmImReceipt(row.id, stage);
            }
            this.options.onError(error);
          }
        }
        for (const frame of this.state.pendingFrames()) {
          const output = this.state.output(frame.outputId)!;
          const chat = this.state.chat(output.chatId)!;
          if (!chat.shadowId || !this.options.store.lifecycle.allowed(chat.agentId, output.lifecycle_revision)) continue;
          frame.body = { ...frame.body, agent_id: chat.agentId, lifecycle_revision: output.lifecycle_revision };
          try {
            await this.options.store.lifecycle.run(chat.agentId, output.lifecycle_revision, async () => {
              if (frame.body.kind === 'system_notice') {
                const { kind: _, ...payload } = frame.body;
                const response = await this.options.relay.request('node.system_message', { ...payload, node_id: this.options.nodeId, conversation_id: chat.shadowId });
                if (typeof response.payload.message_id !== 'string') throw new Error('Knowledge projection has no message identity');
                this.state.mirrorOutput(output.id, response.payload.message_id);
              } else if (frame.body.kind === 'turn_start') {
                const response = await this.forwardStream({ ...frame.body, node_id: this.options.nodeId, conversation_id: chat.shadowId });
                if (typeof response.payload.message_id !== 'string') throw new Error('IM mirror has no message identity');
                this.state.mirrorOutput(output.id, response.payload.message_id);
              } else {
                if (!output.imId) return;
                let streamBody = frame.body;
                const originalAttachments = streamBody.kind === 'message_completed' ? streamBody.attachments : undefined;
                if (streamBody.kind === 'message_completed' && streamBody.attachments?.length) {
                  const uploadedAttachments: ChatAttachment[] = [];
                  for (const [attIdx, att] of streamBody.attachments.entries()) {
                    const attUrl = att.url;
                    if (!attUrl) continue;
                    if (!attUrl.startsWith('external:')) {
                      const nativeMatch = /^\/im\/v1\/conversations\/([^/]+)\/(images|attachments)\/([\w-]+)$/.exec(attUrl);
                      if (nativeMatch && nativeMatch[1] !== chat.shadowId && this.options.fetchAttachmentBytes) {
                        const fetched = await this.options.fetchAttachmentBytes(attUrl, chat.agentId);
                        const fileName = att.file_name || fetched.fileName || (nativeMatch[2] === 'images' ? 'image.png' : 'attachment.bin');
                        const isFileUpload = nativeMatch[2] === 'attachments' || !isRasterImageMime(fetched.mediaType);
                        const upload = isFileUpload
                          ? mediaHttp.uploadFile.request({
                              params: { conversation_id: chat.shadowId! },
                              contentType: fetched.mediaType,
                              body: new Uint8Array(fetched.data),
                              query: { agent_id: chat.agentId, file_name: fileName, file: '1', lifecycle_revision: this.options.store.lifecycle.current()?.revision },
                              idempotencyKey: `shadow-copy:${output.operationId}:${attIdx}`,
                            })
                          : mediaHttp.uploadImage.request({
                              params: { conversation_id: chat.shadowId! },
                              contentType: fetched.mediaType,
                              body: new Uint8Array(fetched.data),
                              query: { agent_id: chat.agentId, file_name: fileName, screenshot: '1', lifecycle_revision: this.options.store.lifecycle.current()?.revision },
                              idempotencyKey: `shadow-copy:${output.operationId}:${attIdx}`,
                            });
                        const uploaded = upload.decode(await this.options.im(upload.path, upload.init));
                        uploadedAttachments.push(stripLocalPath(uploaded));
                      } else {
                        uploadedAttachments.push(stripLocalPath(att));
                      }
                      continue;
                    }
                    const meta = this.state.imageMeta(attUrl, chat.agentId);
                    if (!meta) continue;
                    if (meta.uploaded) {
                      uploadedAttachments.push(stripLocalPath(JSON.parse(meta.uploaded) as ChatAttachment));
                    } else {
                      const blob = this.state.image(attUrl, chat.agentId);
                      if (!blob) continue;
                      const isFileUpload = isOutboundFileStagingUrl(attUrl) || !isRasterImageMime(blob.mediaType);
                      const fileName = att.file_name || blob.fileName || (isFileUpload ? 'attachment.bin' : 'image.png');
                      const upload = isFileUpload
                        ? mediaHttp.uploadFile.request({
                            params: { conversation_id: chat.shadowId! },
                            contentType: blob.mediaType,
                            body: new Uint8Array(blob.data),
                            query: { agent_id: chat.agentId, file_name: fileName, file: '1', lifecycle_revision: this.options.store.lifecycle.current()?.revision },
                            idempotencyKey: `shadow-out:${attUrl}`,
                          })
                        : mediaHttp.uploadImage.request({
                            params: { conversation_id: chat.shadowId! },
                            contentType: blob.mediaType,
                            body: new Uint8Array(blob.data),
                            query: { agent_id: chat.agentId, file_name: fileName, screenshot: '1', lifecycle_revision: this.options.store.lifecycle.current()?.revision },
                            idempotencyKey: `shadow-out:${attUrl}`,
                          });
                      const uploaded = upload.decode(await this.options.im(upload.path, upload.init));
                      this.state.uploaded(attUrl, uploaded);
                      uploadedAttachments.push(stripLocalPath(uploaded));
                    }
                  }
                  streamBody = {
                    ...streamBody,
                    attachments: uploadedAttachments,
                  };
                }
                await this.forwardStream(
                  streamBody.kind === 'run_terminal_reconcile'
                    ? { ...streamBody, node_id: this.options.nodeId }
                    : { ...streamBody, node_id: this.options.nodeId, message_id: output.imId },
                );
                this.state.confirmFrame(frame.id);
                this.pruneSettledOutboundAttachments(output.id, chat.agentId, originalAttachments, true);
                return;
              }
              this.state.confirmFrame(frame.id);
            });
          } catch (error) {
            this.options.onError(error);
          }
        }
        this.state.sweepSettledImages();
      }
      if (firstTransientMirrorError !== undefined) {
        throw firstTransientMirrorError;
      }
    })().finally(() => { this.flushing = undefined; });
    this.flushing = task;
    return task;
  }

  private async mirrorInput(row: ExternalInbound): Promise<void> {
    if (row.mirror || !this.options.store.lifecycle.allowed(row.input.agent_id, row.input.lifecycle_revision ?? 1)) return;
    return this.options.store.lifecycle.run(row.input.agent_id, row.input.lifecycle_revision ?? 1, () => this.mirrorAdmitted(row));
  }

  private async mirrorAdmitted(row: ExternalInbound): Promise<void> {
    if (row.mirror) return;
    const chat = this.state.chat(row.chatId)!;
    const provider = chatProvider(chat);
    if (!chat.shadowId) {
      const op = chatRelayHttp.externalChat.request({body:{
        external_source: provider,
        external_chat_id: chat.sourceId,
        agent_id: chat.agentId,
        title: chatTitle(chat, this.options.agentName),
        is_group: chat.isGroup,
        participant_ids: [`user:${this.options.ownerId}`, `agent:${chat.agentId}`],
      }});
      const result = chatRelayHttp.externalChat.receipt.parse(await this.options.im(op.path,op.init));
      chat.shadowId = result.id;
      this.state.saveChat(chat);
      this.options.store.aliasConversation(chat.agentId, result.id, chat.id);
    }
    const attachments = [];
    for (const attachment of row.input.message.attachments) {
      const meta = this.state.imageMeta(attachment.url, chat.agentId)!;
      if (meta.uploaded) {
        attachments.push(JSON.parse(meta.uploaded));
      } else {
        const blob = this.state.image(attachment.url, chat.agentId)!;
        const fileName = attachment.file_name || (blob.mediaType.startsWith('image/') ? 'image.png' : 'attachment.bin');
        const query = {conversation_id:chat.shadowId!, agent_id:chat.agentId, file_name:fileName, lifecycle_revision:this.options.store.lifecycle.current()?.revision,
          external_incoming:this.options.personalAgent?.(chat.agentId) ? '1' : undefined};
        const upload = mediaHttp.upload.request({ query, contentType:blob.mediaType, body:new Uint8Array(blob.data) });
        const uploaded = upload.decode(await this.options.im(upload.path,upload.init));
        this.state.uploaded(attachment.url, uploaded);
        attachments.push(uploaded);
      }
    }
    const content = provider === 'wechat'
      ? row.input.message.content
      : (row.message.parts.length > 1 || (!row.input.message.content.trim() && attachments.length === 0)
        ? summarizeExternalMediaPlaceholders(row.message.parts)
        : row.input.message.content);
    const route = this.options.personalAgent?.(chat.agentId) ? chatRelayHttp.externalIncoming : chatRelayHttp.gatewayMessage;
    const op = route.request({params:{conversation_id:chat.shadowId!},query:{agent_id:chat.agentId},body:{
        sender_user_id: this.options.ownerId,
        sender_type: 'user',
        sender_source_id: row.message.senderId,
        sender_display_name: row.input.metadata.owner_user_id ? '你' : row.message.senderName,
        content,
        attachments,
        provider_facts: {
          source_time: row.input.metadata.provider_source_time ?? null,
          mentioned_bot: row.message.mentioned,
          mentioned_owner: row.input.metadata.mentioned_owner === true,
          replied_to_owner: row.input.metadata.replied_to_owner === true,
          replied_to_bot: row.input.metadata.reply_to_agent_id === chat.agentId,
          context_only: row.message.contextOnly === true,
          scope_skipped: this.state.inbound(row.id)?.input.metadata.scope_skipped === true,
        },
        created_at: row.input.message.created_at,
        timezone: row.input.message.timezone,
        suppress_relay: true,
    }});
    const headers = new Headers(op.init.headers);
    headers.set('Idempotency-Key',`shadow:${row.id}`);
    const result = route.receipt.parse(await this.options.im(op.path,{...op.init,headers}));
    this.state.mirrorInput(row.id, result.id);
    this.state.releaseInboundBlobsForInbound(row.id);
  }

  private async approval(output: ExternalOutput, payload: Extract<ChatStreamFact, { kind: 'permission_request' }>): Promise<void> {
    const chat = this.state.chat(output.chatId)!;
    const provider = chatProvider(chat);
    const connection = this.connections.get(connKey(provider, chat.agentId));
    if (this.options.personalAgent?.(chat.agentId) || !connection?.config.ownerOpenId) return;
    const request = payload.permission_request ?? payload;
    const id = String(request.request_id);
    const prior = this.state.approvalForRequest(id);
    if (prior) return;
    this.state.approval(id, output.id, request);
    if (connection.supportsCards === false) {
      const prompt = wechatApprovalPrompt(request);
      const platformId = await connection.send(chat.chatId, prompt, `approval:${id}`);
      this.state.approval(id, output.id, request, platformId);
      return;
    }
    const card = approvalCard(id, request, chat.isGroup);
    const platformId = await connection.send(chat.chatId, '', `approval:${id}`, card);
    this.state.approval(id, output.id, request, platformId);
  }

  async card(agentId: string, value: unknown): Promise<unknown> {
    const event = value as { operator?: { open_id?: string }; context?: { open_message_id?: string }; action?: { value?: { request_id?: string; decision?: string } } };
    const requestId = event.action?.value?.request_id;
    const decision = event.action?.value?.decision;
    const pending = requestId ? this.state.approvalForRequest(requestId) : undefined;
    const connection = this.connections.get(connKey('feishu', agentId));
    if (pending?.settled) return { toast: { type: 'info', content: '审批已结束' }, card: { type: 'raw', data: approvalStatus('已处理') } };
    if (!pending || !connection?.config.ownerOpenId || event.operator?.open_id !== connection.config.ownerOpenId || pending.platformId !== event.context?.open_message_id) {
      return { toast: { type: 'error', content: '此审批不可用或无权操作' } };
    }
    const output = this.state.output(pending.outputId)!;
    if (this.state.chat(output.chatId)!.agentId !== agentId || !['allow_once', 'deny'].includes(decision ?? '')) {
      return { toast: { type: 'error', content: '无效审批' } };
    }
    this.options.store.lifecycle.assert(agentId, output.lifecycle_revision);
    await this.options.permission({ request_id: requestId, decision, agent_id: agentId, lifecycle_revision: output.lifecycle_revision });
    this.state.settleApproval(requestId!);
    return { toast: { type: 'success', content: '已提交审批决定' }, card: { type: 'raw', data: approvalStatus(decision!) } };
  }

  private async resolveApproval(requestId: string, decision: string): Promise<void> {
    const pending = requestId ? this.state.approvalForRequest(requestId) : undefined;
    if (!pending) return;
    const alreadySettled = pending.settled === 1;
    this.state.settleApproval(requestId, 'im');
    const output = this.state.output(pending.outputId)!;
    const chat = this.state.chat(output.chatId)!;
    const provider = chatProvider(chat);
    const connection = this.connections.get(connKey(provider, chat.agentId));
    if (!connection) return;
    if (connection.supportsCards === false) {
      if (!alreadySettled && provider === 'wechat') {
        const label = decision === 'allow_once' || decision === 'allow' ? '已允许' : '已拒绝';
        await connection.send(
          chat.chatId,
          `工具审批已在内部 IM 处理（${label}）。`,
          `approval-im:${requestId}`,
        ).catch(this.options.onError);
      }
      return;
    }
    if (!pending.platformId) return;
    await connection.updateCard(pending.platformId, approvalStatus(decision));
  }

  async stop(): Promise<void> {
    this.stopping = true;
    for (const timer of this.retry.values()) clearTimeout(timer);
    await Promise.allSettled([...this.recovering.values(), ...this.admissions.values(), ...this.dispatches.values(), this.flushing]);
    this.state.close();
  }
}

function ack(type: string, payload: Record<string, unknown> = {}): ProtocolFrame {
  return { type: 'ack', payload: { message_type: type, ...payload } };
}


function approvalCard(id: string, request: Record<string, unknown>, group: boolean): Record<string, unknown> {
  const elements: unknown[] = [{ tag: 'markdown', content: `**${request.tool_name}**\n${group ? '需要 owner 审批；请在内部 IM 查看完整输入' : request.reason ?? '需要审批'}` }];
  for (const [key, value] of Object.entries((request.tool_input ?? {}) as Record<string, unknown>)) {
    const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
    const lines = text.split('\n').length;
    if (group) {
      elements.push({ tag: 'markdown', content: `**${key}**：请在内部 IM 查看完整输入` });
    } else if (text.length > 180 || lines > 2) {
      elements.push({
        tag: 'collapsible_panel',
        expanded: false,
        header: { title: { tag: 'plain_text', content: `${key} · ${lines} 行 · ${text.slice(0, 100)}` } },
        elements: [{ tag: 'div', text: { tag: 'plain_text', content: text.slice(0, 20000) } }],
      });
    } else {
      elements.push({
        tag: 'column_set',
        background_style: 'grey-50',
        columns: [{ tag: 'column', width: 'weighted', weight: 1, elements: [{ tag: 'div', text: { tag: 'plain_text', content: `${key} · ${lines} 行\n${text}` } }] }],
      });
    }
  }
  elements.push({
    tag: 'action',
    actions: [
      { tag: 'button', text: { tag: 'plain_text', content: '允许一次' }, type: 'primary', value: { request_id: id, decision: 'allow_once' } },
      { tag: 'button', text: { tag: 'plain_text', content: '拒绝' }, value: { request_id: id, decision: 'deny' } },
    ],
  });
  return { config: { wide_screen_mode: true, update_multi: true }, elements };
}

function summarizeApprovalInput(toolInput: unknown): string | undefined {
  if (!toolInput || typeof toolInput !== 'object' || Array.isArray(toolInput)) return undefined;
  const entries = Object.entries(toolInput as Record<string, unknown>);
  if (!entries.length) return undefined;
  const lines: string[] = [];
  for (const [key, value] of entries.slice(0, 6)) {
    const raw = typeof value === 'string' ? value : JSON.stringify(value);
    if (raw === undefined) continue;
    const compact = raw.replace(/\s+/g, ' ').trim();
    const chars = Array.from(compact);
    const clipped = chars.length > 120 ? `${chars.slice(0, 120).join('')}…` : compact;
    lines.push(`${key}: ${clipped}`);
  }
  if (entries.length > 6) lines.push(`…共 ${entries.length} 项参数`);
  if (!lines.length) return undefined;
  const joined = lines.join('\n');
  const totalChars = Array.from(joined);
  return totalChars.length > 300 ? `${totalChars.slice(0, 300).join('')}…` : joined;
}

function wechatApprovalPrompt(request: Record<string, unknown>): string {
  const toolName = String(request.tool_name ?? 'tool');
  const reason = typeof request.reason === 'string' && request.reason.trim() ? request.reason.trim() : '需要人工确认受控操作';
  const inputSummary = summarizeApprovalInput(request.tool_input);
  const summaryBlock = inputSummary ? `\n参数摘要：\n${inputSummary}` : '';
  return `【待确认操作】${toolName}\n原因：${reason}${summaryBlock}\n\n请直接回复「允许」（或 1）批准执行，或回复「拒绝 [原因]」（或 2）取消；也可在内部 IM 审批卡片中点击按钮。`;
}

function footerSummary(metadata: CompletedMessage): string | undefined {
  const model = typeof metadata.resolved_model === 'string' ? metadata.resolved_model : '';
  const usage = metadata.token_usage as { context_used?: number; context_window?: number } | undefined;
  const parts = [model.length > 512 ? `${model.slice(0, 512)}...` : model];
  if (usage?.context_used !== undefined && usage.context_window) {
    parts.push(`ctx ${Math.round((100 * usage.context_used) / usage.context_window)}%`);
  }
  const footer = parts.filter(Boolean).join(' · ');
  return footer || undefined;
}

function runtimeCard(text: string, metadata: CompletedMessage): Record<string, unknown> | undefined {
  const footer = footerSummary(metadata);
  if (!footer) return;
  return {
    config: { wide_screen_mode: true },
    elements: [{ tag: 'markdown', content: text }, { tag: 'hr' }, { tag: 'note', elements: [{ tag: 'plain_text', content: footer }] }],
  };
}

function appendPlainRuntimeFooter(text: string, metadata: CompletedMessage): string {
  const footer = footerSummary(metadata);
  if (!footer) return text;
  return `${text}\n\n—\n${footer}`;
}

const TERMINAL_MIRROR_HTTP_STATUSES = new Set([400, 403, 404, 410, 413, 415, 422]);

function isTerminalMirrorHttpError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const status = (error as { status?: unknown; statusCode?: unknown }).status
    ?? (error as { statusCode?: unknown }).statusCode;
  if (typeof status === 'number' && TERMINAL_MIRROR_HTTP_STATUSES.has(status)) return true;
  const message = error instanceof Error ? error.message : '';
  const match = /\bIM request failed \((\d{3})\)/.exec(message);
  return !!match && TERMINAL_MIRROR_HTTP_STATUSES.has(Number(match[1]));
}

function localizeApprovalDecision(decision: string): string {
  if (decision === 'allow_once' || decision === 'allow' || decision === 'allow_session') return '已允许';
  if (decision === 'deny') return '已拒绝';
  return decision;
}

function approvalStatus(decision: string): Record<string, unknown> {
  return { config: { update_multi: true }, elements: [{ tag: 'markdown', content: `审批已结束：${localizeApprovalDecision(decision)}` }] };
}

function chatTitle(chat: ExternalChat, agentName?: (agentId: string) => string | undefined): string {
  const label = agentName?.(chat.agentId)?.trim() || chat.agentId;
  return [label, ...(chat.isGroup && chat.name ? [chat.name] : []), chatProvider(chat)].join(' · ');
}

function parseWeChatApprovalCommand(text: string): { decision: 'allow_once' | 'deny'; reason?: string } | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  if (/^(?:允许|同意|批准|allow|yes|1)$/i.test(trimmed)) {
    return { decision: 'allow_once' };
  }
  const denyMatch = /^(?:拒绝|不同意|deny|no|2)(?:\s+([\s\S]+))?$/i.exec(trimmed);
  if (denyMatch) {
    const reason = denyMatch[1]?.trim();
    return { decision: 'deny', ...(reason ? { reason } : {}) };
  }
  return undefined;
}

function isOutboundFileStagingUrl(url: string): boolean {
  return url.startsWith('external:out:') && url.includes(':file:');
}

function stripLocalPath(att: ChatAttachment & { local_path?: string }): ChatAttachment {
  const { local_path: _localPath, ...clean } = att;
  return clean;
}

function stripLocalPaths(attachments: ReadonlyArray<ChatAttachment & { local_path?: string }>): ChatAttachment[] {
  return attachments.map(stripLocalPath);
}

function summarizeExternalMediaPlaceholders(parts: ExternalStoredMessage['parts']): string {
  return parts
    .map(part => (part.type === 'text' ? part.text : part.type === 'file' ? `[文件: ${part.fileName}]` : '[图片]'))
    .join('');
}

function formatDeterministicInboundMediaError(error: unknown, kind: 'image' | 'file', fileName?: string): string | undefined {
  if (error instanceof FeishuPermissionError) {
    const label = kind === 'file' ? `文件「${fileName ?? '文件'}」` : '图片';
    return `无法接收${label}：飞书应用缺少 ${error.scope}（获取与上传图片或文件资源）权限，请在飞书开放平台开通并重新发布应用后再试。`;
  }
  if (error instanceof FeishuFileValidationError) {
    if (error.code === 'feishu_file_empty') {
      return `无法接收文件「${fileName ?? '文件'}」：文件内容为空（0 字节），无法处理。`;
    }
    if (error.code === 'feishu_file_too_large') {
      return `无法接收文件「${fileName ?? '文件'}」：文件大小超过 25 MiB 上限，请压缩或拆分后重新发送。`;
    }
    if (error.code === 'feishu_image_empty') {
      return '无法接收图片：图片内容为空（0 字节），无法处理。';
    }
    return '无法接收图片：图片大小超过 20 MiB 上限，请压缩后重新发送。';
  }
  return undefined;
}

function inspectRasterImageBuffer(bytes: Buffer): { mime: string; width: number; height: number } | undefined {
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    return { mime: 'image/png', width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  if (bytes.length >= 10 && (bytes.subarray(0, 6).toString('ascii') === 'GIF87a' || bytes.subarray(0, 6).toString('ascii') === 'GIF89a')) {
    return { mime: 'image/gif', width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
  }
  if (bytes.length >= 30 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') {
    const chunk = bytes.subarray(12, 16).toString('ascii');
    if (chunk === 'VP8X') {
      const width = 1 + bytes.readUIntLE(24, 3);
      const height = 1 + bytes.readUIntLE(27, 3);
      return { mime: 'image/webp', width, height };
    }
    return { mime: 'image/webp', width: 1, height: 1 };
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    let offset = 2;
    while (offset + 8 < bytes.length) {
      if (bytes[offset] !== 0xff) { offset++; continue; }
      const marker = bytes[offset + 1]!;
      if (marker === 0xff) { offset++; continue; }
      if (marker === 0xd8 || marker === 0xd9) { offset += 2; continue; }
      const segLen = bytes.readUInt16BE(offset + 2);
      if (segLen < 2 || offset + 2 + segLen > bytes.length) break;
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        const height = bytes.readUInt16BE(offset + 5);
        const width = bytes.readUInt16BE(offset + 7);
        return { mime: 'image/jpeg', width, height };
      }
      offset += 2 + segLen;
    }
    return { mime: 'image/jpeg', width: 1, height: 1 };
  }
  return undefined;
}
