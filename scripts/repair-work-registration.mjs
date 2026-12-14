// Offline only. Confirm the original main session and remote ACK against IM first.
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { decodeWorkEvent } from '@nano/product-contracts';

const [home, journal, agent, position, session, flag] = process.argv.slice(2);
const seq = Number(position), apply = flag === '--apply';
if (![home, journal, agent, session].every(s => s?.trim()) || !Number.isSafeInteger(seq) || seq < 1 ||
    (flag !== undefined && !apply) || process.argv.length > 8) {
  throw new Error('Usage: node scripts/repair-work-registration.mjs HOME JOURNAL_ID AGENT SEQ SESSION_ID [--apply]');
}
const state = new DatabaseSync(join(home, 'node.sqlite3'), {readOnly:true});
const binding = state.prepare(`SELECT binding FROM sessions WHERE session_id=? AND agent_id=? AND conversation_id=?
  AND json_extract(binding,'$.ownerId')=(SELECT owner_id FROM node_owner)
  AND json_extract(binding,'$.agentId')=agent_id AND json_extract(binding,'$.conversationId')=conversation_id
  AND coalesce(json_extract(binding,'$.sessionId'),session_id)=session_id`).get(session,agent,'global:'+agent);
state.close();
if (!binding) throw new Error('No matching active main binding');

const path = join(home, 'global.sqlite3');
statSync(path); // Never create a new journal on an incorrect path.
const db = new DatabaseSync(path, {readOnly:!apply});
function repair() {
  const meta = key => db.prepare('SELECT value FROM metadata WHERE key=?').get(key)?.value;
  if (meta('journal') !== journal) throw new Error('Journal mismatch');
  const row = db.prepare('SELECT event_id,event FROM journal WHERE seq=?').get(seq);
  const event = JSON.parse(row?.event ?? 'null');
  const id = session + ':registered:repair:' + seq;
  if (row?.event_id === id && event.event_id === id && event.session_id === session &&
      event.root_agent_id === agent && db.prepare('SELECT 1 FROM work_registration_repairs WHERE seq=?').get(seq))
    return 'already repaired';
  const through = Number(meta('through') ?? 0);
  if (!Number.isSafeInteger(through) || through < 0 || through >= seq) throw new Error('Invalid or acknowledged position');
  if (!event || event.seq !== seq || event.event_id !== 'undefined:registered' || row.event_id !== event.event_id ||
      event.root_agent_id !== agent || event.type !== 'session_registered' || 'session_id' in event ||
      event.payload?.scope !== 'global_main' || event.payload.title !== agent ||
      Object.keys(event.payload).some(k => !['scope','title','runtime','runtime_display_name'].includes(k)))
    throw new Error('Not an ordinary missing-ID registration');
  const otherMain = db.prepare(`SELECT 1 FROM journal
    WHERE json_extract(event,'$.root_agent_id')=? AND json_extract(event,'$.type')='session_registered'
      AND json_extract(event,'$.payload.scope')='global_main' AND seq<>?
      AND seq>=coalesce((SELECT max(seq) FROM journal WHERE seq<? AND json_extract(event,'$.root_agent_id')=?
        AND json_extract(event,'$.type')='session_registered' AND json_extract(event,'$.payload.scope')='global_main'),0)
      AND (json_extract(event,'$.session_id') IS NOT ? OR json_extract(event,'$.payload.retired')=1) LIMIT 1`)
    .get(agent,seq,seq,agent,session);
  if (otherMain) throw new Error('Ambiguous main session history');
  const fixed = {...event, session_id:session, event_id:id};
  decodeWorkEvent(fixed);
  if (!apply) return 'preview';
  // Keep the exact bytes until the owning agent is redacted.
  db.exec(`CREATE TABLE IF NOT EXISTS work_registration_repairs(seq INTEGER PRIMARY KEY, original TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS clear_registration_repair AFTER UPDATE OF event ON journal
    WHEN json_extract(NEW.event,'$.type')='work_redacted'
    BEGIN DELETE FROM work_registration_repairs WHERE seq=NEW.seq; END;`);
  db.prepare('INSERT INTO work_registration_repairs VALUES(?,?)').run(seq,row.event);
  db.prepare('UPDATE journal SET event_id=?,event=? WHERE seq=?').run(id,JSON.stringify(fixed),seq);
  return 'repaired';
}
try {
  db.exec(apply ? 'BEGIN IMMEDIATE' : 'BEGIN');
  const result = repair();
  db.exec('COMMIT');
  console.log(result, {journal,agent,seq,session});
} finally {
  db.close();
}
