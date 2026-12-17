import type {AssistantStreamFrame} from '@deepseek-ai/dsh-agent';
import type {SessionEvent} from '@deepseek-ai/dsh-session';
import type {RuntimeProgress} from '@nano/product-contracts';
import {hasModelOutput} from './stream-output.js';

/** Track one live step per bound main session. No text, retry history or additional session writes. */
export class MainProgress {
  private readonly live = new Map<string, RuntimeProgress>();
  constructor(private readonly changed: (id:string)=>void) {}

  snapshot(id:string) { return this.live.get(id); }

  matches(id:string, nativeTurn:number, segmentId:string) {
    const current = this.live.get(id);
    return current?.phase === 'retrying' && current.native_turn === nativeTurn &&
      current.retry_seq !== undefined && String(current.retry_seq) === segmentId;
  }

  clear(id:string) { this.live.delete(id); }

  event(id:string, event:SessionEvent) {
    const state=this.live.get(id);
    const {seq,time:since_ms}=event;
    switch (event.type) {
      case 'turn/start':
      case 'step/start':
        this.live.set(id,{native_turn:event.data.turn,step:event.type==='step/start'?event.data.step:0,
          seq,phase:'preparing',since_ms,started_ms:null});
        break;
      case 'turn/end': this.clear(id); break;
      case 'tool/call':
      case 'tool/result':
      case 'step/end':
        if (state) this.live.set(id,{...state,seq,since_ms,phase:event.type==='tool/call'?'tool':'unknown',retry_seq:undefined});
        break;
      case 'llm/retry':
        if (state) this.live.set(id,{...state,seq,since_ms,phase:'retrying',retry_seq:state.retry_seq??seq});
        break;
    }
  }

  preparing(id:string,step:number) {
    const state=this.live.get(id);
    if (!state || state.phase!=='unknown') return;
    this.live.set(id,{...state,step,phase:'preparing',since_ms:Date.now(),started_ms:null});
    this.changed(id);
  }

  stream(id:string, frame:AssistantStreamFrame) {
    const state=this.live.get(id);
    if (!state) return;
    if (frame.type==='start') {
      // A new connection attempt is not evidence that a previous outage is over.
      if (state.phase==='retrying' || state.native_turn!==frame.turn || state.step!==frame.step) return;
      const now=Date.now();
      this.live.set(id,{...state,phase:'waiting',since_ms:now,started_ms:now});
    } else if (frame.type==='chunk' && hasModelOutput(frame.chunk)) {
      if (state.phase==='generating' && frame.time-state.since_ms<30_000) return;
      this.live.set(id,{...state,phase:'generating',retry_seq:undefined,since_ms:frame.time});
    } else return;
    this.changed(id);
  }
}
