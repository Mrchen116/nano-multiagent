import { access, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { dump, load } from 'js-yaml';
import { NodeConfiguration, type NodeConfigurationFile } from './configuration.js';
import { connectionConfigPathForOrigin, protectConnectionDirectory } from './local-connection.js';
import { atomicPrivate } from './lifecycle.js';

/** Create a dormant node for one hosted IM, preserving any existing connection. */
export async function bootstrapNode(origin: string, path?: string, lanImId?: string): Promise<NodeConfiguration> {
  const url = new URL(origin);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new Error('Use the HTTP(S) address of your Crewden IM service');
  const configPath = resolve(path ?? connectionConfigPathForOrigin(url.origin));
  const directory = dirname(configPath);
  await protectConnectionDirectory(configPath, url.origin, true, lanImId);
  try {
    await access(configPath);
    const existing = await NodeConfiguration.read(configPath);
    if (new URL(existing.value.im_service.url).origin !== url.origin)
      throw new Error('This configuration belongs to another IM service; choose a different config path');
    return existing;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  await atomicPrivate(configPath, dump({
    node: { node_id: `computer-${randomUUID().slice(0, 8)}`, user_id: '', node_name: hostname(), workspace_base: join(directory, 'workspaces') },
    im_service: { url: url.origin, token: '', ...(lanImId ? {lan_im_id:lanImId} : {}) },
    agents: [],
    llm: { default_model: '', providers: [] },
    gateway: { environment: { NANO_OWNER_CONFIG_ROOT: directory }, ...(process.env.NANO_INSTALL_AUTOSTART === '0' ? { autostart: false } : {}) },
  }, { noRefs: true }));
  return NodeConfiguration.read(configPath);
}

/** Check whether an origin is a canonical RFC1918 private IPv4 HTTP origin. */
export function isPrivateLanHttpOrigin(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:') return false;
  const host = url.hostname;
  if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return false;
  const octets = host.split('.').map(Number);
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  return (
    octets[0] === 10 ||
    (octets[0] === 172 && octets[1]! >= 16 && octets[1]! <= 31) ||
    (octets[0] === 192 && octets[1] === 168)
  );
}

/** Apply Desktop's committed address to an existing binding without normalizing unrelated settings. */
export async function projectLanBinding(path: string, origin: string, lanImId: string): Promise<void> {
  const value = load(await readFile(path, 'utf8')) as NodeConfigurationFile;
  if (value.im_service.lan_im_id) {
    if (value.im_service.lan_im_id !== lanImId) throw new Error('LAN binding mismatch');
  } else if (!isPrivateLanHttpOrigin(value.im_service.url)) {
    throw new Error('LAN binding mismatch');
  }
  const address = new URL(origin).origin;
  if (value.im_service.url === address && value.im_service.lan_im_id === lanImId) return;
  await protectConnectionDirectory(path, address, false, lanImId);
  value.im_service.url = address;
  value.im_service.lan_im_id = lanImId;
  await atomicPrivate(path, dump(value, {noRefs:true}));
}
