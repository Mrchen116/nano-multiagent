import type { ComputerContent, PreparedAction } from './backend.js';
import { isForegroundComputerCall } from './scope.js';
import type { ComputerSurface, NodeSurfaceLockCoordinator } from './surface-lock.js';
import type { HostComputerExecutor } from '../mcp/host-gateway.js';
import {
  normalizeHostApprovalDecision,
  resolveTurnRoute,
  type ActiveTurnContext,
  type HostApprovalDecision,
  type HostApprovalRequest,
} from '../mcp/security-gate.js';

const FALLBACK_READ_ONLY_ACTIONS = new Set([
  'describe',
  'status',
  'snapshot',
  'screenshot',
  'list_apps',
  'list_tabs',
  'list_windows',
  'move',
  'get_text',
  'read_dom',
]);

export interface ComputerUseReviewRequest {
  agentId: string;
  sessionId: string;
  personal: boolean;
  surface: ComputerSurface;
  action: string;
  input: Record<string, unknown>;
  hostObservation: string;
}

export interface ComputerUseReviewResult {
  decision: 'allow' | 'deny' | 'unavailable';
  reason: string;
}

export interface ComputerGateExecutionContext {
  agentId: string;
  sessionId: string;
  mode: 'global' | 'single_thread';
  personal: boolean;
  turn: ActiveTurnContext | undefined;
  isWorker: boolean;
}

export interface HostComputerGateExecutorOptions {
  computer: HostComputerExecutor;
  surfaceLock?: NodeSurfaceLockCoordinator;
  isToolAllowed: (toolName: string) => boolean;
  isGuardrailEnabled: () => boolean;
  reviewComputerUse?: (req: ComputerUseReviewRequest, signal: AbortSignal) => Promise<ComputerUseReviewResult>;
  requestHumanApproval?: (req: HostApprovalRequest, signal: AbortSignal) => Promise<HostApprovalDecision>;
}

function defaultUnattendedTurn(): ActiveTurnContext {
  return {
    turnId: 'none',
    sessionId: 'none',
    conversationId: '',
    inputSource: 'schedule',
    route: 'unattended',
    interactive: false,
    isExternalEvent: false,
    hasDirectOwnerRequest: false,
    unattendedFallback: 'deny',
    ownerRequestRefs: new Set(),
  };
}

/**
 * Context-bound host gate for `computer_use` shared by external CLI main agents and background workers.
 *
 * Enforces deterministic hard boundaries (`toolAllowlist`, `external_event`, `return_to_agent`,
 * `unattendedFallback`, `system_clipboard` isolation), acquires `NodeSurfaceLockCoordinator`,
 * prepares authoritative `host_observation` via `ComputerBackend.prepare()`, and then branches on
 * `prepared.access`:
 * - `'observe'`: read-only observation, runs directly.
 * - `'system_clipboard'`: never flattened; blocked for workers, `external_event`, `return_to_agent`,
 *   and `unattended`; requires LLM Gate allow or explicit owner confirmation on interactive turns.
 * - `'review'`: when node LLM Gate is enabled, reviewed via `reviewComputerUse`; when zero LLM API,
 *   flattened to ordinary tool behavior on interactive owner turns.
 */
export class HostComputerGateExecutor {
  constructor(private readonly options: HostComputerGateExecutorOptions) {}

  private async prepareAction(
    args: { surface: ComputerSurface; action: string; input?: Record<string, unknown> },
    signal: AbortSignal,
  ): Promise<PreparedAction> {
    if (this.options.computer.prepare) {
      return this.options.computer.prepare(args, signal);
    }
    const access: PreparedAction['access'] =
      args.action === 'read_clipboard'
        ? 'system_clipboard'
        : isForegroundComputerCall(args.action, args.input)
          ? 'foreground'
          : FALLBACK_READ_ONLY_ACTIONS.has(args.action)
            ? 'observe'
            : 'review';
    return {
      access,
      evidence: JSON.stringify({ surface: args.surface, action: args.action, input: args.input ?? {} }),
      run: runSignal => this.options.computer.execute(args, runSignal),
    };
  }

  /** Execute one `computer_use` action under the unified deterministic + LLM Gate contract. */
  async execute(
    args: { surface: ComputerSurface; action: string; input?: Record<string, unknown> },
    ctx: ComputerGateExecutionContext,
    signal: AbortSignal,
  ): Promise<ComputerContent[]> {
    if (!this.options.isToolAllowed('computer_use')) {
      throw new Error('[host-security-gate:tool_disabled] Tool "computer_use" is not enabled for this agent.');
    }

    const effectiveTurn = ctx.turn ?? defaultUnattendedTurn();
    const route = resolveTurnRoute(effectiveTurn);

    if (effectiveTurn.isExternalEvent) {
      throw new Error('[host-security-gate:fail_closed] computer_use is unconditionally blocked during external_event turns.');
    }

    const lease = this.options.surfaceLock
      ? await this.options.surfaceLock.acquire(args.surface, signal)
      : undefined;

    try {
      const prepared = await this.prepareAction(args, signal);

      if (prepared.access === 'observe') {
        return await prepared.run(signal);
      }

      if (prepared.access === 'system_clipboard') {
        if (ctx.isWorker) {
          throw new Error(
            '[host-security-gate:fail_closed] computer_use(desktop:read_clipboard) is blocked for background workers to protect system clipboard privacy.',
          );
        }
        if (route === 'return_to_agent') {
          throw new Error(
            '[host-security-gate:fail_closed] computer_use(desktop:read_clipboard) requires direct confirmation from the represented user in person.',
          );
        }
        if (route === 'unattended') {
          throw new Error(
            '[host-security-gate:fail_closed] computer_use(desktop:read_clipboard) is blocked during unattended turns.',
          );
        }
        if (this.options.isGuardrailEnabled() && this.options.reviewComputerUse) {
          const verdict = await this.options.reviewComputerUse(
            {
              agentId: ctx.agentId,
              sessionId: ctx.sessionId,
              personal: ctx.personal,
              surface: args.surface,
              action: args.action,
              input: args.input ?? {},
              hostObservation: prepared.evidence,
            },
            signal,
          );
          if (verdict.decision === 'allow') {
            return await prepared.run(signal);
          }
          if (ctx.mode === 'single_thread' && this.options.requestHumanApproval) {
            const rawApproved = await this.options.requestHumanApproval(
              {
                toolName: 'computer_use',
                action: args.action,
                summary: `computer_use(${args.surface}:${args.action}): ${verdict.reason}`,
                requestReason: verdict.reason,
                input: { surface: args.surface, action: args.action, ...(args.input ?? {}) },
              },
              signal,
            );
            const approved = normalizeHostApprovalDecision(rawApproved);
            if (approved.outcome === 'allowed-once') return await prepared.run(signal);
            if (approved.outcome === 'timed-out') {
              throw new Error(
                `[host-security-gate:timed_out] Owner approval timed out for computer_use(${args.surface}:${args.action}); the action was not executed.`,
              );
            }
            throw new Error(
              approved.reason
                ? `[host-security-gate:rejected] Owner rejected computer_use(${args.surface}:${args.action}): ${approved.reason}`
                : `[host-security-gate:rejected] Owner rejected computer_use(${args.surface}:${args.action}).`,
            );
          }
          throw new Error(
            `[host-security-gate:denied] computer_use(${args.surface}:${args.action}) blocked by safety review: ${verdict.reason}`,
          );
        }

        // Zero-LLM-API path: system_clipboard NEVER flattens to ordinary tool execution.
        if (!this.options.requestHumanApproval) {
          throw new Error(
            '[host-security-gate:fail_closed] computer_use(desktop:read_clipboard) requires explicit owner confirmation.',
          );
        }
        const rawDecision = await this.options.requestHumanApproval(
          {
            toolName: 'computer_use',
            action: args.action,
            summary: `computer_use(${args.surface}:${args.action}) — system clipboard read requires explicit owner confirmation`,
            requestReason: 'System clipboard read requires explicit owner confirmation.',
            input: { surface: args.surface, action: args.action, ...(args.input ?? {}) },
          },
          signal,
        );
        const decision = normalizeHostApprovalDecision(rawDecision);
        if (decision.outcome !== 'allowed-once') {
          if (decision.outcome === 'timed-out') {
            throw new Error(
              `[host-security-gate:timed_out] Owner approval timed out for computer_use(${args.surface}:${args.action}); the action was not executed.`,
            );
          }
          throw new Error(
            decision.reason
              ? `[host-security-gate:rejected] Owner rejected computer_use(${args.surface}:${args.action}): ${decision.reason}`
              : `[host-security-gate:rejected] Owner rejected computer_use(${args.surface}:${args.action}).`,
          );
        }
        return await prepared.run(signal);
      }

      if (prepared.access === 'foreground') {
        if (route === 'return_to_agent') {
          throw new Error(
            `[host-security-gate:fail_closed] computer_use(${args.surface}:${args.action}) foreground takeover requires direct confirmation from the represented user in person.`,
          );
        }
        if (route === 'unattended') {
          throw new Error(
            `[host-security-gate:fail_closed] computer_use(${args.surface}:${args.action}) foreground takeover is blocked during unattended turns.`,
          );
        }
        if (this.options.isGuardrailEnabled() && this.options.reviewComputerUse) {
          const verdict = await this.options.reviewComputerUse(
            {
              agentId: ctx.agentId,
              sessionId: ctx.sessionId,
              personal: ctx.personal,
              surface: args.surface,
              action: args.action,
              input: args.input ?? {},
              hostObservation: prepared.evidence,
            },
            signal,
          );
          if (verdict.decision === 'allow') {
            return await prepared.run(signal);
          }
          if (!ctx.isWorker && ctx.mode === 'single_thread' && this.options.requestHumanApproval) {
            const rawApproved = await this.options.requestHumanApproval(
              {
                toolName: 'computer_use',
                action: args.action,
                summary: `computer_use(${args.surface}:${args.action}) — foreground window takeover: ${verdict.reason}`,
                requestReason: verdict.reason,
                input: { surface: args.surface, action: args.action, ...(args.input ?? {}) },
              },
              signal,
            );
            const approved = normalizeHostApprovalDecision(rawApproved);
            if (approved.outcome === 'allowed-once') return await prepared.run(signal);
            if (approved.outcome === 'timed-out') {
              throw new Error(
                `[host-security-gate:timed_out] Owner approval timed out for computer_use(${args.surface}:${args.action}); the action was not executed.`,
              );
            }
            throw new Error(
              approved.reason
                ? `[host-security-gate:rejected] Owner rejected computer_use(${args.surface}:${args.action}): ${approved.reason}`
                : `[host-security-gate:rejected] Owner rejected computer_use(${args.surface}:${args.action}).`,
            );
          }
          throw new Error(
            `[host-security-gate:denied] computer_use(${args.surface}:${args.action}) foreground takeover requires explicit owner confirmation: ${verdict.reason}`,
          );
        }

        // Zero-LLM-API path: foreground takeover NEVER flattens to ordinary tool execution.
        if (!this.options.requestHumanApproval) {
          throw new Error(
            `[host-security-gate:fail_closed] computer_use(${args.surface}:${args.action}) foreground takeover requires explicit owner confirmation.`,
          );
        }
        const rawDecision = await this.options.requestHumanApproval(
          {
            toolName: 'computer_use',
            action: args.action,
            summary: `computer_use(${args.surface}:${args.action}) — briefly bring window to foreground (requires owner confirmation)`,
            requestReason: 'Briefly bringing a target desktop window to the foreground requires explicit owner confirmation.',
            input: { surface: args.surface, action: args.action, ...(args.input ?? {}) },
          },
          signal,
        );
        const decision = normalizeHostApprovalDecision(rawDecision);
        if (decision.outcome !== 'allowed-once') {
          if (decision.outcome === 'timed-out') {
            throw new Error(
              `[host-security-gate:timed_out] Owner approval timed out for computer_use(${args.surface}:${args.action}); the action was not executed.`,
            );
          }
          throw new Error(
            decision.reason
              ? `[host-security-gate:rejected] Owner rejected computer_use(${args.surface}:${args.action}): ${decision.reason}`
              : `[host-security-gate:rejected] Owner rejected computer_use(${args.surface}:${args.action}).`,
          );
        }
        return await prepared.run(signal);
      }

      // prepared.access === 'review'
      if (route === 'return_to_agent') {
        throw new Error(
          `[host-security-gate:fail_closed] computer_use(${args.surface}:${args.action}) requires direct confirmation from the represented user in person.`,
        );
      }
      if (route === 'unattended' && effectiveTurn.unattendedFallback !== 'allow') {
        throw new Error(
          `[host-security-gate:fail_closed] computer_use(${args.surface}:${args.action}) is blocked during unattended turns (unattendedFallback=${effectiveTurn.unattendedFallback}).`,
        );
      }

      if (this.options.isGuardrailEnabled() && this.options.reviewComputerUse) {
        const verdict = await this.options.reviewComputerUse(
          {
            agentId: ctx.agentId,
            sessionId: ctx.sessionId,
            personal: ctx.personal,
            surface: args.surface,
            action: args.action,
            input: args.input ?? {},
            hostObservation: prepared.evidence,
          },
          signal,
        );
        if (verdict.decision === 'allow') {
          return await prepared.run(signal);
        }
        if (!ctx.isWorker && route === 'interactive' && ctx.mode === 'single_thread' && this.options.requestHumanApproval) {
          const rawDecision = await this.options.requestHumanApproval(
            {
              toolName: 'computer_use',
              action: args.action,
              summary: `computer_use(${args.surface}:${args.action}): ${verdict.reason}`,
              requestReason: verdict.reason,
              input: { surface: args.surface, action: args.action, ...(args.input ?? {}) },
            },
            signal,
          );
          const decision = normalizeHostApprovalDecision(rawDecision);
          if (decision.outcome === 'allowed-once') return await prepared.run(signal);
          if (decision.outcome === 'timed-out') {
            throw new Error(
              `[host-security-gate:timed_out] Owner approval timed out for computer_use(${args.surface}:${args.action}); the action was not executed.`,
            );
          }
          throw new Error(
            decision.reason
              ? `[host-security-gate:rejected] Owner rejected computer_use(${args.surface}:${args.action}): ${decision.reason}`
              : `[host-security-gate:rejected] Owner rejected computer_use(${args.surface}:${args.action}).`,
          );
        }
        throw new Error(
          `[host-security-gate:denied] computer_use(${args.surface}:${args.action}) blocked by safety review: ${verdict.reason}`,
        );
      }

      // Without LLM Gate, interactive owner turns (and unattendedFallback='allow') flatten to ordinary tool execution.
      return await prepared.run(signal);
    } finally {
      lease?.release();
    }
  }
}
