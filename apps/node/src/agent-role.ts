import { createNodeDocumentFileSystem, roleDocument, type DocumentFileSystem } from '@nano/cli-runtime';
import type { NodeParams, NodeReply } from '@nano/product-contracts/node-rpc';

type RoleRequest = NodeParams<'node.agent.role.request'>;
type RoleReply = NodeReply<'node.agent.role.request'>;

const defaultRoleFs = createNodeDocumentFileSystem();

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
    const response = await roleDocument(fs, agentHome, input.update);
    return 'error' in response ? { error: response.error } : { role: response };
  } catch {
    return { error: 'role_unavailable' };
  }
}
