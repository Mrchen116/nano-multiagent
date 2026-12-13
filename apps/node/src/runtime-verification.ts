import {createHash,randomUUID} from 'node:crypto';
import {classifyCliError,verifyCliReply} from '@nano/cli-runtime';
import {classifyAgentFailure,isCustomAcpWorkerRuntime,type AgentConfiguration,type ConfigurationIntent} from '@nano/product-contracts';
import type {NodeParams,NodeReply} from '@nano/product-contracts/node-rpc';
import type {NodeConfiguration} from './configuration.js';
import type {ModelSetup} from './model-setup.js';

type Request = NodeParams<'node.runtime.verify'>;
type Result = NodeReply<'node.runtime.verify'>;
type Target = Pick<AgentConfiguration,'mainRuntime'|'provider'|'model'|'reasoningEffort'>;
type Runtime = Pick<import('./runtime-partitions.js').PartitionRuntime,'request'>;

function cliFailure(runtime: NonNullable<Exclude<Target['mainRuntime'],'dsh'>>, error:unknown):string {
  const message = error instanceof Error ? error.message : '';
  const category = classifyCliError(runtime,message).category ?? classifyAgentFailure({message}).category;
  if (category === 'cli_auth_required' || category === 'auth_failed') return 'auth_failed';
  if (category === 'cli_rate_limited' || category === 'rate_limited') return 'quota_or_rate_limited';
  if (category === 'network_error') return 'network_unreachable';
  if (category === 'model_unavailable' || /model not found/i.test(message)) return 'model_not_found';
  return message === 'Empty assistant reply' ? 'empty_response' : 'connection_failed';
}

/** One-shot proofs only authorize the exact node-local model route that answered. */
export class RuntimeVerification {
  private readonly checks = new Map<string,{controller:AbortController;result:Promise<Result>}>();
  private readonly tickets = new Map<string,{key:string;unverified:boolean;expires:number}>();

  constructor(private config:NodeConfiguration, private runtime:Runtime, private setup:ModelSetup) {}

  private async target(route:Target) {
    const engine = route.mainRuntime ?? 'dsh';
    const acpLaunch = isCustomAcpWorkerRuntime(engine)
      ? (await this.config.resolveAcpWorkerLaunchConfigs()).find(item => item.id === engine) : undefined;
    if (isCustomAcpWorkerRuntime(engine) && !acpLaunch) throw new Error('Missing ACP engine');
    const key = createHash('sha256').update(JSON.stringify([engine,route.provider,route.model,route.reasoningEffort,
      engine === 'dsh' ? this.config.modelRevision : acpLaunch])).digest('hex');
    return {engine,acpLaunch,key};
  }

  /** Cancel only the identified probe. No probe callback is allowed to apply settings. */
  async handle(input:Request):Promise<Result> {
    const id = input.verification_id;
    const prior = this.checks.get(id);
    if (input.action === 'cancel') {
      prior?.controller.abort();
      return {status:'cancelled'};
    }
    if (prior) return prior.result;
    const controller = new AbortController();
    const result = this.probe(input,controller.signal).catch(():Result => ({status:'failed',code:'connection_failed'}));
    this.checks.set(id,{controller,result});
    try {return await result;} finally {this.checks.delete(id);}
  }

  private async probe(input:Extract<Request,{action:'verify'}>,signal:AbortSignal):Promise<Result> {
    const route = this.config.runtime({
      agent_id:'runtime-verification',workspace_root:this.config.defaultWorkspace('runtime-verification'),
      work_mode:'global',main_runtime:input.main_runtime,default_model:input.default_model ?? undefined,
      reasoning_effort:input.reasoning_effort ?? undefined,
    });
    const {key,engine,acpLaunch} = await this.target(route);
    if (signal.aborted) return {status:'cancelled'};
    const deadlineAt = Date.now()+30_000;
    const limit = AbortSignal.any([signal,AbortSignal.timeout(30_000)]);
    let status:Result['status']='verified';
    let code:string|undefined;
    const operationId = input.verification_id;
    if (engine === 'dsh') {
      if (!input.setup_operation_id || !this.setup.consumeVerification(input.setup_operation_id,input.default_model || this.config.value.llm.default_model,route.reasoningEffort)) {
        const cancel = () => { void this.runtime.request('model.setup.cancelVerify',{operationId}).catch(()=>{}); };
        limit.addEventListener('abort',cancel,{once:true});
        try {
          const result = await this.runtime.request('model.setup.verify',{
            operationId,provider:route.provider,model:route.model,reasoningEffort:route.reasoningEffort,deadlineAt,
          }) as {code?:string};
          code=result.code;
          if (code) status=code==='verification_timeout'?'timeout':'failed';
        } finally {limit.removeEventListener('abort',cancel);}
      }
    } else {
      try {
        await verifyCliReply({runtime:engine,acpLaunch,model:route.model,reasoningEffort:route.reasoningEffort},limit);
      } catch(error) {
        if (error === limit.reason && limit.aborted) status='timeout';
        else status=(error as {code?:string}).code==='unsupported'?'unsupported':'failed';
        code=status==='timeout'?'verification_timeout':cliFailure(engine,error);
      }
    }
    if (signal.aborted) return {status:'cancelled'};
    if (limit.aborted && status==='verified') {status='timeout';code='verification_timeout';}
    if (status==='failed') return {status,code};
    const ticket=randomUUID();
    this.tickets.set(ticket,{key,unverified:status!=='verified',expires:Date.now()+90_000});
    setTimeout(()=>this.tickets.delete(ticket),90_000).unref();
    return {status,ticket,...(code && {code})};
  }

  /** Check the live route again before retiring a turn or writing a configuration. */
  async consume(route:Target, proof:ConfigurationIntent['runtime_verification']):Promise<boolean> {
    if (!proof) return false;
    const entry=this.tickets.get(proof.ticket);
    this.tickets.delete(proof.ticket);
    return !!entry && entry.expires>Date.now() && (!entry.unverified || proof.allow_unverified===true)
      && entry.key===(await this.target(route)).key;
  }
}
