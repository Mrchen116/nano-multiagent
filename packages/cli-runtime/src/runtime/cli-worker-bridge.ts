import type { AgentConfiguration } from '@nano/product-contracts';
import type { ProductCallMethod } from '@nano/product-contracts/runtime-rpc';
import {
  PA_RECEIVER_REPRESENTATION_NOTE,
  PA_REPRESENTATION_RULE,
} from '@nano/product-contracts/pa-representation';
import type { WorkerThreadBridge } from '../drivers/report-bridge.js';
import type { ComputerContent } from '../computer/backend.js';
import type { HostComputerExecutor } from '../mcp/host-gateway.js';
import type { ActiveTurnContext } from '../mcp/security-gate.js';
import { HostComputerGateExecutor } from '../computer/computer-gate-executor.js';
import type { ComputerSurface, NodeSurfaceLockCoordinator } from '../computer/surface-lock.js';

export interface WorkerThreadBinding {
  target: string;
  canonical: string;
  bindingCreatedAt?: number;
}

export interface WorkerThreadBridgeOptions {
  workerId: string;
  getThread: () => WorkerThreadBinding | undefined;
  flushConsumed: () => void;
  onProductCall: (
    method: ProductCallMethod,
    args: Record<string, unknown>,
    callId: string,
    signal: AbortSignal,
  ) => Promise<unknown>;
  onHandbackReleased: (
    expectedThread: WorkerThreadBinding,
    receipt: Record<string, unknown>,
  ) => void;
}

/**
 * Create the MCP thread bridge exposed to a delegated worker when it owns a thread.
 *
 * Translates worker thread tool calls into product RPCs and revokes the local thread
 * binding immediately once `thread_handback` confirms release.
 */
export function createWorkerThreadBridge(
  options: WorkerThreadBridgeOptions,
): WorkerThreadBridge {
  return {
    callTool: async (tool, toolArgs, toolCallId, toolSignal) => {
      const thread = options.getThread();
      if (!thread) throw new Error('thread_not_delegated: This worker no longer holds a thread.');
      options.flushConsumed();
      const methodMap: Record<typeof tool, ProductCallMethod> = {
        thread_read: 'worker.thread.read',
        thread_reply: 'worker.thread.reply',
        parent_report: 'worker.thread.report',
        thread_handback: 'worker.thread.handback',
      };
      const res = await options.onProductCall(
        methodMap[tool],
        { ...(toolArgs as Record<string, unknown>), worker_id: options.workerId },
        toolCallId,
        toolSignal,
      );
      if (tool === 'thread_handback') {
        const receipt = res as Record<string, unknown>;
        if (receipt?.ok !== true || receipt.released !== true) {
          throw new Error('Thread handback failed.');
        }
        options.onHandbackReleased(thread, receipt);
        return [{ type: 'text', text: JSON.stringify({ ok: true, released: true, thread_target: thread.target }) }];
      }
      return [{ type: 'text', text: typeof res === 'string' ? res : JSON.stringify(res) }];
    },
  };
}

export interface WorkerComputerCallOptions {
  agentId: string;
  rootSessionId: string;
  getConfig: () => AgentConfiguration;
  getDispatchTurn: () => ActiveTurnContext | undefined;
  computer: HostComputerExecutor;
  computerGate?: HostComputerGateExecutor;
  surfaceLock?: NodeSurfaceLockCoordinator;
}

/**
 * Create the gated `computer_use` callback for a delegated CLI worker.
 *
 * Evaluates the live agent configuration on every call so tool allowlist and
 * guardrail-enabled state reflect online reloads without restarting the worker.
 */
export function createWorkerComputerCall(
  options: WorkerComputerCallOptions,
): (computerArgs: unknown, computerSignal: AbortSignal) => Promise<ComputerContent[]> {
  return async (computerArgs: unknown, computerSignal: AbortSignal) => {
    const parsed = computerArgs as {
      surface: ComputerSurface;
      action: string;
      input?: Record<string, unknown>;
    };
    const latestConfig = options.getConfig();
    const executor =
      options.computerGate ??
      new HostComputerGateExecutor({
        computer: options.computer,
        surfaceLock: options.surfaceLock,
        isToolAllowed: name => Boolean(options.getConfig().toolAllowlist?.includes(name)),
        isGuardrailEnabled: () => Boolean(options.getConfig().guardrailEnabled),
      });
    return executor.execute(
      parsed,
      {
        agentId: options.agentId,
        sessionId: options.rootSessionId,
        mode: latestConfig.mode === 'global' ? 'global' : 'single_thread',
        personal: Boolean(latestConfig.personal),
        turn: options.getDispatchTurn(),
        isWorker: true,
      },
      computerSignal,
    );
  };
}

/**
 * Assemble the base system instructions for a delegated external CLI worker.
 */
export function buildWorkerBaseInstructions(params: {
  agentId: string;
  label: string;
  hasThread: boolean;
  personal: boolean;
  skillsInstructionsSuffix: string;
}): string {
  const threadRepresentationGuidance = params.personal
    ? PA_RECEIVER_REPRESENTATION_NOTE
    : PA_REPRESENTATION_RULE;
  if (params.hasThread) {
    return `You are a delegated thread worker (${params.label}) for Nano Agent ${params.agentId}. Use thread_read and thread_reply for your assigned thread and parent_report for internal updates. If direct follow-up still fits the matter and participants' intent, end your turn and wait without polling. Use thread_handback only when the parent should take over. All thread tools then remain inactive until an explicit reassignment.\n\n${threadRepresentationGuidance}${params.skillsInstructionsSuffix}`;
  }
  return `You are a delegated background worker (${params.label}) for Nano Agent ${params.agentId}. Report major milestones via send_message and return a concise final result when done.${params.skillsInstructionsSuffix}`;
}
