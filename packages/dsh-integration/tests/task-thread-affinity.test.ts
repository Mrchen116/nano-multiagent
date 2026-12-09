import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { nativeRuntimeHome } from './helpers/native-runtime-home.js';
import { registerNoopTaskContext } from './helpers/noop-task-context.js';
import { RuntimeClient } from '../lib/client.js';
import { taskGraphParameters } from '../src/features/task-graph-schema.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

describe('dsh-integration task thread affinity context', () => {
  it('documents thread target semantics in task_graph schema and builtin skills', async () => {
    const targetDescription = String(((taskGraphParameters.properties as Record<string, any>).target as { description: string }).description);
    expect(targetDescription).toContain('<chat_id>:<root_id>');
    expect(targetDescription).toContain('current:<root_id>');

    const ongoingSkill = await readFile(join(repoRoot, 'packages/personal-assistant/assets/skills/nano-ongoing-work/SKILL.md'), 'utf8');
    expect(ongoingSkill).toContain('<chat_id>:<root_id>');
    expect(ongoingSkill).toContain('delivery_target');

    const proactiveSkill = await readFile(join(repoRoot, 'packages/personal-assistant/assets/skills/nano-proactive-care/SKILL.md'), 'utf8');
    expect(proactiveSkill).toContain('<chat_id>:<root_id>');
    expect(proactiveSkill).toContain('thread');
  });

  it('delivers short conversation_id + thread_root_id + delivery_target in global system prompt, task-execution, and task-feedback for global and single_thread modes', async () => {
    for (const mode of ['global', 'single_thread'] as const) {
      const { home, startClient, removeHome, installTestPlugin } = await nativeRuntimeHome(`nano-task-thread-${mode}-`);
      let client: RuntimeClient | undefined;
      try {
        await installTestPlugin('task-thread-probe', 'probe.mjs', `import {appendFile} from 'node:fs/promises';
export const name='task-thread-probe';export const inject=['llm'];
export function apply(ctx){let step=0;ctx.on('llm/stream',async function*(o){
 step++;await appendFile(process.env.DSH_HOME+'/calls',JSON.stringify({system:o.systemPrompt??o.system??o.messages.filter(m=>m.role==='system'),messages:o.messages})+'\\n');
 const feedback=o.messages.findLast(m=>m.role==='user'&&m.source?.channel==='task-feedback');
 const data=feedback&&JSON.parse(feedback.content[0].text.split('\\n').find(line=>line.startsWith('{')));
 let block;
 if(step===1)block={type:'tool-call',id:'apply-1',name:'task_graph',arguments:JSON.stringify({action:'apply',graph_id:'tg_1',base_revision:1,request_key:'rk-1',change_note:'Done',operations:[{op:'update_task',node_id:'n1',patch:{status:'in_review',result:'Ready'}}]})};
 else if(step===2&&data)block={type:'tool-call',id:'send-1',name:'send_message',arguments:JSON.stringify({target:data.delivery_target,text:'Delivered to thread'})};
 else block={type:'text',text:${JSON.stringify(mode === 'single_thread' ? 'NO_REPLY' : 'Delivered privately.')}};
 yield{type:'block-end',index:0,block};yield{type:'finish',reason:{kind:block.type==='tool-call'?'tool-calls':'stop'}};
});}`);

        client = startClient();
        registerNoopTaskContext(client);
        let done = false;
        const sent: Record<string, unknown>[] = [];
        const task = {
          graph_id: 'tg_1',
          node_id: 'n1',
          title: 'Thread task',
          status: 'doing' as const,
          updated_at: '2026-12-06T00:00:00Z',
          revision: 1,
          unwoken_doing: true,
          doing_wake: { revision: 1, at: '2026-12-06T00:00:00Z', actor: { type: 'user' as const, id: 'owner' }, assignee_id: 'a' },
          conversation: { id: 'conv_long_canonical_1234567890' },
          conversation_ref: 'c_ab12cd',
          thread_root_id: 'm_98fe76',
          delivery_target: 'c_ab12cd:m_98fe76',
          relative_url: '/tasks/tg_1',
        };
        client.rpc.handle('product.task_execution.ack', () => ({ ok: true }));
        client.rpc.handle('product.task_execution.snapshot', () => (done ? { kind: 'quiescent', tasks: [] } : { kind: 'continue', tasks: [task] }));
        client.rpc.handle('product.call', value => {
          const call = value as { method: string; args: Record<string, unknown> };
          if (call.method === 'task_graph') {
            done = true;
            return {
              ok: true,
              result: {
                graph_id: 'tg_1',
                revision: 2,
                changed_ids: ['n1'],
                conversation_id: 'c_ab12cd',
                thread_root_id: 'm_98fe76',
                delivery_target: 'c_ab12cd:m_98fe76',
                feedback: {
                  conversation_id: 'c_ab12cd',
                  thread_root_id: 'm_98fe76',
                  delivery_target: 'c_ab12cd:m_98fe76',
                  tasks: [{ node_id: 'n1', title: 'Thread task', status: 'in_review', result: 'Ready' }],
                },
              },
            };
          }
          if (call.method === 'send_message') {
            sent.push(call.args);
            return { status: 'sent', message_id: 'sent_1' };
          }
          throw new Error(`Unexpected call ${call.method}`);
        });

        await client.rpc.request('initialize', {
          protocol: 1,
          agents: [{
            features: { task_graph: true, intelligent_ui: false, cron_scheduling: true },
            agentId: 'a',
            mode,
            revision: '1',
            provider: 'deepseek-official',
            model: 'deepseek-flash',
            toolAllowlist: ['task_graph', 'send_message'],
            approval: { dangerouslySkipPermissions: true },
          }],
          bindings: [],
        });
        await client.rpc.request('session.ensure', { sessionId: 's', agentId: 'a', ownerId: 'owner', revision: '1', cwd: home });
        await expect.poll(() => sent.length).toBe(1);
        await expect.poll(async () => (await client!.rpc.request('session.observe', { sessionId: 's' }) as { status: string }).status).toBe('idle');

        expect(sent[0]).toMatchObject({ target: 'c_ab12cd:m_98fe76' });
        const calls = (await readFile(join(home, 'calls'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));

        // Inspect assembled global system prompt when in global mode
        if (mode === 'global') {
          const systemText = typeof calls[0].system === 'string' ? calls[0].system : JSON.stringify(calls[0].system);
          expect(systemText).toContain('across inbox, read_messages, search_messages, threads, task_graph and send_message');
          expect(systemText).toContain('delivery_target');
        }

        // Inspect assembled task-execution prompt on step 1
        const wakeMsg = calls[0].messages.find((m: any) => m.source?.channel === 'task-execution');
        const wakeText = wakeMsg.content[0].text as string;
        const wakeJson = JSON.parse(wakeText.split('\n').find(l => l.startsWith('{'))!);
        expect(wakeJson.tasks[0]).toMatchObject({
          conversation_id: 'c_ab12cd',
          thread_root_id: 'm_98fe76',
          delivery_target: 'c_ab12cd:m_98fe76',
        });
        expect(wakeText).not.toContain('conv_long_canonical_1234567890');
        if (mode === 'single_thread') {
          expect(wakeText).toContain('send_message(target=delivery_target) and end with NO_REPLY');
        } else {
          expect(wakeText).toContain("send_message to the Task's delivery_target");
        }

        // Inspect assembled task-feedback prompt on step 2
        const feedbackMsg = calls[1].messages.find((m: any) => m.source?.channel === 'task-feedback');
        const feedbackText = feedbackMsg.content[0].text as string;
        const feedbackJson = JSON.parse(feedbackText.split('\n').find(l => l.startsWith('{'))!);
        expect(feedbackJson).toMatchObject({
          conversation_id: 'c_ab12cd',
          thread_root_id: 'm_98fe76',
          delivery_target: 'c_ab12cd:m_98fe76',
        });
        expect(feedbackText).toContain("Stay within each Task's fixed conversation");
        expect(feedbackText).toContain('delivery_target');
      } finally {
        await removeHome(client, 'shutdown');
      }
    }
  }, 30_000);
});
