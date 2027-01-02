import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import https from 'node:https';
import { extname } from 'node:path';
import {
  Client,
  WSClient,
  EventDispatcher,
  defaultHttpInstance,
  type HttpInstance,
  type HttpRequestOptions,
} from '@larksuiteoapi/node-sdk';
import { RelayDeliveryError } from './delivery-error.js';
import { sanitizeExternalFileName } from './file-name.js';

export const FEISHU_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
export const FEISHU_IMAGE_TIMEOUT_MS = 30_000;
export const FEISHU_FILE_MAX_BYTES = 25 * 1024 * 1024;
export const FEISHU_FILE_TIMEOUT_MS = 60_000;

const MAX_ERROR_BODY_BYTES = 16 * 1024;
const FEISHU_PERMISSION_DENIED_CODES = new Set([99991672, 99991679, 230027]);

interface ScopedHttpTimeout {
  signal: AbortSignal;
}

class FeishuTransportTimeoutError extends Error {
  constructor(message = 'Feishu transport timed out') {
    super(message);
    this.name = 'FeishuTransportTimeoutError';
  }
}

function isTransportTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { code?: unknown; name?: unknown; message?: unknown };
  if (err.code === 'ETIMEDOUT' || err.name === 'TimeoutError') return true;
  if (err.code === 'ECONNABORTED' && typeof err.message === 'string' && /timeout/i.test(err.message)) return true;
  return false;
}

const scopedHttpTimeout = new AsyncLocalStorage<ScopedHttpTimeout>();

/** Wrap the SDK's default HTTP client so media upload/download calls attach a per-call AbortSignal without racing Axios timeout timers. */
function createTimedFeishuHttpInstance(): HttpInstance {
  // The SDK installs a response interceptor on `defaultHttpInstance` that unwraps AxiosResponse to `R`.
  const base = defaultHttpInstance as unknown as HttpInstance;
  const applyScope = <D>(opts?: HttpRequestOptions<D>): HttpRequestOptions<D> & { signal?: AbortSignal } => {
    const scope = scopedHttpTimeout.getStore();
    if (!scope) return opts ?? {};
    return {
      ...(opts ?? {}),
      signal: scope.signal,
    };
  };
  return {
    request: <T = unknown, R = T, D = unknown>(opts: HttpRequestOptions<D>) =>
      base.request<T, R, D>(applyScope(opts)),
    get: <T = unknown, R = T, D = unknown>(url: string, opts?: HttpRequestOptions<D>) =>
      base.get<T, R, D>(url, applyScope(opts)),
    delete: <T = unknown, R = T, D = unknown>(url: string, opts?: HttpRequestOptions<D>) =>
      base.delete<T, R, D>(url, applyScope(opts)),
    head: <T = unknown, R = T, D = unknown>(url: string, opts?: HttpRequestOptions<D>) =>
      base.head<T, R, D>(url, applyScope(opts)),
    options: <T = unknown, R = T, D = unknown>(url: string, opts?: HttpRequestOptions<D>) =>
      base.options<T, R, D>(url, applyScope(opts)),
    post: <T = unknown, R = T, D = unknown>(url: string, data?: D, opts?: HttpRequestOptions<D>) =>
      base.post<T, R, D>(url, data, applyScope(opts)),
    put: <T = unknown, R = T, D = unknown>(url: string, data?: D, opts?: HttpRequestOptions<D>) =>
      base.put<T, R, D>(url, data, applyScope(opts)),
    patch: <T = unknown, R = T, D = unknown>(url: string, data?: D, opts?: HttpRequestOptions<D>) =>
      base.patch<T, R, D>(url, data, applyScope(opts)),
  };
}

export type FeishuDiagnosticCheck = {
  check_id: string;
  state: 'satisfied' | 'missing' | 'unknown';
  effect: string;
  remediation: string;
  required: {
    accepted_scope_sets: string[][];
    recommended_scopes: string[];
  };
};

export type FeishuStatusReport =
  | string
  | {
      state: string;
      code?: string;
      message?: string;
      diagnosticsState?: 'ok' | 'limited' | 'unknown';
      checks?: FeishuDiagnosticCheck[];
    };

export interface FeishuOutboundFile {
  data: Buffer;
  mediaType: string;
  fileName: string;
}

export const FEISHU_RESOURCE_MISSING_CHECK: FeishuDiagnosticCheck = {
  check_id: 'feishu.resource_access',
  state: 'missing',
  effect: '无法在飞书收发图片或文件附件，基础文字消息不受影响。',
  remediation: '请在飞书开放平台为该应用授予 im:resource（获取与上传图片或文件资源）权限并重新发布应用版本。',
  required: {
    accepted_scope_sets: [['im:resource']],
    recommended_scopes: ['im:resource'],
  },
};

/** Bounded Feishu missing-permission error; never includes HTTP credentials or raw headers. */
export class FeishuPermissionError extends RelayDeliveryError {
  readonly scope: string;
  readonly apiCode?: number;

  constructor(
    scope = 'im:resource',
    apiCode?: number,
    message = `飞书应用缺少 ${scope}（获取与上传图片或文件资源）权限，请在飞书开放平台开通并重新发布应用后再试。`,
  ) {
    super(message, 'not-sent', 'feishu_missing_resource_scope');
    this.name = 'FeishuPermissionError';
    this.scope = scope;
    this.apiCode = apiCode;
  }
}

export type FeishuMediaValidationCode =
  | 'feishu_file_empty'
  | 'feishu_file_too_large'
  | 'feishu_image_empty'
  | 'feishu_image_too_large';

/** Deterministic pre-admission media error (empty or oversized) for Feishu inbound files and images. */
export class FeishuFileValidationError extends Error {
  constructor(message: string, readonly code: FeishuMediaValidationCode) {
    super(message);
    this.name = 'FeishuFileValidationError';
  }
}

export type FeishuUploadFileType = 'opus' | 'mp4' | 'pdf' | 'doc' | 'xls' | 'ppt' | 'stream';

/** Map an outbound filename and MIME type to Feishu `im.v1.file.create`'s `file_type` enum. */
export function resolveFeishuFileType(fileName: string, mediaType?: string): FeishuUploadFileType {
  const ext = extname(fileName).toLowerCase();
  if (ext === '.opus' || mediaType === 'audio/opus') return 'opus';
  if (ext === '.mp4' || mediaType === 'video/mp4') return 'mp4';
  if (ext === '.pdf' || mediaType === 'application/pdf') return 'pdf';
  if (ext === '.doc' || ext === '.docx') return 'doc';
  if (ext === '.xls' || ext === '.xlsx') return 'xls';
  if (ext === '.ppt' || ext === '.pptx') return 'ppt';
  return 'stream';
}

export interface FeishuConfiguration { appId: string; appSecret: string; botOpenId?: string; ownerOpenId?: string; domain?: string }
export interface FeishuMessage {
  messageId: string; chatId: string; senderId: string; isGroup: boolean; mentioned: boolean; time: string;
  parentId?: string; mentionIds?: string[]; botMentions?: string[];
  senderName?: string; chatName?: string; contextOnly?: boolean;
  parts: (
    | { type: 'text'; text: string }
    | { type: 'image'; key: string }
    | { type: 'file'; key: string; fileName: string }
  )[];
}
interface MessageEvent {
  sender: { sender_type: string; sender_id?: { open_id?: string } };
  message: { message_id: string; parent_id?: string; chat_id: string; chat_type: string; message_type: string; create_time: string; content: string;
    mentions?: { key: string; name: string; id: { open_id?: string } }[] };
}

/** Keep platform identities and content order intact; @all never means @this-bot. */
export function parseFeishuMessage(event: MessageEvent, botId: string): FeishuMessage | undefined {
  const senderId = event.sender.sender_id?.open_id;
  if (!senderId || senderId === botId || event.sender.sender_type !== 'user') return;
  const message = event.message; const mentions = message.mentions ?? [];
  const botMentionSet = new Set<string>();
  for (const mention of mentions) {
    if (mention.id?.open_id === botId && mention.name) botMentionSet.add(`@${mention.name}`);
  }
  const replace = (text: string) => mentions.reduce((text, mention) => text.split(mention.key).join(`@${mention.name}`), text);
  let parsedBody: unknown;
  try { parsedBody = JSON.parse(message.content); } catch { return; }
  if (!parsedBody || typeof parsedBody !== 'object' || Array.isArray(parsedBody)) return;
  const body = parsedBody as Record<string, unknown>;
  const parts: FeishuMessage['parts'] = [];
  if (message.message_type === 'text') parts.push({ type: 'text', text: replace(String(body.text ?? '')) });
  if (message.message_type === 'image' && typeof body.image_key === 'string') parts.push({ type: 'image', key: body.image_key });
  if (message.message_type === 'file' && typeof body.file_key === 'string' && body.file_key.trim()) {
    const fileName = sanitizeExternalFileName(
      typeof body.file_name === 'string' ? body.file_name : undefined,
      `${body.file_key.trim()}.bin`,
    );
    parts.push({ type: 'file', key: body.file_key.trim(), fileName });
  }
  if (message.message_type === 'post') {
    const rawPost = ('content' in body || 'title' in body)
      ? body
      : (body.zh_cn ?? body.en_us ?? Object.values(body).find(value => value !== null && typeof value === 'object' && !Array.isArray(value)));
    if (!rawPost || typeof rawPost !== 'object' || Array.isArray(rawPost)) return;
    const post = rawPost as { title?: unknown; content?: unknown };
    if (typeof post.title === 'string' && post.title) parts.push({ type: 'text', text: `${post.title}\n` });
    const lines = Array.isArray(post.content) ? post.content : [];
    for (const [index, line] of lines.entries()) {
      if (!Array.isArray(line)) continue;
      if (index) parts.push({ type: 'text', text: '\n' });
      for (const rawItem of line) {
        if (!rawItem || typeof rawItem !== 'object') continue;
        const item = rawItem as Record<string, unknown>;
        if (item.tag === 'img' && typeof item.image_key === 'string') parts.push({ type: 'image', key: item.image_key });
        else if (item.tag === 'at') {
          const resolvedName = item.user_name ?? mentions.find(m => m.id?.open_id === item.user_id)?.name ?? item.user_id;
          const token = `@${resolvedName ?? ''}`;
          if (item.user_id === botId && resolvedName) botMentionSet.add(token);
          parts.push({ type: 'text', text: token });
        }
        else if (typeof item.text === 'string') {
          let text = replace(item.text);
          if (item.tag === 'a' && typeof item.href === 'string') text = `[${text}](${item.href})`;
          if (item.tag === 'code_block') text = `\n\`\`\`${item.language ?? ''}\n${text}\n\`\`\`\n`;
          for (const style of Array.isArray(item.style) ? item.style : []) {
            if (style === 'bold') text = `**${text}**`;
            if (style === 'italic') text = `*${text}*`;
            if (style === 'lineThrough') text = `~~${text}~~`;
          }
          parts.push({ type: 'text', text });
        }
      }
    }
  }
  if (!parts.length) return;
  const mentionIds = mentions.flatMap(mention => mention.id?.open_id ? [mention.id.open_id] : []);
  if (botMentionSet.size > 0 && !mentionIds.includes(botId)) mentionIds.push(botId);
  const mentioned = mentions.some(mention => mention.id?.open_id === botId) || botMentionSet.size > 0;
  return {
    messageId: message.message_id,
    chatId: message.chat_id,
    senderId,
    isGroup: message.chat_type === 'group',
    parentId: message.parent_id,
    mentionIds,
    ...(botMentionSet.size > 0 ? { botMentions: [...botMentionSet] } : {}),
    mentioned,
    time: message.create_time,
    parts,
  };
}

/** Official SDK transport; persistence, authorization, and retry decisions belong to the node. */
export class FeishuConnection {
  private readonly client: Client;
  private readonly socket: WSClient;
  private readonly dispatcher: EventDispatcher;
  private resourceScopeMissing = false;

  constructor(readonly config: FeishuConfiguration, private readonly options: {
    receive(message: FeishuMessage): Promise<void>;
    card?(event: unknown): Promise<unknown>;
    status?(report: FeishuStatusReport): void;
    metadata?(patch: { bot_open_id?: string; owner_open_id?: string }): void;
    onError(error: Error): void;
    imageMaxBytes?: number;
    imageTimeoutMs?: number;
    fileMaxBytes?: number;
    fileTimeoutMs?: number;
  }) {
    // SDK error objects may include HTTP credentials. Only bounded product errors leave this adapter.
    const logger = { error: () => options.onError(new Error('Feishu SDK transport error')), warn() {}, info() {}, debug() {}, trace() {} };
    const common = { appId: config.appId, appSecret: config.appSecret, domain: config.domain ?? 'https://open.feishu.cn', logger };
    this.client = new Client({ ...common, httpInstance: createTimedFeishuHttpInstance() });
    this.dispatcher = new EventDispatcher({ logger });
    this.socket = new WSClient({ ...common, agent: https.globalAgent, handshakeTimeoutMs: 10000,
      onReady: () => this.emitStatus('ready'), onReconnected: () => this.emitStatus('ready'),
      onReconnecting: () => this.emitStatus('reconnecting'), onError: () => this.emitStatus('failed') });
  }

  private emitStatus(state: string): void {
    if (state === 'ready' && this.resourceScopeMissing) {
      this.options.status?.({
        state: 'ready',
        code: 'missing_resource_scope',
        message: 'Feishu connected (missing im:resource)',
        diagnosticsState: 'limited',
        checks: [FEISHU_RESOURCE_MISSING_CHECK],
      });
      return;
    }
    if (state === 'ready') {
      this.options.status?.({
        state: 'ready',
        diagnosticsState: 'ok',
        checks: [],
      });
      return;
    }
    this.options.status?.(state);
  }

  private markResourceScopeMissing(): void {
    this.resourceScopeMissing = true;
    this.emitStatus('ready');
  }

  private markResourceScopeRecovered(): void {
    if (!this.resourceScopeMissing) return;
    this.resourceScopeMissing = false;
    this.emitStatus('ready');
  }

  async start(): Promise<void> {
    const response = await this.call(() => this.client.request({ method: 'GET', url: '/open-apis/bot/v3/info' })) as { code?: number; bot?: { open_id?: string } };
    check(response);
    if (!response.bot?.open_id || this.config.botOpenId && response.bot.open_id !== this.config.botOpenId) throw new Error('Feishu configured bot identity does not match authenticated app');
    this.config.botOpenId = response.bot.open_id;
    this.options.metadata?.({ bot_open_id: response.bot.open_id });
    await this.socket.start({ eventDispatcher: this.dispatcher.register({
      'im.message.receive_v1': async event => {
        const message = parseFeishuMessage(event, this.config.botOpenId!);
        if (!message) return;
        // Preserve the established first live sender binding; history never establishes ownership.
        if (!this.config.ownerOpenId) { this.config.ownerOpenId = message.senderId; this.options.metadata?.({ owner_open_id: message.senderId }); }
        await this.enrich(message);
        if (message.isGroup && message.mentioned) await this.history(message);
        await this.options.receive(message);
      },
      'card.action.trigger': async (event: unknown) => this.options.card?.(event),
    }) });
  }
  get state() { return this.socket.getConnectionStatus().state; }
  private async enrich(message: FeishuMessage): Promise<void> {
    try {
      const response = await this.call(() => this.client.im.v1.message.get({ path: { message_id: message.messageId }, params: { with_sender_name: true } }));
      check(response); message.senderName = response.data?.items?.[0]?.sender?.sender_name;
      if (message.isGroup) {
        const chat = await this.call(() => this.client.im.v1.chat.get({ path: { chat_id: message.chatId } })); check(chat); message.chatName = chat.data?.name;
      }
    } catch (error) { this.options.onError(error as Error); }
  }
  /** Resolve the author of a quoted message within the original platform chat. */
  async quotedSender(chatId: string, messageId: string): Promise<string | undefined> {
    const result = await this.call(() => this.client.im.v1.message.get({ path: { message_id: messageId } }));
    check(result);
    const original = result.data?.items?.find(item => item.chat_id === chatId && item.message_id === messageId);
    // Lark identifies a bot sender with the app ID, and people with open IDs.
    if (original?.sender?.id === this.config.appId) return this.config.botOpenId;
    return original?.sender?.id;
  }
  private async history(trigger: FeishuMessage): Promise<void> {
    try {
      const response = await this.call(() => this.client.im.v1.message.list({ params: { container_id_type: 'chat', container_id: trigger.chatId, end_time: String(Math.ceil(Number(trigger.time) / 1000)), sort_type: 'ByCreateTimeDesc', page_size: 50, with_sender_name: true } }));
      check(response);
      for (const item of (response.data?.items ?? []).reverse()) {
        if (!item.message_id || !item.body || !item.sender || Number(item.create_time) >= Number(trigger.time)) continue;
        const message = parseFeishuMessage({ sender: { sender_type: item.sender.sender_type, sender_id: { open_id: item.sender.id } }, message: {
          message_id: item.message_id, chat_id: trigger.chatId, chat_type: 'group', message_type: item.msg_type!, create_time: item.create_time!, content: item.body.content,
          mentions: item.mentions?.map(mention => ({ key: mention.key, name: mention.name, id: { open_id: mention.id } })),
        } }, this.config.botOpenId!);
        if (message) await this.options.receive({ ...message, senderName: item.sender.sender_name, chatName: trigger.chatName, contextOnly: true });
      }
    } catch (error) { this.options.onError(error as Error); }
  }

  /** Two-phase outbound send: upload all media in Phase 1 (deterministic `not-sent` on failure), then dispatch messages in Phase 2. */
  async send(
    chatId: string,
    text: string,
    operationId: string,
    card?: Record<string, unknown>,
    images?: { data: Buffer; mediaType: string }[],
    files?: FeishuOutboundFile[],
  ): Promise<string> {
    const willSendBody = Boolean(text.trim() || card || (!images?.length && !files?.length));
    let rendered = text;
    let renderedCard = card;
    const uploadedImageKeys: string[] = [];
    const uploadedFileKeys: string[] = [];

    // Phase 1: upload all media before creating any chat message so upload failures remain deterministic `not-sent`.
    const imageUploadTimeoutMs = this.options.imageTimeoutMs ?? FEISHU_IMAGE_TIMEOUT_MS;
    const fileUploadTimeoutMs = this.options.fileTimeoutMs ?? FEISHU_FILE_TIMEOUT_MS;
    try {
      if (willSendBody) {
        rendered = await renderFeishuImages(text, async data => {
          const uploaded = await this.callUploadResource(
            () => this.client.im.v1.image.create({ data: { image_type: 'message', image: data } }),
            imageUploadTimeoutMs,
            'image',
          );
          if (!uploaded?.image_key) throw new RelayDeliveryError('Feishu returned no image identity', 'not-sent', 'feishu_upload_failed');
          this.markResourceScopeRecovered();
          return uploaded.image_key;
        });
        if (renderedCard && rendered !== text) {
          renderedCard = JSON.parse(
            JSON.stringify(renderedCard).replaceAll(JSON.stringify(text).slice(1, -1), JSON.stringify(rendered).slice(1, -1)),
          ) as Record<string, unknown>;
        }
      }
      for (const img of images ?? []) {
        const uploaded = await this.callUploadResource(
          () => this.client.im.v1.image.create({ data: { image_type: 'message', image: img.data } }),
          imageUploadTimeoutMs,
          'image',
        );
        if (!uploaded?.image_key) throw new RelayDeliveryError('Feishu returned no image identity', 'not-sent', 'feishu_upload_failed');
        this.markResourceScopeRecovered();
        uploadedImageKeys.push(uploaded.image_key);
      }
      for (const file of files ?? []) {
        if (!file.data.length) throw new RelayDeliveryError('Feishu does not accept empty files', 'not-sent', 'feishu_file_empty');
        if (file.data.length > FEISHU_FILE_MAX_BYTES) {
          throw new RelayDeliveryError(`File exceeds ${FEISHU_FILE_MAX_BYTES} bytes`, 'not-sent', 'feishu_file_too_large');
        }
        const fileType = resolveFeishuFileType(file.fileName, file.mediaType);
        const uploaded = await this.callUploadResource(
          () => this.client.im.v1.file.create({
            data: {
              file_type: fileType,
              file_name: file.fileName,
              file: file.data,
            },
          }),
          fileUploadTimeoutMs,
          'file',
        );
        if (!uploaded?.file_key) throw new RelayDeliveryError('Feishu returned no file identity', 'not-sent', 'feishu_upload_failed');
        this.markResourceScopeRecovered();
        uploadedFileKeys.push(uploaded.file_key);
      }
    } catch (error) {
      if (error instanceof RelayDeliveryError) throw error;
      throw new RelayDeliveryError(
        error instanceof Error && error.message ? error.message : 'Feishu attachment upload failed before sending',
        'not-sent',
        'feishu_upload_failed',
      );
    }

    // Phase 2: dispatch messages with deterministic UUIDs; errors after this point have unknown delivery outcome.
    let lastMessageId = '';
    if (willSendBody) {
      const result = await this.call(() => this.client.im.v1.message.create({ params: { receive_id_type: 'chat_id' }, data: {
        receive_id: chatId, msg_type: renderedCard ? 'interactive' : 'post',
        content: JSON.stringify(renderedCard ?? { zh_cn: { title: '', content: [[{ tag: 'md', text: rendered }]] } }),
        uuid: createHash('sha256').update(operationId).digest('hex').slice(0, 32),
      } }));
      check(result); if (!result.data?.message_id) throw new Error('Feishu returned no message identity');
      lastMessageId = result.data.message_id;
    }
    for (const [index, imageKey] of uploadedImageKeys.entries()) {
      const imgResult = await this.call(() => this.client.im.v1.message.create({
        params: { receive_id_type: 'chat_id' },
        data: {
          receive_id: chatId,
          msg_type: 'image',
          content: JSON.stringify({ image_key: imageKey }),
          uuid: createHash('sha256').update(`${operationId}:image:${index}`).digest('hex').slice(0, 32),
        },
      }));
      check(imgResult);
      if (!imgResult.data?.message_id) throw new Error('Feishu returned no message identity');
      lastMessageId = imgResult.data.message_id;
    }
    for (const [index, fileKey] of uploadedFileKeys.entries()) {
      const fileResult = await this.call(() => this.client.im.v1.message.create({
        params: { receive_id_type: 'chat_id' },
        data: {
          receive_id: chatId,
          msg_type: 'file',
          content: JSON.stringify({ file_key: fileKey }),
          uuid: createHash('sha256').update(`${operationId}:file:${index}`).digest('hex').slice(0, 32),
        },
      }));
      check(fileResult);
      if (!fileResult.data?.message_id) throw new Error('Feishu returned no message identity');
      lastMessageId = fileResult.data.message_id;
    }
    return lastMessageId;
  }

  async updateCard(messageId: string, card: Record<string, unknown>): Promise<void> {
    check(await this.call(() => this.client.im.v1.message.patch({ path: { message_id: messageId }, data: { content: JSON.stringify(card) } })));
  }
  /** Add a message reaction, or remove the Bot's prior reaction by ID. */
  async reaction(messageId: string, reactionId?: string, emoji = 'THINKING'): Promise<string | undefined> {
    if (reactionId) { check(await this.call(() => this.client.im.v1.messageReaction.delete({ path: { message_id: messageId, reaction_id: reactionId } }))); return; }
    const result = await this.call(() => this.client.im.v1.messageReaction.create({ path: { message_id: messageId }, data: { reaction_type: { emoji_type: emoji } } }));
    check(result); return result.data?.reaction_id;
  }

  async image(messageId: string, key: string): Promise<{ data: Buffer; mediaType: string }> {
    return this.downloadResource(
      messageId,
      key,
      'image',
      this.options.imageMaxBytes ?? FEISHU_IMAGE_MAX_BYTES,
      this.options.imageTimeoutMs ?? FEISHU_IMAGE_TIMEOUT_MS,
      'image/png',
    );
  }

  /** Stream-download an inbound Feishu file attachment with bounded size (`1 B .. 25 MiB`) and timeout (`60s`). */
  async file(messageId: string, key: string): Promise<{ data: Buffer; mediaType: string }> {
    return this.downloadResource(
      messageId,
      key,
      'file',
      this.options.fileMaxBytes ?? FEISHU_FILE_MAX_BYTES,
      this.options.fileTimeoutMs ?? FEISHU_FILE_TIMEOUT_MS,
      'application/octet-stream',
    );
  }

  private async downloadResource(
    messageId: string,
    key: string,
    resourceType: 'image' | 'file',
    maxBytes: number,
    timeoutMs: number,
    fallbackMediaType: string,
  ): Promise<{ data: Buffer; mediaType: string }> {
    const label = resourceType === 'file' ? 'file' : 'image';
    const controller = new AbortController();
    let stream: (AsyncIterable<Uint8Array | Buffer> & { destroy?: (error?: Error) => void }) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const timeoutError = () => new Error(`Feishu ${label} download timed out after ${timeoutMs}ms`);
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        const error = timeoutError();
        controller.abort(error);
        stream?.destroy?.(error);
        reject(error);
      }, timeoutMs);
      timer.unref?.();
    });
    const downloadTask = scopedHttpTimeout.run({ signal: controller.signal }, async () => {
      const result = await this.callResource(() =>
        this.client.im.v1.messageResource.get({ path: { message_id: messageId, file_key: key }, params: { type: resourceType } }),
      );
      const declaredLength = Number(result.headers?.['content-length']);
      stream = result.getReadableStream() as typeof stream;
      if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
        stream?.destroy?.();
        throw new FeishuFileValidationError(
          `Feishu ${label} exceeds ${maxBytes} bytes`,
          resourceType === 'file' ? 'feishu_file_too_large' : 'feishu_image_too_large',
        );
      }
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      for await (const chunk of stream!) {
        const buf = Buffer.from(chunk);
        totalBytes += buf.byteLength;
        if (totalBytes > maxBytes) {
          stream?.destroy?.();
          throw new FeishuFileValidationError(
            `Feishu ${label} exceeds ${maxBytes} bytes`,
            resourceType === 'file' ? 'feishu_file_too_large' : 'feishu_image_too_large',
          );
        }
        chunks.push(buf);
      }
      if (totalBytes === 0) {
        throw new FeishuFileValidationError(
          `Feishu ${label} is empty (0 bytes)`,
          resourceType === 'file' ? 'feishu_file_empty' : 'feishu_image_empty',
        );
      }
      return {
        data: Buffer.concat(chunks, totalBytes),
        mediaType: String(result.headers?.['content-type'] ?? fallbackMediaType).split(';')[0]!.trim() || fallbackMediaType,
      };
    });
    // Prevent late abort rejections after timeout wins the race from becoming unhandled rejections.
    downloadTask.catch(() => {});
    try {
      const downloaded = await Promise.race([downloadTask, timeoutPromise]);
      this.markResourceScopeRecovered();
      return downloaded;
    } catch (error) {
      if (timedOut || controller.signal.aborted || error instanceof FeishuTransportTimeoutError || isTransportTimeoutError(error)) {
        throw timeoutError();
      }
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Run a Phase 1 media upload with an explicit timeout and abort signal; timeout is deterministic `not-sent`. */
  private async callUploadResource<T>(
    operation: () => Promise<T>,
    timeoutMs: number,
    label: 'image' | 'file',
  ): Promise<T> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const timeoutError = () =>
      new RelayDeliveryError(`Feishu ${label} upload timed out after ${timeoutMs}ms`, 'not-sent', 'feishu_upload_timeout');
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        const error = timeoutError();
        controller.abort(error);
        reject(error);
      }, timeoutMs);
      timer.unref?.();
    });
    const uploadTask = scopedHttpTimeout.run({ signal: controller.signal }, () => this.callResource(operation));
    uploadTask.catch(() => {});
    try {
      return await Promise.race([uploadTask, timeoutPromise]);
    } catch (error) {
      if (timedOut || controller.signal.aborted || error instanceof FeishuTransportTimeoutError || isTransportTimeoutError(error)) {
        throw timeoutError();
      }
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async callResource<T>(operation: () => Promise<T>): Promise<T> {
    try {
      const result = await operation();
      const maybeCode = (result as { code?: unknown; msg?: unknown } | null)?.code;
      if (typeof maybeCode === 'number' && maybeCode !== 0) {
        const msg = typeof (result as { msg?: unknown })?.msg === 'string' ? (result as { msg: string }).msg : '';
        if (isFeishuResourcePermissionError(maybeCode, msg)) {
          this.markResourceScopeMissing();
          throw new FeishuPermissionError('im:resource', maybeCode);
        }
        throw new Error(`Feishu API rejected request (code ${maybeCode})`);
      }
      return result;
    } catch (error) {
      if (
        error instanceof FeishuPermissionError
        || error instanceof FeishuFileValidationError
        || error instanceof RelayDeliveryError
        || error instanceof FeishuTransportTimeoutError
      ) {
        throw error;
      }
      if (isTransportTimeoutError(error)) {
        throw new FeishuTransportTimeoutError();
      }
      const parsed = await extractBoundedFeishuError(error);
      if (parsed && isFeishuResourcePermissionError(parsed.code, parsed.msg)) {
        this.markResourceScopeMissing();
        throw new FeishuPermissionError('im:resource', parsed.code);
      }
      throw new Error('Feishu request failed; remote outcome may be unknown');
    }
  }

  private async call<T>(operation: () => Promise<T>): Promise<T> {
    try { return await operation(); } catch { throw new Error('Feishu request failed; remote outcome may be unknown'); }
  }
  stop(): void { this.socket.close({ force: true }); this.options.status?.('stopped'); }
}

function check(result: { code?: number }): void { if (result.code) throw new Error(`Feishu API rejected request (code ${result.code})`); }

function isFeishuResourcePermissionError(code?: number, msg?: string): boolean {
  if (typeof code === 'number' && FEISHU_PERMISSION_DENIED_CODES.has(code)) return true;
  if (typeof msg === 'string' && /\bim:resource\b/i.test(msg)) return true;
  return false;
}

/** Safely inspect bounded Feishu OpenAPI error code/msg from object or streaming Axios responses without leaking secrets. */
async function extractBoundedFeishuError(error: unknown): Promise<{ code?: number; msg?: string } | undefined> {
  if (!error || typeof error !== 'object') return undefined;
  const errObj = error as {
    code?: unknown;
    msg?: unknown;
    response?: { data?: unknown };
  };
  if (typeof errObj.code === 'number') {
    return { code: errObj.code, msg: typeof errObj.msg === 'string' ? errObj.msg.slice(0, 512) : undefined };
  }
  const data = errObj.response?.data;
  if (!data) return undefined;
  if (typeof data === 'object' && !Buffer.isBuffer(data) && !(Symbol.asyncIterator in data)) {
    const obj = data as { code?: unknown; msg?: unknown };
    if (typeof obj.code === 'number' || typeof obj.msg === 'string') {
      return {
        code: typeof obj.code === 'number' ? obj.code : undefined,
        msg: typeof obj.msg === 'string' ? obj.msg.slice(0, 512) : undefined,
      };
    }
    return undefined;
  }
  let rawText = '';
  try {
    if (typeof data === 'string') {
      rawText = data.slice(0, MAX_ERROR_BODY_BYTES);
    } else if (Buffer.isBuffer(data) || data instanceof Uint8Array) {
      rawText = Buffer.from(data).subarray(0, MAX_ERROR_BODY_BYTES).toString('utf8');
    } else if (typeof data === 'object' && Symbol.asyncIterator in data) {
      const stream = data as AsyncIterable<Uint8Array | Buffer | string> & { destroy?: () => void };
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of stream) {
        const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk);
        const remaining = MAX_ERROR_BODY_BYTES - total;
        if (remaining <= 0) {
          stream.destroy?.();
          break;
        }
        chunks.push(buf.byteLength > remaining ? buf.subarray(0, remaining) : buf);
        total += Math.min(buf.byteLength, remaining);
        if (total >= MAX_ERROR_BODY_BYTES) {
          stream.destroy?.();
          break;
        }
      }
      rawText = Buffer.concat(chunks, total).toString('utf8');
    }
  } catch {
    return undefined;
  }
  if (!rawText.trim()) return undefined;
  try {
    const parsed = JSON.parse(rawText) as { code?: unknown; msg?: unknown };
    return {
      code: typeof parsed.code === 'number' ? parsed.code : undefined,
      msg: typeof parsed.msg === 'string' ? parsed.msg.slice(0, 512) : undefined,
    };
  } catch {
    return /\bim:resource\b/i.test(rawText) ? { msg: 'im:resource' } : undefined;
  }
}

/** Only explicit image bytes are uploaded; remote links and code remain inert. */
export async function renderFeishuImages(text: string, upload: (data: Buffer) => Promise<string>): Promise<string> {
  const pieces = text.split(/(```[\s\S]*?```|`[^`\n]*`)/g); const uploaded = new Map<string, string>();
  for (let index = 0; index < pieces.length; index += 2) {
    const matches = [...pieces[index]!.matchAll(/!\[([^\]]*)\]\(([^)\s]+)\)/g)];
    for (const match of matches) {
      const source = match[2]!; let replacement = match[0];
      if (source.startsWith('data:image/')) {
        if (!uploaded.has(source)) {
          if (uploaded.size >= 5) throw new Error('One message supports at most five uploaded images');
          const data = /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(source);
          if (!data || data[1]!.length > 13981016) throw new Error('Outbound image must be valid base64 under 10 MB');
          const bytes = Buffer.from(data[1]!, 'base64'); if (bytes.length > 10 * 1024 * 1024) throw new Error('Outbound image exceeds 10 MB');
          uploaded.set(source, await upload(bytes));
        }
        replacement = `![${match[1]}](${uploaded.get(source)})`;
      } else if (!source.startsWith('img_')) replacement = match[0].slice(1);
      pieces[index] = pieces[index]!.replace(match[0], () => replacement);
    }
  }
  return pieces.join('');
}
