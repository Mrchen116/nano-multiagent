import { mediaHttp } from '@nano/product-contracts/im-media-http';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, isAbsolute } from 'node:path';
import { type ChatAttachment } from '@nano/product-contracts';

import type { ImRequestOptions } from './im-http.js';

const MAX_BYTES = 10 * 1024 * 1024;
type ImRequest = (path: string, options?: ImRequestOptions) => Promise<unknown>;

/** Recover an existing screenshot receipt before reading or uploading its original file.
 *
 * Args:
 *   im: Authenticated node request to the IM media service.
 *   input: Trusted publication identity, authorized local path, and upload ordinal.
 * Returns:
 *   The conversation-scoped attachment returned by IM.
 */
export async function uploadScreenshot(im: ImRequest, input: {
  agentId: string; conversationId: string; operationId: string; index: number;
  path: string; lifecycleRevision: number; signal: AbortSignal;
}): Promise<ChatAttachment> {
  if (!isAbsolute(input.path)) throw new Error('Use an absolute local image path');
  const params = { conversation_id:input.conversationId };
  const query = new URLSearchParams({agent_id:input.agentId, lifecycle_revision:String(input.lifecycleRevision)});
  const key = `${input.operationId}:${input.index}`;
  const recover = async () => {
    const receiptQuery = new URLSearchParams(query);
    receiptQuery.set('upload_key', key);
    const request = mediaHttp.imageReceipt.request({ params, query: receiptQuery });
    return request.decode(await im(request.path, { signal:input.signal })).attachment ?? undefined;
  };
  const existing = await recover();
  if (existing) return existing;

  const file = await open(input.path, constants.O_RDONLY | constants.O_NONBLOCK);
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !stat.size || stat.size > MAX_BYTES) throw new Error('Use a non-empty regular image file up to 10 MiB');
    bytes = new Uint8Array(stat.size + 1);
    const {bytesRead} = await file.read(bytes);
    if (bytesRead !== stat.size) throw new Error('The screenshot changed while reading it');
    bytes = bytes.subarray(0, bytesRead);
  } finally {
    await file.close();
  }

  const name = basename(input.path);
  const mime = /\.jpe?g$/i.test(name) ? 'image/jpeg' : /\.webp$/i.test(name) ? 'image/webp' : 'image/png';
  query.set('file_name', name);
  query.set('screenshot', '1');
  try {
    const request = mediaHttp.uploadImage.request({ params, query, body:bytes, contentType:mime, idempotencyKey:key });
    return request.decode(await im(request.path, { ...request.init, signal:input.signal, timeoutMs:60000 }));
  } catch (error) {
    if (input.signal.aborted) throw error;
    const receipt = await recover().catch(() => undefined);
    if (receipt) return receipt;
    throw error;
  }
}
