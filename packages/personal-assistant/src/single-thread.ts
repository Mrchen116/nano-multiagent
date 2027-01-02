import {revokedTasks} from './task-context.js';
import {ownTaskNotice,taskSignal} from './system-notice.js';
import { executionFailureCategory } from '@nano/product-contracts';
import { representedPrincipal } from '@nano/product-contracts/pa-representation';
import {computerOwnerText} from './computer-source.js';
import { randomUUID } from 'node:crypto';
import type { RuntimeInput } from '@nano/product-contracts/runtime-rpc';
import type { ChatStreamFact, ChatStreamReceipt, ChatTurnStart, AgentConfiguration, RelayInput, RuntimeEvent, RuntimePort, SessionBinding, ModelRunProjection } from '@nano/product-contracts';
import type { ProtocolFrame } from '@nano/channels';
import { RelayDeliveryError } from '@nano/channels';
import { chatDelivery, controlText, isOwnerDirectMessage, needsAttention } from './attention.js';
import { SessionControls, sessionControl } from './session-controls.js';
import { NodeStore } from './store.js';
import { CHAT_BACKGROUND_DELAY_MS, formatAttachmentAnnotationForAgent, formatAttachmentAnnotationsBatchForAgent, formatInlineEmojiNoteForAgent, formatLocalTime, formatStickerForAgent, isRasterImageMime, projectChatReplyContext, withInteractionContext } from '@nano/product-contracts';
import { argumentsObject, effortResetText, modelAt, tokenUsage, toolPresentation, logicalEvents } from './presentation.js';

interface RelayPort { readonly ready?:boolean; request(type: string, payload: Record<string, unknown>): Promise<ProtocolFrame> }
type SubmitInput = RuntimeInput<'session.submit'>;
interface Options {
  nodeId: string;
  ownerId: string;
  agents: AgentConfiguration[];
  store: NodeStore;
  runtime: RuntimePort;
  relay: RelayPort;
  image: (url: string, agentId: string) => Promise<string>;
  onError: (error: unknown) => void;
  queueMessageReceipt?(input: RelayInput, read: boolean): void;
  recoveryGeneration?: (binding: SessionBinding) => string | undefined;
  taskStop?:(binding:SessionBinding,input:RelayInput)=>Promise<{wasRunning:boolean;paused:number}>;
}

function threadEnvelope(
  input: RelayInput,
  threadTarget: string,
  shortMessageId: string,
  current: string,
  rootSender: string,
  earlier: { id: string; sender: string; excerpt: string }[],
  truncated: boolean,
  reactivated: boolean,
): string {
  const sender = input.message.sender_type==='system' ? 'system' : input.metadata.sender_display_name ?? input.message.sender_user_id;
  const lines = [
    `Thread ${JSON.stringify(threadTarget)} started by ${rootSender}. Reply inside this thread with send_message(target=${JSON.stringify(threadTarget)}) (or let your final reply go to this thread). Do not also post it on the main timeline.`,
    ...(reactivated ? ['Note: You had unfollowed this thread; a mention or quote reactivated your follow.'] : []),
    `Root: ${input.metadata.thread_root_excerpt}`,
  ];
  if (earlier.length) {
    lines.push('Earlier in thread:');
    lines.push(...earlier.map(item => `- ${item.id} ${item.sender}: ${item.excerpt}`));
  }
  if (truncated) lines.push(`Earlier history was truncated; call read_messages(target=${JSON.stringify(threadTarget)}) for full thread history.`);
  lines.push('Current message:', `- ${shortMessageId} ${sender}: ${current}`);
  return lines.join('\n');
}

class CurrentInputImageError extends Error {}

/** Single-thread product routing; DSH remains the only model/turn scheduler. */
export class SingleThread {
  private readonly modelRuns = new Map<string, ModelRunProjection[]>();
  private readonly controls: SessionControls;
  private readonly draining = new Map<string, Promise<void>>();
  private readonly dirty = new Set<string>();
  private readonly recovering = new Map<string, Promise<void>>();
  private readonly ensuring = new Map<string, Promise<unknown>>();
  private readonly pendingApprovals = new Map<string, { sessionId: string; revision:number; messageId: string; posted: boolean; decision?: string; outcome?: string }>();
  private readonly unsubscribe: () => void;
  private readonly streams = new Map<string, BufferedStream>();
  private readonly scopeChanges = new Map<string, number>();
  private readonly conversationRevocations = new Map<string, number>();
  private readonly chatTails = new Map<string, Promise<void>>();
  private readonly timers = new Map<string, {agentId:string; dueAt:number; timer:ReturnType<typeof setTimeout>}>();
  private readonly seenThreads = new Map<string, Set<string>>();
  private stopping = false;

  constructor(private readonly options: Options) {
    const relay=options.relay,runtime=options.runtime;
    options={...options,relay:{get ready(){return 'ready' in relay ? relay.ready as boolean : true;},request:(type,payload)=>relay.request(type,type==='node.delivery_receipt'?payload:options.store.executionPayload(payload))},
      runtime:{onNotification:runtime.onNotification.bind(runtime),request:(method,params)=>runtime.request(method,options.store.executionPayload(params))}};
    this.options=options;
    this.controls = new SessionControls(options);
    this.unsubscribe = options.runtime.onNotification((method, value) => {
      const data = value as { sessionId: string; event?: RuntimeEvent };
      if (!data.sessionId) return;
      const binding = options.store.bindingForSession(data.sessionId);
      if (!binding || options.agents.find(agent => agent.agentId === binding.agentId)?.mode !== 'single_thread') return;
      if ((method === 'session.event' && data.event) || method === 'model.changed' || method === 'session.work.changed') this.reconcile(data.sessionId).catch(options.onError);
      if (method === 'approval.request' && !('worker' in data)) this.approval(value as Approval).catch(options.onError);
      if (method === 'approval.resolved') this.resolveApproval(value as { requestId: string; outcome: string }).catch(options.onError);
      if (method === 'session.liveness') Promise.all(options.store.activeDeliveries(data.sessionId).flatMap(delivery => delivery.messageId ? [this.delta({kind: 'run_heartbeat', message_id: delivery.messageId, source: 'dsh-agent'})] : [])).catch(options.onError);
      if (method === 'session.stream') this.stream(value as Stream);
    });
  }

  /** Discard local streaming and permission obligations for a disabled Agent. */
  cancelAgent(agentId:string):void {
    this.clearTimers(agentId);
    for(const [id,pending] of this.pendingApprovals)if(this.binding(pending.sessionId).agentId===agentId)this.pendingApprovals.delete(id);
    for (const [id, stream] of this.streams) if (this.binding(stream.sessionId).agentId === agentId) {
      clearTimeout(stream.timer);
      stream.text = '';
      this.streams.delete(id);
    }
    for(const sessionId of this.dirty)if(this.binding(sessionId).agentId===agentId)this.dirty.delete(sessionId);
    for(const sessionId of [...this.seenThreads.keys()])if(this.options.store.bindingForSession(sessionId)?.agentId===agentId)this.seenThreads.delete(sessionId);
  }
  /** Stop pending team delivery and return native carriers for provider-boundary arbitration. */
  restrictToOwner(agentId: string) {
    this.scopeChanges.set(agentId,(this.scopeChanges.get(agentId) ?? 0) + 1);
    this.clearTimers(agentId);
    const config = this.options.agents.find(agent => agent.agentId === agentId);
    if (!config) return [];
    const blocked = (input:RelayInput) => !input.metadata.runtime_input_id && !input.metadata.origin &&
      chatDelivery(input, {...config, collaborationScope:'owner_only'}, this.options.ownerId) === 'skip';
    this.options.store.restrictControls(agentId,blocked);
    const changes = config.mode === 'single_thread' ? this.options.store.restrictChat(agentId,blocked) : [];
    if (config.mode === 'single_thread') this.schedule({...config, collaborationScope:'owner_only'});
    return changes;
  }

  /** Withdraw queued inputs belonging to specific conversations whose participant access was revoked. */
  revokeConversations(agentId: string, conversationIds: readonly string[]) {
    if (!conversationIds.length) return [];
    const revokedSet = new Set(conversationIds.flatMap(cid => [cid, this.options.store.canonicalConversation(agentId, cid)]));
    const config = this.options.agents.find(agent => agent.agentId === agentId);
    for (const cid of revokedSet) {
      const key = JSON.stringify([agentId, cid]);
      this.conversationRevocations.set(key, (this.conversationRevocations.get(key) ?? 0) + 1);
      clearTimeout(this.timers.get(key)?.timer);
      this.timers.delete(key);
    }
    const blocked = (input: RelayInput) =>
      !input.metadata.runtime_input_id && !input.metadata.origin &&
      (revokedSet.has(input.conversation_id) || revokedSet.has(this.options.store.canonicalConversation(agentId, input.conversation_id)));
    this.options.store.restrictControls(agentId, blocked);
    const changes = config?.mode === 'single_thread' ? this.options.store.restrictChat(agentId, blocked) : [];
    if (config?.mode === 'single_thread') this.schedule(config);
    return changes;
  }

  /** Clear stale `owner_internal` metadata when an external member joins a group. */
  externalizeConversation(agentId: string, conversationId: string): void {
    this.options.store.markConversationExternal(agentId, conversationId);
  }

  /** Settle pending team inputs whose provider handoff was prevented. */
  confirmRestricted(withdrawn: {sessionId:string;inputId:string}[]):void {
    for (const {sessionId,inputId} of withdrawn) this.options.store.closeRestricted(sessionId,inputId);
  }

  private clearTimers(agentId?:string) {
    for (const [key,entry] of this.timers) if (!agentId || entry.agentId === agentId) {
      clearTimeout(entry.timer);
      this.timers.delete(key);
    }
  }

  private serializeChat(agentId:string, conversationId:string, work:()=>Promise<void>):Promise<void> {
    const key = JSON.stringify([agentId, this.options.store.canonicalConversation(agentId,conversationId)]);
    const previous = this.chatTails.get(key);
    const task = (previous ?? Promise.resolve()).then(work);
    const settled = task.catch(() => {});
    this.chatTails.set(key,settled);
    void settled.then(() => { if (this.chatTails.get(key) === settled) this.chatTails.delete(key); });
    return task;
  }

  private schedule(config:AgentConfiguration, externalOnly = false, chatId?:string) {
    if (this.stopping || !this.options.store.lifecycle.allowed(config.agentId)) return;
    for (const {conversationId,dueAt} of this.options.store.groupDeadlines(config.agentId,chatId)) {
      if (externalOnly && !conversationId.startsWith('external:')) continue;
      const key = JSON.stringify([config.agentId,conversationId]);
      if (this.timers.get(key)?.dueAt === dueAt) continue;
      clearTimeout(this.timers.get(key)?.timer);
      const timer = setTimeout(() => {
        this.timers.delete(key);
        void this.serializeChat(config.agentId, conversationId, async () => {
          const {store} = this.options;
          const current = this.options.agents.find(agent => agent.agentId === config.agentId);
          if (this.stopping || current?.mode !== 'single_thread' || !store.lifecycle.allowed(config.agentId)) return;
          if (current.collaborationScope === 'owner_only') {
            store.restrictChat(current.agentId, item =>
              store.canonicalConversation(current.agentId, item.conversation_id) === store.canonicalConversation(current.agentId, conversationId)
              && chatDelivery(item, current, this.options.ownerId) === 'skip');
          }
          const canonical = store.canonicalConversation(config.agentId,conversationId);
          const due = store.groupDeadlines(config.agentId,canonical)[0];
          if (!due || due.dueAt > Date.now()) return;
          await store.lifecycle.run(config.agentId, undefined, async () => {
            const binding = this.chatBinding(current, canonical, false);
            store.takeGroup(binding);
            await this.flushInputs(binding);
          });
        }).catch(this.options.onError);
      }, Math.max(0,dueAt-Date.now()));
      timer.unref();
      this.timers.set(key,{agentId:config.agentId,dueAt,timer});
    }
  }

  /** Covers reconciliation, output delivery and durable inputs still awaiting completion. */
  get busy(): boolean {
    if (this.controls.busy || this.draining.size > 0 || this.dirty.size > 0 || this.streams.size > 0 || this.pendingApprovals.size > 0) {
      return true;
    }
    const singleThreadIds = this.options.agents.filter(agent => agent.mode === 'single_thread').map(agent => agent.agentId);
    return this.options.store.hasActiveSingleThreadWork(singleThreadIds);
  }

  /** Store inbound content before acknowledging its durable runtime handoff. */
  async receive(input: RelayInput): Promise<void> {
    input=this.options.store.admitInput(input);
    const arrival = Date.now();
    const scopeGeneration = this.scopeChanges.get(input.agent_id) ?? 0;
    const revokeKey = JSON.stringify([input.agent_id, this.options.store.canonicalConversation(input.agent_id, input.conversation_id)]);
    const revokeGeneration = this.conversationRevocations.get(revokeKey) ?? 0;
    const config = this.options.agents.find(agent=>agent.agentId===input.agent_id);
    if ((config?.collaborationScope === 'owner_only' || config?.collaborationScope === 'project') && chatDelivery(input,config,this.options.ownerId) === 'skip') this.options.store.skipChat(input);
    return this.serializeChat(input.agent_id,input.conversation_id,() =>
      this.options.store.lifecycle.run(input.agent_id,input.lifecycle_revision,()=>this.receiveAdmitted(input,scopeGeneration,revokeGeneration,arrival)));
  }
  private async receiveAdmitted(input: RelayInput, scopeGeneration:number, revokeGeneration:number, arrival:number): Promise<void> {
    const { store, runtime, agents } = this.options;
    const config = agents.find(agent => agent.agentId === input.agent_id);
    if (!config || config.mode !== 'single_thread') throw new Error('Input has no single-thread Agent on this node');
    // Permission controls arrive independently from the authority log.
    if (ownTaskNotice(input) || input.metadata.task_context) {
      await this.options.relay.request('node.delivery_receipt',{node_id:this.options.nodeId,relay_task_id:input.relay_task_id,delivery_status:'sent'});
      return;
    }
    const crossedRestriction = scopeGeneration !== (this.scopeChanges.get(input.agent_id) ?? 0);
    const revokeKey = JSON.stringify([input.agent_id, store.canonicalConversation(input.agent_id, input.conversation_id)]);
    const crossedConversationRevoke = revokeGeneration !== (this.conversationRevocations.get(revokeKey) ?? 0);
    const scope = crossedRestriction ? {...config,collaborationScope:'owner_only' as const} : config;
    const priority = crossedConversationRevoke ? 'skip' : chatDelivery(input,scope,this.options.ownerId);
    const control = sessionControl(input, config);
    const command = controlText(input);
    const unaddressedControl = /^\/(compact|effort|workflows|config)(?:\s|$)/.test(command) && !control ||
      command === '/new' && (input.metadata.channel === 'feishu' || input.metadata.channel === 'wechat') && !needsAttention(input,config);
    if (priority === 'skip' || unaddressedControl || store.skippedChat(input)) {
      store.skipChat(input);
      await this.options.relay.request('node.delivery_receipt', { node_id:this.options.nodeId, relay_task_id:input.relay_task_id, delivery_status:'skipped' });
      return;
    }
    const chatCommand = !input.metadata.context_only && input.message.sender_type === 'user' && ['/stop','/new'].includes(command);
    if (priority === 'background' && !chatCommand) {
      store.bufferGroup(input,input.metadata.context_only ? null : arrival+CHAT_BACKGROUND_DELAY_MS);
      if (!input.metadata.context_only) this.schedule(config,false,store.canonicalConversation(input.agent_id,input.conversation_id));
      if (input.metadata.agent_receipt && this.options.queueMessageReceipt) {
        this.options.queueMessageReceipt(input, false);
        return;
      }
      await this.options.relay.request('node.delivery_receipt', { node_id: this.options.nodeId, relay_task_id: input.relay_task_id, delivery_status: 'sent' });
      return;
    }
    const ownerDirect = isOwnerDirectMessage(input, this.options.ownerId);
    const binding = this.chatBinding(config,input.conversation_id,ownerDirect);
    if (chatCommand) {
      const commandId = `${input.agent_id}:${input.message.id}`;
      let text = store.command(commandId);
      if (!text) {
        let result:{wasRunning:boolean;paused?:number};
        if(controlText(input)==='/stop'&&this.options.taskStop)result=await this.options.taskStop(binding,input);
        else {await runtime.request('session.ensure', runtimeBinding(binding, store.toolReferences.userRef(binding.agentId, binding.ownerId)));result=await runtime.request('session.cancel', {sessionId:binding.sessionId,settleTaskContext:controlText(input)==='/new'});}
        await this.reconcile(binding.sessionId);
        if (controlText(input) === '/new') {
          this.seenThreads.delete(binding.sessionId);
          store.reset(binding, { ...binding, sessionId: randomUUID(), revision: config.revision }, commandId);
          text = store.command(commandId)!;
        } else {
          text = result.paused ? `已停止当前操作，并暂缓 ${result.paused} 项进行中的任务。` : result.wasRunning ? '已停止当前操作。' : '当前没有正在执行的操作。';
          store.saveCommand(commandId, text);
        }
      }
      const ack = await this.delta({ kind: 'turn_start', conversation_id: binding.conversationId, agent_id: binding.agentId,
        idempotency_key: `command:${input.message.id}`, ...(typeof input.metadata.thread_root_message_id === 'string' ? {thread_root_message_id:input.metadata.thread_root_message_id} : {}), external_reply: typeof input.metadata.external_reply === 'string' ? input.metadata.external_reply : undefined });
      await this.delta({ kind: 'message_completed', message_id: ack.payload.message_id,
        final_content: text, delivery_status: 'completed' });
      await this.options.relay.request('node.delivery_receipt', { node_id: this.options.nodeId, relay_task_id: input.relay_task_id, delivery_status: 'completed' });
      return;
    }
    if (control) { await this.controls.run(binding, input, control.action, control.argument); return; }
    store.takeGroup(binding, input);
    await this.controls.wait(binding.sessionId);
    if (input.metadata.agent_receipt) this.options.queueMessageReceipt?.(input, false);
    await this.flushInputs(binding);
  }

  private chatBinding(config:AgentConfiguration, conversationId:string, ownerDirect:boolean):SessionBinding {
    const {store,ownerId} = this.options;
    const canonical = ownerDirect ? store.canonical(config.agentId) : undefined;
    const binding = store.bindingFor(config.agentId, conversationId)
      ?? (canonical?.conversationId.startsWith('owner:') ? store.adoptConversation(canonical, conversationId) : undefined)
      ?? store.bind({sessionId:randomUUID(), conversationId, agentId:config.agentId, ownerId, cwd:config.workspace, revision:config.revision});
    if (ownerDirect) store.markCanonical(binding);
    return binding;
  }

  private async flushInputs(binding: SessionBinding) {
    const {store} = this.options;
    await this.ensure(binding);
    for (const pending of store.pendingInputs(binding.sessionId)) await this.submit(binding, pending.input);
    await this.reconcile(binding.sessionId);
  }

  /**
   * Deliver a durable ordinary `single_thread` credential handoff wakeup as a synthetic `RelayInput`.
   *
   * Registers the input through `store.receive` + `ensure` + `submit` + `reconcile` (mirroring
   * `backgroundAdmitted` without a `relay_task_id`, deduped by `dedupe_key`) so `reconcileAdmitted`
   * publishes the resumed turn's reply back to the 1:1 owner IM chat.
   *
   * Args:
   *   wakeup: Durable wakeup item pulled from IM `credential.wakeups.read`.
   */
  async credentialWakeup(wakeup: {
    wakeup_id: string;
    agent_id: string;
    conversation_id: string;
    dedupe_key: string;
    lifecycle_revision: number;
    payload: Record<string, unknown>;
  }): Promise<void> {
    const config = this.options.agents.find(agent => agent.agentId === wakeup.agent_id && agent.mode !== 'global' && !agent.personal);
    if (!config) return;
    const payload = wakeup.payload;
    const consumerId = typeof payload.consumer_id === 'string' ? payload.consumer_id : '';
    const credentialSlot = typeof payload.credential_slot === 'string' ? payload.credential_slot : 'default';
    const deliveryMode =
      payload.delivery_mode === 'mcp' || payload.delivery_mode === 'cli' || payload.delivery_mode === 'ssh'
        ? payload.delivery_mode
        : undefined;
    const outcome = typeof payload.outcome === 'string' ? payload.outcome : 'expired';
    const targetAllowed = payload.target_conversation_still_allowed === true;
    const requestAuthorized = payload.original_request_still_authorized === true;
    const rawOriginalMsgId = typeof payload.original_message_id === 'string' ? payload.original_message_id : undefined;
    const mountedTools = Array.isArray(payload.mounted_tools)
      ? payload.mounted_tools.filter((t): t is string => typeof t === 'string')
      : undefined;
    const cliDelivery = payload.cli_delivery === 'env' || payload.cli_delivery === 'file' ? payload.cli_delivery : undefined;
    const envNames = Array.isArray(payload.env_names)
      ? payload.env_names.filter((e): e is string => typeof e === 'string')
      : undefined;

    let credentialResume: import('@nano/product-contracts/runtime-rpc').CredentialResumeContext;
    if (payload.target_conversation_still_allowed === false || payload.original_request_still_authorized === false) {
      credentialResume = { status: 'revoked', consumerId, credentialSlot };
    } else if (outcome === 'ready' && targetAllowed && requestAuthorized) {
      credentialResume = {
        status: 'authorized',
        consumerId,
        credentialSlot,
        ...(deliveryMode ? { deliveryMode } : {}),
        ...(rawOriginalMsgId ? { originalMessageId: rawOriginalMsgId } : {}),
        targetConversationId: wakeup.conversation_id,
        isOwnerPrivate: true,
        ...(mountedTools?.length ? { mountedTools } : {}),
        ...(cliDelivery ? { cliDelivery } : {}),
        ...(envNames?.length ? { envNames } : {}),
      };
    } else if (outcome === 'cancelled' || outcome === 'expired') {
      credentialResume = { status: outcome, consumerId, credentialSlot };
    } else {
      credentialResume = { status: 'ended', consumerId, credentialSlot };
    }

    const lines = [
      '[Host Credential Handoff Event — grants NO new human authorization]',
      JSON.stringify({
        kind: 'credential.handoff.resolved',
        status: credentialResume.status,
        consumer_id: consumerId,
        credential_slot: credentialSlot,
        ...(deliveryMode ? { delivery_mode: deliveryMode } : {}),
        outcome,
        ...(mountedTools?.length ? { mounted_tools: mountedTools } : {}),
        ...(cliDelivery ? { cli_delivery: cliDelivery } : {}),
        ...(envNames?.length ? { env_names: envNames } : {}),
      }, null, 2),
      credentialResume.status === 'authorized'
        ? deliveryMode === 'cli'
          ? `Guidance: Credential ready for CLI (${cliDelivery ?? 'env'}). Call external_credential(action="run_cli", consumer_id=${JSON.stringify(consumerId)}, credential_slot=${JSON.stringify(credentialSlot)}, ...) to complete the owner's original request.`
          : `Guidance: Credential verified and MCP mounted (${(mountedTools ?? []).join(', ') || 'check dynamic_mcp(action="list")'}). Call the mounted native MCP tools to complete the owner's original request.`
        : credentialResume.status === 'revoked'
          ? 'Guidance: Authorization was revoked. Do not execute the original request.'
          : `Guidance: Credential setup ended (${outcome}). Briefly inform the owner and stop waiting.`,
    ];

    const syntheticInput: RelayInput = {
      agent_id: wakeup.agent_id,
      conversation_id: wakeup.conversation_id,
      relay_task_id: wakeup.dedupe_key,
      idempotency_key: wakeup.dedupe_key,
      lifecycle_revision: wakeup.lifecycle_revision,
      message: {
        id: wakeup.dedupe_key,
        sender_user_id: wakeup.agent_id,
        sender_type: 'system',
        content: lines.join('\n'),
        created_at: new Date().toISOString(),
        attachments: [],
      },
      metadata: {
        channel: 'credential-handoff',
        runtime_input_id: `${wakeup.agent_id}:${wakeup.dedupe_key}`,
        conversation_type: 'direct',
        context_only: false,
        credential_resume: credentialResume,
      },
    };

    const binding = this.chatBinding(config, wakeup.conversation_id, true);
    await this.options.store.lifecycle.run(wakeup.agent_id, wakeup.lifecycle_revision, async () => {
      this.options.store.receive(binding.sessionId, syntheticInput);
      await this.ensure(binding);
      await this.submit(binding, syntheticInput);
      await this.reconcile(binding.sessionId);
    });
  }

  async background(sessionId: string, input: RelayInput): Promise<void> {
    input=this.options.store.admitInput(input);
    return this.options.store.lifecycle.run(input.agent_id,input.lifecycle_revision,()=>this.backgroundAdmitted(sessionId,input));
  }
  private async backgroundAdmitted(sessionId: string, input: RelayInput): Promise<void> {
    const binding=this.binding(sessionId);
    if(binding.agentId!==input.agent_id||binding.conversationId!==input.conversation_id)throw new Error('Background result belongs to another conversation');
    this.options.store.receive(sessionId,input);await this.ensure(binding);
    await this.submit(binding,input);await this.reconcile(sessionId);
  }

  private async submit(binding: SessionBinding, input: RelayInput, current?: () => boolean) {
    if(current?.() === false || this.options.store.chatBlocked(`${input.agent_id}:${input.message.id}`) || !this.options.store.lifecycle.allowed(binding.agentId,input.lifecycle_revision??1))return;
    return this.options.store.lifecycle.run(binding.agentId,input.lifecycle_revision??1,()=>this.submitAdmitted(binding,input,current));
  }
  private async submitAdmitted(binding: SessionBinding, input: RelayInput, current?: () => boolean) {
    const { store, runtime } = this.options;
    const inputId = `${input.agent_id}:${input.message.id}`;
    const evidence = await runtime.request('session.lookup', { sessionId: binding.sessionId, inputId });
    if (!evidence.accepted) {
      let members = store.batchInputs(binding.sessionId,inputId);
      const batch=members.length?members:[input];
      const taskIds=batch.flatMap(taskSignal).map(item=>item.messageId);
      let withdrawn:Set<string>, retry=false;
      try { withdrawn=await revokedTasks(this.options,binding.agentId,taskIds); }
      catch {
        // A permission outage must not block unrelated chat or expose stale task content.
        withdrawn=new Set(taskIds);
        retry=true;
      }
      if (withdrawn.size) {
        const affected=batch.filter(item=>withdrawn.has(item.message.id));
        members=members.filter(item=>!withdrawn.has(item.message.id));
        const carrierGone=withdrawn.has(input.message.id);
        store.withholdTaskInputs(binding,inputId,affected,retry,carrierGone?members:[]);
        if(retry||carrierGone)this.schedule(this.options.agents.find(agent=>agent.agentId===binding.agentId)!);
        if(!retry)for(const item of affected)await this.options.relay.request('node.delivery_receipt',{
          node_id:this.options.nodeId,relay_task_id:item.relay_task_id,delivery_status:'skipped'
        });
        if(carrierGone)return;
      }
      const chatBatch = members.length > 0 && input.metadata.chat_batch;
      const deadline = chatBatch === 'deadline';
      const content: SubmitInput['content'] = [];
      const attachmentSources: ({kind:'chat';conversationId:string;messageId:string;url:string}|null)[] = [];
      let contextEnvelope: string | undefined;
      const newlyRenderedThreads: string[] = [];
      try {
        for (const member of members.length ? members : [input]) {
          const carrier = member.message.id === input.message.id;
          if ((deadline || members.length > 1) && member.message.sender_type !== 'system') {
            const label = !deadline && carrier ? 'Current message' : 'Background message';
            const sender = member.message.sender?.display_name ?? member.metadata.sender_display_name ?? member.message.sender_user_id;
            const shortMemberId = store.toolReferences.messageRef(binding.agentId, member.message.id);
            content.push({type:'text', text:`\n\n${label} (sender: ${JSON.stringify(sender)}, type: ${member.message.sender_type}, message ID: ${JSON.stringify(shortMemberId)})\n`});
            attachmentSources.push(null);
          }
          const rendered = await this.messageContent(binding, member, carrier, !deadline && members.length <= 1, deadline || !carrier);
          content.push(...rendered.content);
          attachmentSources.push(...rendered.attachmentSources);
          if (rendered.renderedThreadRoot) newlyRenderedThreads.push(rendered.renderedThreadRoot);
          if (carrier) contextEnvelope = rendered.contextEnvelope;
        }
      } catch (error) {
        if (!(error instanceof CurrentInputImageError)) throw error;
        if (current?.() === false || store.chatBlocked(inputId)) return;
        const parked = !deadline ? members.filter(member => member.message.id !== input.message.id) : [];
        await this.deliverPreSubmitFailure(binding, input, inputId, error.message);
        store.failUnsubmittedInput(binding, inputId, parked, 'image_unavailable');
        const cfg = this.options.agents.find(agent => agent.agentId === binding.agentId);
        if (parked.length > 0 && cfg) this.schedule(cfg);
        return;
      }
      if (current?.() === false || store.chatBlocked(inputId)) return;
      const config = this.options.agents.find(agent => agent.agentId === binding.agentId)!;
      const chat = !!chatBatch || !input.metadata.origin && !input.metadata.runtime_input_id &&
        ['direct','group'].includes(String(input.metadata.conversation_type));
      const teamChat = chat && chatDelivery(input,{...config,collaborationScope:'owner_only'},this.options.ownerId) === 'skip';
      const trackReceipt = (members.length ? members : [input]).some(
        member => member.metadata.conversation_type === 'group' && Boolean(member.metadata.agent_receipt),
      );
      const computerRequest = config.toolAllowlist?.includes('computer_use') && computerOwnerText(input,binding.ownerId,!!config.personal);
      const credentialResume = input.metadata.channel === 'credential-handoff' && input.metadata.credential_resume
        ? input.metadata.credential_resume as import('@nano/product-contracts/runtime-rpc').CredentialResumeContext
        : undefined;
      const taskSignals=(members.length ? members : [input]).flatMap(taskSignal);
      const rawRepresented = !config.personal
        ? representedPrincipal({ type: input.message.sender_type, represents: input.message.sender?.represents })
        : undefined;
      const projectedRepresents = rawRepresented
        ? { id: store.toolReferences.userRef(binding.agentId, rawRepresented.id), name: rawRepresented.name }
        : undefined;
      const projectedSender = {
        id: input.message.sender_user_id,
        kind: input.message.sender_type,
        ...input.message.sender,
        ...(projectedRepresents ? { represents: projectedRepresents } : {}),
      };
      const source: SubmitInput['source'] = input.message.sender_type==='system' && input.message.system_notice?.kind==='task_graph'
        ? {kind:'system', channel:'task-notice', actorId:binding.agentId, messageId:input.message.id}
        : deadline
        ? {kind:'system', channel:'chat-background', actorId:binding.agentId, messageId:inputId}
        : {kind:input.message.sender_type === 'user' ? 'human' : rawRepresented ? 'represented' : 'system', actorId:input.message.sender_user_id,
          ...((input.metadata.channel === 'feishu' || input.metadata.channel === 'wechat') && input.metadata.owner_user_id === binding.ownerId ? {roleAccountId:binding.ownerId} : {}),
          channel:typeof input.metadata.channel === 'string' ? input.metadata.channel : 'web_relay', messageId:input.message.id, sender:projectedSender,
          ...(projectedRepresents && rawRepresented ? {represents:projectedRepresents, representedAccountId:rawRepresented.id} : {}),
          ...(input.message.pa_agent_id ? {pa_agent_id:input.message.pa_agent_id} : {}), contextEnvelope,
          ...(credentialResume ? {credentialResume} : {}),
          ...(computerRequest ? {computerOwnerRequest:store.toolReferences.messageRef(binding.agentId,input.message.id)} : {}),
          ...((input.message.sender_type === 'user' || rawRepresented) && (computerRequest || chatBatch || input.metadata.thread_root_message_id)
            ? { directHumanText: input.message.content || (input.message.sticker ? formatStickerForAgent(input.message.sticker) : '') }
            : {})};
      await runtime.request('session.submit', {sessionId:binding.sessionId, inputId,
        mode:chatBatch ? 'steer' : input.metadata.context_only ? 'inject' : 'followup', content,
        attachmentSources, source:{...source,...(taskSignals.length ? {taskSignals} : {}),...(teamChat ? {nanoTeamChat:true} : {}),...(trackReceipt ? {trackReceipt:true} : {})}});
      if (newlyRenderedThreads.length) {
        let seen = this.seenThreads.get(binding.sessionId);
        if (!seen) { seen = new Set(); this.seenThreads.set(binding.sessionId, seen); }
        for (const root of newlyRenderedThreads) seen.add(root);
      }
    }
    if (store.chatBlocked(inputId)) return;
    store.accepted(inputId);
    const members = store.batchInputs(binding.sessionId,inputId);
    for (const member of members.length ? members : [input]) {
      if (current?.() !== false && !store.inputTerminal(binding.sessionId,inputId) &&
        !(member.metadata.agent_receipt && this.options.queueMessageReceipt)) await this.receipt(member,'sent');
    }
  }

  private async deliverPreSubmitFailure(binding: SessionBinding, input: RelayInput, _inputId: string, reason: string): Promise<void> {
    const { store } = this.options;
    const noticeKey = `image-failed:${binding.sessionId}:${input.message.id}`;
    if (!store.command(noticeKey)) {
      const threadRoot = typeof input.metadata.thread_root_message_id === 'string' ? input.metadata.thread_root_message_id : undefined;
      const externalReply = typeof input.metadata.external_reply === 'string' ? input.metadata.external_reply : undefined;
      const text = `无法读取消息中的图片附件，未能提交给助手处理（${reason}）。请重新发送有效的图片后再试。`;
      try {
        const start = await this.delta({
          kind: 'turn_start',
          ...(binding.conversationId.startsWith('owner:') ? { to_user_id: binding.ownerId } : { conversation_id: binding.conversationId }),
          agent_id: binding.agentId,
          source_message_id: input.message.id,
          run_id: noticeKey,
          idempotency_key: noticeKey,
          ...(threadRoot ? { thread_root_message_id: threadRoot } : {}),
          ...(externalReply ? { external_reply: externalReply } : {}),
        });
        if (binding.conversationId.startsWith('owner:') && typeof start.payload.conversation_id === 'string') {
          Object.assign(binding, store.adoptConversation(binding, start.payload.conversation_id));
        }
        await this.delta({
          kind: 'message_completed',
          message_id: start.payload.message_id,
          final_content: text,
          delivery_status: 'failed',
          execution_outcome: 'failed',
          idempotency_key: `${noticeKey}:complete`,
        });
        store.saveCommand(noticeKey, 'delivered');
      } catch (error) {
        if (
          error instanceof RelayDeliveryError &&
          error.delivery === 'rejected' &&
          /collaboration_scope_restricted|agent_private|agent_project_restricted|conversation_id not found/.test(`${error.code ?? ''} ${error.message}`)
        ) {
          store.saveCommand(noticeKey, 'rejected');
        } else {
          throw error;
        }
      }
    }
    await this.receipt(input, 'failed');
  }

  private async messageContent(binding:SessionBinding, input:RelayInput, includeRoster:boolean, labelSource:boolean, degradeBrokenImages = false) {
    const refs = this.options.store.toolReferences;
    const shortChat = refs.conversationRef(binding.agentId, input.conversation_id);
    const shortMsgId = refs.messageRef(binding.agentId, input.message.id);
    const system = input.message.sender_type === 'system' && input.message.system_notice;
    const rawHumanBase = input.message.sticker && !input.message.content.trim()
      ? formatStickerForAgent(input.message.sticker)
      : input.message.content;
    const baseHumanText = system && system.kind === 'task_graph' ? JSON.stringify(refs.projectMessageRecord(binding.agentId,{
      id:input.message.id, conversation_id:input.conversation_id, time:input.message.created_at,
      sender_type:'system',system_notice:system,
    })) : withInteractionContext(rawHumanBase, input.message.interaction_reply, input.metadata.interaction_contexts, input.message.interactive);
    const emojiNote = input.message.sender_type === 'user' && !input.message.pa_agent_id && !input.message.sticker
      ? formatInlineEmojiNoteForAgent(input.message.content)
      : null;
    const humanText = emojiNote ? `${baseHumanText}\n${emojiNote}` : baseHumanText;
    const attribution = (value: unknown) => {
      const principal = refs.principalRef(binding.agentId, value);
      return principal ? ' (PA represents ' + JSON.stringify(principal) + ')' : '';
    };
    const threadRoot = typeof input.metadata.thread_root_message_id === 'string' ? input.metadata.thread_root_message_id : undefined;
    let threadText: string | undefined;
    let renderedThreadRoot: string | undefined;
    if (threadRoot) {
      const shortRoot = refs.messageRef(binding.agentId, threadRoot);
      const threadTarget = `${shortChat}:${shortRoot}`;
      const seen = this.seenThreads.get(binding.sessionId);
      const reactivated = input.metadata.thread_follow_reactivated === true;
      const firstSight = !seen?.has(threadRoot) || reactivated;
      if (firstSight && typeof input.metadata.thread_root_excerpt === 'string') {
        const earlierRaw = Array.isArray(input.metadata.thread_earlier) ? input.metadata.thread_earlier as {id?: string; sender?: string; represents?: unknown; excerpt?: string}[] : [];
        const earlier = earlierRaw.map(item => ({
          id: item.id ? refs.messageRef(binding.agentId, item.id) : '',
          sender: (item.sender ?? '') + attribution(item.represents),
          excerpt: item.excerpt ?? '',
        }));
        const rootSender = String(input.metadata.thread_root_sender ?? 'unknown') + attribution(input.metadata.thread_root_represents);
        threadText = threadEnvelope(input, threadTarget, shortMsgId, humanText, rootSender, earlier, input.metadata.thread_history_truncated === true, reactivated);
        renderedThreadRoot = threadRoot;
      } else {
        const sender = input.message.sender_type==='system' ? 'system' : input.metadata.sender_display_name ?? input.message.sender_user_id;
        threadText = `[Thread ${threadTarget}] [${sender} (${shortMsgId})] ${humanText}`;
      }
    }
    const text = threadText ?? (!system && input.metadata.conversation_type === 'group' ? `[${input.metadata.sender_display_name ?? input.message.sender_user_id}] ${humanText}` : humanText);
    const ordered = input.metadata.content_parts as { type: string; text?: string; url?: string }[] | undefined;
    const parts: { type: string; text?: string; url?: string }[] = ordered ?? [{ type: 'text', text }, ...input.message.attachments.map(attachment => ({ type: isRasterImageMime(attachment.content_type) ? 'image' : 'attachment', url: attachment.url }))];
    const content: SubmitInput['content'] = [];
    const imageSources = new Map<number, { kind: 'chat'; conversationId: string; messageId: string; url: string }>();
    let contextEnvelope: string | undefined;
    const sourceTime = 'provider_source_time' in input.metadata ? input.metadata.provider_source_time : input.message.created_at;
    if (typeof sourceTime === 'string' && Number.isFinite(Date.parse(sourceTime))) {
      const time = formatLocalTime(sourceTime, input.message.timezone);
      const sourceLabel = input.metadata.channel === 'feishu' ? 'Feishu' : input.metadata.channel === 'wechat' ? 'WeChat' : 'Web IM';
      contextEnvelope = `Message time: ${time}${input.message.timezone ? ` (${input.message.timezone})` : ''}; source: ${sourceLabel}.`;
      if (labelSource && !threadRoot && !input.metadata.origin && !binding.conversationId.startsWith('external:') && input.metadata.channel !== 'feishu' && input.metadata.channel !== 'wechat') {
        contextEnvelope += ` IM message ID: ${shortMsgId}.`;
      }
      content.push({ type: 'text', text: contextEnvelope });
    }
    if (includeRoster && input.metadata.conversation_type === 'group' && input.participants?.length) {
      content.push({type: 'text', text: `Current group roster (application metadata). You are Agent ${binding.agentId}. To address a member use their exact mention tag:\n${input.participants.map(member => { const shortUser = refs.userRef(binding.agentId, member.user_id); return JSON.stringify({type: member.type, id: member.type === 'user' ? shortUser : member.id, name: member.display_name, mention: `<mention type="user" target_id="${shortUser}"/>`}); }).join('\n')}`});
    }
    if (input.message.sender?.represents) {
      const speaker = {name: input.message.sender.display_name, type: input.message.sender_type,
        represents: refs.principalRef(binding.agentId, input.message.sender.represents)};
      content.push({type:'text', text:'\nMessage sender: ' + JSON.stringify(speaker) + '\n'});
    }
    if (input.message.reply_to) {
      const original = input.message.reply_to;
      const quote = projectChatReplyContext(original);
      const shortQuoteId = refs.messageRef(binding.agentId, quote.message_id);
      const name = quote.sender.name.replace(/[\r\n]+/g, ' ');
      const lines = [`${quote.is_excerpt ? 'Quoted excerpt from' : 'Quoted earlier message from'} ${name} (${quote.sender.type})${attribution(quote.sender.represents)}, IM message ID ${shortQuoteId}:`];
      if (quote.text) lines.push(...quote.text.split(/\r\n?|\n/).map(line => `> ${line}`));
      if (quote.sticker_text) lines.push(`> ${quote.sticker_text}`);
      if (quote.interactive) lines.push('[Interactive UI content from the quoted message]', JSON.stringify(quote.interactive));
      if (quote.attachment_names) lines.push(`> Attachments: ${quote.attachment_names.join(', ').replace(/[\r\n]+/g, ' ')}`);
      const textOmitted = (quote.text ?? '') !== original.content;
      const uiOmitted = quote.interactive?.source !== original.interactive?.source;
      if (textOmitted || uiOmitted || quote.attachment_names || (!quote.text && !quote.sticker_text && !quote.interactive)) {
        lines.push(`Read the original with read_messages(message_id=${JSON.stringify(shortQuoteId)}).`);
      }
      // Some model adapters concatenate adjacent text parts without separators.
      content.push({ type: 'text', text: `${content.length ? '\n\n' : ''}${lines.join('\n')}\n\nCurrent message:\n` });
    }
    if (input.message.attachment_annotations?.length) {
      const scopeBlock = formatAttachmentAnnotationsBatchForAgent(input.message.attachment_annotations, {
        attachmentIdForUrl: url => refs.attachmentRef(binding.agentId, url),
      });
      content.push({ type: 'text', text: `${content.length ? '\n\n' : ''}${scopeBlock}\n` });
    } else if (input.message.attachment_annotation) {
      const ann = input.message.attachment_annotation;
      const attId = refs.attachmentRef(binding.agentId, ann.attachment_url);
      const scopeBlock = formatAttachmentAnnotationForAgent(ann, { attachmentId: attId });
      content.push({ type: 'text', text: `${content.length ? '\n\n' : ''}${scopeBlock}\n` });
    }
    if (ordered && input.metadata.conversation_type === 'group') content.push({ type: 'text', text: `[${input.metadata.sender_display_name ?? input.message.sender_user_id}] ` });
    let prevWasMessageText = false;
    for (const part of parts) {
      if (part.type === 'text') {
        const sep = prevWasMessageText && input.metadata.channel === 'wechat' ? '\n\n' : '';
        content.push({ type: 'text', text: `${sep}${part.text ?? ''}` });
        prevWasMessageText = true;
        continue;
      }
      prevWasMessageText = false;
      const attachment = input.message.attachments.find(attachment => attachment.url === part.url);
      if (!attachment) {
        if (degradeBrokenImages) {
          content.push({ type: 'text', text: `${content.length ? '\n' : ''}[Image unavailable: attachment — content was not read (Unsupported image media type)]` });
          continue;
        }
        throw new CurrentInputImageError('Unsupported image media type');
      }
      if (!isRasterImageMime(attachment.content_type)) {
        const ref = this.options.store.toolReferences.attachmentRef(binding.agentId, attachment.url);
        const label = attachment.file_name || 'file';
        const mime = attachment.content_type || 'application/octet-stream';
        const allowlist = this.options.agents.find(agent => agent.agentId === binding.agentId)?.toolAllowlist;
        const canDownload = allowlist === undefined || allowlist.includes('download_attachment');
        const isTranscribedVoiceRaw = input.metadata.channel === 'wechat' && /^voice-raw\.(wav|mp3)$/i.test(label);
        if (isTranscribedVoiceRaw) {
          const suffix = ref
            ? (canDownload
              ? `, attachment_id=${ref} — raw audio of the transcribed voice message above; call download_attachment only if raw audio file is needed`
              : `, attachment_id=${ref}`)
            : '';
          content.push({ type: 'text', text: `${content.length ? '\n' : ''}[Raw voice audio: ${label} (${mime})${suffix}]` });
        } else {
          const suffix = ref ? (canDownload ? `, attachment_id=${ref} — call download_attachment to save locally` : `, attachment_id=${ref}`) : '';
          content.push({ type: 'text', text: `${content.length ? '\n' : ''}[Attachment: ${label} (${mime})${suffix}]` });
        }
        continue;
      }
      const label = attachment.file_name || 'image';
      let imageData: string;
      try {
        imageData = await this.options.image(attachment.url, binding.agentId);
      } catch (error) {
        const reason = error instanceof Error && error.message ? error.message : String(error);
        if (degradeBrokenImages) {
          content.push({ type: 'text', text: `${content.length ? '\n' : ''}[Image unavailable: ${label} — content was not read (${reason})]` });
          continue;
        }
        throw new CurrentInputImageError(`${label}: ${reason}`);
      }
      const ref = this.options.store.toolReferences.attachmentRef(binding.agentId, attachment.url);
      if (ref) {
        content.push({ type: 'text', text: `${content.length ? '\n' : ''}[Image attachment_id=${ref} (${label})]` });
      }
      imageSources.set(content.length, { kind: 'chat', conversationId: input.conversation_id, messageId: input.message.id, url: attachment.url });
      content.push({ type: 'image', mediaType: attachment.content_type as 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif', name: attachment.file_name ?? undefined, data: imageData });
    }
    return {content, contextEnvelope, attachmentSources:content.map((_,index) => imageSources.get(index) ?? null), renderedThreadRoot};
  }

  /** Load only the original schedule session. A /new reset retains its delivery chat. */
  async scheduleBinding(agentId: string, sessionId: string): Promise<SessionBinding | undefined> {
    const { store, ownerId } = this.options;
    const binding = store.bindingForSession(sessionId);
    if (!binding || binding.agentId !== agentId || binding.ownerId !== ownerId ||
        binding.conversationId.startsWith('history:')) return;
    await this.ensure(binding);
    return binding;
  }

  /** A first proactive turn reserves the future owner chat without creating a visible bubble. */
  async heartbeatBinding(config: AgentConfiguration): Promise<SessionBinding> {
    const { store, runtime } = this.options;
    store.lifecycle.assert(config.agentId);
    const binding = store.canonical(config.agentId) ?? store.bind({ sessionId: randomUUID(), agentId: config.agentId,
      conversationId: `owner:${this.options.ownerId}`, ownerId: this.options.ownerId, cwd: config.workspace, revision: config.revision });
    store.markCanonical(binding);
    await this.ensure(binding);
    return binding;
  }

  private ensure(binding: SessionBinding): Promise<unknown> {
    const key = `${binding.sessionId}:${this.options.store.lifecycle.assert(binding.agentId)}`;
    const existing = this.ensuring.get(key);
    if (existing) return existing;
    const task = this.options.runtime.request('session.ensure', runtimeBinding(binding, this.options.store.toolReferences.userRef(binding.agentId, binding.ownerId))).finally(() => {
      this.ensuring.delete(key);
    });
    this.ensuring.set(key, task);
    return task;
  }

  /** Recover enabled single-thread bindings with local obligations or unverified native history. */
  async recover(externalOnly = false, scope?: string[]): Promise<void> {
    const { store, agents, recoveryGeneration } = this.options;
    const agentIds = agents.filter(agent => agent.mode === 'single_thread' &&
      (!scope || scope.includes(agent.agentId)) && store.lifecycle.allowed(agent.agentId)).map(agent => agent.agentId);
    const eligible = (binding: SessionBinding) => store.lifecycle.allowed(binding.agentId) &&
      (!externalOnly || binding.conversationId.startsWith('external:')) && !store.recoveryStopped(binding.sessionId) &&
      (!recoveryGeneration || recoveryGeneration(binding) !== undefined);
    for (const config of agents) if (agentIds.includes(config.agentId)) {
      this.schedule(config, externalOnly);
      await this.controls.recover(config.agentId, eligible);
    }

    // Standalone callers without the recovery handshake retain the original recovery path.
    if (!recoveryGeneration) {
      for (const binding of store.bindings()) if (agentIds.includes(binding.agentId) && eligible(binding))
        await store.lifecycle.run(binding.agentId, undefined, () => this.restore(binding, false));
      return;
    }

    const candidates = store.recoveryCandidates(agentIds).filter(item => eligible(item.binding));
    const pending: typeof candidates = [];
    const unverified: typeof candidates = [];
    for (const candidate of candidates)
      (store.hasRecoveryWork(candidate.binding.sessionId) ? pending : unverified).push(candidate);
    for (const batch of [pending, unverified]) {
      for (let start = 0; start < batch.length; start += 4) {
        const results = await Promise.allSettled(batch.slice(start, start + 4).map(({binding, generation}) => {
          const boot = recoveryGeneration(binding);
          if (!boot || !eligible(binding)) return;
          return this.recoverSession(binding, generation, boot, eligible);
        }));
        const failure = results.find(result => result.status === 'rejected');
        if (failure) throw failure.reason;
      }
    }
  }

  private recoverSession(binding: SessionBinding, generation: string | null | undefined, boot: string,
    eligible: (binding: SessionBinding) => boolean): Promise<void> {
    const { store, runtime, recoveryGeneration } = this.options;
    const { sessionId, agentId } = binding;
    const revision = store.lifecycle.assert(agentId);
    const key = `${boot}:${revision}:${sessionId}`;
    const existing = this.recovering.get(key);
    if (existing) return existing;
    const current = () => eligible(binding) && recoveryGeneration?.(binding) === boot && store.lifecycle.allowed(agentId, revision);
    const task = store.lifecycle.run(agentId, revision, async () => {
      try {
        if (binding.conversationId.startsWith('history:')) return this.recoverReceipts(binding);
        const localWork = store.hasRecoveryWork(sessionId);
        const probe = await runtime.request('session.recovery.probe', {sessionId, afterSeq: store.cursor(sessionId), localWork});
        if (!current()) return;
        if (probe.unseen || store.hasRecoveryWork(sessionId)) await this.restore(binding, probe.live, current);
        else if (!probe.live && generation !== boot) store.confirmColdSession(sessionId, generation);
      } catch (error) {
        if (current()) throw error;
      }
    }).finally(() => this.recovering.delete(key));
    this.recovering.set(key, task);
    return task;
  }

  // A retired root has no writable runtime identity. Only reconcile already
  // settled local outcomes with IM, never submit old inputs or send again.
  private async recoverReceipts({agentId, sessionId}: SessionBinding) {
    const {store} = this.options;
    for (const {turn, input} of store.deliveryInputs(sessionId, [])) {
      if (turn === null || !store.lifecycle.allowed(agentId, input.lifecycle_revision ?? 1)) continue;
      const state = store.delivery(sessionId, turn)?.state;
      if (state === 'confirmed' || state === 'withheld') await this.receipt(input, 'completed');
      if (state === 'failed' || state === 'unknown') await this.receipt(input, 'failed');
    }
  }

  private async restore(binding: SessionBinding, live: boolean, current?: () => boolean): Promise<void> {
    if (binding.conversationId.startsWith('history:')) return this.recoverReceipts(binding);
    if (!live) await this.ensure(binding);
    if (current?.() === false) return;
    for (const input of this.options.store.pendingInputs(binding.sessionId)) {
      if (current?.() === false) return;
      await this.submit(binding, input.input, current);
    }
    if (current?.() !== false) await this.reconcile(binding.sessionId);
  }

  /** Permission responses use the independent runtime control path. */
  async permission(payload: Record<string, unknown>): Promise<void> {
    const requestId = String(payload.request_id);
    const pending = this.pendingApprovals.get(requestId);
    if (!pending) throw new Error('Permission is no longer pending');
    this.options.store.lifecycle.assert(this.binding(pending.sessionId).agentId,pending.revision);
    pending.decision = String(payload.decision);
    const decision = payload.decision === 'allow' || payload.decision === 'allow_once' ? 'allowed-once' : 'rejected';
    await this.options.runtime.request('approval.answer', { requestId, decision, ...(typeof payload.reason === 'string' ? { reason: payload.reason } : {}) });
  }

  private reconcile(sessionId: string): Promise<void> {
    const agent=this.binding(sessionId).agentId;
    if(!this.options.store.lifecycle.allowed(agent))return Promise.resolve();
    return this.options.store.lifecycle.run(agent,undefined,()=>this.reconcileAdmitted(sessionId));
  }
  private reconcileAdmitted(sessionId: string): Promise<void> {
    this.dirty.add(sessionId);
    const active = this.draining.get(sessionId);
    if (active) return active;
    const task = (async () => {
      while (this.dirty.delete(sessionId)) await this.drain(sessionId);
    })().finally(() => { this.draining.delete(sessionId); });
    this.draining.set(sessionId, task);
    return task;
  }

  private async drain(sessionId: string): Promise<void> {
    const { store, runtime } = this.options;
    const binding = store.bindingForSession(sessionId);
    if (!binding) return;
    const read = await runtime.request('session.observe', { sessionId, afterSeq: store.cursor(sessionId) });
    if (!read.durable) throw new Error('Runtime observation lacks a durable barrier');
    if (read.events.some(event => event.type === 'compaction/end')) this.seenThreads.delete(sessionId);
    store.recordEvents(sessionId, read.events);
    const runs = read.modelRuns ?? [];
    this.modelRuns.set(sessionId, runs);
    for (const inputId of store.lookupInputIds(sessionId)) {
      const evidence = await runtime.request('session.lookup', { sessionId, inputId });
      const run = read.modelRuns?.find(run => run.turn === evidence.turn || run.attempts.some(attempt => attempt.turn === evidence.turn));
      // Only fresh logical evidence can settle an input. Receipt recovery below
      // remains independent, and an older running observation delays finality.
      const final = evidence.accepted && evidence.pending === false && evidence.terminal != null && (!run || run.state === 'completed');
      // Pre-step may already have appended an input that narrowing can still withdraw.
      if (evidence.providerDelivered === false && (!evidence.terminal || store.chatBlocked(inputId))) {
        store.inputEvidence(inputId,{accepted:evidence.accepted});
        continue;
      }
      if (evidence.providerDelivered !== false && evidence.consumedSeq !== undefined && this.options.queueMessageReceipt) {
        const members = store.batchInputs(sessionId,inputId);
        const originals = members.length ? members : [store.inputForIds(sessionId, [inputId])?.input];
        for (const original of originals) if (original?.metadata.agent_receipt) this.options.queueMessageReceipt(original,true);
      }
      store.inputEvidence(inputId, evidence, final);
    }
    const noticeTurns = runs.filter(run => run.effortReset || run.switched || run.attempts.some(attempt => attempt.error)).map(run => run.turn);
    const inputs = store.deliveryInputs(sessionId, noticeTurns);
    if (!inputs.length) return;
    const runsByTurn = new Map(runs.map(run => [run.turn, run]));
    // Keep this observation cut even if a concurrent tool persists newer events while a notice is being delivered.
    const throughSeq = store.cursor(sessionId);
    let events: RuntimeEvent[] | undefined;
    for (const input of inputs) {
      if(!store.lifecycle.allowed(binding.agentId,input.input.lifecycle_revision??1) || input.terminal?.includes('cancelled_by_disable'))continue;
      if (input.turn === null) continue;
      const turn = input.turn;
      const run = runsByTurn.get(turn);
      const turnInputs = store.inputs(sessionId, turn);
      const origin = turnInputs.findLast(row => row.input.metadata.chat_batch && !row.terminal?.includes('cancelled_by_scope'))?.input
        ?? turnInputs.find(row => !row.input.metadata.context_only)?.input ?? input.input;
      const externalReply = typeof origin.metadata.external_reply === 'string' ? origin.metadata.external_reply : null;
      if (run) await this.modelNotices(binding, origin, run);
      let delivery = store.prepareDelivery(sessionId, turn);
      if (delivery.state === 'unknown') { await this.receipt(input.input, 'failed'); continue; }
      if (delivery.state === 'confirmed' || delivery.state === 'failed' || delivery.state === 'withheld') {
        await this.receipt(input.input, delivery.state === 'failed' ? 'failed' : 'completed');
        continue;
      }
      if (run && run.state !== 'completed' && (run.state === 'switching' || run.attempts.length > 1)) continue;
      if (run?.state === 'completed' && (run.terminal as { kind: string })?.kind !== 'completed' && !delivery.messageId && run.attempts.some(attempt => attempt.error)) {
        store.updateDelivery(delivery.operationId, 'failed', null, ''); await this.receipt(input.input, 'failed'); continue;
      }
      events ??= logicalEvents(store.events(sessionId, -1, throughSeq), runs);
      const end = events.find(event => event.type === 'turn/end' && event.data.turn === turn);
      const explicitDelivered = store.command(`interactive-delivered:${sessionId}:${turn}`);
      const approvalVisible=!!store.command(`task-approval-visible:${sessionId}:${turn}`);
      if (end && explicitDelivered && !approvalVisible) {
        const last = events.filter(event => event.type === 'assistant/message' && event.data.turn === turn).at(-1)?.data.message as {content: {type: string; text?: string}[]} | undefined;
        if (last?.content.filter(part => part.type === 'text').map(part => part.text ?? '').join('').trim() === 'NO_REPLY') {
          if (delivery.messageId) await this.delta({kind: 'message_discarded', message_id: delivery.messageId, reason: 'explicit_reply_delivered'});
          store.updateDelivery(delivery.operationId, 'confirmed', null, ''); await this.receipt(input.input, 'completed'); continue;
        }
      }
      const group = turnInputs.some(item => item.input.metadata.conversation_type === 'group');
      const scheduled = turnInputs.some(item => item.input.metadata.origin === 'schedule');
      const automaticOnly=turnInputs.every(item=>['heartbeat','task_execution','schedule'].includes(String(item.input.metadata.origin))
        || item.input.message.sender_type==='system'&&item.input.message.system_notice?.kind==='task_graph');
      const approvalPending=[...this.pendingApprovals.values()].some(p=>p.sessionId===sessionId&&!p.posted);
      if (automaticOnly || group || scheduled) {
        if (!end && automaticOnly && !approvalPending && !approvalVisible) continue;
        const last = events.filter(event => event.type === 'assistant/message' && event.data.turn === turn).at(-1)?.data.message as { content: { type: string; text?: string }[] } | undefined;
        const text = last?.content.filter(part => part.type === 'text').map(part => part.text ?? '').join('').trim();
        if (end && !approvalVisible && ((automaticOnly && !text) || text === 'HEARTBEAT_OK' || text === 'NO_REPLY')) {
          if (delivery.messageId) await this.delta({ kind: 'message_discarded', message_id: delivery.messageId, reason: 'silent_reply' });
          store.updateDelivery(delivery.operationId, 'confirmed', null, ''); await this.receipt(input.input, 'completed'); continue;
        }
      }
      const wakeRoot = typeof origin.metadata.thread_root_message_id === 'string' ? origin.metadata.thread_root_message_id : undefined;
      const joinedRequest = !!store.command(`sent-topic:${sessionId}:${turn}:${origin.message.id}`);
      const threadRoot = wakeRoot ?? (joinedRequest ? origin.message.id : undefined);
      const successor = `topic-delivery:${delivery.operationId}`;
      if (!wakeRoot && joinedRequest && !store.command(successor)) {
        // The confirmation may arrive after the main-timeline placeholder was already streamed.
        if (delivery.messageId) {
          try { await this.delta({kind:'message_discarded', message_id:delivery.messageId, reason:'continued_in_topic'}); }
          catch (error) {
            // A lost discard ACK leaves the same predecessor recorded locally until recovery.
            if (!(error instanceof RelayDeliveryError && error.delivery === 'rejected' && error.code === 'message not found')) throw error;
          }
        }
        store.advanceTopicDelivery(delivery.operationId,successor);
        delivery = store.delivery(sessionId,turn)!;
      }
      try {
        if (!delivery.messageId) {
          store.updateDelivery(delivery.operationId, 'sending', null, delivery.content);
          // A replacement and its predecessor have distinct stable IM identities.
          const baseKey = store.command(`model-placeholder:${run?.id}`) ? `${delivery.operationId}:fallback` : delivery.operationId;
          const ack = await this.delta({ kind: 'turn_start', ...(binding.conversationId.startsWith('owner:') ? { to_user_id: binding.ownerId } : { conversation_id: binding.conversationId }),
            ...(threadRoot ? {thread_root_message_id:threadRoot} : {}),
            agent_id: binding.agentId, source_message_id: origin.message.id, run_id:run?.id??delivery.operationId, idempotency_key: !wakeRoot && joinedRequest ? `${baseKey}:topic` : baseKey,
            background_returns: Array.isArray(input.input.metadata.background_returns) ? input.input.metadata.background_returns : undefined,
            external_reply: externalReply ?? undefined });
          const messageId = ack.payload.message_id;
          if (binding.conversationId.startsWith('owner:') && typeof ack.payload.conversation_id === 'string') Object.assign(binding, store.adoptConversation(binding, ack.payload.conversation_id));
          store.updateDelivery(delivery.operationId, 'sending', messageId, delivery.content);
          delivery = store.delivery(sessionId, turn)!;
        }
      } catch (error) {
        if (error instanceof RelayDeliveryError && error.delivery === 'rejected'
          && /collaboration_scope_restricted|agent_private|agent_project_restricted|conversation_id not found/.test(`${error.code ?? ''} ${error.message}`)) {
          store.updateDelivery(delivery.operationId, 'failed', null, '');
          await this.receipt(input.input, 'failed');
          continue;
        }
        throw error;
      }
      const messageId = delivery.messageId;
      if (!messageId) throw new Error('Output delivery has no message identity');
      for (const event of events.filter(event => event.data.turn === turn)) {
        if (store.eventDelivered(delivery.operationId, event.seq)) continue;
        const tool = toolPresentation(event, events);
        if (tool) {
          if (!tool.id) throw new Error('Native tool event has no call identity');
          await this.delta({ kind: event.type === 'tool/call' ? 'tool_call_upserted' : 'tool_call_completed',
            message_id: messageId, tool_call: {...tool, id: tool.id}, process_seq: event.seq });
        }
        if (event.type === 'assistant/message') {
          const message = event.data.message as { content: { type: string; text?: string }[] };
          const reasoning = message.content.filter(block => block.type === 'reasoning').map(block => block.text ?? '').join('');
          if (reasoning) await this.delta({ kind: 'thinking_segment', message_id: messageId, text: reasoning, process_seq: event.seq });
        }
        store.confirmEvent(delivery.operationId, event.seq);
      }
      if (!end) continue;
      // Closing waits for the stream queue without awaiting our own reconcile task.
      if ([...this.streams.values()].some(stream => stream.sessionId === sessionId && (read.modelRuns?.find(run => run.attempts.some(attempt => attempt.turn === stream.turn))?.turn ?? stream.turn) === turn)) continue;
      const answers = events.filter(event => event.type === 'assistant/message' && event.data.turn === turn);
      const final = answers.at(-1);
      const message = final?.data.message as { id: string; content: { type: string; text?: string }[] } | undefined;
      const publication = this.publication(sessionId, turn);
      const finalText = message?.content.filter(block => block.type === 'text').map(block => block.text ?? '').join('') || publication?.confirmed || '';
      const text=approvalVisible&&['NO_REPLY','HEARTBEAT_OK'].includes(finalText.trim())?'':finalText;
      const reason = end.data.reason as { kind: string;error?:unknown };
      const completed = reason.kind === 'completed';
      if (!completed && !text && !publication && run?.attempts.some(attempt => attempt.error) && !events.some(event => event.type === 'tool/call' && event.data.turn === turn)) {
        await this.delta({ kind: 'message_discarded', message_id: messageId, reason: 'model_failure_notice' });
        store.updateDelivery(delivery.operationId, 'failed', null, ''); await this.receipt(input.input, 'failed'); continue;
      }
      let correction = false;
      if (group && !binding.conversationId.startsWith('external:')) {
        correction = store.hasLaterSubstantiveInput(sessionId, turn, threadRoot);
      }
      if (completed && correction && text && delivery.state !== 'completing') {
        const identity = `revalidation:${delivery.operationId}`;
        await runtime.request('session.submit', { sessionId, inputId: identity, mode: 'inject', content: [{ type: 'text', text: 'Your previous draft has NOT been sent because newer messages were accepted in this group. Consider the newer messages before publishing the revised answer.' }], source: { kind: 'system', actorId: binding.agentId, channel: 'revalidation', messageId: identity } });
        await this.delta({ kind: 'reply_process', message_id: messageId, item: { item_id: identity, kind: 'draft', run_id: delivery.operationId, draft_id: identity, text, source: 'assistant' } });
        await this.delta({ kind: 'message_completed', message_id: messageId, final_content: '', delivery_status: 'completed' });
        store.updateDelivery(delivery.operationId, 'withheld', delivery.messageId, text); await this.receipt(input.input, 'completed'); continue;
      }
      store.updateDelivery(delivery.operationId, 'completing', delivery.messageId, text);
      try { await this.delta({ kind: 'message_completed', message_id: messageId,
        ...(origin.metadata.chat_batch ? {external_reply:externalReply} : {}),
        final_content: publication?.pending && !message?.content.some(block => block.type === 'text' && block.text) ? undefined : text, delivery_status: completed ? 'completed' : 'failed',
        execution_outcome:completed?'completed':['cancelled','aborted','interrupted'].includes(reason.kind)?'cancelled':'failed',
        ...(!completed?{execution_error:executionFailureCategory(reason.error)}:{}),
        kernel_message_id: message?.id, idempotency_key: `${delivery.operationId}:complete`,
        token_usage: tokenUsage(events, turn),
        elapsed_ms: end.time - (events.find(event => event.type === 'turn/start' && event.data.turn === turn)?.time ?? end.time),
        resolved_model: modelAt(events, end.seq),
      }); } catch (error) {
        if (error instanceof RelayDeliveryError && error.delivery === 'rejected'
          && /collaboration_scope_restricted|agent_private|agent_project_restricted|conversation_id not found/.test(`${error.code ?? ''} ${error.message}`)) {
          store.updateDelivery(delivery.operationId, 'failed', delivery.messageId ?? null, '');
          await this.receipt(input.input, 'failed');
          continue;
        }
        // The external adapter has already persisted and projected its uncertain platform result.
        if (delivery.messageId?.startsWith('external:') && error instanceof RelayDeliveryError && error.delivery === 'unknown') store.updateDelivery(delivery.operationId, 'unknown', delivery.messageId, text);
        throw error;
      }
      store.updateDelivery(delivery.operationId, completed ? 'confirmed' : 'failed', delivery.messageId, text);
      await this.receipt(input.input, completed ? 'completed' : 'failed');
    }
  }

  private publication(sessionId: string, turn: number): { confirmed: string; pending?: string } | undefined {
    const record = this.options.store.command(`published:${sessionId}:${turn}`);
    return record ? JSON.parse(record) as { confirmed: string; pending?: string } : undefined;
  }
  /** Drain in-flight publication before the runtime chooses another model. */
  async modelCheck(request: { sessionId: string; turn: number }): Promise<{ published: boolean }> {
    const binding = this.options.store.bindingForSession(request.sessionId);
    if (!binding || binding.conversationId.startsWith('global:') || binding.conversationId.startsWith('history:')) {
      return { published: false };
    }
    const agent = this.options.agents.find(item => item.agentId === binding.agentId);
    if (agent && agent.mode !== 'single_thread') return { published: false };
    await Promise.all([...this.streams.values()].filter(stream => stream.sessionId === request.sessionId).map(stream => this.flushStream(stream)));
    await this.reconcile(request.sessionId);
    // A lost publication acknowledgement is also ineligible for replay.
    return { published: !!this.options.store.command(`published:${request.sessionId}:${request.turn}`) };
  }
  private async modelNotices(binding: SessionBinding, input: RelayInput, run: ModelRunProjection) {
    const notices = run.attempts.flatMap(attempt => attempt.error ? [{ id: `${run.id}:failure:${attempt.turn}`, text: `${attempt.route.model} 暂时无法完成回复：${attempt.error.message}`, failed: true }] : []);
    if (run.effortReset) notices.push({id: `${run.id}:effort-reset`, text: effortResetText(run.effortReset), failed: false});
    if (run.switched && run.state === 'completed') notices.push({ id: `${run.id}:switched`, text: `已改用 ${run.switched}，因为主模型不可用。`, failed: false });
    const terminal=run.terminal as {kind?:string;error?:unknown}|undefined;
    const terminalFailure=run.state==='completed'&&terminal?.kind!==undefined&&terminal.kind!=='completed';
    const finalFailureId=terminalFailure?notices.findLast(n=>n.failed)?.id:undefined;
    const first = notices[0];
    const placeholder = this.options.store.delivery(binding.sessionId, run.turn);
    const withdrawn = `model-placeholder:${run.id}`;
    if (first?.failed && placeholder?.messageId && placeholder.state === 'sending' && !this.options.store.command(withdrawn)
      && !this.options.store.command(`published:${binding.sessionId}:${run.turn}`)
      && !this.options.store.events(binding.sessionId).some(event => event.type === 'tool/call' && run.attempts.some(attempt => attempt.turn === event.data.turn))) {
      await this.delta({ kind: 'message_completed', message_id: placeholder.messageId, final_content: first.text, delivery_status: 'failed' });
      this.options.store.advanceFallbackDelivery(placeholder.operationId, first.id, withdrawn);
    }
    for (const notice of notices) {
      if (this.options.store.command(notice.id)) continue;
      const start = await this.delta({ kind: 'turn_start', ...(binding.conversationId.startsWith('owner:') ? { to_user_id: binding.ownerId } : { conversation_id: binding.conversationId }), agent_id: binding.agentId,
        ...(notice.id===finalFailureId?{source_message_id:input.message.id,run_id:run.id}:{}),
        idempotency_key: notice.id, ...(typeof input.metadata.thread_root_message_id === 'string' ? {thread_root_message_id:input.metadata.thread_root_message_id} : {}), external_reply: typeof input.metadata.external_reply === 'string' ? input.metadata.external_reply : undefined });
      if (binding.conversationId.startsWith('owner:') && typeof start.payload.conversation_id === 'string') Object.assign(binding, this.options.store.adoptConversation(binding, start.payload.conversation_id));
      await this.delta({ kind: 'message_completed', message_id: start.payload.message_id, final_content: notice.text, delivery_status: notice.failed ? 'failed' : 'completed',
        ...(notice.id===finalFailureId?{execution_outcome:['cancelled','aborted','interrupted'].includes(terminal?.kind??'')?'cancelled' as const:'failed' as const,execution_error:executionFailureCategory(terminal?.error??run.attempts.findLast(a=>a.error)?.error)}:{}) });
      this.options.store.saveCommand(notice.id, 'delivered');
    }
  }
  private async approval(request: Approval) {
    const agentId=this.binding(request.sessionId).agentId;
    return this.options.store.lifecycle.run(agentId,request.lifecycle_revision,()=>this.approvalAdmitted(request));
  }
  private async approvalAdmitted(request:Approval) {
    const pending: { sessionId: string; revision:number; messageId: string; posted: boolean; decision?: string; outcome?: string } = {
      sessionId: request.sessionId, revision:this.options.store.lifecycle.assert(this.binding(request.sessionId).agentId), messageId: '', posted: false,
    };
    this.pendingApprovals.set(request.requestId, pending);
    await this.reconcile(request.sessionId);
    if (pending.outcome) { this.pendingApprovals.delete(request.requestId); return; }
    const activeTurn = this.options.store.activeInputTurn(request.sessionId);
    const delivery = activeTurn === undefined ? undefined : this.options.store.delivery(request.sessionId, activeTurn);
    if (!delivery?.messageId || activeTurn === undefined) throw new Error('Approval has no product output binding');
    pending.messageId = delivery.messageId;
    this.options.store.saveCommand(`task-approval-visible:${request.sessionId}:${activeTurn}`,'visible');
    const call = request.callId === undefined ? undefined : this.options.store.toolCall(request.sessionId,request.callId);
    const toolInput = argumentsObject(request.toolInput?.arguments ?? call?.data.arguments ?? '{}');
    await this.delta({ kind: 'permission_request', message_id: delivery.messageId, session_id: request.sessionId,
      agent_id: this.binding(request.sessionId).agentId, run_id: request.sessionId,
      permission_request: { request_id: request.requestId, tool_name: request.toolName, reason: request.reason, call_id: request.callId,
        ...(request.requestReason ? { request_reason: request.requestReason } : request.reason ? { request_reason: request.reason } : {}),
        ...(request.actionKind ? { action_kind: request.actionKind } : {}),
        ...(request.actionTitle ? { action_title: request.actionTitle } : {}),
        ...(request.locations?.length ? { locations: request.locations } : {}),
        ...(request.reasonCode ? { reason_code: request.reasonCode } : {}),
        ...(typeof request.expiresAt === 'number' ? { expires_at: request.expiresAt } : {}),
        tool_input: toolInput, question: request.reason ?? 'Allow this action?', status: 'pending',
        options: [{ id: 'allow_once', label: 'Allow once', description: '' }, { id: 'deny', label: 'Deny', description: '' }],
      },
    });
    pending.posted = true;
    if (pending.outcome) await this.resolveApproval({ requestId: request.requestId, outcome: pending.outcome });
  }
  private async resolveApproval(result: { requestId: string; outcome: string }) {
    const pending = this.pendingApprovals.get(result.requestId);
    if (!pending) return;
    pending.outcome = result.outcome;
    if (!pending.posted) return;
    const normalizedOutcome =
      result.outcome === 'allowed-once' ? 'allow_once'
      : result.outcome === 'rejected' ? 'deny'
      : result.outcome === 'timed-out' ? 'timed_out'
      : result.outcome;
    await this.delta({ kind: 'permission_resolved', message_id: pending.messageId, permission_request: {request_id:result.requestId},
      decision: pending.decision ?? normalizedOutcome,
      session_id: pending.sessionId, run_id: pending.sessionId, agent_id: this.binding(pending.sessionId).agentId });
    this.pendingApprovals.delete(result.requestId);
  }
  private binding(sessionId: string): SessionBinding {
    const binding = this.options.store.bindingForSession(sessionId);
    if (!binding) throw new Error('Unknown session');
    return binding;
  }
  private delta(payload: ChatTurnStart): Promise<{payload: ChatStreamReceipt & {message_id: string}}>;
  private delta(payload: ChatStreamFact): Promise<{payload: ChatStreamReceipt}>;
  private async delta(payload: ChatStreamFact): Promise<{payload: ChatStreamReceipt}> {
    const response = await this.options.relay.request('node.streaming_delta', { node_id: this.options.nodeId, ...payload });
    const messageId = response.payload.message_id, conversationId = response.payload.conversation_id;
    if (messageId !== undefined && typeof messageId !== 'string' || payload.kind === 'turn_start' && !messageId)
      throw new Error('IM did not acknowledge the output message identity');
    if (conversationId !== undefined && typeof conversationId !== 'string') throw new Error('IM returned an invalid conversation identity');
    return {payload: {message_id: messageId, conversation_id: conversationId}};
  }
  private async receipt(input: RelayInput, status: 'sent' | 'completed' | 'failed') {
    const inputId = String(input.metadata.runtime_input_id ?? `${input.agent_id}:${input.message.id}`);
    if (this.options.store.receipt(inputId) === status) return;
    if (!input.metadata.runtime_input_id) {
      try {
        await this.options.relay.request('node.delivery_receipt', {
          node_id: this.options.nodeId, relay_task_id: input.relay_task_id, delivery_status: status,
        });
      } catch (error) {
        // A terminal receipt has no remaining destination when IM confirms the task is absent.
        // The local checkpoint retires replay without changing the original delivery.
        if (status === 'sent' || !(error instanceof RelayDeliveryError) ||
            error.delivery !== 'rejected' || error.code !== 'relay task not found') throw error;
      }
    }
    // /stop has no model input, so it has no input receipt row.
    if (controlText(input) !== '/stop') this.options.store.confirmReceipt(inputId, status);
  }
  private stream({ sessionId, frame }: Stream) {
    if (this.options.store.hasGroupInput(sessionId)) return;
    if (frame.type === 'start') {
      this.streams.set(frame.attemptId, { sessionId, attemptId: frame.attemptId, turn: frame.turn!,
        chain: this.reconcile(sessionId), text: '', flushing: false });
      return;
    }
    const stream = this.streams.get(frame.attemptId);
    if (!stream) return;
    if (frame.type === 'end') {
      void this.flushStream(stream).finally(() => {
        this.streams.delete(frame.attemptId);
        void this.reconcile(sessionId).catch(this.options.onError);
      });
      return;
    }
    if (frame.chunk?.type !== 'text-delta' || !frame.chunk.text) return;
    if (!stream.text) stream.firstIndex = frame.index;
    stream.lastIndex = frame.index;
    stream.text += frame.chunk.text;
    if (stream.flushing) return;
    if (stream.text.length >= 4096) void this.flushStream(stream);
    else stream.timer ??= setTimeout(() => { void this.flushStream(stream); }, 50);
  }

  private flushStream(stream: BufferedStream): Promise<unknown> {
    clearTimeout(stream.timer);
    stream.timer = undefined;
    if (stream.flushing) return stream.chain;
    stream.flushing = true;
    stream.chain = stream.chain.then(async () => {
      try {
        // Read the next batch after the ACK, so a slow relay accumulates text, not requests.
        while (stream.text) {
          const text = stream.text, key = `${stream.attemptId}:batch:${stream.firstIndex}:${stream.lastIndex}`;
          stream.text = '';
          const { sessionId } = stream;
          const turn = this.modelRuns.get(sessionId)?.find(run => run.attempts.some(attempt => attempt.turn === stream.turn))?.turn ?? stream.turn;
          const turnInputs = this.options.store.inputs(sessionId, turn);
          // A scheduled reply can be a silent marker split over multiple chunks.
          if (turnInputs.some(input => input.input.metadata.origin === 'schedule')) continue;
          if (!turnInputs.length || turnInputs.every(input => input.input.metadata.origin === 'task_execution' || input.input.message.sender_type === 'system' && input.input.message.system_notice?.kind === 'task_graph')) continue;
          const delivery = this.options.store.delivery(sessionId, turn);
          if (!delivery?.messageId || delivery.state !== 'sending') continue;
          if ((this.modelRuns.get(sessionId)?.find(run => run.turn === turn)?.attempts.length ?? 0) > 1) continue;
          // Explicit delivery owns the reply; final reconciliation decides whether the closing text is meaningful.
          if (this.options.store.command(`interactive-delivered:${sessionId}:${turn}`)) continue;
          const published = this.publication(sessionId, turn) ?? { confirmed: '' };
          this.options.store.saveCommand(`published:${sessionId}:${turn}`, JSON.stringify({ ...published, pending: text }));
          try {
            await this.delta({ kind: 'message_delta', message_id: delivery.messageId, delta_text: text, idempotency_key: key });
            this.options.store.saveCommand(`published:${sessionId}:${turn}`, JSON.stringify({ confirmed: published.confirmed + text }));
          } catch (error) { this.options.onError(error); }
        }
      } finally { stream.flushing = false; }
    }).catch(error => { stream.flushing = false; this.options.onError(error); });
    return stream.chain;
  }
  async stop(): Promise<void> {
    this.stopping = true;
    this.clearTimers();
    this.unsubscribe();
    await Promise.allSettled(this.chatTails.values());
    await this.controls.stop();
    await Promise.allSettled(this.recovering.values());
    await Promise.allSettled([...this.streams.values()].map(stream => this.flushStream(stream)));
    await Promise.allSettled([...this.draining.values()]);
  }
}
interface BufferedStream {
  sessionId: string;
  attemptId: string;
  turn: number;
  chain: Promise<unknown>;
  text: string;
  flushing: boolean;
  firstIndex?: number;
  lastIndex?: number;
  timer?: ReturnType<typeof setTimeout>;
}
interface Approval {
  lifecycle_revision?: number;
  toolInput?: { arguments?: unknown };
  requestId: string;
  sessionId: string;
  toolName: string;
  callId?: string;
  reason?: string;
  expiresAt?: number;
  actionKind?: string;
  actionTitle?: string;
  locations?: string[];
  reasonCode?: string;
  requestReason?: string;
}
interface Stream { sessionId: string; frame: { type: string; attemptId: string; turn?: number; index?: number; chunk?: { type: string; text?: string } } }
function runtimeBinding(binding: SessionBinding, ownerRef?: string) {
  const { conversationId: _conversation, ...runtime } = binding;
  return ownerRef ? { ...runtime, ownerRef } : runtime;
}
