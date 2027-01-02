/** Keep Work lineage and durable cuts without retaining native history bodies. */
import type { Context } from '@deepseek-ai/cordis';
import { SessionId, SessionLogOffset, type Session, type SessionEvent } from '@deepseek-ai/dsh-session';
import { SessionHandleClosedError, type SessionPersistenceRevision, type SessionPersistenceSnapshot } from '@deepseek-ai/dsh-session-persistence';
import { defineDomain, domainTable, type DomainSpec, type DomainTableSpec } from '@deepseek-ai/dsh-storage-domain';
import { SubagentError, type SubagentCatalogEntry, type SubagentDescendantListEntry } from '@deepseek-ai/dsh-subagent';
import { SessionQueryError, type SessionObservation } from '@deepseek-ai/dsh-session-query';
import type { RuntimeWorkPage } from '@nano/product-contracts';
import { z } from 'zod';
import { RpcError } from './rpc.js';

interface Witness { header: string; eventCount?: number; sizeBytes?: number }
interface Catalog {
  rootId: string;
  cursor: number;
  children: SubagentCatalogEntry[];
  active: boolean;
  interruptedTurnEnd?: number | null;
  witness?: Witness;
}
interface CatalogDomain extends DomainSpec { tables: { sessions: DomainTableSpec<string, Catalog> } }
export const descendantDomain: CatalogDomain = defineDomain({name:'nano_work_catalog',version:1,layout:'per-record',tables:{
  sessions:domainTable(z.object({rootId:z.string(),cursor:z.number(),children:z.array(z.custom<SubagentCatalogEntry>()),active:z.boolean(),
    interruptedTurnEnd:z.number().nullable().optional(),
    witness:z.object({header:z.string(),eventCount:z.number().optional(),sizeBytes:z.number().optional()}).optional()})),
}});
type Descendant = SubagentDescendantListEntry & { throughSeq?: number; nativeWorker?: boolean };
interface Edge {
  root: SessionId;
  parent: SessionId;
  entry: SubagentCatalogEntry;
  pendingSeq?: number;
}
const key = (id: string) => Buffer.from(id).toString('base64url');
function isSessionHandleClosedError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  if (error instanceof SessionHandleClosedError) return true;
  const { name, message } = error as { name?: unknown; message?: unknown };
  if (name === 'SessionHandleClosedError') return true;
  return typeof message === 'string' && /on a closed handle\b/i.test(message);
}
const witness = (snapshot?: SessionPersistenceSnapshot): Witness | undefined => snapshot?.header &&
  (snapshot.eventCount !== undefined || snapshot.sizeBytes !== undefined)
  ? {header:JSON.stringify(snapshot.header),eventCount:snapshot.eventCount,sizeBytes:snapshot.sizeBytes} : undefined;
const sameWitness = (prior: Witness | undefined, snapshot?: SessionPersistenceSnapshot): boolean => {
  const next = witness(snapshot);
  if (!prior || !next || prior.header !== next.header) return false;
  // Both observations describe the same immutable, append-only artifact. Unlike
  // revision, its public byte/event count remains meaningful after restart.
  return prior.eventCount !== undefined && next.eventCount !== undefined ? prior.eventCount === next.eventCount
    : prior.sizeBytes !== undefined && next.sizeBytes !== undefined && prior.sizeBytes === next.sizeBytes;
};

export interface MaintenanceChildInfo {
  id: SessionId;
  parentId: SessionId;
  label: string;
  activity: 'running' | 'inactive';
  prelaunchFailed?: boolean;
}
interface MaintenanceCut {
  root: SessionId;
  cursor: number;
  identity: symbol;
  revision: SessionPersistenceRevision;
  witness?: Witness;
}

/** Persist only metadata; native observations remain the sole body owner. */
export class DescendantReader {
  private readonly catalogs = new Map<SessionId, Catalog>();
  private readonly revisions = new Map<SessionId, {identity:symbol;revision:SessionPersistenceRevision}>();
  private readonly maintenanceCuts = new Map<SessionId, MaintenanceCut>();
  private readonly owners = new Map<string, string>();
  private readonly edges = new Map<SessionId, Edge>();
  private readonly storage;
  readonly ready: Promise<void>;

  constructor(
    private readonly ctx: Context,
    private readonly resolveMaintenance?: (root: SessionId, child: SessionId) => Promise<MaintenanceChildInfo | undefined>,
  ) {
    this.storage = ctx.storageDomain.open(descendantDomain);
    this.ready = this.storage.then(storage => {
      for (const [encoded, catalog] of storage.table('sessions').entries()) {
        const id = SessionId(Buffer.from(encoded,'base64url').toString());
        this.catalogs.set(id,catalog); this.owners.set(id,catalog.rootId);
        this.indexEdges(id, catalog);
      }
    });
    ctx.effect(() => async () => { await this.ready; await (await this.storage).close(); });
  }

  /** Resolve known lineage after live ancestors unload. */
  rootOf(id: string): string | undefined { return this.owners.get(id); }

  /** Forget the retired identities after their readers have settled. */
  forget(ids: Iterable<string>): void {
    for (const id of ids) {
      this.owners.delete(id);
      this.catalogs.delete(SessionId(id));
      this.revisions.delete(SessionId(id));
      this.maintenanceCuts.delete(SessionId(id));
      this.edges.delete(SessionId(id));
    }
  }

  /** Remember live ownership without consuming inherited catalog events. */
  remember(session: Session, event: SessionEvent, rootId: string): SessionId | undefined {
    this.owners.set(session.id,rootId);
    if (!session.isOwnSeq(event.seq) || event.type !== 'subagent/catalog' || event.data.mode === 'unknown') return;
    const {childId:id, childCreatedAt:createdAt, mode, label} = event.data;
    this.owners.set(id,rootId);
    const entry: SubagentCatalogEntry = mode === 'continuable' ? {id,createdAt,mode,label:label!} : {id,createdAt,mode,label};
    this.edges.set(id,{root:SessionId(rootId),parent:session.id,entry,pendingSeq:event.seq});
    return id;
  }

  /** A child can trigger Work only after its parent has announced the native edge. */
  hasChild(id: string): boolean { return this.edges.has(SessionId(id)); }

  private indexEdges(parent: SessionId, catalog: Catalog): void {
    for (const entry of catalog.children) if (entry.mode !== 'unknown') {
      this.owners.set(entry.id,catalog.rootId);
      this.edges.set(entry.id,{root:SessionId(catalog.rootId),parent,entry});
    }
  }

  private async confirm(edge: Edge): Promise<void> {
    if (edge.pendingSeq === undefined) return;
    const parent = this.ctx.sessions.get(edge.parent);
    let flushedLive = false;
    if (parent) {
      try {
        if (!await this.ctx.sessions.flush(parent)) throw new RpcError(-32005,'Parent catalog has no persistence barrier');
        flushedLive = true;
      } catch (error) {
        if (!isSessionHandleClosedError(error)) throw error;
      }
    }
    if (!flushedLive) {
      const stored = await this.ctx.sessionPersistence.open(edge.parent,'read');
      try {
        const event = (await stored.read(SessionLogOffset(edge.pendingSeq),1)).events[0];
        if (event?.type !== 'subagent/catalog' || event.data.childId !== edge.entry.id)
          throw new RpcError(-32005,'Parent catalog fact is unavailable');
      } finally { await stored.close(); }
    }
    edge.pendingSeq = undefined;
  }

  /** The first edge determines whether the entire subtree has a readable Work trace. */
  private async workLineage(root: SessionId, child: SessionId): Promise<Edge[]> {
    await this.ready;
    const ancestry: Edge[] = [];
    const visited = new Set<SessionId>();
    for (let id = child; id !== root;) {
      const edge = this.edges.get(id);
      if (!edge || edge.root !== root || visited.has(id)) throw new RpcError(-32004,'Child has no trusted Work lineage');
      visited.add(id);
      ancestry.push(edge);
      id = edge.parent;
    }
    const first = ancestry.at(-1);
    if (ancestry.length > 1 && first && await this.ctx.nanoWorkers.isWorker(first.entry.id)) return [];
    return ancestry.reverse();
  }

  private async maintenanceEdge(root: SessionId, child: SessionId): Promise<MaintenanceChildInfo | undefined> {
    await this.ready;
    if (!this.resolveMaintenance) return undefined;
    const info = await this.resolveMaintenance(root, child);
    if (!info || info.parentId !== root || info.id !== child) return undefined;
    return info;
  }

  private assertMaintenanceHeader(
    header: { parentSession?: string; origin?: string } | undefined,
    inheritedEventCount: number | undefined,
    root: SessionId,
  ): void {
    if (!header || header.parentSession !== root || header.origin !== 'subagent' ||
      (inheritedEventCount !== undefined && inheritedEventCount !== 0)) {
      throw new RpcError(-32004, 'Child has no trusted Work lineage');
    }
  }

  /** Fetch one trusted lineage, without reading unrelated sibling catalogs. */
  async targets(root: SessionId, child: SessionId): Promise<Descendant[]> {
    await this.ready;
    if (!this.edges.has(child)) {
      const maintenance = await this.maintenanceEdge(root, child);
      if (maintenance) {
        const live = this.ctx.sessions.get(child);
        if (live) {
          this.assertMaintenanceHeader(live.header, live.inheritedEventCount, root);
          return [{kind:'child',id:maintenance.id,parentId:root,mode:'one-shot',label:maintenance.label,
            depth:1,activity:'running',hasChildren:false,throughSeq:live.seq - 1}];
        }
        const persistence = this.ctx.sessionPersistence;
        const snapshot = await persistence.stat(child);
        // Cold snapshots missing header metadata still fail closed when eventPage() observes the session.
        if (snapshot?.header) this.assertMaintenanceHeader(snapshot.header, undefined, root);
        const cached = this.maintenanceCuts.get(child);
        const unchanged = cached && cached.root === root && snapshot &&
          (cached.identity === persistence.identity && cached.revision === snapshot.revision || sameWitness(cached.witness, snapshot));
        const throughSeq = !snapshot && maintenance.prelaunchFailed ? -1 : (unchanged ? cached.cursor : undefined);
        return [{kind:'child',id:maintenance.id,parentId:root,mode:'one-shot',label:maintenance.label,
          depth:1,activity:'inactive',hasChildren:false,throughSeq}];
      }
    }
    const rows: Descendant[] = [];
    for (const edge of await this.workLineage(root, child)) {
      await this.confirm(edge);
      const live = this.ctx.sessions.get(edge.entry.id);
      const cached = this.catalogs.get(edge.entry.id);
      const throughSeq = live ? live.seq - 1 : cached && !cached.active && await this.unchanged(edge.entry.id,cached) ? cached.cursor : undefined;
      const {createdAt: _, ...identity} = edge.entry;
      if (identity.mode === 'unknown') continue;
      const nativeWorker = edge.parent === root && await this.ctx.nanoWorkers.isWorker(edge.entry.id);
      rows.push({...identity,kind:'child',parentId:edge.parent,depth:rows.length+1,
        activity:live ? 'running' : 'inactive',hasChildren:!nativeWorker && !!cached?.children.length,...(nativeWorker && {nativeWorker}),throughSeq});
    }
    return rows;
  }

  /** Find direct-child interruptions at the root's native catalog cut. */
  async interruptedChildren(root: Pick<SessionObservation, 'header' | 'projections'>): Promise<{
    interrupted: {id: SessionId; turnEnd: number}[];
    complete: boolean;
  }> {
    const children = root.projections?.values.subagentCatalog;
    if (!children) throw new SubagentError('Recovery requires the native subagentCatalog projection', 'SUBAGENT_CONTROL_PROJECTIONS_UNAVAILABLE');
    const interrupted: {id: SessionId; turnEnd: number}[] = [];
    let complete = true;
    for (const child of children) {
      if (child.mode === 'unknown') continue;
      try {
        const {catalog} = await this.observe(child.id, root.header.id, {requireInterruption: true});
        if (catalog.interruptedTurnEnd != null && !this.ctx.agents.get(child.id))
          interrupted.push({id: child.id, turnEnd: catalog.interruptedTurnEnd});
      } catch (error) {
        if (error instanceof SessionQueryError && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') continue;
        complete = false;
        this.ctx.logger.warn(`Cannot inspect subagent ${child.id} for interruption: ${String(error)}`);
      }
    }
    return {interrupted, complete};
  }

  /** Check saved cuts without hydrating Agents or opening history bodies.
   *
   * Args:
   *   rootId: Trusted root binding.
   *   cursors: Product projection positions, independent of transport ACKs.
   *   refresh: Whether model projection metadata changed at the checked cut.
   * Returns:
   *   True only when every reachable supported execution is settled and covered.
   */
  async settled(rootId: SessionId, cursors: Record<string, number>, refresh: (id: SessionId) => boolean, includeChildren = true): Promise<boolean> {
    await this.ready;
    const stack=[rootId],visited=new Set<string>();
    for (let id=stack.pop();id;id=stack.pop()) {
      if(visited.has(id))continue;visited.add(id);
      const cached=this.catalogs.get(id);
      if(!cached || cached.rootId!==rootId || cached.active || (cursors[id]??-1)<cached.cursor ||
        !await this.unchanged(id,cached) || refresh(id))return false;
      this.owners.set(id,rootId);
      if(includeChildren)for(const entry of cached.children)if(entry.mode!=='unknown')stack.push(entry.id);
    }
    return true;
  }

  /** A settled parent must still activate cold interrupted delegated work. */
  async hasInterruptedDescendants(rootId: SessionId): Promise<boolean> {
    for await (const entry of this.catalog(rootId, 'recovery')) {
      if (entry.kind !== 'child') return true;
      if (!this.ctx.agents.get(entry.id) && this.catalogs.get(entry.id)?.interruptedTurnEnd != null) return true;
    }
    return false;
  }

  /** Walk native lineage without attaching event bodies to catalog rows. */
  catalog(rootId: SessionId, purpose: 'work' | 'recovery' = 'work'): AsyncIterable<Descendant> {
    return this.scan(rootId, purpose);
  }

  /** A hot event page does not materialize that Session's historical child catalog. */
  async eventPage(root: SessionId, id: SessionId, afterSeq: number, modelChanged: boolean,
    livePage: (session: Session, head: number) => Promise<RuntimeWorkPage>,
    coldPage: (cut: SessionObservation) => Promise<RuntimeWorkPage>): Promise<RuntimeWorkPage | undefined> {
    await this.ready;
    const tryReadLive = async (session: Session): Promise<{ closed: true } | { closed: false; page: RuntimeWorkPage }> => {
      const head = session.seq - 1;
      let flushed: boolean;
      try {
        flushed = await this.ctx.sessions.flush(session);
      } catch (error) {
        if (isSessionHandleClosedError(error)) return { closed: true };
        throw error;
      }
      if (!flushed) throw new RpcError(-32005,'Child Session has no persistence barrier');
      return { closed: false, page: await livePage(session,head) };
    };
    if (!this.edges.has(id)) {
      const maintenance = await this.maintenanceEdge(root, id);
      if (maintenance) {
        const live = this.ctx.sessions.get(id);
        if (live) {
          this.assertMaintenanceHeader(live.header, live.inheritedEventCount, root);
          const attempt = await tryReadLive(live);
          if (!attempt.closed) return attempt.page;
        }
        const persistence = this.ctx.sessionPersistence;
        const snapshot = await persistence.stat(id);
        if (!snapshot && maintenance.prelaunchFailed) {
          return { durable: true, events: [], modelRuns: [], modelVersion: '0', throughSeq: -1, more: false };
        }
        if (snapshot?.header) this.assertMaintenanceHeader(snapshot.header, undefined, root);
        const cached = this.maintenanceCuts.get(id);
        const covered = cached && cached.root === root && snapshot &&
          (cached.identity === persistence.identity && cached.revision === snapshot.revision || sameWitness(cached.witness, snapshot));
        if (!modelChanged && covered && cached.cursor === afterSeq) return;
        for (let attempt = 0; attempt < 2; attempt++) {
          using cut = await this.ctx.sessionQuery.observeSession(id,{projectionMode:'none'});
          if (cut.source === 'live') {
            const activated = this.ctx.sessions.get(id);
            if (!activated) {
              if (attempt === 0) continue;
              throw new RpcError(-32005,'Child Session changed during Work observation');
            }
            this.assertMaintenanceHeader(activated.header, activated.inheritedEventCount, root);
            const liveResult = await tryReadLive(activated);
            if (!liveResult.closed) return liveResult.page;
            if (attempt === 0) continue;
            throw new RpcError(-32005,'Child Session changed during Work observation');
          }
          this.assertMaintenanceHeader(cut.header, cut.inheritedEventCount, root);
          const page = await coldPage(cut);
          const after = await persistence.stat(id);
          if (cut.revision !== undefined && after && after.revision === cut.revision && !this.ctx.sessions.get(id)) {
            this.maintenanceCuts.set(id, {root,cursor:cut.cursor,identity:persistence.identity,revision:after.revision,witness:witness(after)});
          } else {
            this.maintenanceCuts.delete(id);
          }
          return page;
        }
        throw new RpcError(-32005,'Child Session changed during Work observation');
      }
    }
    const edge = (await this.workLineage(root, id)).at(-1);
    if (!edge) throw new RpcError(-32004,'Child has no readable Work trajectory');
    await this.confirm(edge);
    const live = this.ctx.sessions.get(id);
    if (live) {
      const attempt = await tryReadLive(live);
      if (!attempt.closed) return attempt.page;
    }
    const cached = this.catalogs.get(id);
    const covered = cached && await this.unchanged(id,cached);
    if (!modelChanged && covered && !cached.active && cached.cursor === afterSeq) return;
    // The native prepared body cache is independent of projection mode.
    for (let attempt = 0; attempt < 2; attempt++) {
      using cut = await this.ctx.sessionQuery.observeSession(id,{projectionMode:'none'});
      if (cut.source === 'live') {
        const activated = this.ctx.sessions.get(id);
        if (!activated) {
          if (attempt === 0) continue;
          throw new RpcError(-32005,'Child Session changed during Work observation');
        }
        const liveResult = await tryReadLive(activated);
        if (!liveResult.closed) return liveResult.page;
        if (attempt === 0) continue;
        throw new RpcError(-32005,'Child Session changed during Work observation');
      }
      return coldPage(cut);
    }
    throw new RpcError(-32005,'Child Session changed during Work observation');
  }

  private async *scan(rootId: SessionId, purpose: 'work' | 'recovery'): AsyncGenerator<Descendant> {
    await this.ready;
    const root = await this.observe(rootId,rootId);
    const stack = root.catalog.children.map(entry => ({ entry, parentId: rootId, depth: 1 })).reverse();
    const visited = new Set([rootId]);
    for (let position = stack.pop(); position; position = stack.pop()) {
      const { entry, parentId, depth } = position;
      if (visited.has(entry.id)) continue;
      const nativeWorker = purpose === 'work' && depth === 1 && await this.ctx.nanoWorkers.isWorker(entry.id);
      visited.add(entry.id);
      if (entry.mode === 'unknown') {
        yield {kind:'diagnostic',id:entry.id,parentId,depth,reason:'unsupported'};
        continue;
      }
      this.owners.set(entry.id,rootId);
      let read;
      try { read = await this.observe(entry.id,rootId); }
      catch (error) {
        if (error instanceof SubagentError || error instanceof RpcError) throw error;
        const code = (error as { code?: string })?.code;
        yield { kind: 'diagnostic', id: entry.id, parentId, depth,
          reason: code === 'SESSION_QUERY_CORRUPT_SESSION' || code === 'SESSION_QUERY_SOURCE_CONFLICT' ? 'corrupt' : 'unavailable' };
        continue;
      }
      const { createdAt: _, ...identity } = entry;
      yield { ...identity, kind: 'child', parentId, depth,
        activity: this.ctx.sessions.get(entry.id) ? 'running' : 'inactive',
        hasChildren: !nativeWorker && read.catalog.children.length > 0, ...(nativeWorker && {nativeWorker}), throughSeq: read.catalog.cursor };

      if (nativeWorker) continue;
      for (const child of [...read.catalog.children].reverse()) stack.push({ entry: child, parentId: entry.id, depth: depth + 1 });
    }
  }

  private async unchanged(id: SessionId, cached: Catalog): Promise<boolean> {
    const live=this.ctx.sessions.get(id);
    if(live)return live.seq-1===cached.cursor;
    const persistence=this.ctx.sessionPersistence,snapshot=await persistence.stat(id);
    if(this.ctx.sessions.get(id))return false;
    const prior=this.revisions.get(id);
    return !!snapshot && (prior?.identity===persistence.identity && prior.revision===snapshot.revision || sameWitness(cached.witness,snapshot));
  }

  private async observe(id: SessionId, rootId: SessionId, {requireInterruption}: {
    requireInterruption?: boolean;
  } = {}): Promise<{ catalog: Catalog }> {
    const cached=this.catalogs.get(id);
    if(cached?.rootId===rootId && (!requireInterruption || cached.interruptedTurnEnd !== undefined) &&
      (!cached.active || this.ctx.agents?.get(id)?.status==='running') && await this.unchanged(id,cached))
      return {catalog:cached};
    for (let attempt = 0; attempt < 2; attempt++) {
      const live=this.ctx.sessions.get(id);
      if(live) {
        try {
          if(!await this.ctx.sessions.flush(live))throw new RpcError(-32005,'Child Session has no persistence barrier');
        } catch (error) {
          if (!isSessionHandleClosedError(error)) throw error;
          // Handle closed concurrently while flushing; proceed to cold persistence observation below.
        }
      }
      const before=await this.ctx.sessionPersistence.stat(id);
      using observation=await this.ctx.sessionQuery.observeSession(id);
      const children=observation.projections?.values.subagentCatalog;
      if(!children)throw new SubagentError('Descendant reads require the subagentCatalog projection','SUBAGENT_CONTROL_PROJECTIONS_UNAVAILABLE');
      const agent=this.ctx.agents?.get(id);
      const lastBoundary=observation.events.findLast(event=>event.seq>=observation.inheritedEventCount && (event.type==='turn/start'||event.type==='turn/end'));
      const interruptedTurnEnd=lastBoundary?.type==='turn/end' && lastBoundary.data.reason.kind==='interrupted' ? lastBoundary.seq : null;
      const inbox=observation.projections?.values.inbox;
      const active=(agent ? agent.status==='running' : lastBoundary?.type==='turn/start') || !inbox || inbox['next-turn'].length>0 || inbox['next-step'].length>0;
      // An observation can acquire later live events than the first flush. Certify
      // that immutable cut too; never advance the consumer over unflushed events.
      const observedLive = observation.source === 'live' ? this.ctx.sessions.get(id) : undefined;
      if (observation.source === 'live') {
        if (!observedLive) {
          if (attempt === 0) continue;
          throw new RpcError(-32005,'Child Session has no persistence barrier');
        }
        let flushed = false;
        if (observedLive.seq > observation.cursor) {
          try {
            flushed = await this.ctx.sessions.flush(observedLive);
          } catch (error) {
            if (isSessionHandleClosedError(error)) {
              if (attempt === 0) continue;
              throw new RpcError(-32005,'Child Session has no persistence barrier');
            }
            throw error;
          }
        }
        if (!flushed) throw new RpcError(-32005,'Child Session has no persistence barrier');
      }
      const after=await this.ctx.sessionPersistence.stat(id);
      const stable=before && after && before.revision===after.revision &&
        (observation.source==='live' ? observedLive?.seq===observation.cursor+1 : observation.revision===after.revision);
      const catalog:Catalog={rootId,cursor:observation.cursor,children,active:!!active,interruptedTurnEnd,...(stable?{witness:witness(after)}:{})};
      this.catalogs.set(id,catalog);this.owners.set(id,rootId);
      this.indexEdges(id,catalog);
      if(stable)this.revisions.set(id,{identity:this.ctx.sessionPersistence.identity,revision:after.revision});
      else this.revisions.delete(id);
      await (await this.storage).table('sessions').put(key(id),catalog);
      return {catalog};
    }
    throw new RpcError(-32005,'Child Session has no persistence barrier');
  }
}
