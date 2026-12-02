import type {Context} from '@deepseek-ai/cordis';
import {NativeModelSetup} from './model-setup.js';
import {RpcPeer} from './rpc.js';
import {installStandaloneModelRetry} from './standalone-model-retry.js';

/** Expose the native verifier in a disposable model-only DSH process. */
export default class ModelProbeRuntime {
  static inject = ['llm', 'settings', 'credentials'];

  constructor(ctx: Context) {
    const peer = RpcPeer.open('stdio', process.stdin, process.stdout, () => process.kill(process.pid, 'SIGTERM'));
    installStandaloneModelRetry(ctx);
    new NativeModelSetup(ctx, peer);
    peer.handle('model.probe.ready', async () => { await ctx.loader.await(); return {}; });
  }
}
