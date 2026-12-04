import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {homedir, hostname} from 'node:os';
import {join, resolve} from 'node:path';
import type {DesktopLocalInspectResponse} from '@nano/product-contracts/desktop-local';
import type {BrowserPairingDeps} from './browser-pairing.js';

export class LocalAdminHttpError extends Error {
  constructor(
    readonly status: number,
    readonly errorCode: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** Resolve the connection `config.yaml` path for one IM origin without creating files on disk. */
export function connectionConfigPathForOrigin(origin: string, explicitConfigPath?: string): string {
  if (explicitConfigPath) return resolve(explicitConfigPath);
  const url = new URL(origin);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new LocalAdminHttpError(400, 'invalid_origin', 'Use the HTTP(S) address of your Nano IM service');
  }
  const root = resolve(process.env.NANO_INSTALL_ROOT ?? join(homedir(), '.nanoassistant'));
  const connection = createHash('sha256').update(url.origin).digest('hex').slice(0, 16);
  return resolve(join(root, 'connections', connection, 'config.yaml'));
}

export interface LocalInspectInput {
  origin: string;
  ownerId?: string;
  configPath?: string;
  logQuery?: string;
  supervisionOnly?: boolean;
  browserDeps?: BrowserPairingDeps;
}

/** Check an unbound Desktop before importing the configured Gateway's management dependencies. */
export async function inspectLocalNode(input: LocalInspectInput): Promise<DesktopLocalInspectResponse> {
  const configPath = connectionConfigPathForOrigin(input.origin, input.configPath);
  if (!existsSync(configPath)) return {ownership: 'unbound', node_name: hostname()};
  try {
    const {inspectConfiguredLocalNode} = await import('./local-admin.js');
    return await inspectConfiguredLocalNode(input, configPath);
  } catch {
    // YAML/parser errors can quote credentials before we can establish the caller owns this configuration.
    throw new LocalAdminHttpError(500, 'local_inspect_failed', 'Could not read this computer’s local status.');
  }
}
