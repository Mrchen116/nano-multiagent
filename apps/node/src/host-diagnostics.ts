import type { RelayState } from '@nano/channels';
import type { HostDiagnostics } from '@nano/product-contracts/desktop-local-wire';
import type { NodeConfiguration } from './configuration.js';

type Inspection = HostDiagnostics['inspections'][number];
type Check = { reason?: Inspection['reason']; draft?: string };

/** In-memory observations for one configured Node process. No recovery actions or timers. */
export class HostHealth {
  private disconnectedAt?: number;
  private connection?: RelayState;
  // Replacing/removing an agent retires the old configuration's readers, even for reused ids.
  private readonly previewRequests = new Map<string, Check>();
  private readonly checks = new WeakMap<object, Map<Inspection['operation'], Check>>();

  constructor(private readonly configuration: NodeConfiguration) {}

  /** Registration alone doesn't confirm that the local recovery completed. */
  connecting(state: RelayState) {
    this.disconnectedAt ??= performance.now();
    this.connection = state;
  }

  recovered() {
    this.disconnectedAt = undefined;
    this.connection = undefined;
  }

  get relay(): HostDiagnostics['relay'] {
    if (this.connection === 'revoked') return 'rejected';
    if (this.connection === 'upgrade_required') return 'upgrade_required';
    if (this.disconnectedAt !== undefined && performance.now() - this.disconnectedAt >= 10_000)
      return this.connection === 'ready' ? 'recovering' : 'retrying';
  }

  /** Only the newest final outcome for this target and operation can change its notice. */
  begin(operation: Inspection['operation'], agentId?: string, draft?: string) {
    const target = agentId === undefined ? this.configuration :
      this.configuration.value.agents.find(a => a.agent_id === agentId);
    if (!target) return;
    const checks = this.checks.get(target) ?? new Map<Inspection['operation'], Check>();
    this.checks.set(target, checks);
    // Each draft has an independent in-flight generation. Keep only the last failure after settlement.
    const current: Check = {...checks.get(operation)};
    if (draft !== undefined) this.previewRequests.set(draft, current);
    else checks.set(operation, current);
    return (code?: unknown) => {
      if (draft !== undefined) {
        if (this.previewRequests.get(draft) !== current) return;
        this.previewRequests.delete(draft);
      } else if (checks.get(operation) !== current) return;
      if (code === 'catalog_timeout' || code === 'catalog_busy') {
        checks.set(operation, {draft, reason:code === 'catalog_timeout' ? 'timeout' : 'busy'});
      } else if (code === undefined && checks.get(operation)?.draft === draft) checks.delete(operation);
    };
  }

  get inspections(): Inspection[] {
    const issues: Inspection[] = [];
    const collect = (target: object, agent_id?: string) => {
      this.checks.get(target)?.forEach(({ reason }, operation) => {
        if (reason) issues.push({operation, reason, ...(agent_id ? {agent_id} : {})});
      });
    };
    collect(this.configuration);
    for (const agent of this.configuration.value.agents) collect(agent, agent.agent_id);
    return issues;
  }
}
