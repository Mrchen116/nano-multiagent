/** Transient capability reads do not wait behind execution or lifecycle recovery. */
import {inspectionTimeouts, type WorkerRuntimeCatalogItem} from '@nano/product-contracts';
import type {NodeParams,NodeReply,NodeRequestContext} from '@nano/product-contracts/node-rpc';
import {mkdir} from 'node:fs/promises';
import {ConfigurationInspector, InspectionError} from '@nano/dsh-integration/client';
import {CliCatalogInspector} from '@nano/cli-runtime';
import {NodeConfiguration} from './configuration.js';
import {projectCapabilities, projectModelCatalog} from './capabilities.js';
import {providerProfiles, type RuntimeModelReasoningFallback} from './providers.js';
import type {installedPackageManager} from './release.js';

interface Options {
  configuration:NodeConfiguration;
  inspector:ConfigurationInspector;
  packageManager:ReturnType<typeof installedPackageManager>;
  workerCatalogSnapshot?:()=>Promise<WorkerRuntimeCatalogItem[]>;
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

  /** Return pure in-memory node model catalog without launching any inspection worker. */
  async modelCatalog() {
    const config = this.options.configuration.value;
    const revision = this.options.configuration.modelRevision;
    const cached = this.modelReasoningCache?.revision === revision ? this.modelReasoningCache.map : undefined;
    const workerRuntimesCatalog = this.options.workerCatalogSnapshot
      ? await this.options.workerCatalogSnapshot().catch(() => undefined)
      : undefined;
    return projectModelCatalog(config, workerRuntimesCatalog, cached);
  }

  private target(payload:Target) {
    const configuration = this.options.configuration, config = configuration.value;
    const agent = config.agents.find(agent=>agent.agent_id===payload.agent_id);
    if (payload.agent_id && !agent) throw new Error('Unknown Agent');
    const workspace = agent?.workspace_root || payload.workspace_root || configuration.defaultWorkspace(payload.agent_id_hint ?? 'preview');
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
            ? this.options.configuration.runtime({...(agent ?? {work_mode:'global' as const, skills: [] as string[], skills_selection_mode: 'explicit_denylist' as const}),agent_id:input.agent_id ?? 'preview',workspace_root:workspace})
            : undefined);
      if (candidate && !agent) {
        delete candidate.agentHome;
        if (candidate.extensions) delete candidate.extensions.agent;
      }
      // Probe worker runtime availability/auth concurrently with DSH catalog inspection so
      // cold auth probes do not stack serially onto the inspection deadline.
      const workerCatalogPromise = this.options.workerCatalogSnapshot
        ? this.options.workerCatalogSnapshot().catch(() => undefined)
        : Promise.resolve(undefined);
      let catalog:Parameters<typeof projectCapabilities>[0] = {tools:[],skills:[]};
      if (candidate) {
        const allocated = await mkdir(workspace,{recursive:true});
        signal.throwIfAborted();
        if (useCliInspector) {
          const cliCat = await this.cliInspector.catalog(candidate);
          catalog = {
            tools: cliCat.tools.map(t => ({ name: t.name, description: '' })),
            skills: cliCat.skills.map(s => ({ name: s.name, description: '', source: 'global' })),
            workflows: [],
          };
        } else {
          const revisionBefore = this.options.configuration.modelRevision;
          catalog = await this.options.inspector.inspect({method:'catalog',nodeCatalog,config:candidate,cwd:workspace,providers:providerProfiles(config.llm).providers,
            packageManager:this.options.packageManager,requestId:context.requestId,deadlineAt,
            ...(nodeDefaults && allocated ? {freshDefaultWorkspace:true as const} : {})},signal) as typeof catalog;
          if (catalog.model_reasoning && this.options.configuration.modelRevision === revisionBefore) {
            this.modelReasoningCache = { revision: revisionBefore, map: { ...catalog.model_reasoning } };
          }
          // An existing preview directory needs its own native cwd. Do not race a new spare against that cold read.
          if (nodeDefaults) this.options.inspector.prewarm();
        }
      }
      const workerRuntimesCatalog = await workerCatalogPromise;
      return {...(agent?{agent_id:input.agent_id,workspace_root:workspace}:{}),capabilities:{
        ...projectCapabilities(catalog,config,agent?candidate:undefined,workerRuntimesCatalog),inherited_approval_rules:this.options.configuration.inheritedApproval(workspace).rules,
        ...(!agent?{default_workspace_template:this.options.configuration.defaultWorkspace('{agent_id}')}:{})}};
    },nodeCatalog);
  }

  preview(input:Preview,context:NodeRequestContext,reply:Reply<NodeReply<'node.prompt.preview.request'>>) {
    return this.run(context,reply,async (signal,deadlineAt)=>{
      const {config,agent,workspace} = this.target(input);
      const effectiveMainRuntime = (input as { main_runtime?: import('@nano/product-contracts').MainAgentRuntime }).main_runtime ?? agent?.main_runtime ?? (config.llm.providers.length === 0 ? 'codex' : 'dsh');
      if (effectiveMainRuntime === 'dsh' && !config.llm.default_model && !agent) {
        return {error_code:'model_not_configured',message:'Connect a model before creating your assistant'};
      }
      const candidate = this.options.configuration.runtime({...agent,main_runtime:effectiveMainRuntime,execution_mode:input.execution_mode ?? agent?.execution_mode ?? (!agent && input.work_mode === 'global' ? 'native' : undefined),agent_id:input.agent_id ?? 'preview',workspace_root:workspace,
        features:input.features,tool_allowlist:input.tool_ids,skills:input.skill_ids,skills_selection_mode:input.skills_selection_mode,work_mode:input.work_mode});
      if (!agent) {
        delete candidate.agentHome;
        if (candidate.extensions) delete candidate.extensions.agent;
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
    });
  }

  private async run<T>(context:NodeRequestContext,reply:Reply<T | Failure>,inspect:(signal:AbortSignal,deadlineAt:number)=>Promise<T>,nodeCatalog=false) {
    const controller = new AbortController();
    this.requests.set(context.requestId,controller);
    const deadline = Math.min(context.deadlineAt ?? Infinity,Date.now()+inspectionTimeouts(process.platform === 'win32',nodeCatalog).nodeMs);
    const timer = setTimeout(()=>controller.abort(new InspectionError('catalog_timeout','Capability request deadline exceeded')),Math.max(0,deadline-Date.now()));
    try {
      let result:T | Failure;
      try {
        result = await inspect(controller.signal,deadline);
        controller.signal.throwIfAborted();
      } catch (error) {
        const failure = controller.signal.aborted ? controller.signal.reason : error;
        if (failure instanceof InspectionError && failure.code === 'catalog_cancelled') return;
        result = {error_code:failure instanceof InspectionError?failure.code:'catalog_failed',message:'Capability inspection could not be completed. Retry shortly.'};
      }
      await reply(result);
    } finally {
      clearTimeout(timer);
      if (this.requests.get(context.requestId)===controller) this.requests.delete(context.requestId);
    }
  }
}
