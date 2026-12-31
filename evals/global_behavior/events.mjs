// Read local evidence without subscribing to a live session or waking a worker.
import { DatabaseSync } from 'node:sqlite';
import { globSync, readFileSync } from 'node:fs';
import { zstdDecompressSync } from 'node:zlib';
import { join } from 'node:path';

const root = process.argv[2];
const ids = Object.keys(JSON.parse(readFileSync(join(root,'chats.json'),'utf8')));
const events = Object.fromEntries(ids.map(id=>[id,[]]));
function capture(id,session,type,time,data) {
  const item = {session,type,time};
  if (type === 'tool/call') Object.assign(item,{name:data.name,args:data.arguments});
  else if (type === 'request/header') item.config=data.header.config;
  else if (type === 'assistant/message' && data.usage) item.usage=data.usage;
  else if (type === 'turn/end') Object.assign(item,{reason:data.reason?.kind,usage:data.usage});
  else if (type === 'tool/result') item.error=data.message?.isError;
  else if (type === 'user/message') item.source=data.source?.kind;
  else if (type !== 'turn/start') return;
  events[id].push(item);
}
for (const file of globSync('.dsh-runtime/*/sessions/*/*/session.v4.jsonl.zstd',{cwd:root})) {
  const id=ids.find(x=>file.includes('-'+x+'--'));
  if (!id) continue;
  const session=file.split(/[\\/]/).at(-2);
  const lines=zstdDecompressSync(readFileSync(join(root,file))).toString().trim().split('\n');
  for (const line of lines) {
    if(!line) continue;
    const {type,time,data}=JSON.parse(line);
    capture(id,session,type,time,data);
  }
}
for(const file of globSync('owner/agents/*/cli-ledger.sqlite3',{cwd:root})){
  const id=file.split(/[\\/]/).at(-2);
  if(!(id in events)) continue;
  const db=new DatabaseSync(join(root,file),{readOnly:true});
  for (const row of db.prepare('select * from sessions').all()){
    events[id].push({type:'session',session:row.session_id,time:0,config:{model:row.model,reasoningEffort:row.reasoning_effort}});
  }
  for(const row of db.prepare('select * from events order by seq').all()){
    capture(id,row.session_id,row.type,row.time,JSON.parse(row.payload_json));
  }
  db.close();
}
for(const items of Object.values(events)) items.sort((a,b)=>a.time-b.time);
console.log(JSON.stringify(events));
