import {expect,it,vi} from 'vitest';
import {ProgressPublisher} from '../src/work-progress.js';
it('replaces blocked updates, limits retry traffic, reconnects with only the latest snapshot and clears on exit',async()=>{
  vi.useFakeTimers();
  let online=true;
  let release!:()=>void;
  const send=vi.fn(async (_agent:string,_snapshot:unknown)=>{});
  send.mockImplementationOnce(()=>new Promise<void>(resolve=>{release=resolve;}));
  const reports=new ProgressPublisher(()=>online,send);
  const update=(retry_count:number)=>reports.update('agent',{session_id:'s',turn_id:'25',native_turn:25,
    since_ms:1,phase:'retrying',retry:{segment_id:'42',started_ms:1,last_retry_ms:2,retry_count,reason:'timeout'}});
  try {
    for (let i=0;i<=100000;i++) update(i);
    expect(send).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(29999);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenLastCalledWith('agent',expect.objectContaining({retry:expect.objectContaining({retry_count:100000})}));
    online=false;
    update(100001);update(100002);
    expect(send).toHaveBeenCalledTimes(2);
    online=true;reports.reconnect();
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls[2][1]).toMatchObject({retry:{retry_count:100002}});
    update(100002);
    reports.update('agent');
    await vi.advanceTimersByTimeAsync(60000);
    expect(send.mock.calls[3][1]).toEqual({revision:expect.any(Number)});
    expect(send).toHaveBeenCalledTimes(4);
  } finally {reports.stop();vi.useRealTimers();}
});
