import type {ModelRunProjection, NodeProgress, RuntimeEvent, RuntimeProgress, WorkPayloads, WorkRetrySummary} from '@nano/product-contracts';

/** Persisted with the source cursor so re-reading a page cannot add to its count. */
export interface RetryCheckpoint {
  turn:number;
  nativeTurn:number;
  step:number;
  started:number|null;
  retry?:WorkRetrySummary;
}

function reason(failure:unknown):WorkRetrySummary['reason'] {
  const code=(failure as {code?:string}|undefined)?.code;
  if (code==='TIMEOUT') return 'timeout';
  if (code==='TRANSPORT') return 'interrupted';
  if (code==='NETWORK'||code==='SERVER') return 'connection';
  return 'unknown';
}

/** Consume only the newly committed prefix, even when the logical turn spans many pages. */
export function foldRetries(events:RuntimeEvent[], runs:ModelRunProjection[], prior?:RetryCheckpoint,
  through=-1, live?:RuntimeProgress) {
  let next=prior;
  const finished:{turn:number;seq:number;summary:WorkPayloads['retry_summary']}[]=[];
  for (const event of events) {
    if (event.seq<=through) continue;
    const {type,data,time,seq}=event;
    if (type==='step/start') {
      const nativeTurn=Number(data.turn);
      const turn=runs.find(run=>run.attempts.some(a=>a.turn===nativeTurn))?.turn??nativeTurn;
      next={turn,nativeTurn,step:Number(data.step),started:null};
    }
    if (!next || next.nativeTurn!==data.turn) continue;
    if (live?.native_turn===next.nativeTurn && live.step===next.step && live.started_ms!=null && next.started===null)
      next={...next,started:live.started_ms};
    if (type==='llm/retry') {
      const retry=next.retry??{segment_id:String(seq),started_ms:next.started,retry_count:0,last_retry_ms:null};
      next={...next,retry:{...retry,reason:reason(data.failure)}};
    } else if (type==='llm/retry-started' && next.retry) {
      next={...next,retry:{...next.retry,retry_count:next.retry.retry_count+1,last_retry_ms:time}};
    } else if (type==='turn/end'||type==='assistant/message'||type==='tool/call'||(type==='assistant/attempt' && typeof data.first_output_ms==='number')) {
      const kind=(data.reason as {kind?:string}|undefined)?.kind;
      const outcome=type!=='turn/end'||kind==='completed'?'recovered':kind==='error'?'failed':'interrupted';
      const ended_ms=typeof data.first_output_ms==='number'?data.first_output_ms:time;
      if (next.retry) finished.push({seq,turn:next.turn,summary:{...next.retry,ended_ms,outcome}});
      next=type==='turn/end'?undefined:{...next,retry:undefined,started:null};
    }
  }
  // Stream start can arrive without a new durable event.
  if (next && next.started===null && live?.native_turn===next.nativeTurn && live.step===next.step && live.started_ms!=null)
    next={...next,started:live.started_ms};
  return {next,finished};
}

/** Only expose a retry whose native attempt has reached the durable page. */
export function liveProgress(session_id:string, stage:RuntimeProgress, runs:ModelRunProjection[], current?:RetryCheckpoint):
    Omit<NodeProgress,'revision'>|undefined {
  const turn=runs.find(run=>run.attempts.some(a=>a.turn===stage.native_turn))?.turn ??
    (current?.nativeTurn===stage.native_turn ? current.turn : stage.native_turn);
  const retry=stage.phase==='retrying' ? current?.retry : undefined;
  if (stage.phase==='retrying' && retry?.segment_id!==String(stage.retry_seq)) return;
  return {session_id,turn_id:String(turn),native_turn:stage.native_turn,phase:stage.phase,
    since_ms:retry?.started_ms??stage.since_ms,...(retry?{retry}:{})};
}
