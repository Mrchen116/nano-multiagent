import { expect, it, vi } from 'vitest';
import { FeishuConnection, parseFeishuMessage } from '../src/feishu.js';

it('preserves post text/image order and only treats the actual bot identity as a mention', () => {
  const event = { sender: { sender_type: 'user', sender_id: { open_id: 'person' } }, message: { message_id: 'm', parent_id: 'original', chat_id: 'chat', chat_type: 'group', message_type: 'post', create_time: '1000',
    mentions: [{ key: '@_user_1', name: 'All', id: { open_id: 'all' } }, { key: '@_user_2', name: 'Bot', id: { open_id: 'bot' } }],
    content: JSON.stringify({ zh_cn: { title: 'Diagram', content: [[{ tag: 'text', text: 'Before @_user_1' }, { tag: 'img', image_key: 'image' }, { tag: 'text', text: 'After' }]] } }) } };
  expect(parseFeishuMessage(event, 'bot')).toMatchObject({ mentioned: true, parentId: 'original', mentionIds: ['all', 'bot'], senderId: 'person', parts: [{ type: 'text', text: 'Diagram\n' }, { type: 'text', text: 'Before @All' }, { type: 'image', key: 'image' }, { type: 'text', text: 'After' }] });
  expect(parseFeishuMessage({ ...event, message: { ...event.message, mentions: event.message.mentions.slice(0, 1) } }, 'bot')?.mentioned).toBe(false);
  expect(parseFeishuMessage({ ...event, sender: { sender_type: 'app', sender_id: { open_id: 'bot' } } }, 'bot')).toBeUndefined();
});

it('uploads data images once while leaving code and remote links inert', async () => {
  const { renderFeishuImages } = await import('../src/feishu.js');
  let uploads = 0; const data = 'data:image/png;base64,aW1hZ2U=';
  const result = await renderFeishuImages(`![one](${data}) ![two](${data})\n\`![code](${data})\`\n![remote](https://example.com/image.png)`, async bytes => { expect(bytes.toString()).toBe('image'); uploads++; return 'img_native'; });
  expect(uploads).toBe(1);
  expect(result).toBe(`![one](img_native) ![two](img_native)\n\`![code](${data})\`\n[remote](https://example.com/image.png)`);
});

it('binds the first live person once, including when their first message is in a group', async () => {
  const { EventDispatcher, WSClient, Client } = await import('@larksuiteoapi/node-sdk');
  const register = vi.spyOn(EventDispatcher.prototype,'register');
  vi.spyOn(WSClient.prototype,'start').mockResolvedValue(undefined);
  vi.spyOn(Client.prototype,'request').mockResolvedValue({code:0,bot:{open_id:'bot'}});
  const metadata = vi.fn();
  const connection = new FeishuConnection({appId:'fixture',appSecret:'fixture'},{
    metadata, receive:async()=>{}, onError:()=>{},
  });
  vi.spyOn(connection as unknown as {enrich():Promise<void>},'enrich').mockResolvedValue();
  try {
    await connection.start();
    const handlers=register.mock.calls.at(-1)![0];
    const handle=handlers['im.message.receive_v1']!;
    const event=(id:string,type:string)=>({sender:{sender_id:{open_id:id},sender_type:'user'},
      message:{chat_id:'c',chat_type:type,message_id:id,message_type:'text',content:'{"text":"hi"}',create_time:'1000'}});
    await handle(event('first','group'));
    await handle(event('second','p2p'));
    expect(connection.config.ownerOpenId).toBe('first');
    expect(metadata.mock.calls.map(([patch])=>patch)).toEqual([{bot_open_id:'bot'},{owner_open_id:'first'}]);
  } finally { vi.restoreAllMocks(); }
});

it('guards empty or malformed Feishu post payloads, preserves $ in renderFeishuImages, and enforces streaming image size/timeout limits', async () => {
  const { renderFeishuImages } = await import('../src/feishu.js');
  const baseEvent = {
    sender: { sender_type: 'user', sender_id: { open_id: 'person' } },
    message: { message_id: 'm', chat_id: 'chat', chat_type: 'group', message_type: 'post', create_time: '1000', content: '{}' },
  };
  expect(parseFeishuMessage(baseEvent, 'bot')).toBeUndefined();
  expect(parseFeishuMessage({ ...baseEvent, message: { ...baseEvent.message, content: 'not-json' } }, 'bot')).toBeUndefined();
  expect(parseFeishuMessage({ ...baseEvent, message: { ...baseEvent.message, content: '{"zh_cn":null,"other":123}' } }, 'bot')).toBeUndefined();

  const botMentionMsg = parseFeishuMessage({
    sender: { sender_type: 'user', sender_id: { open_id: 'person' } },
    message: {
      message_id: 'm_cmd',
      chat_id: 'chat',
      chat_type: 'group',
      message_type: 'text',
      create_time: '1000',
      mentions: [{ key: '@_user_1', name: 'Nano Assistant', id: { open_id: 'bot' } }],
      content: JSON.stringify({ text: '@_user_1 /stop' }),
    },
  }, 'bot');
  expect(botMentionMsg).toMatchObject({
    mentioned: true,
    botMentions: ['@Nano Assistant'],
    parts: [{ type: 'text', text: '@Nano Assistant /stop' }],
  });

  const data = 'data:image/jpg;base64,aW1hZ2U=';
  const rendered = await renderFeishuImages(
    `前文 ![price $& tax](${data}) 与 ![link $' end](https://example.com/a.png?k=$&) 后文`,
    async () => 'img_v3_safe',
  );
  expect(rendered).toBe(`前文 ![price $& tax](img_v3_safe) 与 [link $' end](https://example.com/a.png?k=$&) 后文`);

  let destroyedOversize = false;
  const oversizeConn = new FeishuConnection(
    { appId: 'app', appSecret: 'sec' },
    { receive: async () => {}, onError: () => {}, imageMaxBytes: 10, imageTimeoutMs: 500 },
  );
  (oversizeConn as unknown as { client: unknown }).client = {
    im: {
      v1: {
        messageResource: {
          get: async () => ({
            headers: { 'content-type': 'image/png' },
            getReadableStream: () => ({
              destroy() { destroyedOversize = true; },
              async *[Symbol.asyncIterator]() {
                yield Buffer.from('123456');
                yield Buffer.from('789012');
              },
            }),
          }),
        },
      },
    },
  };
  await expect(oversizeConn.image('m1', 'img_oversize')).rejects.toThrow('exceeds 10 bytes');
  expect(destroyedOversize).toBe(true);

  let destroyedTimeout = false;
  const slowConn = new FeishuConnection(
    { appId: 'app', appSecret: 'sec' },
    { receive: async () => {}, onError: () => {}, imageMaxBytes: 1024, imageTimeoutMs: 30 },
  );
  (slowConn as unknown as { client: unknown }).client = {
    im: {
      v1: {
        messageResource: {
          get: async () => ({
            headers: { 'content-type': 'image/png' },
            getReadableStream: () => ({
              destroy() { destroyedTimeout = true; },
              async *[Symbol.asyncIterator]() {
                yield Buffer.from('chunk1');
                await new Promise(resolve => setTimeout(resolve, 250));
                yield Buffer.from('chunk2');
              },
            }),
          }),
        },
      },
    },
  };
  await expect(slowConn.image('m2', 'img_slow')).rejects.toThrow('timed out');
  expect(destroyedTimeout).toBe(true);
});
