import { ExternalChannels } from '../src/external.js';

type Options = ConstructorParameters<typeof ExternalChannels>[1];
type Callbacks = 'receive' | 'permission' | 'onError';
type Connection = Parameters<ExternalChannels['add']>[1];
type ProviderPorts = Pick<Connection, 'config' | 'send'> & Partial<Connection>;
type ExternalOptions = Omit<Options, Callbacks | 'ownerId'> & Partial<Pick<Options, Callbacks>>;

/** Tests supply their transport, IM endpoint and real NodeStore. Paths can be reopened by the caller. */
export function createExternalChannels(path: string, options: ExternalOptions) {
  return new ExternalChannels(path, {
    ownerId: options.store.ownerId,
    receive: async () => {},
    permission: async () => {},
    onError: () => {},
    ...options,
  });
}

/** Model provider operations individually; each empty image request returns a fresh buffer. */
export function channelConnection(ports: ProviderPorts): Connection {
  return {
    reaction: async () => undefined,
    image: async () => ({ data: Buffer.alloc(0), mediaType: 'image/png' }),
    updateCard: async () => {},
    ...ports,
  };
}

export function wechatConnection(ports: ProviderPorts): Connection {
  return channelConnection({supportsReactions: false, supportsCards: false, ...ports});
}

export function wechatDirectText(senderId: string, fields: {messageId: string; time: string; text: string; plainSingleText?: boolean}) {
  const {messageId, time, text, plainSingleText} = fields;
  return {
    messageId, chatId: senderId, senderId, isGroup: false, mentioned: true, time,
    parts: [{type: 'text' as const, text}],
    ...(plainSingleText === undefined ? {} : {plainSingleText}),
  };
}
