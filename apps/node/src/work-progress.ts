import {isDeepStrictEqual} from 'node:util';
import type {NodeProgress} from '@nano/product-contracts';

type Snapshot=Omit<NodeProgress,'revision'>;
type Slot={value?:Snapshot; revision:number; sending?:boolean; timer?:NodeJS.Timeout; segment?:string; next?:number};

/** Keep one replaceable observation per active agent, independent of durable Work delivery. */
export class ProgressPublisher {
  private revision=0;
  private slots=new Map<string,Slot>();
  constructor(private online:()=>boolean,private send:(id:string,state:NodeProgress|{revision:number})=>Promise<unknown>) {}

  update(id:string,value?:Snapshot) {
    const slot=this.slots.get(id)??{revision:0};
    if (isDeepStrictEqual(value,slot.value)) return;
    slot.value=value;
    slot.revision=++this.revision;
    this.slots.set(id,slot);
    this.flush(id,slot);
  }

  reconnect() {
    for (const [id,slot] of this.slots) {
      slot.next=undefined;
      slot.revision=++this.revision;
      this.flush(id,slot);
    }
  }

  stop() {
    for (const slot of this.slots.values()) clearTimeout(slot.timer);
    this.slots.clear();
  }

  private flush(id:string,slot:Slot) {
    if (slot.sending || this.slots.get(id)!==slot) return;
    clearTimeout(slot.timer);
    const {value,revision}=slot;
    if (!this.online()) {
      if (!value) this.slots.delete(id);
      return;
    }
    const segment=value?.retry && JSON.stringify([value.session_id,value.retry.segment_id]);
    const now=Date.now();
    if (segment && segment===slot.segment && slot.next && now<slot.next) {
      slot.timer=setTimeout(()=>this.flush(id,slot),slot.next-now).unref();
      return;
    }
    slot.sending=true;
    slot.segment=segment;
    slot.next=now+30_000;
    void this.send(id,{...value,revision}).then(()=>{
      slot.sending=false;
      if (slot.revision!==revision) this.flush(id,slot);
      else if (!value) this.slots.delete(id);
    },()=>{
      slot.sending=false;
      if (slot.revision!==revision) this.flush(id,slot);
      else if (this.online() && this.slots.get(id)===slot)
        slot.timer=setTimeout(()=>this.flush(id,slot),30_000).unref();
    });
  }
}
