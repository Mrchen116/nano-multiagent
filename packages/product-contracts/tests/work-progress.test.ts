import {expect,it} from 'vitest';
import {decodeWorkEvent} from '../src/work-event-codec.js';
import {workHttp} from '../src/im-work-http.js';

const retry = {segment_id:'12:4',started_ms:1,retry_count:100000,last_retry_ms:50,reason:'timeout'};
it('preserves only a bounded retry result, never the original failure or per-attempt history',()=>{
  const event={seq:1,event_id:'m:retry:12',session_id:'m',root_agent_id:'a',turn_id:'1',type:'retry_summary',
    payload:{...retry,ended_ms:60,outcome:'recovered'}};
  expect(decodeWorkEvent(event).fact).toMatchObject(event);
  for (const extra of [{error:'raw'}, {attempts:[]}, {retry_count:-1},{outcome:undefined}])
    expect(()=>decodeWorkEvent({...event,payload:{...event.payload,...extra}})).toThrow();
});
it('carries a live progress snapshot independently of the work revision',()=>{
  const progress={session_id:'m',turn_id:'1',phase:'retrying',since_ms:1,server_ms:55,quiet:false,retry};
  const activity={main_session_id:'m',main_execution:'running',node_connection_state:'online',record_sync_state:'current',
    revision:1,running_count:0,waiting_permission_count:0,next_cursor:null,sessions:[],latest_tool:null,progress};
  expect(workHttp.activity.response.parse(activity)).toHaveProperty('progress',progress);
});
