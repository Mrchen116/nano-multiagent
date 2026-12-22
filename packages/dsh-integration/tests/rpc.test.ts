import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { RpcPeer } from '../src/rpc.js';

function peers() {
  const toRuntime = new PassThrough();
  const toNode = new PassThrough();
  return [new RpcPeer(toNode, toRuntime), new RpcPeer(toRuntime, toNode)] as const;
}

describe('runtime control transport', () => {
  it('handles an approval answer while a reverse product callback is waiting', async () => {
    const [node, runtime] = peers();
    let release!: (value: unknown) => void;
    node.handle('product.call', () => new Promise(resolve => { release = resolve; }));
    runtime.handle('submit', () => runtime.request('product.call', { tool: 'send' }));
    runtime.handle('approval.answer', () => { release({ sent: true }); return { accepted: true }; });
    const completion = node.request('submit', {});
    await expect(node.request('approval.answer', {})).resolves.toEqual({ accepted: true });
    await expect(completion).resolves.toEqual({ sent: true });
    node.close(); runtime.close();
  });

  it('preserves Unicode line and paragraph separators inside a request and response', async () => {
    const [node, runtime] = peers();
    const paragraphs = 'first\u2028second\u2029third';
    runtime.handle('echo', value => ({value, suffix: paragraphs}));
    try {
      await expect(node.request('echo', paragraphs)).resolves.toEqual({value: paragraphs, suffix: paragraphs});
    } finally {
      node.close(); runtime.close();
    }
  });

  it('rejects a pending call once when the readable pipe emits an OS error', async () => {
    const input = new PassThrough();
    const failures: Error[] = [];
    const peer = new RpcPeer(input, new PassThrough(), error => failures.push(error));
    const error = Object.assign(new Error('read ECONNRESET'), {code: 'ECONNRESET'});
    const pending = expect(peer.request('initialize', {})).rejects.toBe(error);
    expect(() => input.emit('error', error)).not.toThrow();
    await pending;
    expect(failures).toEqual([error]);
  });

  it('rejects unresolved calls on disconnect without resending them', async () => {
    const [node, runtime] = peers();
    runtime.handle('submit', () => new Promise(() => {}));
    const pending = node.request('submit', { inputId: 'stable-input' });
    const failed = expect(pending).rejects.toThrow('closed');
    node.close();
    await failed;
    runtime.close();
  });

  it('rejects a stalled request when timeoutMs expires without poisoning later requests', async () => {
    const [node, runtime] = peers();
    let release!: () => void;
    runtime.handle('slow', () => new Promise(resolve => { release = () => resolve({ ok: true }); }));
    runtime.handle('fast', () => ({ ok: true }));
    try {
      await expect(node.request('slow', {}, { timeoutMs: 40 })).rejects.toMatchObject({
        name: 'RpcError',
        code: -32001,
        message: expect.stringContaining('timed out'),
      });
      // Late response for timed-out request must be ignored and subsequent calls must succeed.
      release();
      await expect(node.request('fast', {})).resolves.toEqual({ ok: true });
    } finally {
      node.close();
      runtime.close();
    }
  });
});
