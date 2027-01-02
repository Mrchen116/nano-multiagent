import type { AgentConfiguration, GuardrailStatus } from '@nano/product-contracts';
import type { CliMainRuntime, ComputerUseReviewRequest, ComputerUseReviewResult } from '@nano/cli-runtime';
import type { NodeConfiguration } from './configuration.js';
import type { ModelConfiguration, ModelDefinition, ModelProvider } from './model-types.js';
import type { PartitionRuntime } from './runtime-partitions.js';
import { effectiveDshProvider } from './providers.js';

interface ResolvedGuardrailModel {
  provider: ModelProvider;
  model: ModelDefinition;
  source: 'explicit' | 'default_model';
}

function findRegisteredModel(
  llm: ModelConfiguration,
  targetName: string | undefined,
): { provider: ModelProvider; model: ModelDefinition } | undefined {
  if (!targetName) return undefined;
  for (const provider of llm.providers) {
    const model = provider.models.find(item => item.name === targetName);
    if (model) return { provider, model };
  }
  return undefined;
}

function resolveGuardrailEntry(llm: ModelConfiguration): ResolvedGuardrailModel | null {
  const explicit = findRegisteredModel(llm, llm.tool_approval_model);
  if (explicit) {
    return { ...explicit, source: 'explicit' };
  }
  const fallbackDefault = findRegisteredModel(llm, llm.default_model);
  if (fallbackDefault) {
    return { ...fallbackDefault, source: 'default_model' };
  }
  for (const provider of llm.providers) {
    const first = provider.models[0];
    if (first) return { provider, model: first, source: 'default_model' };
  }
  return null;
}

/** Derive the authoritative node-level independent AI safety review (LLM Gate) status.
 *
 * Priority:
 * 1. Explicit `llm.tool_approval_model` if registered -> `source: 'explicit'`
 * 2. Node `llm.default_model` (or first registered model) -> `source: 'default_model'`
 * 3. Zero registered LLM APIs -> `enabled: false, source: 'none', model: null`
 */
export function resolveGuardrailStatus(llm: ModelConfiguration): GuardrailStatus {
  const resolved = resolveGuardrailEntry(llm);
  if (!resolved) {
    return {
      enabled: false,
      source: 'none',
      model: null,
      model_display_name: null,
    };
  }
  return {
    enabled: true,
    source: resolved.source,
    model: resolved.model.name,
    model_display_name: resolved.model.display_name ?? resolved.model.id ?? resolved.model.name,
  };
}

/** Resolve the concrete `{ provider, model }` route for node-level LLM Gate calls, or null when zero APIs exist. */
export function resolveEffectiveGuardrailReviewer(
  llm: ModelConfiguration,
): { provider: string; model: string } | null {
  const resolved = resolveGuardrailEntry(llm);
  if (!resolved) return null;
  return {
    provider: effectiveDshProvider(resolved.provider),
    model: resolved.model.id ?? resolved.model.name,
  };
}

export interface NodeGuardrailServiceOptions {
  configuration: NodeConfiguration;
  startOrdinary: () => Promise<PartitionRuntime>;
  getCliMain: () => CliMainRuntime | undefined;
  findAgent: (agentId: string) => AgentConfiguration | undefined;
  onReclaimIfIdle: () => Promise<void>;
}

/**
 * Node-level independent AI safety review coordinator for external CLI agents.
 *
 * Lazily wakes the `ordinary` DSH partition only when an LLM API is configured and a review
 * is actually triggered, tracks in-flight reviews to fence `reclaimDormantOrdinary()`, and
 * never starts DSH on zero-API nodes.
 */
export class NodeGuardrailService {
  private _inFlightCount = 0;
  private deferredReclaim = false;

  constructor(private readonly options: NodeGuardrailServiceOptions) {}

  /** Number of currently active `guardrail.review.*` calls executing on `ordinary` DSH. */
  get inFlightCount(): number {
    return this._inFlightCount;
  }

  /** Record a reclaim request if reviews are currently in flight; returns true if safe to reclaim now. */
  requestReclaim(): boolean {
    if (this._inFlightCount > 0) {
      this.deferredReclaim = true;
      return false;
    }
    return true;
  }

  private async withInFlight<T>(fn: () => Promise<T>): Promise<T> {
    this._inFlightCount++;
    try {
      return await fn();
    } finally {
      this._inFlightCount--;
      if (this._inFlightCount === 0 && this.deferredReclaim) {
        this.deferredReclaim = false;
        void this.options.onReclaimIfIdle().catch(() => {});
      }
    }
  }

  /** Handle `pa.review` intercepted from the `cli-main` partition. */
  async reviewPa(params: {
    agentId: string;
    kind: 'input' | 'action';
    evidence: Record<string, unknown>;
    sessionId?: string;
    callId?: string;
  }): Promise<unknown> {
    const reviewer = resolveEffectiveGuardrailReviewer(this.options.configuration.value.llm);
    if (!reviewer) {
      return {
        decision: 'allow',
        reason: 'external_cli_self_governed',
      };
    }

    const agent = this.options.findAgent(params.agentId);
    if (!agent?.personal) {
      return {
        decision: 'unavailable',
        reason: `Independent review unavailable: Unknown personal Agent ${params.agentId}`,
      };
    }

    return this.withInFlight(async () => {
      try {
        const ordinary = await this.options.startOrdinary();
        if (params.kind === 'input') {
          return await ordinary.request('guardrail.review.input', {
            reviewer,
            agentId: params.agentId,
            ownerId: agent.personal!.ownerId,
            displayName: agent.displayName,
            evidence: params.evidence,
          });
        }

        const cliMain = this.options.getCliMain();
        const cliContext = cliMain
          ? await cliMain.collectGuardrailContext(params.agentId, params.sessionId)
          : {
              agentHome: this.options.configuration.agentHome(params.agentId),
              workspace: agent.workspace,
              roleAgreement: undefined,
              historyRows: [],
              retainedInstructions: [],
              retainedIncomplete: false,
            };

        return await ordinary.request('guardrail.review.disclosure', {
          reviewer,
          agentId: params.agentId,
          agentHome: cliContext.agentHome,
          workspace: cliContext.workspace,
          ownerId: agent.personal!.ownerId,
          displayName: agent.displayName,
          ...(cliContext.roleAgreement ? { roleAgreement: cliContext.roleAgreement } : {}),
          historyRows: cliContext.historyRows,
          retainedInstructions: cliContext.retainedInstructions,
          retainedIncomplete: cliContext.retainedIncomplete,
          evidence: params.evidence,
        });
      } catch (error) {
        return {
          decision: 'unavailable',
          reason: `Independent review unavailable: ${String(error)}`,
        };
      }
    });
  }

  /** Handle `computer_use` LLM Gate review requested by `HostComputerGateExecutor`. */
  async reviewComputerUse(
    req: ComputerUseReviewRequest,
    signal: AbortSignal,
  ): Promise<ComputerUseReviewResult> {
    if (signal.aborted) {
      return { decision: 'unavailable', reason: 'Computer review cancelled' };
    }
    const reviewer = resolveEffectiveGuardrailReviewer(this.options.configuration.value.llm);
    if (!reviewer) {
      return { decision: 'unavailable', reason: 'No guardrail reviewer model configured' };
    }

    const agent = this.options.findAgent(req.agentId);
    const ownerId = agent?.personal?.ownerId ?? this.options.configuration.value.node.user_id;

    return this.withInFlight(async () => {
      try {
        const ordinary = await this.options.startOrdinary();
        const cliMain = this.options.getCliMain();
        const cliContext = cliMain
          ? await cliMain.collectGuardrailContext(req.agentId, req.sessionId)
          : {
              roleAgreement: undefined,
              retainedInstructions: [],
              retainedIncomplete: false,
            };

        const raw = await ordinary.request('guardrail.review.computer_use', {
          reviewer,
          agentId: req.agentId,
          ownerId,
          personal: req.personal,
          ...(cliContext.roleAgreement ? { roleAgreement: cliContext.roleAgreement } : {}),
          retainedInstructions: cliContext.retainedInstructions,
          retainedIncomplete: cliContext.retainedIncomplete,
          action: {
            surface: req.surface,
            action: req.action,
            input: req.input,
            host_observation: req.hostObservation,
          },
        });
        const res = raw as Partial<ComputerUseReviewResult> | undefined;
        if (res && (res.decision === 'allow' || res.decision === 'deny' || res.decision === 'unavailable')) {
          return {
            decision: res.decision,
            reason: typeof res.reason === 'string' && res.reason ? res.reason : 'Safety review completed.',
          };
        }
        return { decision: 'unavailable', reason: 'Invalid computer_use review response' };
      } catch (error) {
        return {
          decision: 'unavailable',
          reason: `Independent computer_use review unavailable: ${String(error)}`,
        };
      }
    });
  }
}
