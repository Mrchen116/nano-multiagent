import {
  findLocalAdminCommand, localAdminCommands, localAdminFailure, localAdminSuccess,
  type LocalAdminCommand, type LocalAdminInput, type LocalAdminOutput,
} from '@nano/product-contracts/desktop-local-wire';
import { inspectLocalNode, LocalAdminHttpError } from './local-connection.js';

interface Options {
  origin: string;
  lanImId?: string;
  ownerId?: string;
  configPath?: string;
  logQuery?: string;
  includeLogs?: boolean;
  includeBrowser?: boolean;
  probeChrome?: boolean;
  includeWorkers?: boolean;
}

function handle<K extends LocalAdminCommand>(key: K, run: (input: LocalAdminInput<K>, opts: Options) => Promise<LocalAdminOutput<K>>) {
  return async (value: unknown, opts: Options) => {
    const spec = localAdminCommands[key];
    const input = spec.input.safeParse(value);
    if (!input.success) throw new LocalAdminHttpError(400, key === 'lifecycle' ? 'invalid_action' : 'invalid_params', `Invalid ${key} input`);
    const data = await run(input.data as LocalAdminInput<K>, opts);
    if (!spec.output.safeParse(data).success) throw new LocalAdminHttpError(500, 'invalid_local_result', `Invalid ${key} result`);
    return data;
  };
}

const handlers = {
  inspect: handle('inspect', (_, opts) => inspectLocalNode(opts)),
  supervise: handle('supervise', (_, opts) => inspectLocalNode({...opts, supervisionOnly:true})),
  'probe-workers': handle('probe-workers', async (input, opts) => {
    const [{ existsSync }, { connectionConfigPathForOrigin, probeDesktopWorkers }, { NodeConfiguration }, {configuredWorkerPath}] = await Promise.all([
      import('node:fs'),
      import('./local-admin.js'),
      import('./configuration.js'),
      import('./service-path.js'),
    ]);
    const current = await inspectLocalNode({...opts, supervisionOnly: true});
    if (current.ownership === 'foreign_owner') throw new LocalAdminHttpError(403, 'foreign_owner', 'This computer belongs to another account');
    let acpWorkers;
    let workerPath = input.path ?? undefined;
    const cfgPath = connectionConfigPathForOrigin(opts.origin, opts.configPath);
    if (existsSync(cfgPath)) {
      const cfg = await NodeConfiguration.read(cfgPath).catch(() => null);
      if (cfg && (!cfg.value.node.user_id || cfg.value.node.user_id === opts.ownerId)) {
        acpWorkers = await cfg.resolveAcpWorkerLaunchConfigs();
        workerPath ??= configuredWorkerPath(cfg.value.gateway?.environment);
      }
    }
    return {workers: await probeDesktopWorkers(workerPath, acpWorkers)};
  }),
  'refresh-workers': handle('refresh-workers', async (_, opts) => {
    const {refreshLocalNodeWorkers} = await import('./local-admin.js');
    return refreshLocalNodeWorkers({...opts, ownerId:opts.ownerId ?? ''});
  }),
  'acp-worker-probe': handle('acp-worker-probe', async (input, opts) => {
    const {probeLocalNodeAcpWorker} = await import('./local-admin.js');
    return probeLocalNodeAcpWorker({
      ...opts,
      ownerId: opts.ownerId ?? '',
      input: {
        runtime_id: input.runtime_id,
        command: input.command,
        args: input.args,
        mode: input.mode,
        env_updates: input.env_updates,
      },
    });
  }),
  'acp-worker-upsert': handle('acp-worker-upsert', async (input, opts) => {
    const {upsertLocalNodeAcpWorker} = await import('./local-admin.js');
    return upsertLocalNodeAcpWorker({
      ...opts,
      ownerId: opts.ownerId ?? '',
      runtimeId: input.runtime_id,
      input: {
        display_name: input.display_name,
        command: input.command,
        args: input.args,
        mode: input.mode,
        env_updates: input.env_updates,
        enable: input.enable,
        skip_probe: input.skip_probe,
        draft_probe_outcome: input.draft_probe_outcome,
        draft_probe_detail: input.draft_probe_detail,
      },
    });
  }),
  'acp-worker-delete': handle('acp-worker-delete', async (input, opts) => {
    const {deleteLocalNodeAcpWorker} = await import('./local-admin.js');
    return deleteLocalNodeAcpWorker({
      ...opts,
      ownerId: opts.ownerId ?? '',
      runtimeId: input.runtime_id,
    });
  }),
  browser: handle('browser', async (actionInput, opts) => {
    const {manageLocalNodeBrowser} = await import('./local-admin.js');
    return manageLocalNodeBrowser({...opts, ownerId:opts.ownerId ?? '', actionInput});
  }),
  connect: handle('connect', async (input, opts) => {
    const {connectLocalNode} = await import('./local-admin.js');
    return connectLocalNode({...opts, ownerId:opts.ownerId ?? '', accessToken:input.access_token,
      confirmTransfer:input.confirm_transfer, activeMetadata:input.active_metadata});
  }),
  lifecycle: handle('lifecycle', async (input, opts) => {
    const {controlLocalNodeLifecycle} = await import('./local-admin.js');
    return controlLocalNodeLifecycle({...opts, ownerId:opts.ownerId ?? '', action:input.action, preserveUserStopped:input.preserve_user_stopped});
  }),
  config: handle('config', async (update, opts) => {
    const {updateLocalNodeConfig} = await import('./local-admin.js');
    return updateLocalNodeConfig({...opts, ownerId:opts.ownerId ?? '', update});
  }),
  'resolve-workspace': handle('resolve-workspace', async (input, opts) => {
    const {resolveLocalWorkspaceTarget} = await import('./local-admin.js');
    return resolveLocalWorkspaceTarget({...opts, ownerId:opts.ownerId ?? '', agentId:input.agent_id, targetPath:input.target_path, mode:input.mode});
  }),
  'inspect-solo-assets': handle('inspect-solo-assets', async (_, opts) => {
    const {inspectSoloAssets} = await import('./solo-bridge.js');
    return inspectSoloAssets(opts);
  }),
  'import-solo-models': handle('import-solo-models', async (input, opts) => {
    const {importSoloModels} = await import('./solo-bridge.js');
    return importSoloModels(input, opts);
  }),
  'prepare-solo-agent-clone': handle('prepare-solo-agent-clone', async (input, opts) => {
    const {prepareSoloAgentClone} = await import('./solo-bridge.js');
    return prepareSoloAgentClone(input, opts);
  }),
  'finalize-solo-agent-clone': handle('finalize-solo-agent-clone', async (input, opts) => {
    const {finalizeSoloAgentClone} = await import('./solo-bridge.js');
    return finalizeSoloAgentClone(input, opts);
  }),
  'cleanup-solo-agent-clone': handle('cleanup-solo-agent-clone', async (input, opts) => {
    const {cleanupSoloAgentClone} = await import('./solo-bridge.js');
    return cleanupSoloAgentClone(input, opts);
  }),
} satisfies Record<LocalAdminCommand, (input: unknown, opts: Options) => Promise<unknown>>;

/** Execute a local-admin command and write its single JSON result to the parent process. */
export async function runLocalAdminCli(words: string[], opts: Options): Promise<number> {
  try {
    const key = findLocalAdminCommand(words.length ? words : ['inspect']);
    if (!key) throw new LocalAdminHttpError(400, 'unknown_subcommand', `Unknown local-admin subcommand: ${words.join(' ')}`);
    if (!opts.origin) throw new LocalAdminHttpError(400, 'invalid_origin', 'local-admin requires --origin <IM URL>');
    let input: unknown = {};
    if (
      key !== 'inspect' &&
      key !== 'supervise' &&
      key !== 'refresh-workers' &&
      key !== 'inspect-solo-assets' &&
      !process.stdin.isTTY
    ) {
      const chunks: Buffer[] = [];
      for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      try { if (raw) input = JSON.parse(raw); }
      catch { throw new LocalAdminHttpError(400, 'invalid_params', 'Malformed local-admin JSON input'); }
    }
    const lanImId = process.env.CREWDEN_LAN_IM_ID;
    if (process.env.CREWDEN_DESKTOP_MANAGED === '1' && lanImId) {
      if (!opts.configPath) throw new LocalAdminHttpError(400, 'invalid_params', 'Missing LAN configuration path');
      const {existsSync} = await import('node:fs');
      // Only supervision runs under the Desktop lifecycle lock with a freshly read binding.
      if (key === 'supervise' && existsSync(opts.configPath)) {
        const {projectLanBinding} = await import('./bootstrap.js');
        try { await projectLanBinding(opts.configPath, opts.origin, lanImId); }
        catch { throw new LocalAdminHttpError(500, 'local_inspect_failed', 'Could not apply the LAN binding'); }
      }
      const {applyLanRoute} = await import('./lan-identity.js');
      applyLanRoute(opts.origin);
      opts.lanImId = lanImId;
    }
    const data = await handlers[key](input, opts);
    process.stdout.write(JSON.stringify(localAdminSuccess.parse({ok:true,status:200,data})) + '\n');
    return 0;
  } catch (error) {
    if (!(error instanceof LocalAdminHttpError)) throw error;
    const failure = localAdminFailure.parse({...error.details, ok:false, status:error.status, error_code:error.errorCode, message:error.message});
    process.stdout.write(JSON.stringify(failure) + '\n');
    return 2;
  }
}
