import {expect,it} from 'vitest';
import {foldRetries,type RetryCheckpoint} from '../src/work-retry-summary.js';
import type {RuntimeEvent} from '@nano/product-contracts';

const event=(seq:number,type:string,extra={})=>({seq,time:100+seq,type,data:{turn:25,step:2,...extra}});
const retry=(seq:number)=>event(seq,'llm/retry',{failure:{code:'TIMEOUT',message:'private error'}});
it.each([10,100000])('keeps a fixed checkpoint and archives once across %i starts, replay and restart',n=>{
  let state:RetryCheckpoint|undefined;
  let through=-1;
  const consume=(events:RuntimeEvent[])=>{
    const page=foldRetries(events,[],state,through);
    through=events.at(-1)!.seq;
    state=JSON.parse(JSON.stringify(page.next??null))??undefined;
    return page.finished;
  };
  consume([event(0,'step/start'),retry(1)]);
  expect(state?.retry).toMatchObject({segment_id:'1',retry_count:0,last_retry_ms:null});
  for(let offset=0;offset<n;offset+=100){
    const page=Array.from({length:Math.min(n-offset,100)},(_,i)=>[
      event((offset+i)*2+2,'llm/retry-started'),retry((offset+i)*2+3),
    ]).flat();
    expect(consume(page)).toEqual([]);
    expect(consume(page)).toEqual([]);
  }
  expect(JSON.stringify(state).length).toBeLessThan(350);
  const closed=consume([event(2*n+2,'assistant/message')]);
  expect(closed).toHaveLength(1);
  expect(closed[0].summary).toMatchObject({retry_count:n,reason:'timeout',outcome:'recovered',last_retry_ms:100+2*n});
  expect(JSON.stringify(closed)).not.toContain('private error');
  expect(consume([event(2*n+2,'assistant/message')])).toEqual([]);
  expect(consume([retry(2*n+3),event(2*n+4,'turn/end',{reason:{kind:'aborted'}})])[0].summary)
    .toMatchObject({segment_id:String(2*n+3),outcome:'interrupted',retry_count:0});
});

it('freezes recovered duration at the first output instead of the end of a long stream',()=>{
  const page=foldRetries([event(0,'step/start'),retry(1),event(125100,'assistant/message',{first_output_ms:200})],[]);
  expect(page.finished[0].summary.ended_ms).toBe(200);
});
