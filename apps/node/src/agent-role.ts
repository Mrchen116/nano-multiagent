import { join } from 'node:path';
import { rm } from 'node:fs/promises';
import { createNodeDocumentFileSystem, roleDocument, sameCanonicalPath, type DocumentFileSystem } from '@nano/cli-runtime';
import type { NodeParams, NodeReply } from '@nano/product-contracts/node-rpc';

type RoleRequest = NodeParams<'node.agent.role.request'>;
type RoleReply = NodeReply<'node.agent.role.request'>;

const defaultRoleFs = createNodeDocumentFileSystem();
const inFlight = new Map<string, Promise<RoleReply>>();

type Recovery = {
  binding_id: string;
  request_key: string;
  previous: { version: string | null; content: string };
  after: string;
  version?: string;
};

async function roleOperation(fs: DocumentFileSystem<string>, home: string, input: RoleRequest): Promise<RoleReply> {
  const { recovery, update } = input;
  const path = join(home, '.role-previous.json');
  if (!recovery || recovery.action === 'check') {
    if (recovery && update) return { error: 'role_unavailable' };
    const response = await roleDocument(fs, home, update);
    if ('error' in response) return response;
    if (update) await rm(path, { force: true });
    return { role: response, ...(recovery ? { recoverable: true } : {}) };
  }
  const current = await roleDocument(fs, home);
  if ('error' in current) return current;
  const file = await fs.lstat(path);
  const target = await fs.resolve(path);
  if (file && file.type !== 'file' || !sameCanonicalPath(fs.processPath(target), path)) return { error: 'role_unavailable' };
  const saved: Recovery | undefined = file ? JSON.parse(await fs.readText(target)) : undefined;
  if (recovery.action === 'restore') {
    if (update || !saved || saved.binding_id !== recovery.binding_id || current.version !== recovery.version
      || saved.version !== current.version || saved.after !== current.content) return { error: 'role_conflict' };
    const restored = await roleDocument(fs, home, { content: saved.previous.content, version: current.version });
    if ('error' in restored) return restored;
    await rm(path, { force: true });
    return { role: restored };
  }
  if (!update?.content.trim()) return { error: 'role_unavailable' };
  if (saved?.binding_id === recovery.binding_id && saved.request_key === recovery.request_key) {
    if (saved.after !== update.content || saved.previous.version !== update.version || current.content !== saved.after) {
      return { error: 'role_conflict' };
    }
    if (!saved.version) await fs.writeText(target, JSON.stringify({ ...saved, version: current.version }));
    return { role: current, recoverable: true };
  }
  if (update.version !== current.version) return { error: 'role_conflict' };
  if (!current.content || current.content.length > 2000 || current.content === update.content) return { error: 'role_unavailable' };
  // Persist the old text before changing ROLE.md. A retry can finish the receipt without replacing this snapshot.
  const snapshot: Recovery = { binding_id: recovery.binding_id, request_key: recovery.request_key, previous: current, after: update.content };
  await fs.writeText(target, JSON.stringify(snapshot));
  const result = await roleDocument(fs, home, update);
  if ('error' in result) return result;
  await fs.writeText(target, JSON.stringify({ ...snapshot, version: result.version }));
  return { role: result, recoverable: true };
}

/**
 * Read or update an Agent's private ROLE.md directly from the Node's local Agent Home.
 *
 * Bypasses DSH `configuration.role` so role settings stay available immediately after agent
 * creation while the runtime child process is still cold-starting on slow hosts. Reads and
 * writes share `createNodeDocumentFileSystem()` so optimistic version tokens stay consistent
 * without requiring a DSH round-trip.
 *
 * Args:
 *   input: Validated `node.agent.role.request` RPC payload.
 *   roleHome: Authority resolver returning the canonical Agent Home, or null when ineligible.
 *   fs: Document filesystem adapter (defaults to pure Node `createNodeDocumentFileSystem()`).
 * Returns:
 *   Role content and optimistic version token, or structured role error.
 */
export async function handleNodeAgentRoleRequest(
  input: RoleRequest,
  roleHome: (agentId: string) => Promise<string | null>,
  fs: DocumentFileSystem<string> = defaultRoleFs,
): Promise<RoleReply> {
  try {
    const agentHome = await roleHome(input.agent_id);
    if (!agentHome) return { error: 'role_unavailable' };
    const run = () => roleOperation(fs, agentHome, input);
    // Settings and PA edits share one compare/save/restore sequence per canonical home.
    const pending = (inFlight.get(agentHome) ?? Promise.resolve()).then(run, run);
    inFlight.set(agentHome, pending);
    try { return await pending; }
    finally { if (inFlight.get(agentHome) === pending) inFlight.delete(agentHome); }
  } catch {
    return { error: 'role_unavailable' };
  }
}
