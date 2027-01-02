import {inspectionTimeouts} from '@nano/product-contracts';
import {nodeCommands, type NodeCommand, type NodeInput} from '@nano/product-contracts/node-rpc';

/** Allow CLI authentication and cold ACP probes to settle before the control request expires. */
export const CLI_PROBE_REQUEST_TIMEOUT_MS = 60_000;
/** Bound non-Windows model setup actions that may wake DSH or probe external LLM endpoints. */
export const MODEL_SETUP_ACTION_TIMEOUT_MS = 30_000;
/** Bound online node runtime settings and custom ACP worker deletion mutations. */
export const NODE_CONTROL_MUTATION_TIMEOUT_MS = 15_000;

type SetupAction = NodeInput<'node.setup.request'>['action'];
interface Budget {
  posixMs: number;
  windowsMs: number;
  carriesDeadline: 'always' | 'windows' | 'never';
}
interface NodeRpcCommandPolicy<K extends NodeCommand> {
  budget: K extends 'node.setup.request' ? Record<SetupAction, Budget> : Budget;
  lateReply: 'correlated' | 'consume';
  abortable: boolean;
  disconnect: 'reject' | 'retain';
}

function timed(posixMs: number, windowsMs = posixMs): Budget {
  return {posixMs, windowsMs, carriesDeadline: 'always'};
}

function inspection(nodeCatalog: boolean): Budget {
  return timed(inspectionTimeouts(false, nodeCatalog).rpcMs, inspectionTimeouts(true, nodeCatalog).rpcMs);
}

const slowWindows = {posixMs: 10_000, windowsMs: 60_000, carriesDeadline: 'windows'} satisfies Budget;
const setupProbe = timed(MODEL_SETUP_ACTION_TIMEOUT_MS, 60_000);
const cliProbe = timed(CLI_PROBE_REQUEST_TIMEOUT_MS);
const SETUP_ACTION_TIMEOUTS = {
  status: slowWindows,
  cancel: slowWindows,
  remove: slowWindows,
  refresh_cli: cliProbe,
  discover: setupProbe,
  login: setupProbe,
  save: setupProbe,
  verify_save: setupProbe,
  confirm_save: setupProbe,
} satisfies Record<SetupAction, Budget>;

const temporary = {lateReply: 'consume', abortable: true, disconnect: 'reject'} as const;
const ordinary = {...temporary, budget: {posixMs: 10_000, windowsMs: 10_000, carriesDeadline: 'never'}} as const;
const control = {...temporary, budget: timed(NODE_CONTROL_MUTATION_TIMEOUT_MS)};
const applying = timed(45_000, 60_000);
// Only operations with durable receipts survive disconnect. A config read still ignores caller abort.
const durable = {lateReply: 'correlated', abortable: false, disconnect: 'retain'} as const;

const NODE_RPC_POLICIES = {
  'node.runtime.verify': {...temporary, budget: timed(40_000)},
  'agent.runtime.restart': {...temporary, budget: applying},
  'agent.runtime.reconnect': {...temporary, budget: applying},
  'agent.create': {...durable, budget: applying},
  'agent.config.apply': {...durable, budget: applying},
  'agent.config.operation.status': {...durable, budget: slowWindows},
  'agent.config.get': {...durable, disconnect: 'reject', budget: slowWindows},
  'agent.capabilities.resolve': {...temporary, budget: inspection(false)},
  'node.capabilities.resolve': {...temporary, budget: inspection(true)},
  'node.models.catalog': ordinary,
  'node.workers.refresh': {...temporary, budget: cliProbe},
  'node.runtime_settings.update': control,
  'node.acp_workers.probe': {...temporary, budget: cliProbe},
  'node.acp_workers.upsert': {...temporary, budget: cliProbe},
  'node.acp_workers.delete': control,
  'node.approval.resolve': ordinary,
  'agent.prompt.preview.request': {...temporary, budget: inspection(false)},
  'node.prompt.preview.request': {...temporary, budget: inspection(false)},
  'node.plugins.request': ordinary,
  'node.skills.usage.request': ordinary,
  'agent.capability-usage.request': ordinary,
  'node.heartbeat.md.request': ordinary,
  'node.agent.signature.request': {...temporary, budget: timed(60_000)},
  'node.thread.title.request': {...temporary, budget: timed(60_000)},
  'node.agent.role.request': {...temporary, budget: slowWindows},
  'node.cron.jobs.request': ordinary,
  'node.cron.delete.request': ordinary,
  'node.secret.challenge': ordinary,
  'node.setup.sealed': {...temporary,budget:setupProbe},
  'node.browser.sealed': ordinary,
  'node.acp_workers.probe.sealed': {...temporary,budget:cliProbe},
  'node.acp_workers.upsert.sealed': {...temporary,budget:cliProbe},
  'node.setup.request': {...temporary, budget: SETUP_ACTION_TIMEOUTS},
  'node.browser.request': ordinary,
  'node.desktop.verify': ordinary,
  'node.desktop_control.ensure': control,
  'node.wechat.setup.request': ordinary,
  'node.wechat.setup.sealed.request': ordinary,
  'node.distill.prompt.request': ordinary,
  'session.fork.request': ordinary,
  'agent.work.stop': ordinary,
  'agent.work.interrupt_turn': ordinary,
  'agent.work.cancel': ordinary,
  'node.work.query': {...temporary, budget: timed(5_000)},
  'agent.work.permission': ordinary,
  'agent.deletion.preview': ordinary,
  'task.execution.state': ordinary,
  'task.wait.validate': ordinary,
  'node.event_source.gmail.begin': ordinary,
  'node.event_source.gmail.finish': {...temporary, budget: timed(30_000)},
  'node.event_source.reseal': ordinary,
  'node.event_source.retry': ordinary,
  'node.credential.handoff': ordinary,
} satisfies {[K in NodeCommand]: NodeRpcCommandPolicy<K>};

export const uncorrelatedReplies: ReadonlySet<string> = new Set(
  (Object.keys(nodeCommands) as NodeCommand[])
    .filter(command => NODE_RPC_POLICIES[command].lateReply === 'consume')
    .map(command => nodeCommands[command].responseType),
);

/** NodeRequest pairs the command with its input, but narrowing the command alone cannot narrow a generic payload. */
export function nodeRpcPolicy<K extends NodeCommand>(command: K, payload: NodeInput<NoInfer<K>>) {
  const policy = NODE_RPC_POLICIES[command];
  const budget = 'posixMs' in policy.budget
    ? policy.budget
    : policy.budget[(payload as NodeInput<'node.setup.request'>).action];
  return {...policy, budget};
}
