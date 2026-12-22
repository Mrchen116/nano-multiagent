import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { UsageSnapshot } from '@nano/product-contracts/im-usage-http';
import { humanUserSql } from './identity.js';
import type { UsageStore } from './usage-store.js';

type Team = Extract<UsageSnapshot,{kind:'team'}>;
type Baseline = {owner:string;installation?:string;id:string;initial:number;event:number;invites:number;peak:number;revision:number};
const today=(offset=0)=>new Date(Date.now()-offset*86400000).toISOString().slice(0,10);

/** Read aggregate membership only inside the statistics worker and after owner authorization. */
export class TeamUsage {
 private paused=false;
 private readonly db:DatabaseSync;
 constructor(private store:UsageStore,private source?:string){
  this.db=store.db;
  this.db.exec(`CREATE TABLE IF NOT EXISTS team_grant(singleton INTEGER PRIMARY KEY,receiver TEXT,baseline TEXT);
   CREATE TABLE IF NOT EXISTS team_activity(owner TEXT PRIMARY KEY,day TEXT)`);
  const base=this.baseline();
  if(!this.hasSource||!base||!store.state(base.owner).enabled)this.clear();
  else if(base.installation)this.paused=true;
 }
 private get hasSource():boolean {return Boolean(this.source&&this.source!==':memory:');}
 private baseline():Baseline|undefined {
  const row=this.db.prepare('SELECT baseline FROM team_grant WHERE receiver=?').get(this.store.receiver);
  return row?JSON.parse(String(row.baseline)):undefined;
 }
 private save(base:Baseline){this.db.prepare('INSERT OR REPLACE INTO team_grant VALUES(1,?,?)').run(this.store.receiver,JSON.stringify(base));}
 private clear(){this.db.exec('DELETE FROM team_grant; DELETE FROM team_activity');}
 get linked(){
  const base=this.baseline();
  return base?.installation ? base : undefined;
 }
 suspend(){this.paused=true;}
 resume(){this.paused=false;}
 state(owner:string){return {team_enabled:this.hasSource&&!this.paused&&this.baseline()?.owner===owner,team_suspended:this.hasSource&&this.paused};}
 consent(owner:string,enabled:boolean,installation?:string){
  if(!enabled){this.clear();return;}
  if(!this.store.receiver)throw new Error('receiver_unavailable');
  // Without a file-backed source DB, team sampling cannot run; never record a synthetic enabled grant.
  if(!this.hasSource){this.clear();return;}
  if(this.baseline()?.owner!==owner){
   const db=new DatabaseSync(this.source!,{readOnly:true,timeout:5000});
   try{
    const row=db.prepare(`SELECT count(*) AS initial,
      (SELECT coalesce(max(id),0) FROM company_member_events) AS event,
      (SELECT count(*) FROM auth_invite_codes) AS invites
      FROM users u WHERE ${humanUserSql()} AND membership_status='active'`).get()!;
    this.clear();
    this.save({owner,installation,id:randomUUID(),initial:Number(row.initial),event:Number(row.event),invites:Number(row.invites),peak:Number(row.initial),revision:0});
   }finally{db.close();}
  }
  else if(installation)this.save({...this.baseline()!,installation});
 }
 active(owner:string){
  if(this.hasSource&&!this.paused&&this.baseline())this.db.prepare('INSERT OR REPLACE INTO team_activity VALUES(?,?)').run(owner,today());
 }
 forget(owner:string){this.db.prepare('DELETE FROM team_activity WHERE owner=?').run(owner);}
 sample():Team|undefined {
  if(this.paused||!this.hasSource)return;
  const base=this.baseline();if(!base)return;
  const db=new DatabaseSync(this.source!,{readOnly:true,timeout:5000});
  try{
   db.exec('BEGIN');
   const owner=db.prepare("SELECT owner_id FROM company_initialization JOIN users ON admin_id=users.id WHERE membership_status='active'").get();
   if(owner?.owner_id!==base.owner){this.clear();return;}
   const members=db.prepare(`SELECT count(*) FILTER(WHERE membership_status='active') AS members,
    count(*) FILTER(WHERE membership_status='pending') AS pending,
    (SELECT count(*) FROM agent_profiles WHERE is_stale=0) AS agents,
    (SELECT count(*) FROM nodes WHERE revoked_at IS NULL) AS nodes,
    (SELECT count(*) FROM auth_invite_codes) AS invites
    FROM users u WHERE ${humanUserSql()}`).get()!;
   const joined=db.prepare(`SELECT count(DISTINCT user_id) AS added,
    count(*) FILTER(WHERE action='invite_join') AS invited
    FROM company_member_events e JOIN users u ON u.id=e.user_id
    WHERE e.id>? AND action IN ('approve','invite_join') AND ${humanUserSql()}`).get(base.event)!;
   this.db.prepare('DELETE FROM team_activity WHERE day<?').run(today(6));
   const active=this.db.prepare(`SELECT count(*) AS wau,count(*) FILTER(WHERE day=?) AS dau
     FROM team_activity JOIN consent USING(owner) WHERE enabled=1`).get(today())!;
   base.peak=Math.max(base.peak,Number(members.members));
   base.revision++;
   this.save(base);
   return {kind:'team',id:base.id,day:today(),revision:base.revision,channel:this.store.channel,
    members:Number(members.members),pending:Number(members.pending),agents:Number(members.agents),nodes:Number(members.nodes),
    invites:Math.max(0,Number(members.invites)-base.invites),new_members:Number(joined.added),invite_joins:Number(joined.invited),
    dau:Number(active.dau),wau:Number(active.wau),initial:base.initial,peak:base.peak};
  }finally{db.close();}
 }
}
