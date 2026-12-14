import { expect, it } from 'vitest';
import { InterruptedWork } from '../src/interrupted-work.js';
import { nodeShutdown } from '../src/input-evidence.js';

it.each([
  ['subagent-settled', 0],
  ['nano-system', 1],
  ['agent-message', 1],
] as const)('distinguishes claimed %s from a completed task on the next restart', async (kind, count) => {
  const source = kind === 'nano-system' ? {kind, channel:'runtime-recovery'} : {kind};
  const message = {id:'runtime-recovery:root:3', source};
  const events = [
    {type:'turn/start', data:{turn:1}},
    {type:'step/start', data:{turn:1}},
    {type:'turn/end', data:{turn:1, reason:{kind:'aborted',reason:nodeShutdown}}},
    {type:'agent/inbox/spliced', data:{target:'next-turn',start:0,inserted:[message]}},
    {type:'turn/start', data:{turn:2}},
    {type:'agent/inbox/spliced', data:{target:'next-turn',start:0,removedCount:1,inserted:[]}},
    {type:'turn/end', data:{turn:2,reason:{kind:'aborted',reason:nodeShutdown}}},
  ].map((event,index)=>({...event,seq:index+1,time:index+1}));
  const delivered: unknown[] = [];
  const root = {id:'root', inbox:{nextStep:[],nextTurn:[]}, session:{snapshotEvents:()=>events,isOwnSeq:()=>true},
    steer:(item:unknown)=>delivered.push(item)};
  const recovery = new InterruptedWork({sessions:{flush:async()=>true}} as never, {catalog:async function*(){}} as never);
  await recovery.recover(root as never, {agentId:'agent',revision:1});
  expect(delivered).toHaveLength(count);
  if (count) expect(delivered[0]).toMatchObject({id:'runtime-recovery:root:7'});
});
