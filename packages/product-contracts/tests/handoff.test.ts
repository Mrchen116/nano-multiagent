import {it,expect} from 'vitest';
import {handoffEventPage} from '../src/index.js';
import {fixedTools} from '../src/capabilities.js';

it('keeps read_handoff on roots only, independent of DSH context',()=>{
  for(const mode of ['single_thread','global']) {
    expect(fixedTools(mode,'root',false,'codex')).toContain('read_handoff');
    expect(fixedTools(mode,'subagent')).not.toContain('read_handoff');
  }
});
it('bounds pages and continues large results without splitting characters',()=>{
  const text = '中😀'.repeat(28000);
  const events = [0,1,2].map(seq=>({seq,time:1,type:'tool/result',data:{message:{toolCallId:'a',content:[{type:'text',text}]}}}));
  const first = handoffEventPage(events,{limit:2});
  expect(first.beforeSeq).toBe(1);
  expect(first.events.map(e=>e.seq)).toEqual([1,2]);
  let offset:number|undefined = 0;
  let full='';
  do {
    const page = handoffEventPage(events,{limit:1,detailSeq:1,offset});
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(65536);
    const message=page.events[0]!.data.message as typeof events[0]['data']['message'];
    const part=message.content[0]!.text;
    expect(part).not.toMatch(/[\ud800-\udfff]$/u);
    full+=part; offset=page.nextOffset;
  } while(offset!==undefined);
  expect(full).toBe(text);
});
