import type { DatabaseSync } from 'node:sqlite';
import { stickerSearchText, type MessageSticker } from '@nano/product-contracts';
import { all, type Row } from './context.js';
import { extractAnnotationSearchText } from './annotation-text.js';
import { analyzeLexicalQuery } from './lexical-search.js';

const RRF_K = 60;
const RECENCY_WEIGHT = 0.15;
const RECENCY_HALF_LIFE_DAYS = 30;
const BM25_IDF_FLOOR = 1e-3;
const DAY_MS = 86_400_000;

export interface SearchMessagesOptions {
  targets: string[];
  kind?: string;
  viewerId?: string;
  terms: string[];
  action: string;
  sort?: string;
  around?: string;
  messageId?: string;
  before?: string;
  after?: string;
  participantId?: string;
  senderSourceId?: string;
  cursor?: { created_at: string; id: string };
  limit?: number;
  threadRoot?: string;
  memoryRange?: { after: string; cutoff: string };
}

function buildTargetFilter(options: SearchMessagesOptions): { targetsSql: string; targetParams: unknown[] } {
  // Classify target chats before the page limit. Empty groups are ordinary
  // groups; observer directs belong to agent-network alongside two-Agent directs.
  let targetsSql = 'SELECT value FROM json_each(?)';
  const targetParams: unknown[] = [JSON.stringify(options.targets)];
  if (options.kind && options.kind !== 'all') {
    targetsSql = `SELECT t.id FROM conversations t
      LEFT JOIN conversation_participants cp ON cp.conversation_id=t.id
      LEFT JOIN users u ON u.id=cp.user_id
      WHERE t.id IN (${targetsSql}) GROUP BY t.id HAVING CASE
        WHEN t.type='direct' THEN CASE
          WHEN ? IS NOT NULL AND COUNT(u.id) FILTER (WHERE u.id=?) = 0 THEN 'agent-network'
          WHEN COUNT(u.id) FILTER (WHERE u.username GLOB 'agent:*') = 0 THEN 'direct-user'
          WHEN COUNT(u.id) FILTER (WHERE u.username GLOB 'agent:*') = 2 THEN 'agent-network'
          ELSE 'direct-agent' END
        WHEN COUNT(u.id)>0 AND COUNT(u.id)=COUNT(u.id) FILTER (WHERE u.username GLOB 'agent:*') THEN 'agent-network'
        ELSE 'group' END = ?`;
    const viewer = options.viewerId ?? null;
    targetParams.push(viewer, viewer, options.kind);
  }
  return { targetsSql, targetParams };
}

function buildBaseFilters(options: SearchMessagesOptions): { filters: string[]; values: unknown[] } {
  const filters = ["m.sender_type IN ('user','agent','system')"];
  const values: unknown[] = [];
  if (options.memoryRange) {
    // Dreaming may consume only versions proved to exist at its frozen cutoff.
    // Apply this before ranking and pagination, alongside all other search filters.
    filters.push(
      'julianday(m.created_at)<=julianday(?) AND julianday(m.created_at)>=julianday(?)',
      'NOT EXISTS (SELECT 1 FROM conversation_events e WHERE e.message_id=m.id AND julianday(e.created_at)>julianday(?))',
      "EXISTS (SELECT 1 FROM conversation_events e WHERE e.message_id=m.id AND julianday(e.created_at)<=julianday(?) AND e.delivery_status IN ('completed','failed') AND json_extract(e.payload_json,'$.content')=m.content)",
    );
    values.push(options.memoryRange.cutoff, options.memoryRange.after, options.memoryRange.cutoff, options.memoryRange.cutoff);
  }
  if (options.messageId) {
    filters.push('m.id=?');
    values.push(options.messageId);
  }
  if (options.threadRoot) {
    filters.push('m.thread_root_id=?');
    values.push(options.threadRoot);
  } else if (options.action !== 'search' && !options.messageId) {
    filters.push('m.thread_root_id IS NULL');
  }
  if (options.before) {
    filters.push('julianday(m.created_at)<julianday(?)');
    values.push(options.before);
  }
  if (options.after) {
    filters.push('julianday(m.created_at)>=julianday(?)');
    values.push(options.after);
  }
  if (options.participantId) {
    filters.push("m.sender_user_id=? AND NOT (c.external_source IS NOT NULL AND m.sender_type='user' AND COALESCE(m.sender_source_id,'')!='')");
    values.push(options.participantId);
  }
  if (options.senderSourceId) {
    filters.push("c.external_source IS NOT NULL AND m.sender_type='user' AND m.sender_source_id=?");
    values.push(options.senderSourceId);
  }
  if (options.cursor) {
    filters.push('(julianday(m.created_at)<julianday(?) OR (julianday(m.created_at)=julianday(?) AND m.id<?))');
    values.push(options.cursor.created_at, options.cursor.created_at, options.cursor.id);
  }
  return { filters, values };
}

function searchMessagesLexical(db: DatabaseSync, options: SearchMessagesOptions): Row[] {
  const { targetsSql, targetParams } = buildTargetFilter(options);
  const { filters, values } = buildBaseFilters(options);
  const relevance = (options.sort ?? 'relevance') === 'relevance';
  const whereClause = `m.conversation_id IN (${targetsSql}) AND ${filters.join(' AND ')}`;

  if (!options.terms.length) {
    const order = relevance
      ? "CASE WHEN m.sender_type='system' THEN 1 ELSE 0 END ASC, julianday(m.created_at) DESC, m.id DESC"
      : 'julianday(m.created_at) DESC, m.id DESC';
    return all(
      db,
      `SELECT m.id,m.created_at,m.sender_source_id,m.sender_display_name
       FROM messages m
       JOIN conversations c ON c.id=m.conversation_id
       WHERE ${whereClause}
       ORDER BY ${order}${options.limit ? ' LIMIT ?' : ''}`,
      ...targetParams,
      ...values,
      ...(options.limit ? [options.limit] : []),
    );
  }

  interface QueryHit {
    row: Row;
    /** >= 0 for FTS5 effective BM25 score; -1 for literal fallback hits. */
    bm25: number;
  }

  const perQueryLists: { hits: QueryHit[]; literalPrimary: boolean }[] = [];
  for (const rawTerm of options.terms) {
    const plan = analyzeLexicalQuery(rawTerm);
    const hits: QueryHit[] = [];
    const seen = new Set<string>();
    if (plan.ftsQuery) {
      const ftsRows = all(
        db,
        `SELECT m.id,m.created_at,m.sender_type,m.sender_source_id,m.sender_display_name,
                i.search_text AS interactive_search_text,
                (-bm25(messages_fts, 0.0, 1.0, 0.8)) AS bm25_score
         FROM messages_fts
         JOIN messages m ON m.id=messages_fts.message_id
         JOIN conversations c ON c.id=m.conversation_id
         LEFT JOIN message_interactive i ON i.message_id=m.id
         WHERE messages_fts MATCH ? AND ${whereClause}
         ORDER BY CASE WHEN (-bm25(messages_fts, 0.0, 1.0, 0.8)) < ${BM25_IDF_FLOOR}
                       THEN 0 ELSE ROUND(-bm25(messages_fts, 0.0, 1.0, 0.8), 3) END DESC,
                  julianday(m.created_at) DESC, m.id DESC`,
        plan.ftsQuery,
        ...targetParams,
        ...values,
      );
      for (const row of ftsRows) {
        const rawScore = Number(row.bm25_score ?? 0);
        const effective = rawScore < BM25_IDF_FLOOR ? 0 : rawScore;
        const { bm25_score: _score, ...cleanRow } = row;
        seen.add(cleanRow.id);
        hits.push({ row: cleanRow, bm25: effective });
      }
    }
    if (plan.fallbackLiteral) {
      const literalRows = all(
        db,
        `SELECT m.id,m.created_at,m.sender_type,m.sender_source_id,m.sender_display_name,
                i.search_text AS interactive_search_text
         FROM messages m
         JOIN conversations c ON c.id=m.conversation_id
         LEFT JOIN message_interactive i ON i.message_id=m.id
         WHERE ${whereClause}
           AND (instr(lower(m.content),lower(?))>0 OR instr(lower(i.search_text),lower(?))>0)
         ORDER BY julianday(m.created_at) DESC, m.id DESC`,
        ...targetParams,
        ...values,
        rawTerm,
        rawTerm,
      );
      for (const row of literalRows) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        hits.push({ row, bm25: -1 });
      }
      const lowerNeedle = rawTerm.toLowerCase();
      const stickerRows = all(
        db,
        `SELECT m.id,m.created_at,m.sender_type,m.sender_source_id,m.sender_display_name,
                m.sticker_json, i.search_text AS interactive_search_text
         FROM messages m
         JOIN conversations c ON c.id=m.conversation_id
         LEFT JOIN message_interactive i ON i.message_id=m.id
         WHERE ${whereClause} AND m.sticker_json IS NOT NULL
         ORDER BY julianday(m.created_at) DESC, m.id DESC`,
        ...targetParams,
        ...values,
      );
      for (const row of stickerRows) {
        if (seen.has(row.id)) continue;
        try {
          const sticker = JSON.parse(String(row.sticker_json)) as MessageSticker;
          if (!stickerSearchText(sticker).toLowerCase().includes(lowerNeedle)) continue;
        } catch {
          continue;
        }
        seen.add(row.id);
        const { sticker_json: _ignored, ...cleanRow } = row;
        hits.push({ row: cleanRow, bm25: -1 });
      }
      const annotationRows = all(
        db,
        `SELECT m.id,m.created_at,m.sender_type,m.sender_source_id,m.sender_display_name,
                m.attachment_annotation_json, i.search_text AS interactive_search_text
         FROM messages m
         JOIN conversations c ON c.id=m.conversation_id
         LEFT JOIN message_interactive i ON i.message_id=m.id
         WHERE ${whereClause} AND m.attachment_annotation_json IS NOT NULL
         ORDER BY julianday(m.created_at) DESC, m.id DESC`,
        ...targetParams,
        ...values,
      );
      for (const row of annotationRows) {
        if (seen.has(row.id)) continue;
        const annotationText = extractAnnotationSearchText(String(row.attachment_annotation_json));
        if (!annotationText || !annotationText.toLowerCase().includes(lowerNeedle)) continue;
        seen.add(row.id);
        const { attachment_annotation_json: _ignored, ...cleanRow } = row;
        hits.push({ row: cleanRow, bm25: -1 });
      }
    }
    perQueryLists.push({ hits, literalPrimary: plan.exactOnly || !plan.ftsQuery });
  }

  if (!relevance) {
    const byId = new Map<string, { row: Row; createdMs: number }>();
    for (const { hits } of perQueryLists) {
      for (const { row } of hits) {
        if (!byId.has(row.id)) {
          const parsed = Date.parse(String(row.created_at));
          byId.set(row.id, { row, createdMs: Number.isFinite(parsed) ? parsed : 0 });
        }
      }
    }
    const sorted = [...byId.values()].sort(
      (a, b) => b.createdMs - a.createdMs || (b.row.id > a.row.id ? 1 : b.row.id < a.row.id ? -1 : 0),
    );
    const out = sorted.map(entry => {
      const { sender_type: _st, ...rest } = entry.row;
      return rest;
    });
    return options.limit ? out.slice(0, options.limit) : out;
  }

  interface Candidate {
    row: Row;
    rrf: number;
    createdMs: number;
    tier: number;
  }

  const candidates = new Map<string, Candidate>();
  let maxCreatedMs = Date.now();
  for (const { hits, literalPrimary } of perQueryLists) {
    let maxBm25 = 0;
    for (const item of hits) {
      if (item.bm25 > maxBm25) maxBm25 = item.bm25;
    }
    for (let i = 0; i < hits.length; i++) {
      const item = hits[i]!;
      const rank = i + 1;
      const strength =
        item.bm25 < 0
          ? (literalPrimary ? 1.0 : 0.85)
          : maxBm25 > 0
            ? 0.5 + 0.5 * (item.bm25 / maxBm25)
            : 1.0;
      const contribution = strength / (RRF_K + rank);
      let entry = candidates.get(item.row.id);
      if (!entry) {
        const parsed = Date.parse(String(item.row.created_at));
        const createdMs = Number.isFinite(parsed) ? parsed : 0;
        if (createdMs > maxCreatedMs) maxCreatedMs = createdMs;
        // Multi-human & multi-agent team equality: user and agent share tier 0; only system is demoted.
        const tier = item.row.sender_type === 'system' ? 1 : 0;
        entry = { row: item.row, rrf: 0, createdMs, tier };
        candidates.set(item.row.id, entry);
      }
      entry.rrf += contribution;
    }
  }

  const ranked = [...candidates.values()].map(entry => {
    const ageDays = Math.max(0, (maxCreatedMs - entry.createdMs) / DAY_MS);
    const recencyBoost = 1 + RECENCY_WEIGHT / (1 + ageDays / RECENCY_HALF_LIFE_DAYS);
    return { ...entry, finalScore: entry.rrf * recencyBoost };
  });

  ranked.sort(
    (a, b) =>
      a.tier - b.tier ||
      b.finalScore - a.finalScore ||
      b.createdMs - a.createdMs ||
      (b.row.id > a.row.id ? 1 : b.row.id < a.row.id ? -1 : 0),
  );

  const out = ranked.map(entry => {
    const { sender_type: _st, ...rest } = entry.row;
    return rest;
  });
  return options.limit ? out.slice(0, options.limit) : out;
}

/** Query message identities using bilingual FTS5 lexical search or timeline reads.
 *
 * Args:
 *   db: Active IM SQLite database handle.
 *   options: Target scope, filters, terms, ordering, and cursor/limit options.
 *
 * Returns:
 *   Ordered message metadata rows matching the query and filters.
 */
export function searchMessages(db: DatabaseSync, options: SearchMessagesOptions): Row[] {
  if (!options.targets.length) return [];
  if (options.action === 'search') {
    return searchMessagesLexical(db, options);
  }
  const { targetsSql, targetParams } = buildTargetFilter(options);
  const { filters, values } = buildBaseFilters(options);
  const order = options.action === 'read' && !options.around ? 'm.rowid DESC' : 'julianday(m.created_at) DESC,m.id DESC';
  return all(
    db,
    `SELECT m.id,m.created_at,m.sender_source_id,m.sender_display_name FROM messages m JOIN conversations c ON c.id=m.conversation_id
    WHERE m.conversation_id IN (${targetsSql}) AND ${filters.join(' AND ')} ORDER BY ${order}${options.limit ? ' LIMIT ?' : ''}`,
    ...targetParams,
    ...values,
    ...(options.limit ? [options.limit] : []),
  );
}
