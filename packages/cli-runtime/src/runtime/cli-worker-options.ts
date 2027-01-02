import type {
  AgentConfiguration, WorkerRuntimeCatalogItem, ExternalCliMainRuntime, ResolvedAcpWorkerLaunchConfig,
} from '@nano/product-contracts';
import type { WorkerWarmPool, WorkerWarmPoolPolicy } from './worker-warm-pool.js';
import type { CliEndState } from '../drivers/drivers.js';
import type { ProductCallMethod } from '@nano/product-contracts/runtime-rpc';
import type { WorkerPermissionHandler } from '../drivers/worker-permissions.js';
import type { HostEventLedger } from '../ledger/event-ledger.js';
import type { HostComputerExecutor } from '../mcp/host-gateway.js';
import type { ActiveTurnContext } from '../mcp/security-gate.js';
import type { HostComputerGateExecutor } from '../computer/computer-gate-executor.js';
import type { NodeSurfaceLockCoordinator } from '../computer/surface-lock.js';

/** Per-session host dependencies. The driver never owns the ledger, policy, or thread routing. */
export interface LocalCliWorkersOptions {
  agentId: string;
  rootSessionId: string;
  agentHome?: string;
  getConfig: () => AgentConfiguration;
  getWorkerCatalog?: () => readonly WorkerRuntimeCatalogItem[] | undefined;
  ledger: HostEventLedger;
  onWorkChanged: (sessionId: string) => void;
  onProductCall: (
    method: ProductCallMethod,
    args: Record<string, unknown>,
    callId: string,
    signal: AbortSignal,
  ) => Promise<unknown>;
  onWorkerCallback: (workerId: string, label: string, state: CliEndState, text: string, handedBack?: boolean) => void;
  onThreadTerminated: (event: { workerId: string; threadTarget: string; bindingCreatedAt?: number; state: 'failed' | 'interrupted'; reason: string }) => void;
  onThreadConsumed?: (event: { workerId: string; threadTarget: string; bindingCreatedAt?: number; messageIds: string[] }) => void;
  onPermission?: (
    action: Parameters<WorkerPermissionHandler>[0],
    signal: AbortSignal,
    workerMeta?: { workerId: string; label: string; runtime: string; runtimeDisplayName?: string },
  ) => ReturnType<WorkerPermissionHandler>;
  getActiveTurn?: () => ActiveTurnContext | undefined;
  computer?: HostComputerExecutor;
  computerGate?: HostComputerGateExecutor;
  surfaceLock?: NodeSurfaceLockCoordinator;
  executableOverrides?: Partial<Record<ExternalCliMainRuntime, string>>;
  resolveAcpLaunch?: (runtime: ExternalCliMainRuntime) => ResolvedAcpWorkerLaunchConfig | undefined;
  redact?: (text: string) => string;
  redactJson?: <T>(value: T) => T;
  /** Optional shared warm pool across multiple session slots in the same runtime. */
  warmPool?: WorkerWarmPool;
  /** Optional warm pool policy override when constructing a standalone `LocalCliWorkers`. */
  warmPoolPolicy?: Partial<WorkerWarmPoolPolicy>;
  /** Optional clock provider for deterministic tests. */
  nowMs?: () => number;
}
