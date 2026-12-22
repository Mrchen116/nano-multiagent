import { typedRuntimeRequest } from '@nano/product-contracts/runtime-rpc';
import type { AgentConfiguration, RuntimePort } from '@nano/product-contracts';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { cp, lstat, mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SessionBinding } from '../index.js';
import { RuntimeClient } from '../client.js';
import type { EvaluationEndpoint } from './control.js';
import type { RpcPeer } from '../rpc.js';

/** Pass a one-use pipe credential to the child, never to archived profile patches or later inspectors. */
export function startEvaluationClient(endpoint: EvaluationEndpoint, options: ConstructorParameters<typeof RuntimeClient>[0]) {
  if (!endpoint.token) return new RuntimeClient(options);
  const env: NodeJS.ProcessEnv = {...options.env, NANO_EVAL_PIPE_TOKEN: endpoint.token};
  try { return new RuntimeClient({...options, env}); }
  finally { delete env.NANO_EVAL_PIPE_TOKEN; }
}

export interface EvaluationIdentity {
  nodeId: string;
  agentId: string;
  ownerId: string;
  bindingId: string;
  conversationId: string;
  rootSessionId: string;
}

export interface EvaluationProductCallbacks {
  call(value: unknown): Promise<unknown>;
  taskContext: { prepare(value: unknown): Promise<unknown>; commit(value: unknown): Promise<unknown> };
}

export type EvaluationProductInput<Binding = SessionBinding> = {
  configuration: AgentConfiguration;
  binding: Binding;
  runtime: RuntimePort;
  directory: string;
  nodeId: string;
  startTime: number;
};

export function evaluationProductPort(rpc: RpcPeer, results: 'validate' | 'pass-through' = 'validate'): RuntimePort {
  const request = rpc.request.bind(rpc);
  return {
    request: results === 'validate' ? typedRuntimeRequest(request) : request as RuntimePort['request'],
    onNotification: rpc.onNotification.bind(rpc),
  };
}

/** Memory installs these handlers before its product factory has run. */
export function registerEvaluationProduct(rpc: RpcPeer, product: () => EvaluationProductCallbacks) {
  rpc.handle('product.call', value => product().call(value));
  rpc.handle('product.task_context.prepare', value => product().taskContext.prepare(value));
  rpc.handle('product.task_context.commit', value => product().taskContext.commit(value));
}

export function freshEvaluationIdentity(): EvaluationIdentity {
  const bindingId = randomUUID();
  return {
    nodeId: randomUUID(),
    agentId: `pa_${bindingId.replaceAll('-', '').slice(0, 12)}`,
    ownerId: randomUUID(),
    bindingId,
    conversationId: `c_${randomUUID().replaceAll('-', '').slice(0, 12)}`,
    rootSessionId: randomUUID(),
  };
}

export function evaluationSession(identity: EvaluationIdentity, cwd: string): SessionBinding {
  return { sessionId: identity.rootSessionId, agentId: identity.agentId, ownerId: identity.ownerId, cwd, revision: '1' };
}

export function evaluationModelAndOwner(
  options: Pick<AgentConfiguration, 'provider' | 'model' | 'reasoningEffort'>,
  maxTokens: number, { bindingId, ownerId, conversationId }: EvaluationIdentity,
) {
  return {
    provider: options.provider,
    model: options.model,
    reasoningEffort: options.reasoningEffort,
    maxTokens,
    personal: { bindingId, ownerId, conversationId, epoch: 1 },
  };
}

export function evaluationDeliveries(directory: string, indent?: number) {
  const deliveries: string[] = [];
  return {
    deliveries,
    async deliver(text: string) {
      deliveries.push(text);
      await writeFile(join(directory, 'deliveries.json'), JSON.stringify(deliveries, null, indent));
    },
  };
}

/** Preserve prepared memory without links back into the original run or its Git history. */
export async function copyPreparedMemory(sourceWorkspace: string, targetWorkspace: string, documents: 'required' | 'if-present') {
  const source = join(sourceWorkspace, '.nanoassistant/memory');
  const check = async (path: string): Promise<void> => {
    const info = await lstat(path);
    if (info.isSymbolicLink()) throw new Error('Prepared memory contains a symlink');
    if (info.isDirectory()) for (const name of await readdir(path)) if (name !== '.git') await check(join(path, name));
  };
  await check(source);
  await mkdir(join(targetWorkspace, '.nanoassistant/maintenance'), { recursive: true });
  await cp(source, join(targetWorkspace, '.nanoassistant/memory'), { recursive: true, filter: path => !path.split(/[\\/]/).includes('.git') });
  const metadata = join(sourceWorkspace, '.nanoassistant/maintenance/documents.json');
  if (documents === 'required' || existsSync(metadata)) {
    await cp(metadata, join(targetWorkspace, '.nanoassistant/maintenance/documents.json'));
  }
}

/**
 * Build a denylist containing every builtin Skill directory under `builtinSkillsRoot`
 * except the explicitly allowed evaluation Skill names.
 *
 * Args:
 *   builtinSkillsRoot: Directory containing builtin Skill folders with `SKILL.md`.
 *   allowedNames: Skill names that should remain enabled for the evaluation run.
 * Returns:
 *   Sorted Skill names to exclude under `explicit_denylist`.
 */
export function denylistExceptBuiltinSkills(builtinSkillsRoot: string, allowedNames: readonly string[]): string[] {
  if (!existsSync(builtinSkillsRoot)) return [];
  const allowed = new Set(allowedNames);
  const denied: string[] = [];
  for (const entry of readdirSync(builtinSkillsRoot, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    if (!existsSync(join(builtinSkillsRoot, entry.name, 'SKILL.md'))) continue;
    if (!allowed.has(entry.name)) denied.push(entry.name);
  }
  return denied.sort();
}
