import { expect, it } from 'vitest';
import type { SessionObservation } from '@deepseek-ai/dsh-session-query';
import type { Context } from '@deepseek-ai/cordis';
import { SessionId } from '@deepseek-ai/dsh-session';
import { SessionHandleClosedError } from '@deepseek-ai/dsh-session-persistence';
import { DescendantReader } from '../src/descendants.js';
import { workPage } from '../src/work-page.js';

it('restores cold catalog cuts and only reads changed child bodies for their trusted root', async () => {
  const root=SessionId('root'), child=SessionId('child'), grandchild=SessionId('grandchild');
  const entry=(id:string)=>({id,createdAt:1,mode:'one-shot'});
  const event=(seq:number)=>({seq,time:seq,type:'step/start',data:{turn:1}});
  const rootCut={header:{id:root},projections:{values:{subagentCatalog:[entry(child)]}}} as unknown as SessionObservation;
  const stored=new Map<string, unknown>();
  const workers = new Set<string>();
  const records=new Map<string, any>([
    [root,{revision:'r1',sizeBytes:100,cursor:0,children:[entry(child)],events:[event(0)]}],
    [child,{revision:'c1',sizeBytes:200,cursor:99,children:[],events:Array.from({length:100},(_,i)=>event(i))}],
  ]);
  const reads:string[]=[];
  const context=()=>({
    nanoWorkers:{isWorker:async(id:string)=>workers.has(id)}, effect:()=>{},
    storageDomain:{open:async()=>({table:()=>({entries:()=>stored.entries(),put:async(id:string,row:unknown)=>stored.set(id,row)}),close:async()=>{}})},
    sessions:{get:()=>undefined},
    agents:{get:()=>undefined},
    sessionPersistence:{identity:Symbol(),stat:async(id:string)=>records.has(id)?{...records.get(id),header:{id,createdAt:1,version:1,isSeeded:false}}:undefined},
    sessionQuery:{observeSession:async(id:string)=>{
      reads.push(id);const row=records.get(id);
      if(!row)throw new Error('missing');
      return {...row,source:'prepared',inheritedEventCount:1,projections:{values:{subagentCatalog:row.children,inbox:{'next-turn':[],'next-step':[]}}},[Symbol.dispose](){}};
    }},
  } as unknown as Context);
  async function catalog(reader:DescendantReader) {
    const result=[];
    for await(const row of reader.catalog(root))result.push(row);
    return result;
  }
  const first=new DescendantReader(context());
  expect(await catalog(first)).toMatchObject([{id:child,throughSeq:99}]);
  reads.length=0;
  const restarted=new DescendantReader(context());
  expect(await catalog(restarted)).toMatchObject([{id:child,throughSeq:99}]);
  expect(reads).toEqual([]);
  const cold=()=>{throw Error('fixture only has cold sessions');};
  await expect(restarted.eventPage(SessionId('other-root'),child,98,false,cold,cold)).rejects.toThrow('trusted Work lineage');
  const project=(afterSeq:number)=>restarted.eventPage(root,child,afterSeq,false,cold,cut=>workPage({
    afterSeq,firstOwn:cut.inheritedEventCount,head:cut.cursor,eventAt:seq=>cut.events[seq],
    present:async event=>event,model:()=>undefined,modelVersion:'none',
  }));
  const tail=await project(98);
  expect(tail).toMatchObject({throughSeq:99,more:false,events:[event(99)]});
  expect(reads).toEqual([child]);
  expect(await project(99)).toBeUndefined();
  expect(reads).toEqual([child]);
  records.set(child,{...records.get(child),revision:'c2',sizeBytes:201,cursor:100,children:[entry(grandchild)],events:[...records.get(child).events,event(100)]});
  expect(await catalog(restarted)).toMatchObject([{id:child,throughSeq:100},{id:grandchild,kind:'diagnostic',reason:'unavailable'}]);
  expect(await project(99)).toMatchObject({throughSeq:100,events:[event(100)]});

  const current=records.get(child);
  records.set(child,{...current,revision:'c3',sizeBytes:202,events:[...current.events.slice(0,-1),
    {seq:100,type:'turn/end',data:{turn:1,reason:{kind:'interrupted'}}}]});
  expect(await restarted.interruptedChildren(rootCut)).toEqual({interrupted:[{id:child,turnEnd:100}],complete:true});
  const saved=stored.get(Buffer.from(child).toString('base64url')) as {interruptedTurnEnd?:number};
  delete saved.interruptedTurnEnd; // An older catalog has a durable cut but no interruption witness.
  reads.length=0;
  const recovered=new DescendantReader(context());
  await recovered.ready;
  expect(await recovered.interruptedChildren(rootCut)).toEqual({interrupted:[{id:child,turnEnd:100}],complete:true});
  expect(await recovered.interruptedChildren(rootCut)).toEqual({interrupted:[{id:child,turnEnd:100}],complete:true});
  expect(reads).toEqual([child]);

  // A new native worker owns the whole subtree, including a helper discovered earlier.
  workers.add(child);
  reads.length = 0;
  expect(await catalog(recovered)).toMatchObject([{id:child,nativeWorker:true,hasChildren:false}]);
  expect(await recovered.targets(root, grandchild)).toEqual([]);
  expect(await recovered.targets(root, child)).toMatchObject([{id:child,nativeWorker:true}]);
  await expect(recovered.eventPage(root, grandchild, 0, false, cold, cold)).rejects.toThrow('no readable Work');
  expect(reads).toEqual([]);
  expect(await recovered.interruptedChildren(rootCut)).toEqual({interrupted:[{id:child,turnEnd:100}],complete:true});
  const nativeRecovery = [];
  for await (const row of recovered.catalog(root,'recovery')) nativeRecovery.push(row.id);
  expect(nativeRecovery).toEqual([child,grandchild]);
});

it.each([1000,10_000])('reads only the hot child with %i old siblings and requires its parent catalog flush', async count => {
  const root=SessionId('root'), child=SessionId('changed');
  const histories=Array.from({length:count},(_,i)=>({id:SessionId(`old-${i}`),createdAt:1,mode:'one-shot'}));
  const storage=[
    [Buffer.from(root).toString('base64url'),{rootId:root,active:false,cursor:0,children:histories}],
    [Buffer.from(child).toString('base64url'),{rootId:root,active:false,cursor:0,
      children:histories.map(entry=>({...entry,id:SessionId('grand-'+entry.id)}))}],
  ];
  const parent={id:root,seq:4,isOwnSeq:()=>true};
  const target={id:child,seq:8};
  const lookups:string[]=[];
  const writes:string[]=[];
  let durable=false;
  const reader=new DescendantReader({
    nanoWorkers:{isWorker:async()=>false}, effect:()=>{}, storageDomain:{open:async()=>({table:()=>({entries:()=>storage,put:async(id:string)=>writes.push(id)})})},
    sessions:{get:(id:string)=>{lookups.push(id);return id===root ? parent : id===child ? target : undefined;},
      flush:async(session:{id:string})=>session.id===root ? durable : true},
    sessionQuery:{observeSession:()=>{throw Error('hot read materialized history');}},
  } as unknown as Context);
  await reader.ready;
  reader.remember(parent as never,{type:'subagent/catalog',seq:3,time:1,data:{version:0,mode:'one-shot',childId:child,childCreatedAt:1}} as never,root);
  await expect(reader.targets(root,child)).rejects.toThrow('Parent catalog has no persistence barrier');
  durable=true;
  expect(await reader.targets(root,child)).toMatchObject([{id:child,parentId:root,throughSeq:7}]);
  const response={durable:true,events:[],modelRuns:[],modelVersion:'none',throughSeq:7,more:false} as const;
  await expect(reader.eventPage(root,child,4,false,async()=>({...response,events:[],modelRuns:[]}),async()=>{throw Error('cold read');})).resolves.toMatchObject({throughSeq:7});
  expect(lookups).toEqual([root,root,child,child]);
  expect(writes).toEqual([]);
});

it('does not accept an unflushed live cut acquired during a cold read', async () => {
  const root=SessionId('root'), child=SessionId('child'), reads: unknown[]=[];
  let attached=false, flushed=false;
  const reader=new DescendantReader({
    nanoWorkers:{isWorker:async()=>false}, effect:()=>{},storageDomain:{open:async()=>({table:()=>({entries:()=>[[Buffer.from(root).toString('base64url'),
      {rootId:root,active:false,cursor:0,children:[{id:child,createdAt:1,mode:'one-shot'}]}]]})})},
    sessions:{get:()=>attached ? {seq:5} : undefined,flush:async()=>flushed},
    sessionQuery:{observeSession:async(_id:string, options:unknown)=>{
      reads.push(options);attached=true;return {source:'live',[Symbol.dispose](){}};
    }},
  } as unknown as Context);
  await reader.ready;
  const read=()=>reader.eventPage(root,child,0,false,async(_session,head)=>({
    durable:true,events:[],modelRuns:[],modelVersion:'none',throughSeq:head,more:false,
  }),async()=>{throw Error('unflushed live cut accepted');});
  await expect(read()).rejects.toThrow('Child Session has no persistence barrier');
  flushed=true;
  await expect(read()).resolves.toMatchObject({throughSeq:4});
  expect(reads).toEqual([{projectionMode:'none'}]);
});

it('serves trusted Dreaming maintenance targets and event pages without polluting catalog() or accepting foreign roots', async () => {
  const root = SessionId('root'), other = SessionId('other'), dream = SessionId('dreaming-run-1');
  const event = (seq: number) => ({ seq, time: seq, type: 'step/start', data: { turn: 1 } });
  const records = new Map<string, any>([
    [root, { revision: 'r1', sizeBytes: 10, cursor: 0, children: [], events: [event(0)] }],
    [dream, { revision: 'd1', sizeBytes: 100, cursor: 2, events: [event(0), event(1), event(2)], header: { id: dream, parentSession: root, origin: 'subagent', createdAt: 1, version: 1, isSeeded: false } }],
  ]);
  const reads: string[] = [];
  const stored = new Map<string, unknown>();
  const ctx = {
    nanoWorkers: { isWorker: async () => false },
    effect: () => {},
    storageDomain: { open: async () => ({ table: () => ({ entries: () => stored.entries(), put: async (id: string, row: unknown) => stored.set(id, row) }), close: async () => {} }) },
    sessions: { get: () => undefined, flush: async () => true },
    agents: { get: () => undefined },
    sessionPersistence: { identity: Symbol(), stat: async (id: string) => records.has(id) ? { ...records.get(id) } : undefined },
    sessionQuery: {
      observeSession: async (id: string) => {
        reads.push(id);
        const row = records.get(id);
        if (!row) throw new Error('missing');
        return { ...row, source: 'prepared', inheritedEventCount: 0, projections: { values: { subagentCatalog: [], inbox: { 'next-turn': [], 'next-step': [] } } }, [Symbol.dispose]() {} };
      },
    },
  } as unknown as Context;
  const reader = new DescendantReader(ctx, async (reqRoot, reqChild) =>
    reqRoot === root && reqChild === dream
      ? { id: dream, parentId: root, label: 'Dreaming · 整合长期记忆', activity: 'inactive' }
      : undefined,
  );
  await reader.ready;

  // catalog() (session.work.children) must never include Dreaming maintenance sessions.
  const children = [];
  for await (const row of reader.catalog(root)) children.push(row);
  expect(children).toEqual([]);
  expect(reader.hasChild(dream)).toBe(false);
  expect(reader.rootOf(dream)).toBeUndefined();

  // Foreign root is rejected with -32004.
  const cold = (cut: SessionObservation) => workPage({
    afterSeq: -1, firstOwn: cut.inheritedEventCount, head: cut.cursor, eventAt: seq => cut.events[seq],
    present: async e => e, model: () => undefined, modelVersion: 'none',
  });
  await expect(reader.targets(other, dream)).rejects.toThrow('trusted Work lineage');
  await expect(reader.eventPage(other, dream, -1, false, async () => { throw Error('unexpected live'); }, cold)).rejects.toThrow('trusted Work lineage');

  // Owning root reads targets and cold eventPage, then reuses cached witness without re-opening observeSession.
  expect(await reader.targets(root, dream)).toMatchObject([{ kind: 'child', id: dream, parentId: root, mode: 'one-shot', label: 'Dreaming · 整合长期记忆', depth: 1, activity: 'inactive', hasChildren: false }]);
  reads.length = 0;
  expect(await reader.eventPage(root, dream, -1, false, async () => { throw Error('unexpected live'); }, cold)).toMatchObject({ durable: true, throughSeq: 2, events: [event(0), event(1), event(2)] });
  expect(reads).toEqual([dream]);
  expect(await reader.eventPage(root, dream, 2, false, async () => { throw Error('unexpected live'); }, cold)).toBeUndefined();
  expect(reads).toEqual([dream]);

  // Appending to the cold artifact invalidates the cached witness.
  records.set(dream, { ...records.get(dream), revision: 'd2', sizeBytes: 120, cursor: 3, events: [...records.get(dream).events, event(3)] });
  expect(await reader.eventPage(root, dream, 2, false, async () => { throw Error('unexpected live'); }, cut => workPage({
    afterSeq: 2, firstOwn: cut.inheritedEventCount, head: cut.cursor, eventAt: seq => cut.events[seq],
    present: async e => e, model: () => undefined, modelVersion: 'none',
  }))).toMatchObject({ durable: true, throughSeq: 3, events: [event(3)] });
  expect(reads).toEqual([dream, dream]);

  // Header mismatch fails closed with -32004 even if resolver matched.
  records.set(dream, { ...records.get(dream), revision: 'd3', header: { ...records.get(dream).header, parentSession: other } });
  await expect(reader.targets(root, dream)).rejects.toThrow('trusted Work lineage');
  await expect(reader.eventPage(root, dream, 3, false, async () => { throw Error('unexpected live'); }, cold)).rejects.toThrow('trusted Work lineage');

  // Non-subagent origin fails closed with -32004.
  records.set(dream, { ...records.get(dream), revision: 'd4', header: { ...records.get(dream).header, parentSession: root, origin: 'main' } });
  await expect(reader.targets(root, dream)).rejects.toThrow('trusted Work lineage');
  await expect(reader.eventPage(root, dream, 3, false, async () => { throw Error('unexpected live'); }, cold)).rejects.toThrow('trusted Work lineage');

  // Non-zero inheritedEventCount fails closed on cold observeSession.
  records.set(dream, { ...records.get(dream), revision: 'd5', header: { ...records.get(dream).header, parentSession: root, origin: 'subagent' } });
  const inheritedCtx = {
    ...ctx,
    sessionQuery: {
      observeSession: async (id: string) => ({ ...records.get(id), source: 'prepared', inheritedEventCount: 1, [Symbol.dispose]() {} }),
    },
  } as unknown as Context;
  const inheritedReader = new DescendantReader(inheritedCtx, async (reqRoot, reqChild) =>
    reqRoot === root && reqChild === dream
      ? { id: dream, parentId: root, label: 'Dreaming · 整合长期记忆', activity: 'inactive' }
      : undefined,
  );
  await expect(inheritedReader.eventPage(root, dream, -1, false, async () => { throw Error('unexpected live'); }, cold)).rejects.toThrow('trusted Work lineage');

  // Live session with mismatched header fails closed with -32004.
  const liveCtx = {
    ...ctx,
    sessions: { get: (id: string) => id === dream ? { id: dream, seq: 2, header: { parentSession: other, origin: 'subagent' }, inheritedEventCount: 0 } : undefined, flush: async () => true },
  } as unknown as Context;
  const liveReader = new DescendantReader(liveCtx, async (reqRoot, reqChild) =>
    reqRoot === root && reqChild === dream
      ? { id: dream, parentId: root, label: 'Dreaming · 整合长期记忆', activity: 'running' }
      : undefined,
  );
  await expect(liveReader.targets(root, dream)).rejects.toThrow('trusted Work lineage');
  await expect(liveReader.eventPage(root, dream, -1, false, async () => { throw Error('unexpected live'); }, cold)).rejects.toThrow('trusted Work lineage');

  // forget() clears cached maintenance witness cleanly.
  records.set(dream, { ...records.get(dream), revision: 'd2', sizeBytes: 120, cursor: 3, header: { ...records.get(dream).header, parentSession: root, origin: 'subagent' } });
  reader.forget([dream]);
  reads.length = 0;
  expect(await reader.eventPage(root, dream, 3, false, async () => { throw Error('unexpected live'); }, cut => workPage({
    afterSeq: 3, firstOwn: cut.inheritedEventCount, head: cut.cursor, eventAt: seq => cut.events[seq],
    present: async e => e, model: () => undefined, modelVersion: 'none',
  }))).toMatchObject({ durable: true, throughSeq: 3, events: [] });
  expect(reads).toEqual([dream]);
});

it('falls back to cold persistence when flush throws SessionHandleClosedError during concurrent handle disposal', async () => {
  const root = SessionId('root'), child = SessionId('child'), dream = SessionId('dreaming-closing');
  const event = (seq: number) => ({ seq, time: seq, type: 'step/start', data: { turn: 1 } });
  const records = new Map<string, any>([
    [root, { revision: 'r1', sizeBytes: 10, cursor: 0, children: [{ id: child, createdAt: 1, mode: 'one-shot' }], events: [event(0)] }],
    [child, { revision: 'c1', sizeBytes: 50, cursor: 1, children: [], events: [event(0), event(1)], header: { id: child, parentSession: root, origin: 'subagent', createdAt: 1, version: 1, isSeeded: false } }],
    [dream, { revision: 'd1', sizeBytes: 60, cursor: 2, children: [], events: [event(0), event(1), event(2)], header: { id: dream, parentSession: root, origin: 'subagent', createdAt: 1, version: 1, isSeeded: false } }],
  ]);

  let dreamLive = true;
  let childLive = true;
  let childObserveCalls = 0;
  const stored = new Map<string, unknown>();
  const ctx = {
    nanoWorkers: { isWorker: async () => false },
    effect: () => {},
    storageDomain: { open: async () => ({ table: () => ({ entries: () => stored.entries(), put: async (id: string, row: unknown) => stored.set(id, row) }), close: async () => {} }) },
    sessions: {
      get: (id: string) => {
        if (id === dream && dreamLive) {
          return { id: dream, seq: 3, header: { parentSession: root, origin: 'subagent' }, inheritedEventCount: 0 };
        }
        if (id === child && childLive) {
          return { id: child, seq: 2, header: { parentSession: root, origin: 'subagent' }, inheritedEventCount: 0 };
        }
        return undefined;
      },
      flush: async (session: { id: string }) => {
        if (session.id === dream) {
          dreamLive = false;
          throw new SessionHandleClosedError(dream, 'flush');
        }
        if (session.id === child) {
          childLive = false;
          throw new SessionHandleClosedError(child, 'flush');
        }
        return true;
      },
    },
    agents: { get: () => undefined },
    sessionPersistence: {
      identity: Symbol(),
      stat: async (id: string) => (records.has(id) ? { ...records.get(id) } : undefined),
    },
    sessionQuery: {
      observeSession: async (id: string) => {
        const row = records.get(id);
        if (!row) throw new Error('missing');
        if (id === child) {
          childObserveCalls++;
          // Simulate a race where the first observe() sees a live session that closes before post-observation flush.
          if (childObserveCalls === 1) {
            childLive = true;
            return {
              ...row,
              source: 'live',
              inheritedEventCount: 0,
              projections: { values: { subagentCatalog: row.children, inbox: { 'next-turn': [], 'next-step': [] } } },
              [Symbol.dispose]() {},
            };
          }
        }
        return {
          ...row,
          source: 'prepared',
          inheritedEventCount: 0,
          projections: { values: { subagentCatalog: row.children, inbox: { 'next-turn': [], 'next-step': [] } } },
          [Symbol.dispose]() {},
        };
      },
    },
  } as unknown as Context;

  const reader = new DescendantReader(ctx, async (reqRoot, reqChild) =>
    reqRoot === root && reqChild === dream
      ? { id: dream, parentId: root, label: 'Dreaming · 整合长期记忆', activity: 'running' }
      : undefined,
  );
  await reader.ready;

  // 1. Maintenance child eventPage() falls back cleanly from SessionHandleClosedError to cold persistence.
  const cold = (cut: SessionObservation) => workPage({
    afterSeq: -1, firstOwn: cut.inheritedEventCount, head: cut.cursor, eventAt: seq => cut.events[seq],
    present: async e => e, model: () => undefined, modelVersion: 'none',
  });
  const dreamPage = await reader.eventPage(
    root,
    dream,
    -1,
    false,
    async () => { throw new Error('should not serve live page after handle closed'); },
    cold,
  );
  expect(dreamPage).toMatchObject({ durable: true, throughSeq: 2, events: [event(0), event(1), event(2)] });

  // 2. catalog() / observe() survives SessionHandleClosedError on both pre- and post-observation flush.
  const rows = [];
  for await (const row of reader.catalog(root)) rows.push(row);
  expect(rows).toMatchObject([{ kind: 'child', id: child, throughSeq: 1 }]);
  expect(childObserveCalls).toBe(2);

  // 3. Regular child eventPage() also falls back cleanly to cold persistence when flush throws SessionHandleClosedError.
  childLive = true;
  const childPage = await reader.eventPage(
    root,
    child,
    -1,
    false,
    async () => { throw new Error('should not serve live page after handle closed'); },
    cold,
  );
  expect(childPage).toMatchObject({ durable: true, throughSeq: 1, events: [event(0), event(1)] });
});
