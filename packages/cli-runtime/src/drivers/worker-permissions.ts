export interface WorkerPermissionAction {
  name: string;
  input: unknown;
  summary: Record<string, unknown>;
}
export interface WorkerDecision {
  allow: boolean;
  reason: string;
  report?: boolean;
}
export type WorkerPermissionHandler = (
  action: WorkerPermissionAction,
  signal: AbortSignal,
) => Promise<WorkerDecision>;

type RpcId = string | number;

/** Bind an asynchronous decision to one live request on this process and turn. */
export class WorkerPermissions {
  private readonly pending = new Map<RpcId, { call: string; controller: AbortController }>();
  private readonly seen = new Set<RpcId>();
  open = false;

  constructor(private readonly decide?: WorkerPermissionHandler) {}

  begin() {
    this.stop();
    this.open = true;
    this.seen.clear();
  }

  stop() {
    this.open = false;
    for (const id of this.pending.keys()) this.cancel(id);
  }

  cancel(id: RpcId) {
    this.pending.get(id)?.controller.abort();
  }

  cancelCall(call: string) {
    for (const [id, entry] of this.pending) if (entry.call === call) this.cancel(id);
  }

  request(
    id: RpcId,
    call: string,
    action: WorkerPermissionAction,
    respond: (decision: WorkerDecision) => void,
  ) {
    if (!this.open || !this.decide) {
      respond({ allow: false, reason: 'No live worker approval is available.' });
      return;
    }
    if (this.seen.has(id)) {
      if (this.pending.has(id)) this.cancel(id);
      else respond({ allow: false, reason: 'This request has already ended.' });
      return;
    }
    this.seen.add(id);
    const controller = new AbortController();
    this.pending.set(id, { call, controller });
    const finish = (decision: WorkerDecision) => {
      if (!this.pending.delete(id)) return;
      respond(decision);
    };
    controller.signal.addEventListener(
      'abort',
      () => finish({ allow: false, reason: 'Worker request cancelled.' }),
      { once: true },
    );
    void this.decide(structuredClone(action), controller.signal).then(
      (decision) => {
        if (!controller.signal.aborted) finish(decision);
      },
      () => {
        if (!controller.signal.aborted) finish({ allow: false, reason: 'Worker approval failed.' });
      },
    );
  }
}

export type WorkerMcpLaunch = { command: string; args: string[]; env: Record<string, string> };

export interface HostedMcpServerSpec {
  server: string;
  launch: WorkerMcpLaunch;
  tools: string[];
  approveAll?: boolean;
}

/** Only host-launched servers with their own authorization belong in this registration. */
export function hostedWorkerMcp(
  parent: WorkerMcpLaunch | undefined,
  computer?: WorkerMcpLaunch,
  plugins?: { launch: WorkerMcpLaunch; tools: string[] },
  thread?: WorkerMcpLaunch,
  host?: HostedMcpServerSpec,
): HostedMcpServerSpec[] {
  const servers: HostedMcpServerSpec[] = [];
  if (host) {
    servers.push({
      server: host.server,
      launch: host.launch,
      tools: [...host.tools],
      approveAll: host.approveAll,
    });
  } else if (thread) {
    servers.push({
      server: 'nano-thread',
      launch: thread,
      tools: ['thread_read', 'thread_reply', 'parent_report', 'thread_handback'],
    });
  } else if (parent) {
    servers.push({ server: 'nano-parent', launch: parent, tools: ['send_message'] });
  }
  if (computer) servers.push({ server: 'nano-computer', launch: computer, tools: ['computer_use'] });
  if (plugins && plugins.tools.length > 0) {
    servers.push({ server: 'nano-tools', launch: plugins.launch, tools: [...plugins.tools] });
  }
  return servers;
}

/** ACP uses both native tool names and fixed direct/proxy titles, depending on the CLI build. */
export function identifyHostedAcpTool(
  hosted: ReturnType<typeof hostedWorkerMcp>,
  names: string[],
  titles: string[],
  kind: string | undefined,
  input: Record<string, unknown>,
  options: { allowGenericMcpNaming?: boolean } = {},
): 'bound' | 'conflict' | 'ordinary' {
  for (const { server, tools, approveAll } of hosted) {
    // Host-level wildcard approval (`nano-host`) covers dynamically mounted tools proxied by HostMcpGateway,
    // which enforces HostToolSecurityGate directly inside `tools/call`.
    if (approveAll) {
      const prefixes = options.allowGenericMcpNaming
        ? [`mcp_${server}_`, `mcp__${server}__`, `${server}.`, `${server}/`, `${server}:`]
        : [`mcp_${server}_`];
      const matchesPrefix = (value: string) => prefixes.some(p => value.startsWith(p) && value.length > p.length);
      const matchesTitlePrefix = (value: string) =>
        prefixes.some(p => (value.startsWith(`Run ${p}`) && value.length > p.length + 4)
          || (options.allowGenericMcpNaming === true && value.startsWith(p) && value.length > p.length));
      const matchedDirect = names.some(matchesPrefix) || titles.some(matchesTitlePrefix);
      const matchedProxy = input?.ServerName === server && typeof input.ToolName === 'string' && input.ToolName.length > 0;
      if (matchedDirect || matchedProxy) {
        const incompatible =
          ['command', 'commandLine', 'command_line', 'CommandLine'].some(key => key in input) ||
          (input?.ServerName != null && input.ServerName !== server);
        if (incompatible || (!names.length && !titles.length)) return 'conflict';
        if (matchedProxy && names.every(n => n === 'invoke_mcp_tool' || n === 'call_mcp_tool')) {
          return 'bound';
        }
        if (matchedDirect && names.every(matchesPrefix) && (!titles.length || titles.every(matchesTitlePrefix))) {
          return 'bound';
        }
        return 'conflict';
      }
    }

    for (const tool of tools) {
      const directNames = new Set([`mcp_${server}_${tool}`]);
      const directTitles = new Set([`Run mcp_${server}_${tool}`]);
      if (options.allowGenericMcpNaming) {
        for (const variant of [
          `mcp__${server}__${tool}`,
          `${server}.${tool}`,
          `${server}/${tool}`,
          `${server}:${tool}`,
        ]) {
          directNames.add(variant);
          directTitles.add(variant);
          directTitles.add(`Run ${variant}`);
        }
        directTitles.add(`mcp_${server}_${tool}`);
      }
      const proxyTarget = input?.ServerName === server && input?.ToolName === tool;
      const hasDirectName = names.some((name) => directNames.has(name));
      const hasDirectTitle = titles.some((title) => directTitles.has(title));
      if (!hasDirectName && !hasDirectTitle && !proxyTarget) continue;

      const isInvokeMcpProxy =
        proxyTarget &&
        names.every((name) => name === 'invoke_mcp_tool') &&
        titles.every(
          (title) => title === `MCP Tool ${tool}` || (names.length > 0 && title === 'Run invoke_mcp_tool'),
        );
      // Antigravity CLI 1.5+ proxies MCP calls through `call_mcp_tool` with kind="execute" and explicit ServerName/ToolName.
      const isCallMcpProxy =
        proxyTarget &&
        names.every((name) => name === 'call_mcp_tool') &&
        titles.every(
          (title) => title === `MCP Tool ${tool}` || title === 'Run call_mcp_tool' || title === 'call_mcp_tool',
        );
      const incompatible =
        (kind && kind !== 'other' && !(isCallMcpProxy && kind === 'execute')) ||
        ['command', 'commandLine', 'command_line', 'CommandLine'].some((key) => key in input) ||
        (input.ServerName != null && input.ServerName !== server) ||
        (input.ToolName != null && input.ToolName !== tool);
      if (incompatible || (!names.length && !titles.length)) return 'conflict';
      if (
        names.every((name) => directNames.has(name)) &&
        titles.every((title) => directTitles.has(title))
      )
        return 'bound';
      if (isInvokeMcpProxy || isCallMcpProxy) return 'bound';
      return 'conflict';
    }
  }
  return 'ordinary';
}
