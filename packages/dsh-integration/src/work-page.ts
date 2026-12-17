import {runFirstTokenTime} from '@deepseek-ai/dsh-llm';
import {hasModelOutput} from './stream-output.js';
import { randomUUID } from 'node:crypto';
import { RpcError } from './rpc.js';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import type { ModelRunProjection, RuntimeEvent, RuntimeWorkCatalog, RuntimeWorkChild, RuntimeWorkPage, TrajectoryRun } from '@nano/product-contracts';

export const workPageBytes = 1024 * 1024;
export const workPageItems = 256;

export const jsonBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value)) + 1;

/** Retain the fields consumed by Work; the native log owns request reconstruction. */
export function workEvent(event: SessionEvent): RuntimeEvent {
  const base = event as RuntimeEvent;
  if (event.type==='assistant/attempt' || event.type==='assistant/message') {
    for (const record of event.data.stream??[]) {
      // Match the live stream, where a tool name alone does not confirm recovery.
      const first=record.type==='chunk' ? (hasModelOutput(record.chunk)?record.time:undefined)
        : runFirstTokenTime(record.type==='tool-call-chunks'?{...record,name:undefined}:record);
      if (first!==undefined) return {...base,data:{...base.data,first_output_ms:first}};
    }
  }
  if (event.type === 'request/header') return {...base, data:{header:{config:{model:event.data.header.config?.model}}}};
  if (event.type === 'request/context') return {...base, data:{model:event.data.model, contextWindow:event.data.contextWindow}};
  return base;
}

/** Build one durable page without copying or serializing its unprocessed suffix. */
export async function workPage(input: {
  afterSeq: number; replayFrom?: number; firstOwn: number; head: number;
  eventAt(seq: number): SessionEvent | undefined;
  present(event: SessionEvent): Promise<SessionEvent>;
  model(turn: number): ModelRunProjection | undefined;
  modelVersion: string;
}): Promise<RuntimeWorkPage> {
  const {afterSeq, replayFrom, firstOwn, head, eventAt, present, model, modelVersion} = input;
  const events: RuntimeEvent[] = [];
  const modelRuns = new Map<string, ModelRunProjection>();
  const inheritedThrough = Math.min(head, firstOwn - 1);
  let throughSeq = Math.max(afterSeq, inheritedThrough);
  let bytes = 256 + modelVersion.length;
  const prior = replayFrom !== undefined && replayFrom <= afterSeq ? eventAt(replayFrom) : undefined;
  const carried = prior?.type === 'turn/start' ? model(prior.data.turn) : undefined;
  if (carried) { modelRuns.set(carried.id, carried); bytes += jsonBytes(carried); }
  // Freeze the model sidecars at the native cut before asynchronous presenter reads.
  const candidates:{source:SessionEvent;run?:ModelRunProjection}[]=[];
  for (let seq=throughSeq+1; seq<=head && candidates.length<workPageItems; seq++) {
    const source=eventAt(seq);
    if (!source) throw new Error(`Missing native Work event at ${seq}`);
    const turn=(source as RuntimeEvent).data.turn;
    candidates.push({source,run:typeof turn==='number' ? model(turn) : undefined});
  }
  for (const {source,run} of candidates) {
    const event = workEvent(await present(source));
    const fresh = run && !modelRuns.has(run.id) ? run : undefined;
    const size = jsonBytes(event) + (fresh ? jsonBytes(fresh) : 0);
    // One unusually large record makes progress alone, preserving its complete content.
    if (events.length && bytes + size > workPageBytes) break;
    events.push(event);
    throughSeq = source.seq;
    bytes += size;
    if (fresh) modelRuns.set(fresh.id, fresh);
    if (bytes >= workPageBytes) break;
  }
  return {durable:true, events, modelRuns:[...modelRuns.values()], modelVersion, throughSeq, more: throughSeq < head,
    ...(inheritedThrough > afterSeq ? {inheritedThroughSeq:inheritedThrough} : {})};
}

function firstTurn(first: number, last: number, eventAt: (seq: number) => SessionEvent | undefined) {
  for (let seq = first; seq <= last; seq++) {
    const event = eventAt(seq);
    if (event?.type === 'turn/start') return event;
  }
}

/** Match a Work turn to the first native turn in a tool-launched residency. */
export function childToolLaunches(page: RuntimeWorkPage, runs: TrajectoryRun[], firstOwn: number,
    eventAt: (seq: number) => SessionEvent | undefined): NonNullable<RuntimeWorkPage['toolLaunches']> {
  const launches: NonNullable<RuntimeWorkPage['toolLaunches']> = [];
  for (const event of page.events) {
    if (event.type !== 'turn/start') continue;
    const run = runs.findLast(candidate => candidate.startSeq !== undefined && candidate.startSeq <= event.seq);
    if (!run?.callId || run.kind !== 'tool' || run.startSeq === undefined ||
        (run.endSeq !== undefined && run.endSeq < event.seq)) continue;
    if (firstTurn(Math.max(firstOwn, run.startSeq), event.seq, eventAt)?.seq !== event.seq) continue;
    const nativeTurn = Number(event.data.turn);
    const logicalRun = page.modelRuns.find(model => model.attempts.some(attempt => attempt.turn === nativeTurn));
    launches.push({runId:run.runId, callId:run.callId, turn:logicalRun?.turn ?? nativeTurn});
  }
  return launches;
}

/** Read only launch boundaries when an older checkpoint already covers the tool and message bodies. */
export function historicalToolLaunches(runs: TrajectoryRun[], cursor: number, firstOwn: number, through: number,
    eventAt: (seq: number) => SessionEvent | undefined, model: (turn: number) => ModelRunProjection | undefined) {
  const ordered = runs.filter(run => run.startSeq !== undefined && run.startSeq <= through)
    .sort((a, b) => a.startSeq! - b.startSeq!);
  const end = Math.min(ordered.length, cursor + workPageItems);
  const toolLaunches: NonNullable<RuntimeWorkPage['toolLaunches']> = [];
  for (let i = cursor; i < end; i++) {
    const run = ordered[i]!;
    if (!run.callId || run.kind !== 'tool') continue;
    const next = ordered[i + 1]?.startSeq;
    const stop = Math.min(through, run.endSeq ?? through, next === undefined ? through : next - 1);
    const start = firstTurn(Math.max(firstOwn, run.startSeq!), stop, eventAt);
    if (start) toolLaunches.push({runId:run.runId, callId:run.callId, turn:model(start.data.turn)?.turn ?? start.data.turn});
  }
  return {toolLaunches, ...(end < ordered.length && {launchHistoryNext: end})};
}

interface CatalogScan {
  iterator: AsyncIterator<RuntimeWorkChild>;
  stoppedRevision?: number;
  last?: RuntimeWorkCatalog;
  input?: string;
  pending?: RuntimeWorkChild;
}

/** One recoverable in-memory catalog walk per root. Durable event checkpoints survive a lost scan. */
export class WorkCatalogPages {
  private readonly scans = new Map<string,CatalogScan>();

  async forget(root: string): Promise<void> {
    const scan = this.scans.get(root);
    this.scans.delete(root);
    await scan?.iterator.return?.();
  }

  async read(root: string, cursor: string | undefined, stoppedRevision: number | undefined,
    open: () => AsyncIterator<RuntimeWorkChild>): Promise<RuntimeWorkCatalog> {
    let scan = this.scans.get(root);
    if (cursor === undefined) {
      await this.forget(root);
      scan = {iterator:open(),stoppedRevision};
      this.scans.set(root,scan);
    } else {
      if (!scan || scan.stoppedRevision !== stoppedRevision) throw new RpcError(-32005,'Work catalog position changed');
      if (scan.input === cursor && scan.last) return scan.last;
      if (scan.last?.next !== cursor) throw new RpcError(-32005,'Work catalog position changed');
    }

    const reply: RuntimeWorkCatalog = {children:[]};
    let bytes = 128;
    try {
      for (;;) {
        if (!scan.pending) {
          const next = await scan.iterator.next();
          if (next.done) break;
          scan.pending = next.value;
        }
        const size = jsonBytes(scan.pending);
        if (reply.children.length && (reply.children.length >= workPageItems || bytes + size > workPageBytes)) {
          reply.next = randomUUID();
          break;
        }
        reply.children.push(scan.pending);
        scan.pending = undefined;
        bytes += size;
      }
      scan.last = reply;
      scan.input = cursor;
      return reply;
    } catch (error) {
      await this.forget(root);
      throw error;
    }
  }
}
