/** Transient capability reads do not wait behind execution or lifecycle recovery. */
import {inspectionTimeouts, isAbsoluteWorkspacePath, workspacePathPlatformForRuntime, type WorkerRuntimeCatalogItem} from '@nano/product-contracts';
import type {DesktopPermissions, NodeParams,NodeReply,NodeRequestContext} from '@nano/product-contracts/node-rpc';
import {mkdir} from 'node:fs/promises';
import {resolve as resolvePath} from 'node:path';
import {ConfigurationInspector, InspectionError, RpcError} from '@nano/dsh-integration/client';
import type {AgentConfiguration} from '@nano/product-contracts';
import {CliCatalogInspector, desktopStatus, ensureDesktopDriverRunning, isSupportedDesktopPlatform} from '@nano/cli-runtime';
import {NodeConfiguration} from './configuration.js';
import {projectCapabilities, projectModelCatalog} from './capabilities.js';
import {providerProfiles, type RuntimeModelReasoningFallback} from './providers.js';
import type {installedPackageManager} from './release.js';

type CatalogPayload = Parameters<typeof projectCapabilities>[0];

export interface ResidentCatalogParams {
  agentId?: string;
  config: AgentConfiguration;
  cwd: string;
  freshDefaultWorkspace?: true;
  residentOnly: true;
}

interface Options {
  health?: import('./host-diagnostics.js').HostHealth;
  configuration:NodeConfiguration;
  inspector:ConfigurationInspector;
  packageManager:ReturnType<typeof installedPackageManager>;
  workerCatalogSnapshot?:()=>Promise<WorkerRuntimeCatalogItem[]>;
  waitForResidentPartition?:(config: AgentConfiguration, signal: AbortSignal)=>Promise<void>;
  residentCatalog?:(params: ResidentCatalogParams)=>Promise<CatalogPayload | undefined>;
  isAgentDisabled?:(agentId: string)=>boolean;
}

function diagnosticCode(error: unknown): string | undefined {
  if (error instanceof InspectionError) return error.code;
  if (error instanceof RpcError && error.data && typeof error.data === 'object' && 'diagnostic_code' in error.data) {
    const value = (error.data as { diagnostic_code?: unknown }).diagnostic_code;
    return typeof value === 'string' ? value : undefined;
  }
  return undefined;
}

function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new InspectionError('catalog_cancelled', 'Capability request cancelled'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new InspectionError('catalog_cancelled', 'Capability request cancelled'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => { signal.removeEventListener('abort', onAbort); resolve(value); },
      error => { signal.removeEventListener('abort', onAbort); reject(error); },
    );
  });
}
type Preview = NodeParams<'node.prompt.preview.request'> & {agent_id?:string};
type Target = {agent_id?:string;workspace_root?:string|null;agent_id_hint?:string|null};
type Failure = {error_code:string;message:string};
type Reply<T> = (value:T)=>Promise<void>;
/** Own the finite lifetime of each IM waiter, not the underlying shared inspection. */
export class CapabilityRequests {
  private readonly requests = new Map<string,AbortController>();
  private readonly cliInspector = new CliCatalogInspector();
  private modelReasoningCache?: { revision: string; map: Record<string, RuntimeModelReasoningFallback> };
  constructor(private readonly options: Options) {}
  cancel(id:unknown):void {
    if (typeof id === 'string') this.requests.get(id)?.abort(new InspectionError('catalog_cancelled','Capability request cancelled'));
  }
  cancelAll():void { for (const id of this.requests.keys()) this.cancel(id); }
  invalidateModelReasoning():void { this.modelReasoningCache = undefined; }

  /** Expose only the last successful inspection of this model configuration. */
  getModelReasoningCache() {
    return this.modelReasoningCache?.revision === this.options.configuration.modelRevision
      ? this.modelReasoningCache.map : undefined;
  }

  /** Return pure in-memory node model catalog without launching any inspection worker. */
  async modelCatalog() {
    const config = this.options.configuration.value;
    const workerRuntimesCatalog = this.options.workerCatalogSnapshot
      ? await this.options.workerCatalogSnapshot().catch(() => undefined)
      : undefined;
    return projectModelCatalog(config, workerRuntimesCatalog, this.getModelReasoningCache());
  }

  private target(payload:Target) {
    const configuration = this.options.configuration, config = configuration.value;
    const agent = config.agents.find(agent=>agent.agent_id===payload.agent_id);
    if (payload.agent_id && !agent) throw new Error('Unknown Agent');
    const explicitWorkspace = payload.workspace_root?.trim();
    if (!agent && explicitWorkspace && !isAbsoluteWorkspacePath(explicitWorkspace, workspacePathPlatformForRuntime(process.platform))) {
      throw Object.assign(
        new Error(`Workspace path must be an absolute path on this node: ${explicitWorkspace}`),
        { error_code: 'workspace_path_invalid' },
      );
    }
    const workspace = agent?.workspace_root || (explicitWorkspace ? resolvePath(explicitWorkspace) : configuration.defaultWorkspace(payload.agent_id_hint ?? 'preview'));
    return {config,agent,workspace};
  }

  catalog(input:Target,context:NodeRequestContext,reply:Reply<NodeReply<'node.capabilities.resolve'>>) {
    const nodeDefaults = !input.agent_id && !input.agent_id_hint && !input.workspace_root;
    const nodeCatalog = nodeDefaults && this.options.configuration.value.llm.providers.length > 0;
    return this.run(context,reply,async (signal,deadlineAt)=>{
      const {config,agent,workspace} = this.target(input);
      const isZeroApiNode = config.llm.providers.length === 0;
      const useCliInspector = Boolean(agent?.main_runtime && agent.main_runtime !== 'dsh') || (!agent && isZeroApiNode);
      const candidate = useCliInspector
        ? this.options.configuration.runtime({
            ...(agent ?? { work_mode: 'global' as const, main_runtime: 'codex' as const, skills: [] as string[], skills_selection_mode: 'explicit_denylist' as const }),
            agent_id: input.agent_id ?? 'preview',
            workspace_root: workspace,
          })
        : (config.llm.default_model || agent
            ? this.options.configuration.runtime(
                {...(agent ?? {work_mode:'global' as const, skills: [] as string[], skills_selection_mode: 'explicit_denylist' as const}),agent_id:input.agent_id ?? 'preview',workspace_root:workspace},
                { omitUnsupportedReasoningEffort: true },
              )
            : undefined);
      if (candidate && !agent) {
        delete candidate.agentHome;
        if (candidate.extensions) delete candidate.extensions.agent;
        if (candidate.skillRoots) candidate.skillRoots = candidate.skillRoots.filter(root => root.source !== 'agent');
      }
      // Probe worker runtime availability/auth and local desktop permissions concurrently with DSH catalog inspection so
      // probes never stack serially onto the inspection deadline.
      const workerCatalogPromise = this.options.workerCatalogSnapshot
        ? this.options.workerCatalogSnapshot().catch(() => undefined)
        : Promise.resolve(undefined);
      const desktopPermissionsPromise: Promise<DesktopPermissions> = (async () => {
        const platform: DesktopPermissions['platform'] =
          process.platform === 'darwin' || process.platform === 'win32' || process.platform === 'linux'
            ? process.platform
            : 'other';
        if (!isSupportedDesktopPlatform(platform)) return { platform, available: false, state: 'unsupported' };
        const shouldAutoEnsure = Boolean(
          agent && agent.features?.computer_use === true && !this.options.isAgentDisabled?.(agent.agent_id),
        );
        const probeController = new AbortController();
        const forwardAbort = () => probeController.abort(signal.reason);
        signal.addEventListener('abort', forwardAbort, { once: true });
        const timer = setTimeout(
          () => probeController.abort(new Error('desktop status probe timeout')),
          shouldAutoEnsure ? 3500 : 1500,
        );
        timer.unref?.();
        try {
          let result = await desktopStatus(probeController.signal);
          if (!result.available && shouldAutoEnsure) {
            ({ status: result } = await ensureDesktopDriverRunning(probeController.signal, { timeoutMs: 2500 }));
          }
          return result;
        } catch (error) {
          return {
            platform,
            available: false,
            state: 'start_failed',
            app_name: 'Cua Driver',
            message: error instanceof Error ? error.message : String(error),
          };
        } finally {
          clearTimeout(timer);
          signal.removeEventListener('abort', forwardAbort);
        }
      })();
      let catalog:Parameters<typeof projectCapabilities>[0] = {tools:[],skills:[]};
      if (candidate) {
        const allocated = await mkdir(workspace,{recursive:true});
        signal.throwIfAborted();
        if (useCliInspector) {
          const cliCat = await this.cliInspector.catalog(candidate);
          catalog = {
            tools: cliCat.tools.map(t => ({ name: t.name, description: '' })),
            skills: cliCat.skills.map(s => ({
              name: s.name,
              description: s.description ?? '',
              ...(s.path ? { path: s.path } : {}),
              source: s.source ?? 'global',
            })),
            workflows: [],
          };
        } else {
          const revisionBefore = this.options.configuration.modelRevision;
          const freshWorkspace = nodeDefaults && allocated ? { freshDefaultWorkspace: true as const } : {};
          let resolved: CatalogPayload | undefined;
          if (this.options.residentCatalog) {
            if (this.options.waitForResidentPartition) {
              await raceWithSignal(this.options.waitForResidentPartition(candidate, signal), signal);
              signal.throwIfAborted();
            }
            const residentBudgetMs = inspectionTimeouts(process.platform === 'win32', nodeCatalog).residentMs;
            const residentController = new AbortController();
            const forwardAbort = () => residentController.abort(signal.reason);
            signal.addEventListener('abort', forwardAbort, { once: true });
            const residentTimer = setTimeout(
              () => residentController.abort(new InspectionError('catalog_timeout', 'Resident capability inspection deadline exceeded')),
              Math.max(0, Math.min(residentBudgetMs, deadlineAt - Date.now())),
            );
            try {
              resolved = await raceWithSignal(
                this.options.residentCatalog({
                  ...(agent ? { agentId: input.agent_id } : {}),
                  config: candidate,
                  cwd: workspace,
                  ...freshWorkspace,
                  residentOnly: true,
                }),
                residentController.signal,
              );
            } catch (error) {
              if (signal.aborted) throw signal.reason;
              if (residentController.signal.aborted) throw residentController.signal.reason;
              const code = diagnosticCode(error);
              if (code && ['catalog_cancelled', 'catalog_timeout', 'catalog_busy', 'catalog_cleanup_failed'].includes(code)) {
                throw error instanceof InspectionError ? error : new InspectionError(code as 'catalog_timeout' | 'catalog_busy' | 'catalog_cancelled' | 'catalog_cleanup_failed', error instanceof Error ? error.message : String(error));
              }
              // Fall back to on-demand isolated inspection on resident_catalog_ineligible or partition disconnect.
              resolved = undefined;
            } finally {
              clearTimeout(residentTimer);
              signal.removeEventListener('abort', forwardAbort);
            }
          }
          if (resolved) {
            catalog = resolved;
          } else {
            catalog = await this.options.inspector.inspect({method:'catalog',nodeCatalog,config:candidate,cwd:workspace,providers:providerProfiles(config.llm).providers,
              packageManager:this.options.packageManager,requestId:context.requestId,deadlineAt,
              ...freshWorkspace},signal) as typeof catalog;
          }
          if (catalog.model_reasoning && this.options.configuration.modelRevision === revisionBefore) {
            this.modelReasoningCache = { revision: revisionBefore, map: { ...catalog.model_reasoning } };
          }
        }
      }
      const [workerRuntimesCatalog, desktopPermissions] = await raceWithSignal(
        Promise.all([workerCatalogPromise, desktopPermissionsPromise]),
        signal,
      );
      return {...(agent?{agent_id:input.agent_id,workspace_root:workspace}:{}),capabilities:{
        ...projectCapabilities(catalog,config,agent?candidate:undefined,workerRuntimesCatalog,desktopPermissions),inherited_approval_rules:this.options.configuration.inheritedApproval(workspace).rules,
        ...(!agent?{default_workspace_template:this.options.configuration.defaultWorkspace('{agent_id}')}:{})}};
    },nodeCatalog,this.options.health?.begin('catalog', input.agent_id));
  }

  preview(input:Preview,context:NodeRequestContext,reply:Reply<NodeReply<'node.prompt.preview.request'>>) {
    return this.run(context,reply,async (signal,deadlineAt)=>{
      const {config,agent,workspace} = this.target(input);
      const effectiveMainRuntime = (input as { main_runtime?: import('@nano/product-contracts').MainAgentRuntime }).main_runtime ?? agent?.main_runtime ?? (config.llm.providers.length === 0 ? 'codex' : 'dsh');
      if (effectiveMainRuntime === 'dsh' && !config.llm.default_model && !agent) {
        return {error_code:'model_not_configured',message:'Connect a model before creating your assistant'};
      }
      const candidate = this.options.configuration.runtime({...agent,main_runtime:effectiveMainRuntime,execution_mode:input.execution_mode ?? agent?.execution_mode ?? (!agent && input.work_mode === 'global' ? 'native' : undefined),agent_id:input.agent_id ?? 'preview',workspace_root:workspace,
        features:input.features,tool_allowlist:input.tool_ids,skills:input.skill_ids,skills_selection_mode:input.skills_selection_mode,work_mode:input.work_mode}, { omitUnsupportedReasoningEffort: true });
      if (!agent) {
        delete candidate.agentHome;
        if (candidate.extensions) delete candidate.extensions.agent;
        if (candidate.skillRoots) candidate.skillRoots = candidate.skillRoots.filter(root => root.source !== 'agent');
      }
      await mkdir(workspace,{recursive:true});
      signal.throwIfAborted();
      if (effectiveMainRuntime !== 'dsh') {
        const preview = await this.cliInspector.preview(candidate);
        return {preview:{prompt:preview.prompt,section_count:preview.section_count}};
      }
      const preview = await this.options.inspector.inspect({method:'preview',config:candidate,cwd:workspace,providers:providerProfiles(config.llm).providers,
        packageManager:this.options.packageManager,requestId:context.requestId,deadlineAt},signal) as {prompt:string;section_count:number};
      return {preview:{prompt:preview.prompt,section_count:preview.section_count}};
    },false,this.options.health?.begin('preview', input.agent_id,
      input.agent_id ? undefined : JSON.stringify([input.agent_id_hint, input.workspace_root])));
  }

  private async run<T>(context:NodeRequestContext,reply:Reply<T | Failure>,inspect:(signal:AbortSignal,deadlineAt:number)=>Promise<T>,nodeCatalog=false,finish?:(code?:unknown)=>void) {
    const controller = new AbortController();
    this.requests.set(context.requestId,controller);
    const deadline = Math.min(context.deadlineAt ?? Infinity,Date.now()+inspectionTimeouts(process.platform === 'win32',nodeCatalog).nodeMs);
    const timer = setTimeout(()=>controller.abort(new InspectionError('catalog_timeout','Capability request deadline exceeded')),Math.max(0,deadline-Date.now()));
    try {
      let result:T | Failure;
      try {
        const inspection = inspect(controller.signal,deadline);
        // Let post-abort worker cleanup or background probes settle asynchronously instead of delaying the timeout reply past IM's rpcMs.
        void inspection.catch(() => {});
        result = await raceWithSignal(inspection, controller.signal);
        controller.signal.throwIfAborted();
        finish?.(result && typeof result === 'object' && 'error_code' in result ? result.error_code : undefined);
      } catch (error) {
        const failure = controller.signal.aborted ? controller.signal.reason : error;
        const explicitCode =
          failure && typeof failure === 'object' && 'error_code' in failure && typeof (failure as { error_code?: unknown }).error_code === 'string'
            ? (failure as { error_code: string }).error_code
            : undefined;
        finish?.(explicitCode ?? diagnosticCode(failure) ?? 'catalog_failed');
        if (failure instanceof InspectionError && failure.code === 'catalog_cancelled') return;
        if (explicitCode === 'workspace_path_invalid') {
          const message = failure instanceof Error ? failure.message : 'Workspace path must be an absolute path on this node.';
          result = { error: { code: explicitCode, detail: message }, error_code: explicitCode, message } as Failure;
        } else {
          result = {error_code:failure instanceof InspectionError?failure.code:'catalog_failed',message:'Capability inspection could not be completed. Retry shortly.'};
        }
      }
      await reply(result);
    } finally {
      clearTimeout(timer);
      if (this.requests.get(context.requestId)===controller) this.requests.delete(context.requestId);
    }
  }
}
