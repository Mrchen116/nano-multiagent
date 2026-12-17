import {setGlobalProxyFromEnv} from 'node:http';
import {readFile} from 'node:fs/promises';
import {load} from 'js-yaml';
import {identityHttp} from '@nano/product-contracts/im-identity-http';
import {fetchImHttp} from '@nano/product-contracts/im-http-wire';
import type {NodeConfigurationFile} from './configuration.js';

type Service = NodeConfigurationFile['im_service'];

/** Keep the verified private IM on the same route for fetch and WebSocket traffic. */
export function applyLanRoute(origin: string): void {
  if (process.env.NODE_USE_ENV_PROXY !== '1') return;
  const address = new URL(origin);
  const excluded = [process.env.no_proxy ?? process.env.NO_PROXY, address.host].filter(Boolean).join(',');
  setGlobalProxyFromEnv({...process.env, NO_PROXY:excluded, no_proxy:excluded});
}

/** Probe without credentials. The expected ID never leaves this process. */
export async function verifyLanIdentity(service: Service, signal?: AbortSignal): Promise<void> {
  if (service.lan_im_id === undefined) return;
  const operation = identityHttp.lanIdentity;
  const response = await fetchImHttp(new URL(operation.route.url, service.url), {
    redirect:'error', cache:'no-store', credentials:'omit',
    signal: AbortSignal.any([AbortSignal.timeout(5000), ...(signal ? [signal] : [])]),
  });
  if (!response.ok || operation.response.parse(await response.json()).lan_im_id !== service.lan_im_id)
    throw new Error('LAN IM unavailable');
}

/** Share only an in-flight probe. Disconnect invalidates both the probe and its dependent requests. */
export class LanIdentity {
  private generation = new AbortController();
  private checking?: Promise<void>;

  constructor(private readonly service: Service, private readonly configPath: string) {}

  disconnect(): void {
    this.generation.abort();
    this.generation = new AbortController();
    this.checking = undefined;
  }

  async reconnect(): Promise<void> {
    const {signal} = this.generation;
    const {im_service} = load(await readFile(this.configPath, 'utf8')) as NodeConfigurationFile;
    signal.throwIfAborted();
    if (im_service.url !== this.service.url || im_service.lan_im_id !== this.service.lan_im_id)
      throw new Error('LAN IM binding changed');
    await this.authorize();
  }

  async authorize(): Promise<AbortSignal> {
    const {signal} = this.generation;
    this.checking ??= verifyLanIdentity(this.service, signal).finally(() => {
      if (!signal.aborted) this.checking = undefined;
    });
    await this.checking;
    signal.throwIfAborted();
    return signal;
  }
}
