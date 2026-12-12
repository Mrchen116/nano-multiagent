import { usageSnapshot, type UsageSnapshot, type UsageSummary } from '@nano/product-contracts/im-usage-http';
import type { DatabaseSync } from 'node:sqlite';

type Filter = {channel?:string;version?:string;platform?:string};

/** Keep only the most recent revision for each UTC day, even across retries. */
export function ingestSnapshots(db:DatabaseSync, records:UsageSnapshot[]) {
 const insert=db.prepare(`INSERT INTO usage_snapshots VALUES(?,?,?)
   ON CONFLICT(key) DO UPDATE SET payload=excluded.payload
   WHERE json_extract(excluded.payload,'$.revision')>json_extract(usage_snapshots.payload,'$.revision')`);
 db.exec('BEGIN');
 try {
  for(const record of records){
   const row=usageSnapshot.parse(record);
   const age=Date.now()-Date.parse(row.day);
   if(age<0||age>=90*86400000)throw new Error('invalid_statistics_date');
   insert.run([row.kind,row.id,row.day].join('|'),row.day,JSON.stringify(row));
  }
  db.exec('COMMIT');
 } catch(error){db.exec('ROLLBACK');throw error;}
}

/** Sum daily counters only. Membership and cohort sizes are point-in-time observations. */
export function summarizeSnapshots(db:DatabaseSync,since:string,filter:Filter,dimensions:UsageSummary['dimensions']){
 const installations=new Map<string,NonNullable<UsageSummary['installations']>[number]>();
 const teams=new Map<string,NonNullable<UsageSummary['teams']>[number]>();
 const channels=new Set(dimensions.channels), versions=new Set(dimensions.versions), platforms=new Set(dimensions.platforms);
 for(const item of db.prepare('SELECT payload FROM usage_snapshots WHERE day>=? ORDER BY day').iterate(since)){
  const row=usageSnapshot.parse(JSON.parse(String(item.payload)));
  channels.add(row.channel);
  if(row.kind==='installation'){versions.add(row.version);platforms.add(row.platform);}
  if(filter.channel&&row.channel!==filter.channel)continue;
  if(row.kind==='team'){
   const {kind,id,revision,channel,day,...counts}=row;
   teams.set(id,counts);
  }else{
   const {kind,id,revision,channel,day,platform,version,...counts}=row;
   if((filter.version&&version!==filter.version)||(filter.platform&&platform!==filter.platform))continue;
   const previous=installations.get(id);
   if(previous)for(const key of ['switches','active_minutes','feedback_helpful','feedback_problem','model_ready','assistant_ready'] as const)counts[key]+=previous[key];
   installations.set(id,counts);
  }
 }
 return {installations:[...installations.values()],teams:[...teams.values()],
  dimensions:{channels:[...channels],versions:[...versions],platforms:[...platforms]}};
}
