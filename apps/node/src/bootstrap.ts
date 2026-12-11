import { access } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { dump } from 'js-yaml';
import { NodeConfiguration } from './configuration.js';
import { ensurePrivateDirectory } from './platform-io.js';
import { connectionConfigPathForOrigin } from './local-connection.js';
import { atomicPrivate } from './lifecycle.js';

/** Create a dormant node for one hosted IM, preserving any existing connection. */
export async function bootstrapNode(origin: string, path?: string): Promise<NodeConfiguration> {
  const url = new URL(origin);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new Error('Use the HTTP(S) address of your Nano IM service');
  const defaultPath = connectionConfigPathForOrigin(url.origin);
  const configPath = resolve(path ?? defaultPath);
  const directory = dirname(configPath);
  if (process.platform === 'win32') {
    await ensurePrivateDirectory(directory, {repairManagedDirectory: relative(defaultPath, configPath) === ''});
  }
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
    im_service: { url: url.origin, token: '' },
    agents: [],
    llm: { default_model: '', providers: [] },
    gateway: { environment: { NANO_OWNER_CONFIG_ROOT: directory }, ...(process.env.NANO_INSTALL_AUTOSTART === '0' ? { autostart: false } : {}) },
  }, { noRefs: true }));
  return NodeConfiguration.read(configPath);
}
