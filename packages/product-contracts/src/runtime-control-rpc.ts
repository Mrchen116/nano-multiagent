import {z} from 'zod';
import {bool, count, dataObject, id, ids, input, rpc, text} from './runtime-rpc-schema.js';
import {agentWorkerPolicySchema, registeredDshModelSchema, resolvedAcpWorkerLaunchConfigSchema, workerRuntimeCatalogItemSchema, workerRuntimeSchema} from './worker-runtimes.js';
import {COLLABORATION_SCOPES} from './collaboration.js';
import {capabilityBlock} from './capabilities.js';
import {
  chatCredentialFieldDescriptorSchema,
  credentialDeliveryModeSchema,
  credentialMountSpecSchema,
  credentialTargetBindingSchema,
} from './credential-requests.js';

const none = z.object({});
const ok = z.object({ok:z.literal(true)});
const operation = {operationId:id};
const agent = {agentId:id};
const session = {sessionId:id};
const identity = {...agent,...session,ownerId:id};
const lifecycle = z.object({revision:count,disabled:bool.optional(),disabledThroughRevision:count.optional()});
const modelRoute = z.object({provider:id,model:id,reasoningEffort:text.optional(),maxTokens:count.optional()});
const knowledge = z.object({enabled:bool.optional(),globalSkillRoot:text.optional(),memoryMode:z.enum(['legacy','document']).optional(),
  legacyMemory:z.object({enabled:bool.optional(),interval:z.number().optional()}).optional(),skillInterval:z.number().optional(),
  dreaming:z.object({nightlyHour:count.optional(),intervalMs:z.number().optional(),quietMs:z.number().optional(),
    maxInputTokens:count.optional(),minSourceTokens:count.optional(),maxDeferDays:count.optional()}).optional()});
// Native inspection and startup accept per-agent approval overrides independently.
const approval = z.object({enabled:bool,rules:z.enum(['cc','codex','dsh']),dangerouslySkipPermissions:bool,alwaysAllowTools:ids,
  denyLimit:count,totalDenyLimit:count,askTimeoutSec:z.number(),unattendedFallback:z.enum(['allow','deny']),
  allow:ids,softDeny:ids,hardDeny:ids,environment:ids,globalRoot:text,reviewer:z.object({provider:id,model:id}).optional()}).partial();
const agentConfig = modelRoute.extend({...agent, revision:id,mainRuntime:workerRuntimeSchema.optional(),displayName:text.optional(),workspace:text.optional(),agentHome:text.optional(),sharedToolsRoot:text.optional(),
  mode:z.enum(['global','single_thread']).optional(),workerRuntime:workerRuntimeSchema.optional(),workerRuntimes:z.array(workerRuntimeSchema).optional(),
  executionMode:z.enum(['native','super']).optional(),workerPolicy:agentWorkerPolicySchema.nullish(),features:z.record(text,bool).optional(),
  skillRoots:z.array(z.object({path:id,source:id,audience:z.enum(['root_only','shared','computer_use']).optional()})).optional(),
  modelFallbacks:z.array(modelRoute).optional(),toolAllowlist:ids.optional(),skillSelection:z.object({mode:z.literal('explicit_denylist'),names:ids}).optional(),
  personal:z.object({bindingId:id,ownerId:id,conversationId:id,epoch:count}).optional(),systemPrompt:text.optional(),
  workflow:z.object({outputTokenTarget:count.optional(),sizeGuideline:text.optional()}).optional(),
  collaborationScope:z.enum(COLLABORATION_SCOPES).optional(),knowledge:knowledge.optional(),approval:approval.optional(),
  guardrailEnabled:bool.optional(),
  freshDefaultWorkspace:z.literal(true).optional(),modelRouteFrozen:bool.optional(),pinnedWorkerModel:bool.optional(),
  executionNode:z.object({id,name:text.optional()}).optional(),extensions:z.object({global:text.optional(),agent:text.optional(),workspace:text.optional()}).optional(),
});
const boundSession = z.object({...identity,hasHandoff:bool.optional(),ownerRef:id.optional(),cwd:id,revision:id});
const named = z.object({name:id});
const resolvedReasoning = z.object({default:text.optional(),levels:ids});
const catalog = z.object({tools:z.array(named),skills:z.array(named),workflows:z.array(named),
  model_reasoning:z.record(text,resolvedReasoning).optional()});
const preview = z.object({prompt:text,section_count:count,tools:ids,skills:z.array(named),catalog});
const inspectionInput = z.object({cwd:id,config:agentConfig,freshDefaultWorkspace:bool.optional(),validationOnly:bool.optional()});
const catalogInput = z.object({cwd:id,agentId:id.optional(),config:agentConfig.optional(),freshDefaultWorkspace:bool.optional(),validationOnly:bool.optional(),residentOnly:bool.optional()});
const providers = z.record(id,z.custom<unknown>(v=>dataObject.safeParse(v).success));
const packageManager = z.object({command:id,args:z.array(text).readonly(),env:z.record(text,text)});
// Provider credentials have SDK-owned fields (e.g. an API key) which must survive a host handoff.
const record = z.looseObject({kind:id});
const providerSnapshot = z.object({providers,records:z.record(id,record.nullable()),legacyDeepSeekRecord:record.nullable().optional()});
const setupCandidate = z.object({id,providers,provider:id,model:id.optional(),models:ids.optional(),reasoning_efforts:z.record(id,id).optional(),login:bool.optional(),api_key:text.optional()});
const changed = z.object({kind:id,name:id});
const prepareResult = z.object({ready:bool,error_code:text.optional(),message:text.optional(),blocks:z.array(capabilityBlock).optional()});
const withdrawn = z.object({withdrawn:z.array(z.object({sessionId:id,inputId:id.optional(),toolCallId:id.optional()}))});
const deletionPlan = z.object({version:z.literal(1),agentId:id,revision:count,sessionIds:ids,entries:z.array(z.object({
  header:z.object({id,version:count,createdAt:z.number(),isSeeded:bool,cwd:text.optional(),parentSession:id.optional(),delegationDepth:count.optional(),agentPreset:id.optional()}),
  directory:id,artifacts:z.array(z.object({name:id,witness:id})).min(1),
}))});
const task = z.object({graph_id:id,node_id:id,title:text,status:z.enum(['doing','waiting']),revision:count,updated_at:text,conversation:z.object({id}),conversation_ref:id.optional(),thread_root_id:id.nullish(),delivery_target:text.optional(),relative_url:text});
const part = z.object({type:id,text:text.optional()});
const evidence = z.object({inputId:id,content:z.array(part),turn:count,consumedSeq:count});
const message = z.object({inputId:id,conversationId:id,content:z.array(part)});
const workflowRun = z.object({id,state:id});
const workflowRead = z.object({sessionId:id,runId:id.optional()});
const observer = {observerId:id};
const stream = {...observer,streamId:id};
const trajectoryCall = z.object({...observer,method:id,params:dataObject.optional(),attachmentAuthorized:bool.optional(),initialBatch:bool.optional()});
const batch = z.object({done:bool,frames:z.array(z.unknown())});

// Private host operations share the same carrier as the public product port. Opaque
// plugin/provider values stay with their owner; the fields read at this boundary are checked.
export const hostControl = {
  initialize:rpc(input({protocol:z.literal(1),agents:z.array(agentConfig),bindings:z.array(boundSession),
    historicalTrajectoryBindings:z.array(boundSession).optional(),ownerTimezone:id.optional(),
    workerCatalog:z.array(workerRuntimeCatalogItemSchema).optional(),registeredDshModels:z.array(registeredDshModelSchema).optional(),
    acpWorkers:z.array(resolvedAcpWorkerLaunchConfigSchema).optional(),
    initialLogicalNowMs:count.optional(),providers:providers.optional(),packageManager:packageManager.optional(),
    pendingConfigurations:z.array(z.object({...operation,fingerprint:id,config:agentConfig})).optional(),observationOnly:bool.optional(),recoveryMarkers:bool.optional(),
    lifecycle:z.record(id,lifecycle).optional(),blockedScheduleIds:ids.optional(),taskStops:ids.optional(),taskStopFences:z.array(z.union([id,z.object({sessionId:id,stoppedAt:text.optional(),workOperationId:id.optional()})])).optional(),
    nodeDshHome:id.optional(),nodeCredentialsDir:id.optional(),channelKeyPath:id.optional(),acpWorkerSecretsPath:id.optional(),
    hostServices:z.object({schedule:bool.optional(),credentials:bool.optional(),dynamicMcp:bool.optional()}).optional(),
    inspectionCheckout:z.object({cwd:id,deadlineAt:z.number(),requestId:id.optional()}).optional()}),
    z.object({protocol:z.literal(1),runtime:id,version:id,agentDeletion:bool})),
  shutdown:rpc(none,z.object({stopped:z.literal(true)})),
  'runtime.health':rpc(input({probe_id:id.optional()}),z.object({healthy:z.literal(true),modules:count.optional()})),
  'update.prepare':rpc(input(operation),z.object({ready:bool})),
  'update.release':rpc(input(operation),z.object({released:bool})),
  'session.capabilities':rpc(input(session),z.object({tools:ids,skills:z.array(named),prompt:dataObject})),
  'session.status':rpc(input(session),z.object({status:z.enum(['idle','running'])})),
  'configuration.catalog':rpc(catalogInput,catalog),
  'configuration.preview':rpc(inspectionInput,preview),
  'configuration.signature':rpc(input({...agent,revision:id,system:id,data:id}),z.object({text})),
  'runtime.oneshot_text':rpc(input({...agent,revision:id,system:id,data:id,timeoutMs:count.optional()}),z.object({text})),
  'configuration.role':rpc(input({...agent,workspace:id.optional(),agentHome:id.optional(),update:z.object({content:text,version:text.nullable()}).optional()}),
    z.union([z.object({content:text,version:text.nullable()}),z.object({error:id})])),
  'configuration.usage':rpc(input(agent),z.object({checked_at:text,active_schedules:count,busy:z.array(changed)})),
  'configuration.prepare':rpc(input({...operation,fingerprint:id,config:agentConfig,initialRole:text.optional(),freshDefaultWorkspace:bool.optional()}),prepareResult),
  'configuration.release':rpc(input({...operation,...agent}),z.object({released:bool})),
  'configuration.restrictChat':rpc(input({...agent,operationId:id.optional(),changes:z.array(z.object({sessionId:id,inputId:id.optional(),toolCallId:id.optional(),content:z.array(z.object({type:z.literal('text'),text})).optional(),retainImageIndices:z.array(count).optional(),delivered:bool.optional()}))}),withdrawn),
  'configuration.apply':rpc(agentConfig.extend({operationId:id.optional(),fingerprint:id.optional(),initialRole:text.optional()}),
    z.object({effective:bool,revision:id.optional(),error_code:id.optional(),message:text.optional(),blocks:z.array(capabilityBlock).optional()})),
  'plugins.manage':rpc(input({...agent,action:z.enum(['list_bundles','set_bundle','remove_bundle']),target:id.optional(),enabled:bool.optional()}),
    z.object({entries:z.array(named)})),
  'knowledge.usage':rpc(input(agent),z.object({skills:z.array(named),health:dataObject})),
  'knowledge.dreaming.handoff.export':rpc(input(agent),z.object({
    snapshot:z.object({
      lastSuccessAutomatic:z.number().optional(),
      lastCompletedCycle:text.optional(),
      lastConsolidatedCycle:text.optional(),
      integratedTaskContextIds:ids.optional(),
      proactivitySignalsMd:text.nullable().optional(),
    }).nullable(),
  })),
  'knowledge.dreaming.handoff.import':rpc(input({
    ...agent,
    snapshot:z.object({
      lastSuccessAutomatic:z.number().optional(),
      lastCompletedCycle:text.optional(),
      lastConsolidatedCycle:text.optional(),
      integratedTaskContextIds:ids.optional(),
      proactivitySignalsMd:text.nullable().optional(),
    }),
  }),z.object({merged:bool})),
  'workflow.read':rpc(workflowRead,z.array(workflowRun)),
  'workflow.control':rpc(workflowRead.extend({runId:id,action:z.enum(['pause','resume','stop','restart_child','stop_child']),ordinal:count.optional()}),z.union([workflowRun,z.object({runId:id})])),
  'workflow.catalog':rpc(input(session),z.array(named)),
  'task.execution.state':rpc(input(agent),z.object({state:id})),
  'pa.evidence':rpc(input({...agent,...session}),z.object({sessionId:id,rootSessionId:id,messages:z.array(dataObject),system:text,contexts:text,ancestors:z.array(dataObject)})),
  'schedule.deleted.notify':rpc(input({...agent,...session,inputId:id,content:z.array(part)}),z.object({durable:z.literal(true)})),
  'agent.deletion.history':rpc(input({...agent,bindings:z.array(boundSession)}),z.object({sessionIds:ids})),
  'agent.deletion.plan':rpc(input({...agent,revision:count,knownSessionIds:ids.optional()}),deletionPlan),
  'agent.deletion.purge':rpc(input({...agent,revision:count,...operation,plan:deletionPlan,knownSessionIds:ids.optional()}),z.object({purged:z.literal(true),sessionIds:ids})),
  'agent.deletion.rollback':rpc(input({...agent,revision:count.optional(),forceUnpurged:bool.optional()}),z.object({rolledBack:bool})),
  'agent.disable':rpc(input({...agent,revision:count,historicalBindings:z.array(boundSession).optional()}),z.object({confirmed:bool})),
  'agent.enable':rpc(input({...agent,revision:count,disabledThroughRevision:count.optional(),blockedScheduleIds:ids.optional()}),z.object({enabled:z.literal(true)})),
  'session.handoff.read':rpc(input({...agent,...session,limit:z.int().min(1).max(64),beforeSeq:count.optional(),resultFor:id.optional(),detailSeq:count.optional(),offset:count.optional()}),
    z.object({events:z.array(z.object({seq:count,time:z.number(),type:id,data:dataObject})).max(64),beforeSeq:count.optional(),nextOffset:count.optional()})),
  'session.handoff.snapshot':rpc(input({...agent,...session,recover:bool.optional(),restart:bool.optional(),idleOnly:bool.optional(),deadlineAt:z.number().optional(),maxBytes:count.optional()}),z.object({busy:bool,busyReason:text.optional(),summary:text,interruptedTurn:z.object({turn:count,channel:id}).optional()})),
  'configuration.features':rpc(dataObject,z.never()),
  'schedule.enabled':rpc(dataObject,z.never()),
  'trajectory.prepare':rpc(input({...observer,rootAgentId:id,rootSessionId:id,...session,ownerId:id,nodeId:id,nodeEpoch:count}),z.object({version:id,initialCatalog:dataObject.optional()})),
  'trajectory.call':rpc(trajectoryCall,z.object({ok:bool,value:z.unknown()})),
  'trajectory.open':rpc(trajectoryCall,z.object({streamId:id,initialBatch:batch.optional()})),
  'trajectory.next':rpc(input(stream),batch),
  'trajectory.abort':rpc(input(stream),none),
  'trajectory.close':rpc(input(observer),none),
  'credential.handoff.submit_and_verify':rpc(input({
    ...agent,
    consumer_id:id,
    credential_slot:id,
    request_id:id,
    submit_attempt_id:id,
    card_seq:count,
    attempt_seq:count,
    delivery_mode:credentialDeliveryModeSchema,
    target_display:id,
    target_binding:credentialTargetBindingSchema,
    mount_spec:credentialMountSpecSchema.optional(),
    fields:z.array(chatCredentialFieldDescriptorSchema).min(1).max(8),
    values:z.record(id,text),
  }),z.object({
    status:z.enum(['verified','failed','superseded']),
    error_code:text.optional(),
    message:text.optional(),
    mounted_tools:ids.optional(),
  })),
  'credential.handoff.status':rpc(input({
    ...agent,
    consumer_id:id,
    credential_slot:id,
    submit_attempt_id:id,
    card_seq:count,
    attempt_seq:count,
  }),z.object({
    status:z.enum(['in_progress','verified','failed','superseded','unknown']),
    error_code:text.optional(),
    message:text.optional(),
    mounted_tools:ids.optional(),
  })),
  'credential.handoff.clear':rpc(input({
    ...agent,
    consumer_id:id,
    credential_slot:id,
    clear_seq:count,
    cleared_through_card_seq:count,
  }),z.object({
    status:z.enum(['cleared','superseded_by_newer_credential']),
    unmounted_servers:ids.optional(),
  })),
  'guardrail.review.input':rpc(input({
    reviewer:z.object({provider:id,model:id}),
    ...agent,
    ownerId:id,
    displayName:text.optional(),
    evidence:dataObject,
  }),z.object({
    decision:z.enum(['allow','deny','needs_owner','unavailable']),
    reason:text,
    error_code:z.enum(['context_overflow']).optional(),
    incident:z.object({reason:text}).optional(),
    decisions:z.array(z.object({
      id,
      decision:z.enum(['allow','deny','needs_owner','unavailable']),
      reason:text,
      incident:z.object({reason:text}).optional(),
    })).optional(),
  })),
  'guardrail.review.disclosure':rpc(input({
    reviewer:z.object({provider:id,model:id}),
    ...agent,
    agentHome:id,
    workspace:id,
    ownerId:id,
    displayName:text.optional(),
    roleAgreement:text.optional(),
    historyRows:z.array(dataObject),
    retainedInstructions:z.array(z.object({source:text,text})),
    retainedIncomplete:bool.optional(),
    evidence:dataObject,
  }),z.object({
    decision:z.enum(['allow','deny','needs_owner','unavailable']),
    reason:text,
    error_code:z.enum(['context_overflow']).optional(),
    incident:z.object({reason:text}).optional(),
  })),
  'guardrail.review.computer_use':rpc(input({
    reviewer:z.object({provider:id,model:id}),
    ...agent,
    ownerId:id,
    personal:bool,
    roleAgreement:text.optional(),
    retainedInstructions:z.array(z.object({source:text,text})),
    retainedIncomplete:bool.optional(),
    action:z.object({
      surface:z.enum(['browser','desktop']),
      action:id,
      input:dataObject,
      host_observation:text,
    }),
  }),z.object({
    decision:z.enum(['allow','deny','unavailable']),
    reason:text,
  })),
};

const modelProtocol = z.enum(['openai-completions','anthropic-messages','openai-responses','google-generative-ai']);
const discoveredModel = z.object({id,name:text.optional(),context_window:count.optional(),max_tokens:count.optional(),
  input:z.array(z.enum(['text','image'])).optional()});
const catalogModel = z.object({id,name:text.optional(),contextWindow:count.optional(),maxTokens:count.optional(),
  inputModalities:z.array(z.enum(['text','image'])).optional(),reasoning:resolvedReasoning.optional()});
const resolvedModel = z.object({id,reasoning:resolvedReasoning.optional()});

export const modelControl = {
  'model.probe.ready':rpc(none,none),
  'model.setup.verify':rpc(input({...operation,...modelRoute.shape,deadlineAt:z.number()}),z.object({code:id.optional()})),
  'model.setup.cancelVerify':rpc(input(operation),none),
  'model.setup.catalog':rpc(input({provider:id.optional()}),z.array(z.object({provider:id,display_name:text,models:z.array(catalogModel)}))),
  'model.setup.discover':rpc(input({base_url:id,protocol:modelProtocol,api_key:text.optional()}),z.object({models:z.array(discoveredModel)})),
  'model.setup.snapshot':rpc(none,providerSnapshot),
  'model.setup.sync':rpc(providerSnapshot,none),
  'model.setup.credential':rpc(input({provider:id}),z.union([z.object({preserve:z.literal(true)}),z.object({record:record.nullable(),legacyRecord:record.nullable().optional()})])),
  'model.setup.restore':rpc(input({provider:id,providers,record:record.nullish(),legacyRecord:record.nullish(),preserve:bool.optional()}),none),
  'model.setup.routes':rpc(input({routes:z.array(agentConfig.pick({
    agentId:true,revision:true,provider:true,model:true,reasoningEffort:true,modelFallbacks:true,workerPolicy:true,
  }).extend({reviewer:approval.shape.reviewer})),registeredDshModels:z.array(registeredDshModelSchema)}),none),
  'model.setup.stage':rpc(setupCandidate,none),
  'model.setup.test':rpc(setupCandidate,z.object({cancelled:bool.optional(),resolved_models:z.array(resolvedModel).optional(),deepseek_models:z.array(catalogModel).optional()})),
  'model.setup.finish':rpc(input({commit:bool}),z.null()),
  'model.setup.cancel':rpc(none,none),
};

export const nodeControl = {
  'configuration.inspect':rpc(inspectionInput.extend({method:z.enum(['catalog','preview']),providers:providers.optional(),packageManager:packageManager.optional()}),z.union([preview,catalog])),
  'configuration.inspection.owner_plugin':rpc(none,none),
  'configuration.workflow':rpc(input({...agent,guideline:text}),z.object({effective:z.literal(true)})),
  'session.recovery.mark':rpc(input({...agent,...session}),z.object({marked:z.literal(true)})),
  'model.check':rpc(input({...session,turn:count,turns:z.array(count).optional()}),z.object({published:bool})),
  'knowledge.role.workspace':rpc(input(agent),z.object({workspace:text.nullable()})),
  'product.handoff.prepare':rpc(input({...agent,...session,inputIds:ids,currentBytes:count,scopeOnly:bool.optional(),windowTokens:count.optional(),usedTokens:count.optional(),
    images:count.optional(),files:count.optional(),inboxTarget:id.optional(),inboxMessageIds:ids.optional()}),
    z.object({managed:bool,content:text.optional(),token:id.optional(),fromRuntime:id.optional()})),
  'product.handoff.commit':rpc(input({...agent,...session,token:id}),ok),
  'product.task_context.prepare':rpc(input({...identity,evidenceReady:bool.optional()}),z.object({messages:z.array(message),revoked:ids,unavailable:bool.optional()})),
  'product.task_context.commit':rpc(input({...identity,evidence:z.array(evidence)}),z.object({confirmed:z.array(z.object({inputId:id,consumedSeq:count,status:z.enum(['consumed','discarded'])}))})),
  'product.task_execution.snapshot':rpc(input(identity),z.object({kind:z.enum(['quiescent','unavailable']),tasks:z.array(task),reason:text.optional()})),
  'product.proactive.sync_observations':rpc(input(identity),z.object({synced_count:count,unread_conversations:z.array(z.object({conversation_id:id,title:text,count}))})),
  'host.computer.lock.acquire':rpc(input({surface:z.enum(['browser','desktop'])}),z.object({leaseId:id})),
  'host.computer.lock.release':rpc(input({leaseId:id}),z.object({released:bool})),
  'host.schedule.command':rpc(input({...agent,sessionId:text.optional(),action:id,args:dataObject.optional()}),z.unknown()),
  'host.schedule.evidence':rpc(input({...agent,...session}),z.array(z.unknown())),
  'host.credential.list':rpc(input({...agent,consumerId:id.optional()}),z.array(z.unknown())),
  'host.credential.resolve':rpc(input({...agent,consumerId:id,slotId:id}),z.unknown()),
  'host.credential.clear':rpc(input({...agent,consumerId:id,slotId:id}),z.object({cleared:bool})),
  'host.credential.submit_and_verify':rpc(z.unknown(),z.unknown()),
  'host.credential.status':rpc(z.unknown(),z.unknown()),
  'host.credential.clear_remote':rpc(z.unknown(),z.unknown()),
  'host.dynamic_mcp.list_mounts':rpc(input(agent),z.array(z.unknown())),
  'host.dynamic_mcp.save_mount':rpc(z.unknown(),z.unknown()),
  'host.dynamic_mcp.remove_mount':rpc(input({...agent,serverName:id}),z.unknown()),
  // Each product tool owns its arguments and result within this addressed request.
  'product.call':rpc(input({...identity,rootSessionId:id,method:id,args:dataObject,...operation,callId:id}),z.unknown()),
};

const evalSession = z.object({id,date:text,timestamp:z.number(),turns:z.array(z.object({role:z.enum(['user','assistant']),content:text}))});
const history = z.object({caseKey:id,sessions:z.array(evalSession)});
const evalStatus = z.object({status:id});
const limits = z.object({maxModelCalls:count.optional(),timestamp:z.number().optional(),resetTurn:bool.optional()});
const mcpServer = z.object({command:id,args:z.array(text),cwd:id.optional(),env:z.record(text,text).optional()});
const usage = z.object({modelCalls:count,inputTokens:z.number().nullable(),outputTokens:z.number().nullable()});

// These methods run on distinct evaluation control sockets, never on the production stdio port.
export const evaluationControl = {
  initializeHistory:rpc(history,z.null()),
  prepare:rpc(history,z.object({status:z.enum(['ready','incomplete','failed']),reason:text.optional(),details:z.unknown()})),
  'history.append':rpc(evalSession,ids),
  audit:rpc(none,z.object({requests:text,deniedTools:count,importedSessions:count,importedMessages:count,usage})),
  idle:rpc(none,evalStatus),
  mountApps:rpc(mcpServer,z.object({tools:ids})),
  unmountApps:rpc(none,ok),
  initRoot:rpc(input({timestamp:z.number()}),z.object({initialized:bool})),
  advanceClock:rpc(input({toMs:z.number(),force:bool.optional()}),z.object({logicalTime:z.number(),runs:z.array(dataObject)})),
  rolloverWindow:rpc(input({windowIndex:count,timestamp:z.number(),summaryText:text.optional()}),z.object({rolledOver:bool,windowId:text.optional()})),
  beginTurn:rpc(limits,ok),
  readRole:rpc(none,z.object({exists:bool,path:text,content:text,chars:count,withinLimit:bool})),
  readMemory:rpc(none,z.object({exists:bool,files:z.array(text),entryText:text,policyText:text,signalsText:text})),
  gitMemoryLog:rpc(none,z.object({initialized:bool,commits:ids,status:text,clean:bool})),
  consolidationIssues:rpc(none,z.array(z.object({path:text,reason:text}))),
  exportDreamingState:rpc(input(agent),z.object({found:bool})),
  nextDreamingAt:rpc(input(agent),z.object({nextAt:z.number().optional()})),
};

export const runtimeControlMethods = {...hostControl,...nodeControl,...modelControl};
export type RuntimeControlMethod = keyof typeof runtimeControlMethods;
export type ControlInput<K extends RuntimeControlMethod> = z.output<(typeof runtimeControlMethods)[K]['input']>;
export type ControlResult<K extends RuntimeControlMethod> = z.output<(typeof runtimeControlMethods)[K]['result']>;

/** Parameters for concrete private calls. Forwarders with an erased method are decoded by the receiving peer. */
export type PrivateWireInput<M extends string> = M extends RuntimeControlMethod ? ControlInput<M>
  : M extends keyof typeof evaluationControl ? z.input<(typeof evaluationControl)[M]['input']> : unknown;
