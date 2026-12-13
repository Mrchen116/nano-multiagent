import {captureContactChanges} from './contact-changes.js';
import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {one, type ImContext, type Row} from './context.js';
import {canAccessSpace, isPersonalAgent, ownerAccount} from './identity.js';
import type {Connection} from './gateway.js';
import type {ConfigurationCandidate} from './configuration-input.js';

/** Project signature controls only for the authenticated owner's editor. */
export function signatureView(db: DatabaseSync, profile: Row) {
  if (isPersonalAgent(db, profile.agent_id)) return {};
  const saved = one(db,'SELECT * FROM agent_signatures WHERE agent_id=? AND owner_id=?',profile.agent_id,profile.owner_id);
  const automatic = profile.work_mode === 'global' && ['dsh','claude'].includes(profile.main_runtime ?? 'dsh');
  const fallback = profile.description?.trim() ? 'legacy' : automatic ? 'auto' : 'manual';
  return {signature:saved?.signature ?? '', signature_source:saved?.mode ?? fallback, signature_status:saved?.status ?? 'empty'};
}

/** Commit explicit publication intent in the same transaction as the owner's configuration. */
export function storeSignatureChoice(db: DatabaseSync, c: ConfigurationCandidate, owner: string, creating: boolean) {
  if ((!creating && !c.signature_mode) || isPersonalAgent(db,c.agent_id)) return;
  const automatic = c.work_mode === 'global' && ['dsh','claude'].includes(c.main_runtime ?? 'dsh');
  const mode = c.signature_mode ?? (automatic ? 'auto' : 'manual');
  // An engine without isolated generation starts blank, even when a private description exists.
  const text = c.signature_mode === 'manual' ? c.description!.trim() : '';
  db.prepare(`INSERT INTO agent_signatures(agent_id,owner_id,mode,signature,status,generation) VALUES(?,?,?,?,?,?)
    ON CONFLICT(agent_id) DO UPDATE SET owner_id=excluded.owner_id,mode=excluded.mode,
    signature=CASE WHEN excluded.mode='auto' AND owner_id=excluded.owner_id THEN signature ELSE excluded.signature END,
    status=excluded.status,generation=excluded.generation,source_name=NULL,role_hash=NULL,attempts=0,retry_at=0`)
    .run(c.agent_id,owner,mode,text,mode === 'manual' ? (text ? 'ready':'empty') : 'pending',randomUUID());
}

/** Run optional work outside heartbeat processing. Only the node sees the ROLE text. */
export class SignatureJobs {
  private readonly busy = new Set<string>();
  constructor(private readonly ctx: ImContext) {}

  private current(c: Connection, id: string) {
    const {db,gateway} = this.ctx;
    if (gateway.nodes.get(c.node_id)!==c || !gateway.valid(c)) return;
    const row = one(db,`SELECT p.display_name,p.description,p.space_id,s.mode,s.source_name,s.role_hash,s.status,
        s.attempts,s.retry_at,s.generation,s.signature
      FROM agent_profiles p LEFT JOIN agent_signatures s ON s.agent_id=p.agent_id AND s.owner_id=p.owner_id
      WHERE p.agent_id=? AND p.node_id=? AND p.owner_id=? AND p.work_mode='global' AND p.is_stale=0
      AND COALESCE(p.main_runtime,'dsh') IN ('dsh','claude') AND p.pending_create_operation_id IS NULL
      AND NOT EXISTS(SELECT 1 FROM personal_agent_bindings WHERE agent_id=p.agent_id)
      AND NOT EXISTS(SELECT 1 FROM agent_lifecycle WHERE agent_id=p.agent_id AND desired!='enabled')
      AND NOT EXISTS(SELECT 1 FROM agent_config_operations WHERE agent_id=p.agent_id AND status IN ('pending','gateway_applied','compensating'))`,
      id,c.node_id,c.owner_id);
    if (!row || row.mode==='manual' || (!row.mode && row.description?.trim())) return;
    if (canAccessSpace(ownerAccount(db,c.owner_id),row.space_id)) return row;
  }

  /** Consume a bound node's digests. Missing keys represent unavailable files. */
  async observe(c: Connection, roles: Record<string,string>) {
    const {db,gateway}=this.ctx;
    for (const [id,hash] of Object.entries(roles)) {
      const row=this.current(c,id);
      if (!row) continue;
      const same=row.source_name===row.display_name && row.role_hash===hash;
      // Only transient failures schedule another attempt. A safety refusal is final for this source.
      const due = row.status==='failed' && row.retry_at>0 && row.retry_at<=Date.now();
      if (same && row.status!=='pending' && !due) continue;
      if (same && this.busy.has(c.node_id)) continue;
      const generation=randomUUID();
      const dispatch=!!hash && !this.busy.has(c.node_id);
      const attempts=(same ? row.attempts : 0)+Number(dispatch);
      // A changed source invalidates an outstanding reply even while the node is busy.
      const publishClear = !hash && row.signature ? captureContactChanges(this.ctx,{agentIds:[id]}) : undefined;
      db.prepare(`INSERT INTO agent_signatures(agent_id,owner_id,mode,status,source_name,role_hash,generation,attempts)
        VALUES(?,?,'auto',?,?,?,?,?) ON CONFLICT(agent_id) DO UPDATE SET owner_id=excluded.owner_id,
        signature=CASE WHEN excluded.role_hash='' OR owner_id!=excluded.owner_id THEN '' ELSE signature END,
        mode='auto',status=excluded.status,source_name=excluded.source_name,role_hash=excluded.role_hash,
        generation=excluded.generation,attempts=excluded.attempts,retry_at=0`)
        .run(id,c.owner_id,hash?'pending':'empty',row.display_name,hash,generation,attempts);
      publishClear?.();
      if (!dispatch) continue;
      this.busy.add(c.node_id);
      let text='';
      let transient=true;
      try {
        const result=await gateway.request(c.node_id,'node.agent.signature.request',
          {agent_id:id,display_name:row.display_name,role_hash:hash});
        transient='error' in result && result.error!=='unsafe';
        if ('signature' in result && [...result.signature].length<=80 && !/[\r\n\u2028\u2029]/.test(result.signature))
          text=result.signature.trim();
      } catch { /* Offline nodes retry on a later heartbeat. */ }
      finally { this.busy.delete(c.node_id); }
      const latest=this.current(c,id);
      if (latest?.generation===generation && latest.display_name===row.display_name) {
        const publish = text && text !== latest.signature ? captureContactChanges(this.ctx,{agentIds:[id]}) : undefined;
        db.prepare(`UPDATE agent_signatures SET status=?,signature=COALESCE(NULLIF(?,''),signature),retry_at=?
          WHERE agent_id=? AND generation=?`).run(text?'ready':'failed',text,transient && attempts<3 ? Date.now()+attempts*60_000 : 0,id,generation);
        publish?.();
      }
      return;
    }
  }
}
