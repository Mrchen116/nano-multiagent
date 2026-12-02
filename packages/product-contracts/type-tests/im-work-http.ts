import {workHttp,workReads} from '../src/im-work-http.js';
function workOperations() {
  // @ts-expect-error combined and ordinary pages use distinct cursors
  workReads.view('global',{catalog:'separate',timeline:'combined',before_turn:'turn'});
  // @ts-expect-error focus requires a message identity
  workReads.focus('global');
  // @ts-expect-error the permission body must contain the selected decision
  workHttp.permission.request({params:{agent_id:'global',request_id:'card'},body:{reason:'why'}});
  // @ts-expect-error an item read cannot omit the enclosing turn
  workReads.item({agent_id:'global',session_id:'s'},'item');
  // @ts-expect-error the session catalog response has no turn list
  workReads.catalog('global',{}).decode({}).turns satisfies unknown[];
}
