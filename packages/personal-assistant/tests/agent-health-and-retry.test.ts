import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { InboxStore } from '../src/inbox.js';
import { ToolReferences } from '../src/tool-references.js';
import { isTrustedPersonalInput } from '../src/personal-assistant.js';
import { agentSessionStores, createGlobalAgent } from './global-agent-fixture.js';
import type { ModelRunProjection, RelayInput, RuntimeEvent } from '@nano/product-contracts';

function makeInput(overrides: Partial<RelayInput> = {}): RelayInput {
  return {
    relay_task_id: overrides.relay_task_id ?? 'relay-1',
    agent_id: overrides.agent_id ?? 'personal-agent',
    conversation_id: overrides.conversation_id ?? 'c_bn8sop',
    idempotency_key: overrides.idempotency_key ?? 'agent-dm:m1:personal-agent',
    metadata: {
      conversation_type: 'direct',
      channel: 'web',
      addressed_to_agent: true,
      ...(overrides.metadata ?? {}),
    },
    message: {
      id: overrides.message?.id ?? 'm1',
      content: overrides.message?.content ?? '请补发附件',
      sender_user_id: overrides.message?.sender_user_id ?? 'u_health',
      sender_type: overrides.message?.sender_type ?? 'agent',
      attachments: overrides.message?.attachments ?? [],
      ...(overrides.message ?? {}),
    },
  };
}

describe('InboxStore health outbox, admitRetry, and bounce projection', () => {
  it('resets fragments, ingestions, receipts, schedule, and isolated relay_receipt on admitRetry', () => {
    let clock = 1000;
    const inbox = new InboxStore(':memory:', () => clock);
    const first = makeInput({ relay_task_id: 'relay-initial' });

    inbox.acceptRelay(first, true, false, true);
    const wake1 = inbox.wakePending('personal-agent')!;
    expect(wake1).toBeDefined();
    inbox.admitWake('personal-agent', wake1, 'sess-1', 'wake-1');

    // Agent reads the message and fails during turn 10
    const firstRead = inbox.read('personal-agent', 'sess-1', 'call-1', { target: 'c_bn8sop' }) as {
      messages: { id: string }[];
    };
    expect(firstRead.messages.map(m => m.id)).toEqual(['m1']);
    inbox.commitRead('sess-1', 'call-1', [{ type: 'text', text: JSON.stringify(firstRead) }], false, 10);
    // Simulate completedInputs -> failed receipt settlement
    const completed = inbox.completedInputs('sess-1', 10);
    expect(completed).toHaveLength(1);
    inbox.settleRelay(completed[0]!.input, 'failed', {
      failure_category: 'model_unavailable',
      failed_model: 'claude-opus-5-5',
      detail: '503 No available accounts',
    });
    inbox.confirmReceipt(completed[0]!.seq, 'failed');
    expect(inbox.restartSources('personal-agent', 'sess-1', 10)).toEqual([{target:'c_bn8sop',message_id:'m1'}]);
    expect(inbox.restartSources('personal-agent', 'sess-1', 11)).toEqual([]);
    const pendingFailed = inbox.pendingRelays('im');
    expect(pendingFailed.find(r => r.input.relay_task_id === 'relay-initial')?.meta?.failure_category).toBe('model_unavailable');
    inbox.confirmRelay('relay-initial', 'failed');

    // Now owner clicks "Retry processing" -> IM delivers a new retry relay with retry_notice_message_id
    clock += 5000;
    const retryInput = makeInput({
      relay_task_id: 'relay-retry-1',
      idempotency_key: 'retry:notice-1:1',
      metadata: { retry_notice_message_id: 'notice-1', retry_attempt: 1 },
    });
    inbox.admitRetry(retryInput, true);

    // Must be wakeable again, readable again, and relay_receipts must NOT inherit 'failed'
    expect(inbox.wakePending('personal-agent')).toBeDefined();
    const pendingRetry = inbox.pendingRelays('im');
    const retryReceipt = pendingRetry.find(r => r.input.relay_task_id === 'relay-retry-1');
    expect(retryReceipt?.status).toBe('accepted');

    const secondRead = inbox.read('personal-agent', 'sess-1', 'call-2', { target: 'c_bn8sop' }) as {
      messages: { id: string }[];
    };
    expect(secondRead.messages.map(m => m.id)).toEqual(['m1']);
    inbox.commitRead('sess-1', 'call-2', [{ type: 'text', text: JSON.stringify(secondRead) }], false, 11);

    const retryCompleted = inbox.completedInputs('sess-1', 11);
    expect(retryCompleted).toHaveLength(1);
    expect(retryCompleted[0]!.input.relay_task_id).toBe('relay-retry-1');
    inbox.settleRelay(retryCompleted[0]!.input, 'completed');
    const settledRetry = inbox.pendingRelays('im').find(r => r.input.relay_task_id === 'relay-retry-1');
    expect(settledRetry?.status).toBe('completed');
  });

  it('persists health reports in agent_health_outbox and removes them on deleteAgent', () => {
    let clock = 1000;
    const inbox = new InboxStore(':memory:', () => clock);

    inbox.saveHealthReport('pa', { state: 'degraded', failure_category: 'model_unavailable' });
    const pending1 = inbox.pendingHealthReports();
    expect(pending1).toHaveLength(1);
    expect(pending1[0]!.payload.state).toBe('degraded');

    // A newer report overwrites before confirmation of the first
    clock += 100;
    inbox.saveHealthReport('pa', { state: 'healthy' });
    inbox.confirmHealthReport('pa', 1000);
    expect(inbox.pendingHealthReports()).toHaveLength(1);
    expect(inbox.pendingHealthReports()[0]!.payload.state).toBe('healthy');

    inbox.confirmHealthReport('pa', 1100);
    expect(inbox.pendingHealthReports()).toHaveLength(0);

    clock += 100;
    inbox.saveHealthReport('pa', { state: 'degraded', failure_category: 'auth_failed' });
    inbox.deletionWork('pa');
    inbox.purgeAgent('pa', []);
    expect(inbox.pendingHealthReports()).toHaveLength(0);
  });

  it('resolves unconsumed inputs for first-call failure once per turn without marking consumed', () => {
    const inbox = new InboxStore(':memory:');
    const input = makeInput({ relay_task_id: 'relay-first-call' });
    inbox.acceptRelay(input, true, false, true);
    const wake = inbox.wakePending('personal-agent')!;
    inbox.notification('personal-agent', 'sess-1', 'inbox-wake:1', () => 'new inbox', false, undefined, wake);
    inbox.admitWake('personal-agent', wake, 'sess-1', 'inbox-wake:1');

    const first = inbox.unconsumedInputsForWake('sess-1', 'inbox-wake:1');
    expect(first).toHaveLength(1);
    expect(first[0]!.relay_task_id).toBe('relay-first-call');
    inbox.settleWake('sess-1','inbox-wake:1',{error_code:'failed'});
    // Same turn deduplicated
    expect(inbox.unconsumedInputsForWake('sess-1', 'inbox-wake:1')).toHaveLength(0);
    // Input remains unconsumed for recovery/retry
    expect(inbox.hasUnreadTarget('personal-agent', 'c_bn8sop')).toBe(true);
  });

  it('ends an already admitted retry without dispatch evidence only after its root has stopped', () => {
    const inbox = new InboxStore(':memory:');
    const input=makeInput({metadata:{retry_notice_message_id:'card'}});
    inbox.admitRetry(input);
    inbox.admitWake(input.agent_id,inbox.wakePending(input.agent_id)!);
    inbox.requeueUndispatched(input.agent_id,'retired');
    expect(inbox.pendingRelays()).toMatchObject([{status:'failed',meta:{error_code:'interrupted'}}]);
    expect(inbox.wakePending(input.agent_id)).toBeUndefined();
    inbox.close();
  });

  it('binds each wake to its own relay, ignoring redelivery, earlier snapshots and prior attempts', () => {
    const inbox = new InboxStore(':memory:');
    const first = makeInput({relay_task_id:'old'});
    const dispatch = (id: string) => {
      const water = inbox.wakePending(first.agent_id)!;
      inbox.notification(first.agent_id, 's', id, () => 'notice', false, undefined, water);
      inbox.admitWake(first.agent_id, water, 's', id);
    };
    inbox.acceptRelay(first,true);
    dispatch('old-wake');
    const initial = makeInput({relay_task_id:'retry1', metadata:{retry_notice_message_id:'card'}});
    inbox.admitRetry(initial);
    dispatch('retry1-wake');
    inbox.admitRetry(initial);
    expect(inbox.wakePending(first.agent_id)).toBeUndefined();
    const second = {...initial,relay_task_id:'retry2'};
    inbox.admitRetry(second);
    dispatch('retry2-wake');
    inbox.admitRetry(initial);
    expect(inbox.input(first.agent_id,'m1')?.relay_task_id).toBe('retry2');
    const next = {...first, message:{...first.message,id:'m2'},relay_task_id:'other'};
    inbox.acceptRelay(next,true);
    dispatch('other-wake');
    expect(inbox.unconsumedInputsForWake('s','old-wake')).toEqual([]);
    expect(inbox.unconsumedInputsForWake('s','retry1-wake')).toEqual([]);
    expect(inbox.unconsumedInputsForWake('s','other-wake').map(r=>r.relay_task_id)).toEqual(['other']);
    expect(inbox.unconsumedInputsForWake('s','retry2-wake').map(r=>r.relay_task_id)).toEqual(['retry2']);
    inbox.close();
  });

  it('projects agent_processing_failed bounce notice in InboxStore.read with short source_message_id and anti-loop hint', () => {
    const inbox = new InboxStore(':memory:');
    const refs = new ToolReferences(new DatabaseSync(':memory:'));
    inbox.attachToolReferences(refs);

    const bounceInput = makeInput({
      relay_task_id: 'bounce-1',
      agent_id: 'family-health-assistant',
      message: {
        id: 'notice-msg-1234567890abcdef1234567890',
        content: 'Personal Agent 未能完成处理：模型服务暂时不可用',
        sender_user_id: 'u_pa',
        sender_type: 'system',
        attachments: [],
        system_notice: {
          kind: 'agent_processing_failed',
          agent_id: 'personal-agent',
          agent_display_name: 'Personal Agent',
          source_message_id: 'bfb33a2b123f48dba8c041d434d304ec',
          failure_category: 'model_unavailable',
          failed_at: '2026-12-10T08:33:49.340Z',
        },
      },
    });
    inbox.acceptRelay(bounceInput, true, false, true);
    const rawRead = inbox.read('family-health-assistant', 'sess-health', 'call-bounce', { target: 'c_bn8sop' });
    const projected = refs.result('family-health-assistant', 'inbox', rawRead, 'read') as {
      messages: Array<{
        system_notice?: { kind: string; source_message_id: string; failure_category: string };
        content: Array<{ type: string; text?: string }>;
      }>;
    };
    expect(projected.messages).toHaveLength(1);
    const msg = projected.messages[0]!;
    expect(msg.system_notice?.kind).toBe('agent_processing_failed');
    expect(msg.system_notice?.failure_category).toBe('model_unavailable');
    expect((msg.system_notice as Record<string, unknown>).agent_id).toBeUndefined();
    expect(msg.system_notice?.source_message_id.length).toBeLessThanOrEqual(8);
    expect(msg.content.some(part => (part.text ?? '').includes('Do NOT automatically resend in a loop'))).toBe(true);
  });

  it('preserves PA personal_* classification metadata on admitRetry so retried InboxStore.read keeps is_owner and actor_risk', () => {
    const inbox = new InboxStore(':memory:');
    const classified = makeInput({
      relay_task_id: 'relay-pa-1',
      agent_id: 'pa',
      metadata: {
        conversation_type: 'direct',
        personal_delivery: 'participant',
        personal_is_owner: true,
        personal_actor_risk: { status: 'trusted', reason: 'owner' },
      },
      message: { id: 'm-pa-1', content: '帮我发一份日程', sender_user_id: 'u_owner', sender_type: 'user', attachments: [] },
    });
    inbox.acceptRelay(classified, true, false, true);
    const r1 = inbox.read('pa', 'sess-pa', 'c1', { target: 'c_bn8sop' });
    inbox.commitRead('sess-pa', 'c1', [{ type: 'text', text: JSON.stringify(r1) }], false, 5);

    const retry = makeInput({
      relay_task_id: 'relay-pa-retry-1',
      agent_id: 'pa',
      idempotency_key: 'retry:notice-pa:1',
      metadata: { conversation_type: 'direct', retry_notice_message_id: 'notice-pa', retry_attempt: 1 },
      message: { id: 'm-pa-1', content: '帮我发一份日程', sender_user_id: 'u_owner', sender_type: 'user', attachments: [] },
    });
    const res = inbox.admitRetry(retry, true);
    expect(res.hadClassifiedPrior).toBe(true);

    const r2 = inbox.read('pa', 'sess-pa', 'c2', { target: 'c_bn8sop' }) as {
      messages: Array<{ sender: { is_owner?: boolean }; actor_risk?: { status?: string; reason?: string } }>;
    };
    expect(r2.messages).toHaveLength(1);
    expect(r2.messages[0]!.sender.is_owner).toBe(true);
    expect(r2.messages[0]!.actor_risk).toEqual({ status: 'trusted', reason: 'owner' });
  });

  it('initializes review_state properly on admitRetry when no prior inbox row exists (normal global vs PA)', () => {
    const inbox = new InboxStore(':memory:');
    // 1. Normal global Agent with no prior row -> admitted & readable via inbox.read()
    const normalRetry = makeInput({
      relay_task_id: 'relay-fresh-normal',
      agent_id: 'helper',
      idempotency_key: 'retry:n-fresh:1',
      metadata: { conversation_type: 'direct', retry_notice_message_id: 'n-fresh', retry_attempt: 1 },
      message: { id: 'm-fresh-1', content: '重新处理这条', sender_user_id: 'u_owner', sender_type: 'user', attachments: [] },
    });
    const normalRes = inbox.admitRetry(normalRetry, true, { personal: false });
    expect(normalRes.hadClassifiedPrior).toBe(false);
    expect(inbox.reviews.get('helper', 'm-fresh-1')?.state).toBe('admitted');
    expect(inbox.wakePending('helper')).toBeDefined();
    const readNormal = inbox.read('helper', 'sess-h', 'call-h', { target: 'c_bn8sop' }) as { messages: Array<{ id: string }> };
    expect(readNormal.messages.map(m => m.id)).toEqual(['m-fresh-1']);

    // 2. Personal Agent with no prior row -> pending review, NOT prematurely scheduled for wake
    const paRetry = makeInput({
      relay_task_id: 'relay-fresh-pa',
      agent_id: 'pa-fresh',
      idempotency_key: 'retry:n-pa-fresh:1',
      metadata: { conversation_type: 'direct', retry_notice_message_id: 'n-pa-fresh', retry_attempt: 1 },
      message: { id: 'm-pa-fresh-1', content: '新节点重试', sender_user_id: 'u_peer', sender_type: 'user', attachments: [] },
    });
    const paRes = inbox.admitRetry(paRetry, true, { personal: true });
    expect(paRes.hadClassifiedPrior).toBe(false);
    expect(inbox.reviews.get('pa-fresh', 'm-pa-fresh-1')?.state).toBe('pending');
    expect(inbox.wakePending('pa-fresh')).toBeUndefined();
  });

  it('trusts host-marked personal_trusted_system_notice without PA LLM input review', () => {
    expect(isTrustedPersonalInput({ personal_delivery: 'participant', personal_is_owner: false })).toBe(false);
    expect(
      isTrustedPersonalInput({
        personal_delivery: 'participant',
        personal_is_owner: false,
        personal_trusted_system_notice: true,
      }),
    ).toBe(true);
  });

  it('returns unconsumedInputsForWake strictly ordered by i.seq ASC', () => {
    const inbox = new InboxStore(':memory:');
    const m1 = makeInput({ relay_task_id: 'r-seq-1', message: { id: 'm-seq-1', content: 'first', sender_user_id: 'u1', sender_type: 'user', attachments: [] } });
    const m2 = makeInput({ relay_task_id: 'r-seq-2', message: { id: 'm-seq-2', content: 'second', sender_user_id: 'u1', sender_type: 'user', attachments: [] } });
    const m3 = makeInput({ relay_task_id: 'r-seq-3', message: { id: 'm-seq-3', content: 'third', sender_user_id: 'u1', sender_type: 'user', attachments: [] } });
    inbox.acceptRelay(m1, true, false, true);
    inbox.acceptRelay(m2, true, false, true);
    inbox.acceptRelay(m3, true, false, true);
    const wake = inbox.wakePending('personal-agent')!;
    inbox.notification('personal-agent', 'sess-order', 'inbox-wake:order', () => 'batch', false, undefined, wake);
    inbox.admitWake('personal-agent', wake, 'sess-order', 'inbox-wake:order');
    expect(inbox.unconsumedInputsForWake('sess-order', 'inbox-wake:order').map(r => r.relay_task_id)).toEqual([
      'r-seq-1',
      'r-seq-2',
      'r-seq-3',
    ]);
    inbox.close();
  });
});

describe('GlobalAgent turn/end health reporting and structured failure receipts', () => {
  async function flushAsync() {
    await new Promise(resolve => setTimeout(resolve, 25));
  }

  it('on a cold ACP ledger, interrupts the started attempt and only submits the never-started batch again', async () => {
    const {store, inbox} = agentSessionStores();
    const agentId = 'a';
    const notices = ['active','pending'].map(id => {
      const input = makeInput({agent_id:agentId,relay_task_id:id,metadata:{retry_notice_message_id:id}});
      input.message.id=id;
      inbox.admitRetry(input);
      const water = inbox.wakePending(agentId)!, key = 'inbox-wake:a:'+water;
      inbox.notification(agentId,'main',key,()=>id,false,undefined,water);
      inbox.admitWake(agentId,water,'main',key);
      return key;
    });
    const events = [
      {seq:0,time:1,type:'turn/start',data:{turn:1}},
      {seq:1,time:2,type:'user/message',data:{source:{channel:'inbox',messageId:notices[0]}}},
      {seq:2,time:3,type:'agent/inbox/spliced',data:{inserted:[{id:notices[1]}]}},
      {seq:3,time:4,type:'turn/end',data:{turn:1,reason:{kind:'interrupted'}}},
    ];
    const submitted: string[]=[];
    const agent = createGlobalAgent({store,inbox,
      agents:[{agentId,revision:'1',workspace:'/tmp',mode:'global',provider:'p',model:'m',mainRuntime:'acp:lab'}],
      relay:{ready:false,request:async()=>({type:'ack',payload:{}})},
      runtime:{request:async(method,args:any)=>{
        if(method==='session.work.root')return {durable:true,events:events.filter(e=>e.seq>(args.afterSeq??-1)),throughSeq:3,more:false};
        if(method==='session.work.children')return {children:[]};
        if(method==='session.recovery.probe')return {live:false,unseen:false};
        if(method==='session.submit')submitted.push(args.inputId);
        return {accepted:true,durable:true};
      }},
    });
    try {
      await agent.recover();
      await agent.recover();
      expect(submitted).toHaveLength(1);
      expect(notices).not.toContain(submitted[0]);
      expect(inbox.unconsumedInputsForWake('main',submitted[0]!).map(r=>r.relay_task_id)).toEqual(['pending']);
      expect(inbox.pendingRelays().find(r=>r.input.relay_task_id==='active')).toMatchObject({status:'failed',meta:{error_code:'interrupted'}});
    } finally {await agent.stop();inbox.close();store.close();}
  });

  it.each(['completed','error','cancelled'])('settles only dispatched retries after a mixed %s turn, reorders pending inputs once', async kind => {
    const {store, inbox, binding} = agentSessionStores();
    const events: RuntimeEvent[] = [{seq:0,time:1,type:'turn/start',data:{turn:1}}];
    const submit: string[] = [];
    const agent = createGlobalAgent({
      store, inbox, agents:[{agentId:'a', workspace:'/tmp', revision:'1', mode:'global',provider:'p',model:'m'}],
      relay:{ready:false, request:async()=>({type:'ack',payload:{}})},
      runtime:{request:async(method,args:any)=>{
        if(method==='session.work.root')return {durable:true,events:events.filter(e=>e.seq>(args.afterSeq??-1)),throughSeq:events.at(-1)!.seq,more:false};
        if(method==='session.work.children')return {children:[]};
        if(method==='session.submit')submit.push(args.inputId);
        return {accepted:true,durable:true};
      }},
    });
    try {
      for (const id of ['read','unread','queued']) {
        const input = makeInput({agent_id:'a',relay_task_id:id,conversation_id:id,metadata:{retry_notice_message_id:id}});
        input.message.id = id;
        inbox.admitRetry(input);
        const water = inbox.wakePending('a')!, key = 'inbox-wake:a:' + water;
        inbox.notification('a',binding.sessionId,key,()=>id,false,undefined,water);
        inbox.admitWake('a',water,binding.sessionId,key);
        if(id!=='queued')events.push({seq:events.length,time:2,type:'user/message',data:{source:{channel:'inbox',messageId:key}}});
      }
      const page=inbox.read('a','main','call',{target:'read'});
      inbox.commitRead('main','call',[{type:'text',text:JSON.stringify(page)}],false,1);
      events.push({seq:events.length,time:3,type:'turn/end',data:{turn:1,reason:{kind}}});
      const oldWatermark = inbox.admittedWake('a');
      await agent.holdRecovery('a');
      const held = makeInput({agent_id:'a',relay_task_id:'held'});
      await agent.receive(held);
      expect(submit).toEqual([]);
      await agent.settleRecovery('a');
      const receipts=Object.fromEntries(inbox.pendingRelays().map(r=>[r.input.relay_task_id,r]));
      expect(receipts.read?.status).toBe(kind==='completed'?'completed':'failed');
      expect(receipts.unread?.status).toBe('failed');
      if (kind==='cancelled') expect(receipts.unread?.meta?.error_code).toBe('cancelled');
      expect(receipts.queued?.status).toBe('accepted');
      expect(inbox.wakePending('a')).toBeGreaterThan(oldWatermark);
      agent.releaseRecovery('a');
      await agent.recoverForAgent('a');
      expect(submit).toEqual(['inbox-wake:a:'+inbox.admittedWake('a')]);
      expect(inbox.unconsumedInputsForWake('main',submit[0]!).map(r=>r.relay_task_id).sort()).toEqual(['held','queued']);
    } finally { await agent.stop(); inbox.close(); store.close(); }
  });

  it('does not mark degraded on /stop cancellation or fallback switch success, and reports degraded + structured meta on 503 failure', async () => {
    const { store, inbox, binding } = agentSessionStores({
      agentId: 'pa',
      sessionId: 'main-pa',
      conversationId: 'global:pa',
      ownerId: 'owner',
      cwd: '/tmp',
      revision: '1',
    });
    const sent: Array<{ type: string; payload: Record<string, unknown> }> = [];
    let events: RuntimeEvent[] = [];
    let modelRuns: ModelRunProjection[] = [];

    const agent = createGlobalAgent({
      nodeId: 'node-1',
      ownerId: 'owner',
      store,
      inbox,
      agents: [{ agentId: 'pa', revision: '1', mode: 'global', provider: 'zhencan', model: 'claude-opus-5-5', workspace: '/tmp' }],
      runtime: {
        async request(method, args: { afterSeq?: number } = {}) {
          if (method === 'session.work.root') {
            const filtered = events.filter(e => e.seq > (args.afterSeq ?? -1));
            const throughSeq = events.at(-1)?.seq ?? -1;
            return { durable: true, events: filtered, modelRuns, modelVersion: String(events.length), throughSeq, more: false };
          }
          if (method === 'session.work.children') return { children: [] };
          if (method === 'session.work.check') return { rootSettled: false };
          if (method === 'session.ensure') return { sessionId: binding.sessionId };
          if (method === 'session.submit') return { accepted: true };
          return { durable: true, events: [], modelRuns: [] };
        },
      },
      relay: {
        async request(type, payload) {
          sent.push({ type, payload });
          return { type: 'ack', payload: {} };
        },
      },
    });

    try {
      // 1. /stop cancelled turn must NOT emit degraded health report
      events = [
        { seq: 0, type: 'turn/start', time: 1000, data: { turn: 1 } },
        { seq: 1, type: 'turn/end', time: 1001, data: { turn: 1, reason: { kind: 'cancelled' } } },
      ];
      await agent.recover();
      await flushAsync();
      expect(sent.filter(item => item.type === 'agent.health.report')).toHaveLength(0);

      // 2. Fallback switching -> completed on backup emits healthy, never degraded
      modelRuns = [
        {
          id: 'run-2',
          sessionId: binding.sessionId,
          turn: 2,
          state: 'switching',
          attempts: [{ turn: 2, route: { provider: 'zhencan', model: 'claude-opus-5-5' }, error: { code: '503', message: '503 No available accounts' } }],
        },
      ];
      events = [
        ...events,
        { seq: 2, type: 'turn/start', time: 2000, data: { turn: 2 } },
        { seq: 3, type: 'turn/end', time: 2001, data: { turn: 2, reason: { kind: 'error', message: '503 No available accounts' } } },
      ];
      await agent.recover();
      await flushAsync();
      expect(sent.filter(item => item.type === 'agent.health.report')).toHaveLength(0);

      modelRuns = [
        {
          ...modelRuns[0]!,
          state: 'completed',
          terminal: { kind: 'completed' },
          switched: 'backup-model',
          attempts: [
            ...modelRuns[0]!.attempts,
            { turn: 3, route: { provider: 'backup', model: 'backup-model' } },
          ],
        },
      ];
      events = [
        ...events,
        { seq: 4, type: 'turn/start', time: 2002, data: { turn: 3 } },
        { seq: 5, type: 'turn/end', time: 2003, data: { turn: 3, reason: { kind: 'completed' } } },
      ];
      await agent.recover();
      await flushAsync();
      const afterFallback = sent.filter(item => item.type === 'agent.health.report');
      expect(afterFallback).toHaveLength(1);
      expect(afterFallback[0]!.payload.state).toBe('healthy');

      // 3. First-call 503 failure before inbox.read emits degraded report + failed receipt with structured metadata
      const inbound = makeInput({ relay_task_id: 'relay-503', agent_id: 'pa', message: { id: 'm-503', content: '查一下报告', sender_user_id: 'u_health', sender_type: 'agent', attachments: [] } });
      inbox.acceptRelay(inbound, true, false, true);
      const wake = inbox.wakePending('pa')!;
      inbox.notification('pa', binding.sessionId, 'inbox-wake:503', () => 'inbox update', false, undefined, wake);
      inbox.admitWake('pa', wake, binding.sessionId, 'inbox-wake:503');

      const raw = '503 No available accounts\n  Bearer test-fixture ' + 'x'.repeat(300) + '\n  actual cause';
      modelRuns = [
        ...modelRuns,
        {
          id: 'run-4',
          sessionId: binding.sessionId,
          turn: 4,
          state: 'completed',
          terminal: { kind: 'failed', error: { code: '503', message: raw } },
          attempts: [{ turn: 4, route: { provider: 'zhencan', model: 'claude-opus-5-5' }, error: { code: '503', message: raw } }],
        },
      ];
      events = [
        ...events,
        { seq: 6, type: 'user/message', time: 3000, data: { turn: 4, source: { channel: 'inbox', messageId: 'inbox-wake:503' } } },
        { seq: 7, type: 'turn/end', time: 3005, data: { turn: 4, reason: { kind: 'failed', error: { code: '503', message: '503 No available accounts' } } } },
      ];
      await agent.recover();
      await flushAsync();

      const healthReports = sent.filter(item => item.type === 'agent.health.report');
      expect(healthReports.at(-1)?.payload).toMatchObject({
        agent_id: 'pa',
        state: 'degraded',
        failure_category: 'model_unavailable',
        failed_model: 'claude-opus-5-5',
        turn_id: '4',
      });
      const failedReceipt = sent.find(
        item => item.type === 'node.delivery_receipt' && item.payload.relay_task_id === 'relay-503' && item.payload.delivery_status === 'failed',
      );
      expect(healthReports.at(-1)?.payload.detail).not.toContain("actual cause");
      expect(failedReceipt?.payload).toMatchObject({
        detail: raw,
        failure_category: 'model_unavailable',
        failed_model: 'claude-opus-5-5',
        turn_id: '4',
      });
    } finally {
      await agent.stop();
      store.close();
    }
  });

  it('injects deterministic fallback turn_id seq:<event.seq> when failed turn/end omits numeric turn', async () => {
    const { store, inbox, binding } = agentSessionStores({
      agentId: 'pa',
      sessionId: 'main-pa-fallback',
      conversationId: 'global:pa',
      ownerId: 'owner',
      cwd: '/tmp',
      revision: '1',
    });
    const sent: Array<{ type: string; payload: Record<string, unknown> }> = [];

    const m1 = makeInput({ relay_task_id: 'relay-fb-1', agent_id: 'pa', message: { id: 'm-fb-1', content: '第一个', sender_user_id: 'u1', sender_type: 'user', attachments: [] } });
    const m2 = makeInput({ relay_task_id: 'relay-fb-2', agent_id: 'pa', message: { id: 'm-fb-2', content: '第二个', sender_user_id: 'u1', sender_type: 'user', attachments: [] } });
    inbox.acceptRelay(m1, true, false, true);
    inbox.acceptRelay(m2, true, false, true);
    const wake = inbox.wakePending('pa')!;
    inbox.notification('pa', binding.sessionId, 'inbox-wake:fb', () => 'batch', false, undefined, wake);
    inbox.admitWake('pa', wake, binding.sessionId, 'inbox-wake:fb');

    const events: RuntimeEvent[] = [
      { seq: 10, type: 'user/message', time: 4000, data: { source: { channel: 'inbox', messageId: 'inbox-wake:fb' } } },
      { seq: 11, type: 'turn/end', time: 4005, data: { reason: { kind: 'failed', error: { code: '503', message: '503 upstream' } } } },
    ];

    const agent = createGlobalAgent({
      nodeId: 'node-1',
      ownerId: 'owner',
      store,
      inbox,
      agents: [{ agentId: 'pa', revision: '1', mode: 'global', provider: 'zhencan', model: 'claude-opus-5-5', workspace: '/tmp' }],
      runtime: {
        async request(method, args: { afterSeq?: number } = {}) {
          if (method === 'session.work.root') {
            return { durable: true, events: events.filter(e => e.seq > (args.afterSeq ?? -1)), modelRuns: [], modelVersion: '1', throughSeq: 11, more: false };
          }
          if (method === 'session.work.children') return { children: [] };
          if (method === 'session.work.check') return { rootSettled: false };
          return { accepted: true };
        },
      },
      relay: {
        async request(type, payload) {
          sent.push({ type, payload });
          return { type: 'ack', payload: {} };
        },
      },
    });

    try {
      await agent.recover();
      await flushAsync();
      const healthReport = sent.find(item => item.type === 'agent.health.report');
      expect(healthReport?.payload.turn_id).toBe('seq:11');
      const receipts = sent.filter(item => item.type === 'node.delivery_receipt');
      expect(receipts).toHaveLength(2);
      expect(receipts.map(r => r.payload.relay_task_id)).toEqual(['relay-fb-1', 'relay-fb-2']);
      expect(receipts.every(r => r.payload.turn_id === 'seq:11')).toBe(true);
    } finally {
      await agent.stop();
      inbox.close();
      store.close();
    }
  });

  it('InboxStore health SSOT normalizes ISO occurred_at, deduplicates confirmed healthy writes, derives CLI pause strictly, and notifies listeners only on substantive transitions', () => {
    const { store, inbox } = agentSessionStores({
      agentId: 'cli-a',
      sessionId: 'main-cli',
      conversationId: 'global:cli-a',
      ownerId: 'owner',
      cwd: '/tmp',
      revision: '1',
    });
    const observed: Array<{ agentId: string; state: string; category?: string | null }> = [];
    const unsubscribe = inbox.onHealthChanged((agentId, health) => {
      observed.push({ agentId, state: health.state, category: health.failure_category });
    });

    try {
      // Cold-start null -> healthy queues one self-healing report without noisy UI broadcast
      const cold = inbox.saveHealthReport('cli-a', { state: 'healthy', occurred_at: 1_700_000_000_000 });
      expect(cold).toEqual({ changed: false, queued: true });
      const pendingCold = inbox.pendingHealthReports();
      expect(pendingCold).toHaveLength(1);
      expect(typeof pendingCold[0]!.payload.occurred_at).toBe('string');
      expect(observed).toHaveLength(0);
      inbox.confirmHealthReport('cli-a', pendingCold[0]!.updated_at);

      // Repeated confirmed healthy -> healthy is a zero-cost no-op
      const dupHealthy = inbox.saveHealthReport('cli-a', { state: 'healthy', occurred_at: '2026-12-25T07:00:00.000Z' });
      expect(dupHealthy).toEqual({ changed: false, queued: false });
      expect(inbox.pendingHealthReports()).toHaveLength(0);

      // Non-CLI failure does NOT pause CLI background scheduler
      const authFailed = inbox.saveHealthReport('cli-a', {
        state: 'degraded',
        failure_category: 'auth_failed',
        failed_model: 'gpt-6',
        turn_id: '10',
        detail: 'downstream 401',
        occurred_at: '2026-12-25T07:10:00.000Z',
      });
      expect(authFailed).toEqual({ changed: true, queued: true });
      expect(inbox.readAgentHealth('cli-a')).toMatchObject({
        state: 'degraded',
        failure_category: 'auth_failed',
        failed_model: 'gpt-6',
        last_failure_turn_id: '10',
      });
      expect(inbox.isCliPausedDegraded('cli-a')).toBe(false);

      // Probe-verified cli_auth_required pauses CLI background scheduler
      inbox.saveHealthReport('cli-a', {
        state: 'degraded',
        failure_category: 'cli_auth_required',
        failed_model: 'codex',
        turn_id: '11',
        occurred_at: '2026-12-25T07:11:00.000Z',
      });
      expect(inbox.isCliPausedDegraded('cli-a')).toBe(true);

      // Stale older healthy report is rejected monotonically
      const stale = inbox.saveHealthReport('cli-a', { state: 'healthy', occurred_at: '2026-12-25T07:05:00.000Z' });
      expect(stale).toEqual({ changed: false, queued: false });
      expect(inbox.readAgentHealth('cli-a')?.state).toBe('degraded');

      // Newer recovery clears degraded and unpauses CLI scheduler
      const recovered = inbox.saveHealthReport('cli-a', { state: 'healthy', occurred_at: '2026-12-25T07:12:00.000Z' });
      expect(recovered).toEqual({ changed: true, queued: true });
      expect(inbox.readAgentHealth('cli-a')).toEqual({ state: 'healthy' });
      expect(inbox.isCliPausedDegraded('cli-a')).toBe(false);
      expect(observed).toEqual([
        { agentId: 'cli-a', state: 'degraded', category: 'auth_failed' },
        { agentId: 'cli-a', state: 'degraded', category: 'cli_auth_required' },
        { agentId: 'cli-a', state: 'healthy', category: undefined },
      ]);

      // purgeAgent cleans persisted health SSOT
      inbox.deletionWork('cli-a');
      inbox.purgeAgent('cli-a', ['main-cli']);
      expect(inbox.readAgentHealth('cli-a')).toBeNull();
    } finally {
      unsubscribe();
      inbox.close();
      store.close();
    }
  });

  it('recovers degraded health mid-turn on first verified model output/tool call without flickering on turn/start or catch-up failures, preserves healthy on /stop, and re-degrades on later failure', async () => {
    const { store, inbox, binding } = agentSessionStores({
      agentId: 'pa',
      sessionId: 'main-pa',
      conversationId: 'global:pa',
      ownerId: 'owner',
      cwd: '/tmp',
      revision: '1',
    });
    const sent: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const liveChanges: Array<{ state: string }> = [];
    inbox.onHealthChanged((_id, health) => liveChanges.push({ state: health.state }));

    let events: RuntimeEvent[] = [];
    let modelRuns: ModelRunProjection[] = [];
    let progress: Record<string, unknown> | undefined;

    const agent = createGlobalAgent({
      nodeId: 'node-1',
      ownerId: 'owner',
      store,
      inbox,
      agents: [{ agentId: 'pa', revision: '1', mode: 'global', provider: 'codexOAuth', model: 'gpt-6.3-astra', workspace: '/tmp' }],
      runtime: {
        async request(method, args: { afterSeq?: number } = {}) {
          if (method === 'session.work.root') {
            return {
              durable: true,
              events: events.filter(e => e.seq > (args.afterSeq ?? -1)),
              modelRuns,
              modelVersion: String(modelRuns.length),
              throughSeq: events.at(-1)?.seq ?? 0,
              more: false,
              ...(progress ? { progress } : {}),
            };
          }
          if (method === 'session.work.children') return { children: [] };
          if (method === 'session.work.check') return { rootSettled: false };
          return { accepted: true };
        },
      },
      relay: {
        async request(type, payload) {
          sent.push({ type, payload });
          return { type: 'ack', payload: {} };
        },
      },
    });

    try {
      // 1. Turn 929 fails with idle timeout -> degraded
      events = [
        { seq: 1, type: 'turn/start', time: 1_798_182_388_000, data: { turn: 929 } },
        { seq: 2, type: 'turn/end', time: 1_798_183_910_887, data: { turn: 929, reason: { kind: 'failed', error: { message: 'pi-ai stream idle timeout after 300000ms' } } } },
      ];
      modelRuns = [{ id: 'run-929', sessionId: binding.sessionId, turn: 929, state: 'completed', terminal: { kind: 'error', message: 'pi-ai stream idle timeout after 300000ms' }, attempts: [{ turn: 929, route: { provider: 'codexOAuth', model: 'gpt-6.3-astra' }, error: { message: 'pi-ai stream idle timeout after 300000ms' } }] }];
      await agent.recover();
      await flushAsync();
      expect(inbox.readAgentHealth('pa')?.state).toBe('degraded');
      expect(liveChanges).toEqual([{ state: 'degraded' }]);

      // 2. Turn 930 starts (turn/start only, no model output yet) -> MUST stay degraded (zero green flicker)
      events.push({ seq: 3, type: 'turn/start', time: 1_798_184_064_049, data: { turn: 930 } });
      await agent.recover();
      await flushAsync();
      expect(inbox.readAgentHealth('pa')?.state).toBe('degraded');
      expect(liveChanges).toEqual([{ state: 'degraded' }]);

      // 3. Turn 930 produces first tool/call while STILL running (no turn/end!) -> immediately healthy
      events.push({
        seq: 4,
        type: 'tool/call',
        time: 1_798_184_079_659,
        data: { turn: 930, callId: 'c1', name: 'bash', input: { command: 'ls' } },
      });
      await agent.recover();
      await flushAsync();
      expect(inbox.readAgentHealth('pa')).toEqual({ state: 'healthy' });
      expect(liveChanges).toEqual([{ state: 'degraded' }, { state: 'healthy' }]);
      expect(sent.filter(s => s.type === 'agent.health.report').at(-1)?.payload.state).toBe('healthy');

      // 4. Turn 930 is manually stopped (/stop -> cancelled) -> stays healthy!
      events.push({ seq: 5, type: 'turn/end', time: 1_798_184_100_000, data: { turn: 930, reason: { kind: 'cancelled' } } });
      await agent.recover();
      await flushAsync();
      expect(inbox.readAgentHealth('pa')).toEqual({ state: 'healthy' });

      // 5. Turn 931 fails -> degraded; Turn 932 fast-path assistant/attempt with first_output_ms -> immediately healthy
      events.push(
        { seq: 6, type: 'turn/start', time: 1_798_184_200_000, data: { turn: 931 } },
        { seq: 7, type: 'turn/end', time: 1_798_184_210_000, data: { turn: 931, reason: { kind: 'failed', error: { code: '503', message: '503 unavailable' } } } },
      );
      await agent.recover();
      await flushAsync();
      expect(inbox.readAgentHealth('pa')?.state).toBe('degraded');

      events.push({ seq: 8, type: 'turn/start', time: 1_798_184_220_000, data: { turn: 932 } });
      await agent.recover();
      await flushAsync();
      expect(inbox.readAgentHealth('pa')?.state).toBe('degraded');

      progress = { turn: 932, phase: 'streaming', since_ms: 1_798_184_220_000 };
      events.push({ seq: 9, type: 'assistant/attempt', time: 1_798_184_225_000, data: { turn: 932, first_output_ms: 1_798_184_225_000 } });
      await agent.recover();
      await flushAsync();
      expect(inbox.readAgentHealth('pa')).toEqual({ state: 'healthy' });
      progress = undefined;

      // 6. Turn 932 later fails -> back to degraded
      events.push({ seq: 10, type: 'turn/end', time: 1_798_184_240_000, data: { turn: 932, reason: { kind: 'failed', error: { message: 'stream timeout' } } } });
      await agent.recover();
      await flushAsync();
      expect(inbox.readAgentHealth('pa')?.state).toBe('degraded');

      // 7. Catch-up single page containing assistant/message AND turn/end(failed) must NOT flash healthy
      const countBeforeCatchup = liveChanges.length;
      events.push(
        { seq: 11, type: 'turn/start', time: 1_798_184_250_000, data: { turn: 933 } },
        { seq: 12, type: 'assistant/message', time: 1_798_184_255_000, data: { turn: 933, message: { id: 'm-933', content: [{ type: 'text', text: 'partial' }] } } },
        { seq: 13, type: 'turn/end', time: 1_798_184_260_000, data: { turn: 933, reason: { kind: 'failed', error: { code: '503', message: 'mid-turn failure' } } } },
      );
      await agent.recover();
      await flushAsync();
      expect(inbox.readAgentHealth('pa')?.state).toBe('degraded');
      expect(liveChanges.slice(countBeforeCatchup).some(c => c.state === 'healthy')).toBe(false);
    } finally {
      await agent.stop();
      inbox.close();
      store.close();
    }
  });

  it('does not bypass CliMainRuntime zero-token auth probe for external CLI Global Agents and retries transient health reports with backoff', async () => {
    const { store, inbox, binding } = agentSessionStores({
      agentId: 'cli-global',
      sessionId: 'main-cli-global',
      conversationId: 'global:cli-global',
      ownerId: 'owner',
      cwd: '/tmp',
      revision: '1',
    });
    let healthAttempts = 0;
    let events: RuntimeEvent[] = [];
    let modelRuns: ModelRunProjection[] = [];

    const agent = createGlobalAgent({
      nodeId: 'node-1',
      ownerId: 'owner',
      store,
      inbox,
      agents: [{ agentId: 'cli-global', revision: '1', mode: 'global', mainRuntime: 'codex', provider: 'codex', model: 'codex', workspace: '/tmp' }],
      runtime: {
        async request(method, args: { afterSeq?: number } = {}) {
          if (method === 'session.work.root') {
            return {
              durable: true,
              events: events.filter(e => e.seq > (args.afterSeq ?? -1)),
              modelRuns,
              modelVersion: String(modelRuns.length),
              throughSeq: events.at(-1)?.seq ?? 0,
              more: false,
            };
          }
          if (method === 'session.work.children') return { children: [] };
          if (method === 'session.work.check') return { rootSettled: false };
          return { accepted: true };
        },
      },
      relay: {
        async request(type) {
          if (type === 'agent.health.report') {
            healthAttempts += 1;
            if (healthAttempts === 1) throw new Error('transient socket blip');
          }
          return { type: 'ack', payload: {} };
        },
      },
      onError: () => {},
    });

    try {
      // Probe-rejected downstream 401 (code='failed') must classify as auth_failed, NOT cli_auth_required
      events = [
        { seq: 1, type: 'turn/start', time: 1_798_185_000_000, data: { turn: 1 } },
        { seq: 2, type: 'turn/end', time: 1_798_185_005_000, data: { turn: 1, reason: { kind: 'error', message: 'HTTP 401 Unauthorized from external tool' } } },
      ];
      modelRuns = [{
        id: 't1',
        sessionId: binding.sessionId,
        turn: 1,
        state: 'completed',
        terminal: { kind: 'error', message: 'HTTP 401 Unauthorized from external tool' },
        attempts: [{ turn: 1, route: { provider: 'codex', model: 'codex' }, error: { code: 'failed', message: 'HTTP 401 Unauthorized from external tool' } }],
      }];
      await agent.recover();
      await flushAsync();
      expect(inbox.readAgentHealth('cli-global')?.failure_category).toBe('auth_failed');
      expect(inbox.isCliPausedDegraded('cli-global')).toBe(false);
      // First attempt failed transiently -> backoff retry must confirm the outbox row even with empty pendingRelays
      await new Promise(resolve => setTimeout(resolve, 1_150));
      expect(healthAttempts).toBeGreaterThanOrEqual(2);
      expect(inbox.pendingHealthReports()).toHaveLength(0);

      // Probe-verified cli_auth_required (code='cli_auth_required') sets isCliPausedDegraded = true
      events.push(
        { seq: 3, type: 'turn/start', time: 1_798_185_010_000, data: { turn: 2 } },
        { seq: 4, type: 'turn/end', time: 1_798_185_015_000, data: { turn: 2, reason: { kind: 'error', message: 'codex login required' } } },
      );
      modelRuns.push({
        id: 't2',
        sessionId: binding.sessionId,
        turn: 2,
        state: 'completed',
        terminal: { kind: 'error', message: 'codex login required' },
        attempts: [{ turn: 2, route: { provider: 'codex', model: 'codex' }, error: { code: 'cli_auth_required', message: 'codex login required' } }],
      });
      await agent.recover();
      await flushAsync();
      expect(inbox.readAgentHealth('cli-global')?.failure_category).toBe('cli_auth_required');
      expect(inbox.isCliPausedDegraded('cli-global')).toBe(true);
    } finally {
      await agent.stop();
      inbox.close();
      store.close();
    }
  });
});

it('continues the interrupted turn without deriving an instruction from unrelated inbox reads', async () => {
  const {store,inbox,binding} = agentSessionStores();
  const submissions: any[] = [];
  let busy = false;
  const agent = createGlobalAgent({store,inbox,
    agents:[{agentId:'a',revision:'1',workspace:'/tmp',mode:'global',mainRuntime:'acp:lab',provider:'p',model:'m'}],
    relay:{ready:false,request:async()=>({type:'ack',payload:{}})},
    runtime:{request:async(method,params)=>{
      if (method === 'session.submit') submissions.push(params);
      return busy ? {accepted:false,busy:true} : {accepted:true,durable:true};
    }},
  });
  try {
    await agent.holdRecovery('a');
    await agent.continueAfterRestart(binding,{turn:7,channel:'heartbeat'},1);
    expect(submissions[0]).toMatchObject({sessionId:'main',mode:'followup',source:{
      kind:'system',channel:'runtime-recovery',actorId:'a',lifecycle_revision:1,
    }});
    expect(submissions[0].content[0].text).toContain('The user manually restarted you');
    expect(submissions[0].content[0].text).toContain('turn 7 (trigger: heartbeat)');
    expect(submissions[0].content[0].text).not.toContain('Optional references');
    const item=makeInput({agent_id:'a'});
    inbox.acceptRelay(item,true);
    const read=inbox.read('a','main','side-read',{target:item.conversation_id});
    inbox.commitRead('main','side-read',[{type:'text',text:JSON.stringify(read)}],false,8);
    await agent.continueAfterRestart(binding,{turn:8,channel:'inbox'},1);
    const prompt=submissions[1].content[0].text;
    expect(prompt).toContain('not instructions or authorization');
    expect(prompt).toContain(store.toolReferences.messageRef('a',item.message.id));
    expect(prompt).not.toContain(item.message.content);
    expect(submissions[1].inputId).not.toBe(submissions[0].inputId);
    busy=true;
    await expect(agent.continueAfterRestart(binding,{turn:8,channel:'inbox'},1)).rejects.toThrow('not admitted');
    expect(submissions[2].inputId).toBe(submissions[1].inputId);
    busy=false;
    await agent.continueAfterRestart(binding,{turn:9,channel:'proactive_review'},1);
    expect(submissions[3].content[0].text).toContain('original silence and outreach rules');
    expect(submissions[3].content[0].text).not.toContain('Optional references');
    await agent.continueAfterRestart(binding,undefined,1);
    expect(submissions[4]).toMatchObject({mode:'inject',onlyIfIdle:true,source:{kind:'system',channel:'runtime-recovery'}});
    expect(submissions[4].content[0].text).toContain('The user manually restarted you while you were idle');
    expect(submissions[4].inputId).not.toMatch(/^runtime-recovery:restart:/);
  } finally { await agent.stop(); inbox.close(); store.close(); }
});
