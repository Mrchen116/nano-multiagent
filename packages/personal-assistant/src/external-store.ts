import { DatabaseSync } from 'node:sqlite';
import { writeTransaction } from './sqlite.js';
import { createHash } from 'node:crypto';
import type { FeishuMessage } from '@nano/channels';
import { decodeChatStream, type ChatStreamFact, type RelayInput } from '@nano/product-contracts';

export type ExternalSystemNotice = {kind: 'system_notice'} & Record<string, unknown>;
export type ExternalFrame = Exclude<ChatStreamFact, {kind: 'worker_permission_request'}> | ExternalSystemNotice;
function isSystemNotice(value: unknown): value is ExternalSystemNotice {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && 'kind' in value && value.kind === 'system_notice';
}
function decodeFrame(value: unknown): ExternalFrame {
  if (isSystemNotice(value)) return value;
  const stream = decodeChatStream(value);
  if (stream.kind === 'worker_permission_request') throw new Error('Worker approvals belong to the owner private chat');
  return stream;
}

export type ExternalProvider = 'feishu' | 'wechat';
export type ExternalMessagePart =
  | { type: 'text'; text: string }
  | { type: 'image'; key: string; fileName?: string }
  | { type: 'file'; key: string; fileName: string; mediaType?: string };
export interface ExternalStoredMessage {
  messageId: string;
  chatId: string;
  senderId: string;
  isGroup: boolean;
  mentioned: boolean;
  time: string;
  parentId?: string;
  mentionIds?: string[];
  botMentions?: string[];
  senderName?: string;
  chatName?: string;
  contextOnly?: boolean;
  parts: ExternalMessagePart[];
}
export interface ExternalChat { id: string; agentId: string; provider?: ExternalProvider; appId: string; chatId: string; isGroup: boolean; sourceId: string; shadowId?: string; name?: string }
export interface ExternalOutput { lifecycle_revision:number; id: string; chatId: string; operationId: string; reply?: string; state: string; platformId?: string; imId?: string }
export type ExternalAttachmentRecord =
  | { source: 'staged'; data: Buffer; mediaType: string; uploaded: string | null; fileName?: string }
  | { source: 'mirrored'; mediaType: string; uploaded: string; canonicalUrl: string; fileName?: string };

const CANONICAL_IM_ATTACHMENT_URL_RE = /^\/im\/v1\/conversations\/[^/]+\/(?:images|attachments)\/[\w-]+$/;

function parseUploadedAttachment(uploaded: string | null): { url: string; contentType?: string; fileName?: string } | undefined {
  if (!uploaded) return undefined;
  try {
    const parsed = JSON.parse(uploaded) as { url?: unknown; content_type?: unknown; file_name?: unknown };
    if (typeof parsed?.url !== 'string' || !CANONICAL_IM_ATTACHMENT_URL_RE.test(parsed.url)) return undefined;
    return {
      url: parsed.url,
      ...(typeof parsed.content_type === 'string' && parsed.content_type ? { contentType: parsed.content_type } : {}),
      ...(typeof parsed.file_name === 'string' && parsed.file_name ? { fileName: parsed.file_name } : {}),
    };
  } catch {
    return undefined;
  }
}

type InboundRow = {
  id: string;
  chatId: string;
  body: string;
  accepted: number;
  mirror: string | null;
  reaction: string | null;
  reactionStage: 'received' | 'read' | null;
  imReceiptStage: 'sent' | 'read' | null;
  imReceiptConfirmed: 'sent' | 'read' | null;
};
export type ExternalInbound = Omit<InboundRow, 'body'> & { message: ExternalStoredMessage; input: RelayInput };
const selectInbound = 'SELECT id,chat_id AS chatId,body,accepted,mirror,reaction,reaction_stage AS reactionStage,im_receipt_stage AS imReceiptStage,im_receipt_confirmed AS imReceiptConfirmed FROM inbound';
function decodeInbound({ body, ...row }: InboundRow): ExternalInbound {
  return { ...row, ...JSON.parse(body) as { message: ExternalStoredMessage; input: RelayInput } };
}

/** Separate facts for platform delivery and IM projection; one can succeed without the other. */
export class ExternalStore {
  private readonly db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY,agent_id TEXT NOT NULL,body TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS chats_shadow ON chats(json_extract(body,'$.shadowId'));
      CREATE INDEX IF NOT EXISTS chats_source ON chats(agent_id,json_extract(body,'$.sourceId'));
      CREATE TABLE IF NOT EXISTS inbound(id TEXT PRIMARY KEY,chat_id TEXT NOT NULL,body TEXT NOT NULL,accepted INTEGER NOT NULL DEFAULT 0,mirror TEXT,reaction TEXT);
      CREATE INDEX IF NOT EXISTS inbound_mirror ON inbound(mirror);
      CREATE INDEX IF NOT EXISTS inbound_unaccepted ON inbound(accepted) WHERE accepted=0;
      CREATE INDEX IF NOT EXISTS inbound_chat ON inbound(chat_id);
      CREATE TABLE IF NOT EXISTS published_invites(digest TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS outputs(id TEXT PRIMARY KEY,chat_id TEXT NOT NULL,operation_id TEXT UNIQUE NOT NULL,reply TEXT,state TEXT NOT NULL DEFAULT 'prepared',platform_id TEXT,im_id TEXT);
      CREATE TABLE IF NOT EXISTS frames(id TEXT PRIMARY KEY,output_id TEXT NOT NULL,body TEXT NOT NULL,mirrored INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS frames_unmirrored ON frames(mirrored) WHERE mirrored=0;
      CREATE TABLE IF NOT EXISTS images(url TEXT PRIMARY KEY,agent_id TEXT NOT NULL,data BLOB NOT NULL,media_type TEXT NOT NULL,uploaded TEXT);
      CREATE TABLE IF NOT EXISTS approvals(request_id TEXT PRIMARY KEY,output_id TEXT NOT NULL,platform_id TEXT,body TEXT NOT NULL,settled INTEGER NOT NULL DEFAULT 0);
    `);
    if(!(this.db.prepare('PRAGMA table_info(outputs)').all() as {name:string}[]).some(c=>c.name==='lifecycle_revision'))this.db.exec('ALTER TABLE outputs ADD COLUMN lifecycle_revision INTEGER NOT NULL DEFAULT 1');
    const inboundCols = (this.db.prepare('PRAGMA table_info(inbound)').all() as {name:string}[]).map(c => c.name);
    if (!inboundCols.includes('reaction_stage'))
      this.db.exec('ALTER TABLE inbound ADD COLUMN reaction_stage TEXT');
    if (!inboundCols.includes('im_receipt_stage'))
      this.db.exec('ALTER TABLE inbound ADD COLUMN im_receipt_stage TEXT');
    if (!inboundCols.includes('im_receipt_confirmed'))
      this.db.exec('ALTER TABLE inbound ADD COLUMN im_receipt_confirmed TEXT');
    if (!inboundCols.includes('mirror_failed'))
      this.db.exec('ALTER TABLE inbound ADD COLUMN mirror_failed TEXT');
    const imageCols = (this.db.prepare('PRAGMA table_info(images)').all() as {name:string}[]).map(c => c.name);
    if (!imageCols.includes('file_name'))
      this.db.exec('ALTER TABLE images ADD COLUMN file_name TEXT');
    if (!imageCols.includes('blob_released'))
      this.db.exec('ALTER TABLE images ADD COLUMN blob_released INTEGER NOT NULL DEFAULT 0');
    if (!imageCols.includes('inbound_id'))
      this.db.exec('ALTER TABLE images ADD COLUMN inbound_id TEXT');
    this.db.exec('CREATE INDEX IF NOT EXISTS images_unreleased ON images(blob_released) WHERE blob_released=0');
    this.db.exec('CREATE INDEX IF NOT EXISTS images_inbound ON images(inbound_id) WHERE inbound_id IS NOT NULL AND blob_released=0');
    const approvalCols = (this.db.prepare('PRAGMA table_info(approvals)').all() as {name:string}[]).map(c => c.name);
    if (!approvalCols.includes('closed')) this.db.exec('ALTER TABLE approvals ADD COLUMN closed INTEGER NOT NULL DEFAULT 0');
    if (!approvalCols.includes('decided_surface')) this.db.exec('ALTER TABLE approvals ADD COLUMN decided_surface TEXT');
    // A crash after dispatch has no trustworthy platform result. Recovery must never blindly send it again.
    this.db.exec("UPDATE outputs SET state='unknown' WHERE state='sending'");
  }
  /** Delete target-owned external execution copies and credential-derived routes. */
  purgeAgent(agentId:string):void {
    writeTransaction(this.db, () => {
      for (const table of ['frames','approvals']) this.db.prepare(
        `DELETE FROM ${table} WHERE output_id IN (SELECT id FROM outputs WHERE chat_id IN (SELECT id FROM chats WHERE agent_id=?))`).run(agentId);
      for (const table of ['inbound','outputs']) this.db.prepare(
        `DELETE FROM ${table} WHERE chat_id IN (SELECT id FROM chats WHERE agent_id=?)`).run(agentId);
      for (const table of ['images','chats']) this.db.prepare(`DELETE FROM ${table} WHERE agent_id=?`).run(agentId);
    });
  }
  /** Store only a digest, so an echoed invitation cannot enter the PA inbox. */
  rememberInvite(code:string){
    this.db.prepare('INSERT OR IGNORE INTO published_invites VALUES (?)').run(createHash('sha256').update(code).digest('hex'));
  }
  redactInvites(text:string){
    const candidate=/(?:https?:\/\/[^\s<>]+?\/register\?invite=)?([A-Z2-9]{4}-[A-Z2-9]{4})(?:&(?:amp;)?team=[\w.!~*'()%-]*)?/gi;
    return text.replace(candidate,(value,token:string)=>{
      const code=token.toUpperCase();
      return this.db.prepare('SELECT 1 FROM published_invites WHERE digest=?').get(createHash('sha256').update(code).digest('hex'))
        ?'[团队邀请]':value;
    });
  }
  chat(id: string, shadowId = id): ExternalChat | undefined {
    const row = this.db.prepare('SELECT body FROM chats WHERE id=? OR json_extract(body,\'$.shadowId\')=? ORDER BY rowid LIMIT 1').get(id, shadowId) as { body: string } | undefined;
    return row && JSON.parse(row.body) as ExternalChat;
  }
  /** Read the exact conversation identity without looking through shadow aliases. */
  chatById(id: string): ExternalChat | undefined {
    const row = this.db.prepare('SELECT body FROM chats WHERE id=?').get(id) as {body:string}|undefined;
    return row && JSON.parse(row.body) as ExternalChat;
  }
  /** Resolve the first durable external source within its owning Agent. */
  chatForSource(agentId: string, sourceId: string): ExternalChat | undefined {
    const row=this.db.prepare("SELECT body FROM chats WHERE agent_id=? AND json_extract(body,'$.sourceId')=? ORDER BY rowid LIMIT 1").get(agentId,sourceId) as {body:string}|undefined;
    return row&&JSON.parse(row.body) as ExternalChat;
  }
  chats(): ExternalChat[] { return (this.db.prepare('SELECT body FROM chats').all() as { body: string }[]).map(row => JSON.parse(row.body) as ExternalChat); }
  /** Resolve selected targets within an Agent, preserving durable chat order. */
  chatsForTargets(agentId: string, targets: string[]): ExternalChat[] {
    const selected = JSON.stringify(targets);
    return (this.db.prepare("SELECT body FROM chats WHERE agent_id=? AND (id IN (SELECT value FROM json_each(?)) OR json_extract(body,'$.shadowId') IN (SELECT value FROM json_each(?))) ORDER BY rowid")
      .all(agentId, selected, selected) as {body:string}[]).map(row => JSON.parse(row.body) as ExternalChat);
  }
  saveChat(chat: ExternalChat): void { this.db.prepare('INSERT INTO chats VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(chat.id, chat.agentId, JSON.stringify(chat)); }
  saveInbound(id: string, chatId: string, message: ExternalStoredMessage | FeishuMessage, input: RelayInput): void {
    this.db.prepare('INSERT OR IGNORE INTO inbound(id,chat_id,body) VALUES(?,?,?)').run(id, chatId, JSON.stringify({ message, input }));
  }
  inbound(id: string): ExternalInbound | undefined {
    const row = this.db.prepare(selectInbound + ' WHERE id=?').get(id) as InboundRow | undefined;
    return row && decodeInbound(row);
  }
  /** IM receipts identify a source by its mirror and the addressed Agent. */
  inboundByMirror(mirror: string, agentId: string): ExternalInbound | undefined {
    const row = this.db.prepare(selectInbound + " WHERE mirror=? AND json_extract(body,'$.input.agent_id')=? ORDER BY rowid LIMIT 1")
      .get(mirror, agentId) as InboundRow | undefined;
    return row && decodeInbound(row);
  }
  sentInChat(chatId: string, platformId: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM outputs WHERE chat_id=? AND platform_id=?').get(chatId, platformId);
  }
  /** Remember undelivered team input even when its IM mirror must wait for reconnect. */
  restrictToOwner(agentId: string): void {
    this.db.prepare(`UPDATE inbound SET body=json_set(body,'$.input.metadata.scope_skipped',json('true'))
      WHERE (accepted=0 OR mirror IS NULL) AND json_extract(body,'$.input.agent_id')=?
      AND NOT(coalesce(json_extract(body,'$.input.metadata.owner_direct'),0)=1 OR
        (json_extract(body,'$.input.metadata.conversation_type')='direct' AND json_extract(body,'$.input.metadata.owner_user_id') IS NOT NULL))`).run(agentId);
  }
  pendingAdmissions(agentId?: string) {
    const scope=agentId ? " AND json_extract(body,'$.input.agent_id')=?" : "";
    return this.db.prepare("SELECT id,json_extract(body,'$.input.agent_id') AS agentId FROM inbound WHERE accepted=0"+scope+" ORDER BY rowid")
      .all(...(agentId ? [agentId] : [])) as { id: string; agentId: string }[];
  }
  pendingMirrors(): ExternalInbound[] {
    return (this.db.prepare(selectInbound + " WHERE (mirror IS NULL OR mirror='') AND mirror_failed IS NULL ORDER BY rowid").all() as InboundRow[]).map(decodeInbound);
  }
  /** Record a deterministic client-error rejection without fabricating an IM message identity in `mirror`. */
  failMirrorInput(id: string, reason: string): void {
    this.db.prepare('UPDATE inbound SET mirror_failed=? WHERE id=?').run(reason, id);
  }
  /** Read the most recent 50 arrivals in their original presentation order. */
  recentInbound(chatId: string): ExternalInbound[] {
    return (this.db.prepare(selectInbound + ' WHERE chat_id=? ORDER BY rowid DESC LIMIT 50').all(chatId) as InboundRow[]).reverse().map(decodeInbound);
  }
  updateInput(id: string, message: ExternalStoredMessage | FeishuMessage, input: RelayInput): void { this.db.prepare('UPDATE inbound SET body=? WHERE id=?').run(JSON.stringify({ message, input }), id); }
  accept(id: string): void { this.db.prepare('UPDATE inbound SET accepted=1 WHERE id=?').run(id); }
  mirrorInput(id: string, messageId: string): void { this.db.prepare('UPDATE inbound SET mirror=? WHERE id=?').run(messageId, id); }
  reaction(id: string, reaction: string | null, stage?: 'received' | 'read'): void {
    this.db.prepare('UPDATE inbound SET reaction=?,reaction_stage=? WHERE id=?').run(reaction, stage ?? null, id);
  }
  recordImReceiptStage(id: string, stage: 'sent' | 'read'): void {
    this.db.prepare(
      "UPDATE inbound SET im_receipt_stage=CASE WHEN im_receipt_stage='read' THEN 'read' ELSE ? END WHERE id=?",
    ).run(stage, id);
  }
  pendingImReceipts(): ExternalInbound[] {
    return (this.db.prepare(
      selectInbound + " WHERE mirror IS NOT NULL AND mirror!='' AND im_receipt_stage IS NOT NULL AND coalesce(im_receipt_confirmed,'')!=im_receipt_stage ORDER BY rowid",
    ).all() as InboundRow[]).map(decodeInbound);
  }
  confirmImReceipt(id: string, stage: 'sent' | 'read'): void {
    this.db.prepare(
      "UPDATE inbound SET im_receipt_confirmed=CASE WHEN im_receipt_confirmed='read' THEN 'read' ELSE ? END WHERE id=?",
    ).run(stage, id);
  }
  output(id: string): ExternalOutput | undefined {
    return this.db.prepare('SELECT id,chat_id AS chatId,operation_id AS operationId,reply,state,platform_id AS platformId,im_id AS imId,lifecycle_revision FROM outputs WHERE id=?').get(id) as unknown as ExternalOutput | undefined;
  }
  outputByOperation(operationId: string): ExternalOutput | undefined {
    return this.db.prepare('SELECT id,chat_id AS chatId,operation_id AS operationId,reply,state,platform_id AS platformId,im_id AS imId,lifecycle_revision FROM outputs WHERE operation_id=?').get(operationId) as unknown as ExternalOutput | undefined;
  }
  prepare(chatId: string, operationId: string, reply?: string, revision=1): ExternalOutput {
    const id = `external:${createHash('sha256').update(operationId).digest('hex')}`;
    this.db.prepare('INSERT OR IGNORE INTO outputs(id,chat_id,operation_id,reply,lifecycle_revision) VALUES(?,?,?,?,?)').run(id, chatId, operationId, reply ?? null, revision);
    return this.output(id)!;
  }
  finalReply(output:ExternalOutput,reply:string|null):ExternalOutput {
    this.db.prepare("UPDATE outputs SET reply=? WHERE id=? AND state='prepared'").run(reply,output.id);
    return this.output(output.id)!;
  }
  settle(id: string, state: string, platformId?: string): void { this.db.prepare('UPDATE outputs SET state=?,platform_id=coalesce(?,platform_id) WHERE id=?').run(state, platformId ?? null, id); }
  /** Discard an unmirrored output placeholder and its frames after a deterministic Phase 1 `not-sent` failure. */
  discardUnmirroredOutput(id: string): void {
    writeTransaction(this.db, () => {
      const row = this.db.prepare('SELECT im_id AS imId, state FROM outputs WHERE id=?').get(id) as
        | { imId: string | null; state: string }
        | undefined;
      if (!row || row.imId || row.state === 'confirmed' || row.state === 'unknown') return;
      this.db.prepare('DELETE FROM frames WHERE output_id=? AND mirrored=0').run(id);
      this.db.prepare('DELETE FROM outputs WHERE id=? AND im_id IS NULL').run(id);
    });
  }
  mirrorOutput(id: string, imId: string): void { this.db.prepare('UPDATE outputs SET im_id=? WHERE id=?').run(imId, id); }
  frame(outputId: string, body: ExternalFrame): { id: string; mirrored: boolean } {
    const encoded = JSON.stringify(body); const key = createHash('sha256').update(`${outputId}:${encoded}`).digest('hex');
    this.db.prepare('INSERT OR IGNORE INTO frames(id,output_id,body) VALUES(?,?,?)').run(key, outputId, encoded);
    const row = this.db.prepare('SELECT mirrored FROM frames WHERE id=?').get(key) as { mirrored: number } | undefined;
    return { id: key, mirrored: row?.mirrored === 1 };
  }
  pendingFrames() { return (this.db.prepare('SELECT id,output_id AS outputId,body FROM frames WHERE mirrored=0 ORDER BY rowid').all() as { id: string; outputId: string; body: string }[]).map(row => ({ ...row, body: decodeFrame(JSON.parse(row.body)) })); }
  confirmFrame(id: string): void { this.db.prepare('UPDATE frames SET mirrored=1 WHERE id=?').run(id); }
  /** Read attachment metadata and cached IM upload JSON without loading the raw binary `data` BLOB. */
  imageMeta(url: string, agentId: string): { mediaType: string; uploaded: string | null; blobReleased: boolean; fileName?: string } | undefined {
    const row = this.db.prepare('SELECT media_type AS mediaType,uploaded,blob_released AS blobReleased,file_name AS fileName FROM images WHERE url=? AND agent_id=?')
      .get(url, agentId) as { mediaType: string; uploaded: string | null; blobReleased: number; fileName: string | null } | undefined;
    return row && {
      mediaType: row.mediaType,
      uploaded: row.uploaded,
      blobReleased: row.blobReleased === 1,
      ...(row.fileName ? { fileName: row.fileName } : {}),
    };
  }
  /** Resolve an Agent-owned external attachment record into either its staged local bytes or its mirrored canonical IM URL. */
  attachmentRecord(url: string, agentId: string): ExternalAttachmentRecord | undefined {
    const meta = this.imageMeta(url, agentId);
    if (!meta) return undefined;
    if (meta.blobReleased) {
      const parsed = parseUploadedAttachment(meta.uploaded);
      if (!parsed || !meta.uploaded) {
        throw new Error('External attachment staging was released without a canonical IM URL');
      }
      const fileName = meta.fileName ?? parsed.fileName;
      return {
        source: 'mirrored',
        mediaType: parsed.contentType ?? meta.mediaType,
        uploaded: meta.uploaded,
        canonicalUrl: parsed.url,
        ...(fileName ? { fileName } : {}),
      };
    }
    const row = this.db.prepare('SELECT data FROM images WHERE url=? AND agent_id=? AND blob_released=0')
      .get(url, agentId) as { data: Uint8Array } | undefined;
    if (!row) return this.attachmentRecord(url, agentId);
    return {
      source: 'staged',
      data: Buffer.from(row.data),
      mediaType: meta.mediaType,
      uploaded: meta.uploaded,
      ...(meta.fileName ? { fileName: meta.fileName } : {}),
    };
  }
  image(url: string, agentId: string): { data: Buffer; mediaType: string; uploaded: string | null; fileName?: string } | undefined {
    const row = this.db.prepare('SELECT data,media_type AS mediaType,uploaded,blob_released AS blobReleased,file_name AS fileName FROM images WHERE url=? AND agent_id=?')
      .get(url, agentId) as { data: Uint8Array; mediaType: string; uploaded: string | null; blobReleased: number; fileName: string | null } | undefined;
    if (!row) return undefined;
    if (row.blobReleased === 1) {
      throw new Error('Staged external attachment bytes were already released after IM mirroring; resolve canonical IM URL via resolveAttachment');
    }
    return { data: Buffer.from(row.data), mediaType: row.mediaType, uploaded: row.uploaded, ...(row.fileName ? { fileName: row.fileName } : {}) };
  }
  saveImage(url: string, agentId: string, data: Buffer, mediaType: string, fileName?: string, inboundId?: string): void {
    this.db.prepare(
      `INSERT INTO images(url,agent_id,data,media_type,file_name,inbound_id) VALUES(?,?,?,?,?,?)
       ON CONFLICT(url) DO UPDATE SET inbound_id=coalesce(images.inbound_id,excluded.inbound_id)`,
    ).run(url, agentId, data, mediaType, fileName ?? null, inboundId ?? null);
  }
  uploaded(url: string, attachment: unknown): void { this.db.prepare('UPDATE images SET uploaded=? WHERE url=?').run(JSON.stringify(attachment), url); }
  /** Delete an outbound staging BLOB (`external:out:*`) after platform dispatch and IM shadow projection both settle. */
  deleteOutboundStagingImage(url: string, agentId: string): void {
    if (!url.startsWith('external:out:')) return;
    this.db.prepare('DELETE FROM images WHERE url=? AND agent_id=?').run(url, agentId);
  }
  /** Release local staged binary payloads for one inbound message once it is both admitted (`accepted=1`) and mirrored to IM. */
  releaseInboundBlobsForInbound(inboundId: string): number {
    const inbound = this.db.prepare("SELECT accepted,mirror,body FROM inbound WHERE id=?").get(inboundId) as
      | { accepted: number; mirror: string | null; body: string }
      | undefined;
    if (!inbound || inbound.accepted !== 1 || !inbound.mirror) return 0;
    const candidateUrls = new Set<string>(
      (this.db.prepare("SELECT url FROM images WHERE inbound_id=? AND blob_released=0 AND url NOT LIKE 'external:out:%'")
        .all(inboundId) as { url: string }[]).map(row => row.url),
    );
    try {
      const parsed = JSON.parse(inbound.body) as { input?: { message?: { attachments?: { url?: unknown }[] } } };
      for (const att of parsed.input?.message?.attachments ?? []) {
        if (typeof att?.url === 'string' && att.url.startsWith('external:') && !att.url.startsWith('external:out:')) {
          candidateUrls.add(att.url);
        }
      }
    } catch {
      // Ignore malformed historical inbound JSON; explicit `inbound_id` matches still release cleanly.
    }
    if (!candidateUrls.size) return 0;
    let released = 0;
    const readUploaded = this.db.prepare('SELECT uploaded,blob_released AS blobReleased FROM images WHERE url=?');
    const releaseStmt = this.db.prepare(
      'UPDATE images SET data=zeroblob(0),blob_released=1,inbound_id=coalesce(inbound_id,?) WHERE url=? AND blob_released=0',
    );
    writeTransaction(this.db, () => {
      for (const url of candidateUrls) {
        const current = readUploaded.get(url) as { uploaded: string | null; blobReleased: number } | undefined;
        if (!current || current.blobReleased === 1 || !parseUploadedAttachment(current.uploaded)) continue;
        const res = releaseStmt.run(inboundId, url);
        released += Number(res.changes);
      }
    });
    return released;
  }
  /** Sweep pre-existing or newly settled inbound staging BLOBs and settled outbound `external:out:*` rows. */
  sweepSettledImages(): { releasedInbound: number; deletedOutbound: number } {
    const unreleasedInbound = this.db.prepare(
      "SELECT url,agent_id AS agentId,uploaded,inbound_id AS inboundId FROM images WHERE blob_released=0 AND uploaded IS NOT NULL AND url NOT LIKE 'external:out:%'",
    ).all() as { url: string; agentId: string; uploaded: string; inboundId: string | null }[];
    let releasedInbound = 0;
    if (unreleasedInbound.length) {
      const checkById = this.db.prepare(
        "SELECT id FROM inbound WHERE id=? AND accepted=1 AND mirror IS NOT NULL AND mirror!=''",
      );
      const checkLegacy = this.db.prepare(
        `SELECT i.id FROM inbound i, json_each(i.body, '$.input.message.attachments') att
         WHERE i.accepted=1 AND i.mirror IS NOT NULL AND i.mirror!=''
           AND json_extract(i.body, '$.input.agent_id')=?
           AND json_extract(att.value, '$.url')=?
         LIMIT 1`,
      );
      const releaseStmt = this.db.prepare(
        'UPDATE images SET data=zeroblob(0),blob_released=1,inbound_id=coalesce(inbound_id,?) WHERE url=? AND blob_released=0',
      );
      writeTransaction(this.db, () => {
        for (const row of unreleasedInbound) {
          if (!parseUploadedAttachment(row.uploaded)) continue;
          const matched = row.inboundId
            ? (checkById.get(row.inboundId) as { id: string } | undefined)
            : (checkLegacy.get(row.agentId, row.url) as { id: string } | undefined);
          if (!matched) continue;
          releasedInbound += Number(releaseStmt.run(matched.id, row.url).changes);
        }
      });
    }

    const unreleasedOutbound = this.db.prepare(
      "SELECT url,agent_id AS agentId,uploaded FROM images WHERE blob_released=0 AND uploaded IS NOT NULL AND url LIKE 'external:out:%'",
    ).all() as { url: string; agentId: string; uploaded: string }[];
    let deletedOutbound = 0;
    if (unreleasedOutbound.length) {
      const hasPendingUse = this.db.prepare(
        `SELECT 1 FROM frames f
         JOIN outputs o ON o.id = f.output_id
         WHERE instr(f.body, ?) > 0
           AND (f.mirrored = 0 OR (o.reply IS NOT NULL AND o.state NOT IN ('confirmed', 'unknown')))
         LIMIT 1`,
      );
      const hasConfirmedUse = this.db.prepare(
        `SELECT 1 FROM frames f
         JOIN outputs o ON o.id = f.output_id
         WHERE instr(f.body, ?) > 0
           AND f.mirrored = 1
           AND (o.reply IS NULL OR o.state IN ('confirmed', 'unknown'))
         LIMIT 1`,
      );
      const deleteStmt = this.db.prepare('DELETE FROM images WHERE url=? AND agent_id=?');
      writeTransaction(this.db, () => {
        for (const row of unreleasedOutbound) {
          if (!parseUploadedAttachment(row.uploaded)) continue;
          if (hasPendingUse.get(row.url)) continue;
          if (!hasConfirmedUse.get(row.url)) continue;
          deletedOutbound += Number(deleteStmt.run(row.url, row.agentId).changes);
        }
      });
    }
    return { releasedInbound, deletedOutbound };
  }
  approval(requestId: string, outputId: string, body: Record<string, unknown>, platformId?: string): void {
    this.db.prepare('INSERT INTO approvals(request_id,output_id,body,platform_id) VALUES(?,?,?,?) ON CONFLICT(request_id) DO UPDATE SET platform_id=coalesce(excluded.platform_id,platform_id)').run(requestId, outputId, JSON.stringify(body), platformId ?? null);
  }
  /** Read one approval by its durable request identity. */
  approvalForRequest(requestId: string) {
    const row = this.db.prepare('SELECT request_id AS requestId,output_id AS outputId,platform_id AS platformId,body,settled,closed,decided_surface AS decidedSurface FROM approvals WHERE request_id=?').get(requestId) as {requestId:string;outputId:string;platformId:string|null;body:string;settled:number;closed:number;decidedSurface:string|null}|undefined;
    return row && {...row, body:JSON.parse(row.body) as Record<string,unknown>};
  }
  /** Read the newest non-closed approval belonging to an active turn in `chatId`. */
  latestActiveApprovalForChat(chatId: string) {
    const row = this.db.prepare(
      `SELECT a.request_id AS requestId, a.output_id AS outputId, a.platform_id AS platformId, a.body, a.settled, a.closed, a.decided_surface AS decidedSurface
       FROM approvals a
       JOIN outputs o ON o.id = a.output_id
       WHERE o.chat_id = ? AND a.closed = 0
       ORDER BY a.rowid DESC LIMIT 1`,
    ).get(chatId) as { requestId: string; outputId: string; platformId: string | null; body: string; settled: number; closed: number; decidedSurface: string | null } | undefined;
    return row && { ...row, body: JSON.parse(row.body) as Record<string, unknown> };
  }
  settleApproval(requestId: string, surface?: string): void {
    this.db.prepare('UPDATE approvals SET settled=1, decided_surface=coalesce(decided_surface, ?) WHERE request_id=?').run(surface ?? null, requestId);
  }
  closeApprovalsForOutput(outputId: string): void {
    this.db.prepare('UPDATE approvals SET settled=1, closed=1 WHERE output_id=?').run(outputId);
  }
  closeApprovalsForChat(chatId: string): void {
    this.db.prepare('UPDATE approvals SET settled=1, closed=1 WHERE output_id IN (SELECT id FROM outputs WHERE chat_id=?)').run(chatId);
  }
  closeApprovalsForAgent(agentId: string): void {
    this.db.prepare('UPDATE approvals SET settled=1, closed=1 WHERE output_id IN (SELECT id FROM outputs WHERE chat_id IN (SELECT id FROM chats WHERE agent_id=?))').run(agentId);
  }
  close(): void { this.db.close(); }
}
