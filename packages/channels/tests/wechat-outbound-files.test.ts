import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  RelayDeliveryError,
  WeChatConnection,
  WeChatItemType,
  WeChatUploadMediaType,
  uploadWeChatOutboundFile,
} from '../src/index.js';

async function startWeChatTwin(statePath: string): Promise<{ baseUrl: string; stop: () => Promise<void> }> {
  const scriptPath = resolve(import.meta.dirname, '../../../scripts/e2e-wechat-twin.mjs');
  const child: ChildProcess = spawn(process.execPath, [scriptPath, '--port', '0', '--state', statePath], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const baseUrl = await new Promise<string>((resolveUrl, rejectUrl) => {
    let buf = '';
    const timer = setTimeout(() => rejectUrl(new Error('e2e-wechat-twin startup timeout')), 10_000);
    child.stdout?.on('data', chunk => {
      buf += chunk.toString('utf8');
      const match = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(buf);
      if (match) {
        clearTimeout(timer);
        resolveUrl(match[1]!);
      }
    });
    child.once('exit', code => {
      clearTimeout(timer);
      rejectUrl(new Error(`e2e-wechat-twin exited prematurely (${code})`));
    });
  });
  return {
    baseUrl,
    stop: async () => {
      child.kill('SIGTERM');
      await new Promise<void>(resolveExit => child.once('exit', () => resolveExit()));
    },
  };
}

describe('WeChat outbound generic file upload and twin end-to-end delivery', () => {
  it('uploads encrypted files with media_type=3, rejects missing context_token as not-sent, and delivers file_item to e2e-wechat-twin', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-wx-file-out-'));
    const twin = await startWeChatTwin(join(dir, 'twin-state.json'));
    const env = { NANO_WECHAT_E2E_BASE_URL: twin.baseUrl };
    const receivedInbound: unknown[] = [];

    const conn = new WeChatConnection(
      {
        channelId: 'wechat:agent-1',
        botId: 'bot_wx_twin',
        botToken: 'tok_file_test',
        ownerUserId: 'wxid_owner_3k92',
        baseUrl: twin.baseUrl,
        stateRoot: join(dir, 'state'),
        env,
        longPollTimeoutMs: 1_000,
      },
      {
        receive: async msg => { receivedInbound.push(msg); },
        onError: () => {},
      },
    );

    try {
      const payload = Buffer.from('item,qty\napple,12\norange,7\n', 'utf8');
      const expectedMd5 = createHash('md5').update(payload).digest('hex');

      // 1. Direct upload helper validates 0-byte / >25 MiB bounds and uses media_type = FILE (3)
      await expect(
        uploadWeChatOutboundFile({ data: Buffer.alloc(0), toUserId: 'wxid_owner_3k92', baseUrl: twin.baseUrl, token: 'tok_file_test', env }),
      ).rejects.toThrow('between 1 B and 25 MiB');
      const directUpload = await uploadWeChatOutboundFile({
        data: payload,
        toUserId: 'wxid_owner_3k92',
        baseUrl: twin.baseUrl,
        token: 'tok_file_test',
        env,
      });
      expect(directUpload.rawMd5).toBe(expectedMd5);
      expect(directUpload.plaintextSize).toBe(payload.length);

      // 2. Start connection: without an inbound context_token, send() fails deterministically as not-sent
      await conn.start();
      try {
        await conn.send('wxid_owner_3k92', '报表来了', 'op_no_ctx', undefined, undefined, [
          { data: payload, mediaType: 'text/csv', fileName: 'sales.csv' },
        ]);
        expect.unreachable('Expected not-sent error when context_token is missing');
      } catch (error) {
        expect(error).toBeInstanceOf(RelayDeliveryError);
        expect((error as RelayDeliveryError).delivery).toBe('not-sent');
        expect((error as RelayDeliveryError).code).toBe('wechat_context_token_unavailable');
      }

      // 3. Owner sends an inbound message -> establishes context_token
      await fetch(`${twin.baseUrl}/__admin/inbound`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          bot_token: 'tok_file_test',
          from_user_id: 'wxid_owner_3k92',
          context_token: 'ctx_live_file_1',
          text: '把销售表发我',
        }),
      });
      await expect.poll(() => receivedInbound.length, { timeout: 5_000 }).toBe(1);

      // 4. Send text + generic file -> twin verifies media_type=3, MD5, AES-128-ECB decryption, and file_item wire shape
      const sentId = await conn.send('wxid_owner_3k92', '销售表已生成', 'op_send_file_1', undefined, undefined, [
        { data: payload, mediaType: 'text/csv', fileName: 'sales.csv' },
      ]);
      expect(sentId).toBeTruthy();

      const state = await (await fetch(`${twin.baseUrl}/__admin/state`)).json() as {
        sent_messages: Array<{ msg: { context_token: string; item_list: Array<Record<string, unknown>> } }>;
        uploaded_media: Array<{ media_type: number; rawfilemd5: string; md5_matched: boolean; plaintext_base64: string }>;
      };
      expect(state.sent_messages).toHaveLength(2);
      expect(state.sent_messages[0]!.msg.item_list[0]).toMatchObject({
        type: WeChatItemType.TEXT,
        text_item: { text: '销售表已生成' },
      });
      expect(state.sent_messages[1]!.msg.context_token).toBe('ctx_live_file_1');
      expect(state.sent_messages[1]!.msg.item_list[0]).toMatchObject({
        type: WeChatItemType.FILE,
        file_item: {
          file_name: 'sales.csv',
          md5: expectedMd5,
          len: String(payload.length),
          media: {
            encrypt_type: 1,
            encrypt_query_param: expect.any(String),
            aes_key: expect.any(String),
          },
        },
      });
      const fileUploads = state.uploaded_media.filter(m => m.media_type === WeChatUploadMediaType.FILE);
      expect(fileUploads.length).toBeGreaterThanOrEqual(2);
      expect(fileUploads.every(m => m.md5_matched === true)).toBe(true);
      expect(Buffer.from(fileUploads.at(-1)!.plaintext_base64, 'base64')).toEqual(payload);
    } finally {
      await conn.stop();
      await twin.stop();
      await rm(dir, { recursive: true, force: true });
    }
  }, 20_000);
});
