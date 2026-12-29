export type TurnInputSource =
  | 'user'
  | 'schedule'
  | 'heartbeat'
  | 'proactive'
  | 'external_event'
  | 'worker_callback'
  | 'runtime-recovery'
  | 'credential_resume';

export type TurnApprovalRoute = 'interactive' | 'return_to_agent' | 'unattended';

export interface ActiveTurnContext {
  turnId: string;
  sessionId: string;
  conversationId: string;
  inputSource: TurnInputSource;
  /** Explicit three-state security routing; falls back to `interactive ? 'interactive' : 'unattended'` when omitted by legacy test fixtures. */
  route?: TurnApprovalRoute;
  /** True only when triggered by a real-time human message turn (`route === 'interactive'`). */
  interactive: boolean;
  /** True when the turn carries or mixed any external event source input. */
  isExternalEvent: boolean;
  /** True when this turn was triggered by a host event-source fault diagnostic wake. */
  isDiagnosticWake?: boolean;
  /** Host-trusted mapping of failing source_id -> active incident_id for narrow same-source repair cards. */
  faultIncidentBySource?: Record<string, string>;
  /** Set dynamically if the model reads non-empty external event data via events(list|read) during this turn. */
  externalEventReadTainted?: boolean;
  hasDirectOwnerRequest: boolean;
  /** Only governs routine non-fail-closed actions during unattended runs. */
  unattendedFallback: 'deny' | 'allow';
  /** Verified human (or non-PA represented) message IDs admitted into this turn/window. */
  ownerRequestRefs: ReadonlySet<string>;
}

/** Resolve the effective three-state approval route for an active turn. */
export function resolveTurnRoute(
  turn: Pick<ActiveTurnContext, 'route' | 'interactive'> | undefined,
): TurnApprovalRoute {
  if (!turn) return 'unattended';
  if (turn.route) return turn.route;
  return turn.interactive ? 'interactive' : 'unattended';
}

/** Merge two turn approval routes when inputs are steered or batched together. */
export function mergeTurnRoutes(a: TurnApprovalRoute, b: TurnApprovalRoute): TurnApprovalRoute {
  if (a === 'interactive' || b === 'interactive') return 'interactive';
  if (a === 'return_to_agent' || b === 'return_to_agent') return 'return_to_agent';
  return 'unattended';
}

export interface HostApprovalRequest {
  toolName: string;
  action?: string;
  summary: string;
  input: Record<string, unknown>;
  actionKind?: string;
  actionTitle?: string;
  locations?: string[];
  reasonCode?: string;
  requestReason?: string;
  worker?: {
    workerId: string;
    label: string;
    runtime: string;
    runtimeDisplayName?: string;
  };
}

export type HostApprovalOutcome = 'allowed-once' | 'rejected' | 'timed-out';

export type HostApprovalDecision =
  | HostApprovalOutcome
  | { outcome: HostApprovalOutcome; reason?: string };

/**
 * Normalize either a legacy string decision or a structured decision object carrying an optional reason.
 *
 * Args:
 *   decision: Raw decision returned by `requestHumanApproval`.
 * Returns:
 *   Normalized `{ outcome, reason }` pair.
 */
export function normalizeHostApprovalDecision(
  decision: HostApprovalDecision,
): { outcome: HostApprovalOutcome; reason?: string } {
  if (typeof decision === 'string') {
    return { outcome: decision };
  }
  const trimmed = typeof decision.reason === 'string' && decision.reason.trim() ? decision.reason.trim() : undefined;
  return { outcome: decision.outcome, ...(trimmed ? { reason: trimmed } : {}) };
}

export type GateDecision =
  | { allow: true; requiresHumanApproval: false }
  | { allow: true; requiresHumanApproval: true; summary: string }
  | { allow: false; code: 'fail_closed' | 'missing_source_message' | 'tool_disabled'; reason: string };

import { isForegroundComputerCall } from '../computer/scope.js';

const READ_ONLY_COMPUTER_ACTIONS = new Set([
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

/**
 * Host-side mandatory security gate evaluated inside `HostMcpGateway` on EVERY `tools/call`.
 *
 * Because external CLIs auto-allow `nano-host` / `nano-computer` MCP calls without invoking
 * CLI `onPermission`, this gate is the authoritative fail-closed boundary for:
 * - `external_credential` (`request` | `clear` | `run_cli`)
 * - `dynamic_mcp` (`mount` | `unmount` | `call`) and proxied `mcp__<alias>__*`
 * - `computer_use`
 * - `propose_event_source`
 * - `agent_creation` / `agent_management` / `node_management`
 */
export class HostToolSecurityGate {
  constructor(
    private readonly options: {
      isToolAllowed: (toolName: string) => boolean;
      requestHumanApproval: (req: HostApprovalRequest, signal: AbortSignal) => Promise<HostApprovalDecision>;
    },
  ) {}

  /** Evaluate policy synchronously before executing or requesting human approval. */
  evaluate(toolName: string, args: Record<string, unknown>, turn: ActiveTurnContext | undefined): GateDecision {
    const isDynamicProxy = toolName.startsWith('mcp__');
    if (!isDynamicProxy && !this.options.isToolAllowed(toolName)) {
      return {
        allow: false,
        code: 'tool_disabled',
        reason: `Tool "${toolName}" is not enabled for this agent.`,
      };
    }

    const effectiveTurn: ActiveTurnContext = turn ?? {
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
    const route = resolveTurnRoute(effectiveTurn);
    const externalTainted = effectiveTurn.isExternalEvent || Boolean(effectiveTurn.externalEventReadTainted);

    if (toolName === 'send_user_message') {
      // Ground the speaker in this turn. The CLI must still check what the owner actually authorized.
      if (route !== 'interactive' || externalTainted ||
          typeof args.request_ref !== 'string' || !effectiveTurn.ownerRequestRefs.has(args.request_ref)) {
        return {
          allow: false,
          code: 'missing_source_message',
          reason: 'Speaking as the owner requires request_ref from a current participant owner instruction explicitly asking for their identity. Use send_message for ordinary assistant collaboration.',
        };
      }
      return { allow: true, requiresHumanApproval: false };
    }

    // 1. external_credential
    if (toolName === 'external_credential') {
      const action = String(args.action ?? '');
      if (action === 'list' || action === 'status') {
        return { allow: true, requiresHumanApproval: false };
      }
      if (externalTainted) {
        return {
          allow: false,
          code: 'fail_closed',
          reason: 'external_credential mutating/execution actions are unconditionally blocked during external_event turns.',
        };
      }
      if (route === 'unattended') {
        // Independent fail-closed: ignores unattendedFallback: 'allow'!
        return {
          allow: false,
          code: 'fail_closed',
          reason: 'external_credential request/clear/run_cli is blocked during unattended turns.',
        };
      }
      if (route === 'return_to_agent') {
        return {
          allow: false,
          code: 'fail_closed',
          reason: `external_credential(${action}) changes or uses protected credentials and requires direct confirmation from the represented user in person.`,
        };
      }
      if (action === 'request') {
        // Issues an owner-only encrypted credential handoff card directly.
        return { allow: true, requiresHumanApproval: false };
      }
      if (action === 'clear' || action === 'run_cli') {
        return {
          allow: true,
          requiresHumanApproval: true,
          summary: `external_credential(${action}) for ${String(args.consumer_id ?? 'unknown')}/${String(args.credential_slot ?? 'default')}`,
        };
      }
      return { allow: true, requiresHumanApproval: false };
    }

    // 2. dynamic_mcp (mount/unmount + call shares the exact same gate as mcp__<alias>__*!)
    if (toolName === 'dynamic_mcp') {
      const action = String(args.action ?? '');
      if (action === 'status' || action === 'describe') {
        return { allow: true, requiresHumanApproval: false };
      }
      if (action === 'mount' || action === 'unmount') {
        if (externalTainted) {
          return {
            allow: false,
            code: 'fail_closed',
            reason: `dynamic_mcp(${action}) is unconditionally blocked during external_event turns.`,
          };
        }
        if (route === 'unattended') {
          // Independent fail-closed: ignores unattendedFallback: 'allow'!
          return {
            allow: false,
            code: 'fail_closed',
            reason: `dynamic_mcp(${action}) is blocked during unattended turns.`,
          };
        }
        if (route === 'return_to_agent') {
          return {
            allow: false,
            code: 'fail_closed',
            reason: `dynamic_mcp(${action}) modifies MCP tool mounts/permissions and requires direct confirmation from the represented user in person.`,
          };
        }
        return {
          allow: true,
          requiresHumanApproval: true,
          summary: `dynamic_mcp(${action}) server=${String(args.server_name ?? (args.mount_spec as { server_name?: string } | undefined)?.server_name ?? 'unknown')}`,
        };
      }
      if (action === 'call') {
        return this.evaluateDynamicMcpCall(String(args.tool ?? 'dynamic_mcp_tool'), effectiveTurn, route);
      }
      return { allow: true, requiresHumanApproval: false };
    }

    // 3. Direct proxied third-party MCP tools `mcp__<alias>__*`
    if (isDynamicProxy) {
      return this.evaluateDynamicMcpCall(toolName, effectiveTurn, route);
    }

    // 4. computer_use (`nano-computer`)
    // Deterministic pre-dispatch checks stay here; post-prepare `observe` / `system_clipboard` / `review`
    // branching (LLM Gate vs flattened ordinary tool behavior) is owned by `HostComputerGateExecutor`.
    if (toolName === 'computer_use') {
      const action = String(args.action ?? '');
      const surface = String(args.surface ?? 'browser');
      if (externalTainted) {
        return {
          allow: false,
          code: 'fail_closed',
          reason: 'computer_use is unconditionally blocked during external_event turns.',
        };
      }
      if (action === 'read_clipboard') {
        if (route === 'return_to_agent') {
          return {
            allow: false,
            code: 'fail_closed',
            reason: 'computer_use(desktop:read_clipboard) requires direct confirmation from the represented user in person.',
          };
        }
        if (route === 'unattended') {
          return {
            allow: false,
            code: 'fail_closed',
            reason: 'computer_use(desktop:read_clipboard) is blocked during unattended turns.',
          };
        }
        return { allow: true, requiresHumanApproval: false };
      }
      const inputArgs =
        args.input && typeof args.input === 'object' && !Array.isArray(args.input)
          ? (args.input as Record<string, unknown>)
          : undefined;
      if (isForegroundComputerCall(action, inputArgs)) {
        if (route === 'return_to_agent') {
          return {
            allow: false,
            code: 'fail_closed',
            reason: `computer_use(${surface}:${action}) foreground takeover requires direct confirmation from the represented user in person.`,
          };
        }
        if (route === 'unattended') {
          // Independent fail-closed: ignores unattendedFallback: 'allow'!
          return {
            allow: false,
            code: 'fail_closed',
            reason: `computer_use(${surface}:${action}) foreground takeover is blocked during unattended turns.`,
          };
        }
        return { allow: true, requiresHumanApproval: false };
      }
      const isReadOnly = READ_ONLY_COMPUTER_ACTIONS.has(action) || (action === 'scroll' && !isForegroundComputerCall(action, inputArgs));
      if (route === 'return_to_agent') {
        if (!isReadOnly) {
          return {
            allow: false,
            code: 'fail_closed',
            reason: `computer_use(${surface}:${action}) requires direct confirmation from the represented user in person.`,
          };
        }
        return { allow: true, requiresHumanApproval: false };
      }
      if (route === 'unattended') {
        if (!isReadOnly && effectiveTurn.unattendedFallback !== 'allow') {
          return {
            allow: false,
            code: 'fail_closed',
            reason: `computer_use(${surface}:${action}) is blocked during unattended turns (unattendedFallback=${effectiveTurn.unattendedFallback}).`,
          };
        }
        return { allow: true, requiresHumanApproval: false };
      }
      return { allow: true, requiresHumanApproval: false };
    }

    // 5. events(stage) & propose_event_source
    if (toolName === 'events' && args.action === 'stage') {
      const blockedByExternal = effectiveTurn.externalEventReadTainted
        || (effectiveTurn.isExternalEvent && !effectiveTurn.isDiagnosticWake);
      if (blockedByExternal) {
        return {
          allow: false,
          code: 'fail_closed',
          reason: 'events(action="stage") is blocked during external_event or tainted turns.',
        };
      }
      return { allow: true, requiresHumanApproval: false };
    }
    if (toolName === 'propose_event_source') {
      if (effectiveTurn.externalEventReadTainted) {
        return {
          allow: false,
          code: 'fail_closed',
          reason: 'propose_event_source is blocked after reading external event data in this turn.',
        };
      }
      if (effectiveTurn.isDiagnosticWake) {
        const targetId = typeof args.target_source_id === 'string' ? args.target_source_id.trim() : '';
        const matchedIncident = targetId ? effectiveTurn.faultIncidentBySource?.[targetId] : undefined;
        if (args.action === 'update' && matchedIncident) {
          return { allow: true, requiresHumanApproval: false };
        }
        return {
          allow: false,
          code: 'fail_closed',
          reason: 'Only same-source update for an active failing source is allowed during event-source-diagnostic turns.',
        };
      }
      if (effectiveTurn.isExternalEvent) {
        return {
          allow: false,
          code: 'fail_closed',
          reason: 'propose_event_source is blocked during external_event turns.',
        };
      }
      return { allow: true, requiresHumanApproval: false };
    }

    // 6. agent_creation, agent_management & node_management
    if (toolName === 'agent_creation' || toolName === 'agent_management' || toolName === 'node_management') {
      const action = String(args.action ?? '');
      const isReadOnly = toolName === 'agent_creation'
        ? (action === 'options' || action === 'status')
        : toolName === 'agent_management'
          ? (action === 'list' || action === 'get' || action === 'get_role')
          : (action === 'list' || action === 'get');
      if (externalTainted) {
        return {
          allow: false,
          code: 'fail_closed',
          reason: `${toolName} is unconditionally blocked during external_event turns.`,
        };
      }
      if ((toolName === 'agent_management' || toolName === 'node_management' || !isReadOnly) && route !== 'interactive') {
        return {
          allow: false,
          code: 'fail_closed',
          reason: `${toolName}(${action}) requires an interactive owner turn.`,
        };
      }
      if (!isReadOnly) {
        const sourceMessageId = typeof args.source_message_id === 'string' ? args.source_message_id.trim() : '';
        if (!sourceMessageId) {
          return {
            allow: false,
            code: 'missing_source_message',
            reason: `${toolName}(${action}) requires a valid source_message_id from a direct owner request.`,
          };
        }
        if (effectiveTurn.ownerRequestRefs.size > 0 && !effectiveTurn.ownerRequestRefs.has(sourceMessageId)) {
          return {
            allow: false,
            code: 'missing_source_message',
            reason: `source_message_id "${sourceMessageId}" does not match a verified owner request in this turn.`,
          };
        }
      }
      return { allow: true, requiresHumanApproval: false };
    }

    return { allow: true, requiresHumanApproval: false };
  }

  private evaluateDynamicMcpCall(targetTool: string, turn: ActiveTurnContext, route: TurnApprovalRoute): GateDecision {
    if (turn.isExternalEvent || turn.externalEventReadTainted) {
      return {
        allow: false,
        code: 'fail_closed',
        reason: `Proxied third-party MCP tool "${targetTool}" is unconditionally blocked during external_event turns.`,
      };
    }
    if (route === 'unattended' && turn.unattendedFallback !== 'allow') {
      return {
        allow: false,
        code: 'fail_closed',
        reason: `Proxied third-party MCP tool "${targetTool}" is blocked during unattended turns.`,
      };
    }
    return { allow: true, requiresHumanApproval: false };
  }

  /**
   * Enforce the gate and, when human approval is required, wait for owner decision.
   *
   * Throws an Error with a clear denial message if rejected or fail-closed.
   */
  async enforce(
    toolName: string,
    args: Record<string, unknown>,
    turn: ActiveTurnContext | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    const decision = this.evaluate(toolName, args, turn);
    if (!decision.allow) {
      throw new Error(`[host-security-gate:${decision.code}] ${decision.reason}`);
    }
    if (!decision.requiresHumanApproval) return;
    if (resolveTurnRoute(turn) === 'return_to_agent') {
      throw new Error(
        `[host-security-gate:fail_closed] ${decision.summary} requires direct confirmation from the represented user in person.`,
      );
    }
    const rawDecision = await this.options.requestHumanApproval(
      {
        toolName,
        action: typeof args.action === 'string' ? args.action : undefined,
        summary: decision.summary,
        input: args,
        requestReason: decision.summary,
      },
      signal,
    );
    const { outcome, reason } = normalizeHostApprovalDecision(rawDecision);
    if (outcome !== 'allowed-once') {
      if (outcome === 'timed-out') {
        throw new Error(`Owner approval timed out for ${decision.summary}; the action was not executed.`);
      }
      throw new Error(
        reason
          ? `Owner rejected approval for ${decision.summary}: ${reason}`
          : `Owner rejected approval for ${decision.summary}.`,
      );
    }
  }
}
