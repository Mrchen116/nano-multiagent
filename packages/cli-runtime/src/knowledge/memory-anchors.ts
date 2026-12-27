export interface HardAnchors {
  emails: Set<string>;
  messageRefs: Set<string>;
}

const EMAIL_RE = /\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/g;
const CHAT_MESSAGE_URL_RE = /\/chat\/[^?\s)\]]+\?[^\s)\]]*\bmessage_id=([A-Za-z0-9_-]+)/gi;
const EXPLICIT_MESSAGE_ID_RE = /\b(?:message_id|msg_id|msg)\s*[=:]\s*`?([A-Za-z0-9_-]{3,})`?/gi;

const EXPLICIT_RETRACTION_RATIONALE_RE = new RegExp(
  [
    '纠偏', '更正', '修正', '撤回', '作废', '废弃', '遗忘', '停用', '删去旧', '删除旧',
    '已过期', '已停用', '已更换', '不再使用', '用户要求删除', '用户要求遗忘',
    'supersed(?:ed|es)', 'retract(?:ed|ion)?', 'correct(?:ed|ion)', 'for(?:got|get|getting)',
    'deprecat(?:ed|ion)', 'invalidat(?:ed|ion)', 'revok(?:ed|ation)', 'stop using',
    'no longer valid', 'obsolete', 'outdated email', 'old email', 'replaced by', 'removed per user',
  ].join('|'),
  'i',
);

/** Extract high-signal verifiable hard anchors (emails and explicit IM message refs).
 *
 * Args:
 *   markdown: Markdown document content.
 *
 * Returns:
 *   Normalized sets of email addresses and explicit message references.
 */
export function extractHardAnchors(markdown: string): HardAnchors {
  const emails = new Set<string>();
  const messageRefs = new Set<string>();
  for (const match of markdown.matchAll(EMAIL_RE)) {
    emails.add(match[0].toLowerCase());
  }
  for (const match of markdown.matchAll(CHAT_MESSAGE_URL_RE)) {
    if (match[1]) messageRefs.add(match[1].trim());
  }
  for (const match of markdown.matchAll(EXPLICIT_MESSAGE_ID_RE)) {
    if (match[1]) messageRefs.add(match[1].trim());
  }
  return { emails, messageRefs };
}

/** Check whether hard anchors from touched pre-existing active topic pages survived across the repo.
 *
 * Survival is checked against the union of ALL currently existing valid active topic
 * pages and `completed/` pages so cross-page deduplication into an untouched canonical
 * page never triggers false positives. Disappeared anchors are allowed only when the
 * batch commit log or updated page records an explicit correction/retraction rationale.
 *
 * Args:
 *   params.touchedBeforeContents: Map of pre-existing active topic page path -> content at `startHead`.
 *   params.currentSurvivingContents: Map of all surviving active topic + completed page paths -> current content.
 *   params.batchCommitMessages: Concatenated commit messages from `startHead..HEAD`.
 *   params.currentByPath: Current contents by path (for checking page-local retraction notes).
 *
 * Returns:
 *   List of repairable consolidation issues for silently dropped hard anchors.
 */
export function findMissingHardAnchors(params: {
  touchedBeforeContents: ReadonlyMap<string, string>;
  currentSurvivingContents: ReadonlyMap<string, string>;
  batchCommitMessages: string;
  currentByPath: ReadonlyMap<string, string>;
}): Array<{ path: string; reason: string }> {
  const { touchedBeforeContents, currentSurvivingContents, batchCommitMessages, currentByPath } = params;
  if (!touchedBeforeContents.size) return [];

  const survivingEmails = new Set<string>();
  const survivingRefs = new Set<string>();
  for (const text of currentSurvivingContents.values()) {
    const anchors = extractHardAnchors(text);
    for (const email of anchors.emails) survivingEmails.add(email);
    for (const ref of anchors.messageRefs) survivingRefs.add(ref);
  }

  const hasCommitRationale = EXPLICIT_RETRACTION_RATIONALE_RE.test(batchCommitMessages);
  const issues: Array<{ path: string; reason: string }> = [];

  for (const [path, beforeText] of touchedBeforeContents) {
    const before = extractHardAnchors(beforeText);
    const missingEmails = [...before.emails].filter(email => !survivingEmails.has(email)).sort();
    const missingRefs = [...before.messageRefs].filter(ref => !survivingRefs.has(ref)).sort();
    if (!missingEmails.length && !missingRefs.length) continue;

    const currentText = currentByPath.get(path) ?? '';
    if (hasCommitRationale || EXPLICIT_RETRACTION_RATIONALE_RE.test(currentText)) continue;

    const missingParts: string[] = [];
    if (missingEmails.length) missingParts.push(`emails: ${missingEmails.slice(0, 5).join(', ')}`);
    if (missingRefs.length) missingParts.push(`message refs: ${missingRefs.slice(0, 5).join(', ')}`);
    issues.push({
      path,
      reason: `Hard anchors (${missingParts.join('; ')}) disappeared from all active topic and completed/ pages without an explicit correction, retraction, or forgetting rationale. Restore or migrate them to a canonical/completed page, or state the retraction/correction rationale explicitly in the page or your final response`,
    });
  }
  return issues;
}
