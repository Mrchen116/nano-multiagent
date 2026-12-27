import { createHash } from 'node:crypto';
import https from 'node:https';
import { Client, WSClient, EventDispatcher } from '@larksuiteoapi/node-sdk';

export const FEISHU_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
export const FEISHU_IMAGE_TIMEOUT_MS = 30_000;

export interface FeishuConfiguration { appId: string; appSecret: string; botOpenId?: string; ownerOpenId?: string; domain?: string }
export interface FeishuMessage {
  messageId: string; chatId: string; senderId: string; isGroup: boolean; mentioned: boolean; time: string;
  parentId?: string; mentionIds?: string[]; botMentions?: string[];
  senderName?: string; chatName?: string; contextOnly?: boolean;
  parts: ({ type: 'text'; text: string } | { type: 'image'; key: string })[];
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
  constructor(readonly config: FeishuConfiguration, private readonly options: {
    receive(message: FeishuMessage): Promise<void>;
    card?(event: unknown): Promise<unknown>;
    status?(state: string): void;
    metadata?(patch: { bot_open_id?: string; owner_open_id?: string }): void;
    onError(error: Error): void;
    imageMaxBytes?: number;
    imageTimeoutMs?: number;
  }) {
    // SDK error objects may include HTTP credentials. Only bounded product errors leave this adapter.
    const logger = { error: () => options.onError(new Error('Feishu SDK transport error')), warn() {}, info() {}, debug() {}, trace() {} };
    const common = { appId: config.appId, appSecret: config.appSecret, domain: config.domain ?? 'https://open.feishu.cn', logger };
    this.client = new Client(common);
    this.dispatcher = new EventDispatcher({ logger });
    this.socket = new WSClient({ ...common, agent: https.globalAgent, handshakeTimeoutMs: 10000,
      onReady: () => options.status?.('ready'), onReconnected: () => options.status?.('ready'),
      onReconnecting: () => options.status?.('reconnecting'), onError: () => options.status?.('failed') });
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
  async send(
    chatId: string,
    text: string,
    operationId: string,
    card?: Record<string, unknown>,
    images?: { data: Buffer; mediaType: string }[],
  ): Promise<string> {
    let lastMessageId = '';
    if (text.trim() || card || !images?.length) {
      const rendered = await renderFeishuImages(text, async data => {
        const uploaded = await this.call(() => this.client.im.v1.image.create({ data: { image_type: 'message', image: data } }));
        if (!uploaded?.image_key) throw new Error('Feishu returned no image identity'); return uploaded.image_key;
      });
      if (card && rendered !== text) card = JSON.parse(JSON.stringify(card).replaceAll(JSON.stringify(text).slice(1, -1), JSON.stringify(rendered).slice(1, -1))) as Record<string, unknown>;
      const result = await this.call(() => this.client.im.v1.message.create({ params: { receive_id_type: 'chat_id' }, data: {
        receive_id: chatId, msg_type: card ? 'interactive' : 'post',
        content: JSON.stringify(card ?? { zh_cn: { title: '', content: [[{ tag: 'md', text: rendered }]] } }),
        uuid: createHash('sha256').update(operationId).digest('hex').slice(0, 32),
      } }));
      check(result); if (!result.data?.message_id) throw new Error('Feishu returned no message identity');
      lastMessageId = result.data.message_id;
    }
    for (const [index, img] of (images ?? []).entries()) {
      const uploaded = await this.call(() => this.client.im.v1.image.create({ data: { image_type: 'message', image: img.data } }));
      if (!uploaded?.image_key) throw new Error('Feishu returned no image identity');
      const imgResult = await this.call(() => this.client.im.v1.message.create({
        params: { receive_id_type: 'chat_id' },
        data: {
          receive_id: chatId,
          msg_type: 'image',
          content: JSON.stringify({ image_key: uploaded.image_key }),
          uuid: createHash('sha256').update(`${operationId}:image:${index}`).digest('hex').slice(0, 32),
        },
      }));
      check(imgResult);
      if (!imgResult.data?.message_id) throw new Error('Feishu returned no message identity');
      lastMessageId = imgResult.data.message_id;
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
    const maxBytes = this.options.imageMaxBytes ?? FEISHU_IMAGE_MAX_BYTES;
    const timeoutMs = this.options.imageTimeoutMs ?? FEISHU_IMAGE_TIMEOUT_MS;
    let stream: (AsyncIterable<Uint8Array | Buffer> & { destroy?: (error?: Error) => void }) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        const error = new Error(`Feishu image download timed out after ${timeoutMs}ms`);
        stream?.destroy?.(error);
        reject(error);
      }, timeoutMs);
      timer.unref?.();
    });
    try {
      return await Promise.race([
        (async () => {
          const result = await this.call(() =>
            this.client.im.v1.messageResource.get({ path: { message_id: messageId, file_key: key }, params: { type: 'image' } }),
          );
          const declaredLength = Number(result.headers?.['content-length']);
          stream = result.getReadableStream() as typeof stream;
          if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
            stream?.destroy?.();
            throw new Error(`Feishu image exceeds ${maxBytes} bytes`);
          }
          const chunks: Buffer[] = [];
          let totalBytes = 0;
          for await (const chunk of stream!) {
            const buf = Buffer.from(chunk);
            totalBytes += buf.byteLength;
            if (totalBytes > maxBytes) {
              stream?.destroy?.();
              throw new Error(`Feishu image exceeds ${maxBytes} bytes`);
            }
            chunks.push(buf);
          }
          return {
            data: Buffer.concat(chunks, totalBytes),
            mediaType: String(result.headers?.['content-type'] ?? 'image/png').split(';')[0]!,
          };
        })(),
        timeoutPromise,
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  private async call<T>(operation: () => Promise<T>): Promise<T> {
    try { return await operation(); } catch { throw new Error('Feishu request failed; remote outcome may be unknown'); }
  }
  stop(): void { this.socket.close({ force: true }); this.options.status?.('stopped'); }
}
function check(result: { code?: number }): void { if (result.code) throw new Error(`Feishu API rejected request (code ${result.code})`); }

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
