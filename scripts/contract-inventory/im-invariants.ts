import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export interface ImInvariantError {
  rule: 'messages-write-bypass' | 'relay-write-bypass' | 'hardcoded-attachment-limit';
  file: string;
  line: number;
  snippet: string;
}

const ALLOWED_MESSAGE_INSERT_FILES = new Set([
  'apps/im-server/src/message-records.ts',
  'apps/im-server/src/conversation-actions.ts',
  'apps/im-server/src/task-context-access.ts',
]);

const ALLOWED_RELAY_INSERT_FILES = new Set([
  'apps/im-server/src/messaging.ts',
  'apps/im-server/src/task-context-access.ts',
  'apps/im-server/src/evaluation.ts',
]);

const MESSAGE_INSERT_RE = /\bINSERT\s+(?:OR\s+\w+\s+)?INTO\s+messages\b/i;
const RELAY_INSERT_RE = /\bINSERT\s+(?:OR\s+\w+\s+)?INTO\s+relay_tasks\b/i;
const HARDCODED_ATTACHMENT_LIMIT_RE = /\b(?:attachments|submitted|items)\.length\s*>\s*5\b/;

/** Enforce single write-facade and shared attachment-limit invariants across IM server sources. */
export function compareImInvariants(root: string, sources: readonly string[]): ImInvariantError[] {
  const errors: ImInvariantError[] = [];
  for (const file of sources) {
    if (!file.startsWith('apps/im-server/src/') || !file.endsWith('.ts')) continue;
    const lines = readFileSync(resolve(root, file), 'utf8').split('\n');
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index]!;
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;
      if (MESSAGE_INSERT_RE.test(line) && !ALLOWED_MESSAGE_INSERT_FILES.has(file)) {
        errors.push({
          rule: 'messages-write-bypass',
          file,
          line: index + 1,
          snippet: trimmed.slice(0, 140),
        });
      }
      if (RELAY_INSERT_RE.test(line) && !ALLOWED_RELAY_INSERT_FILES.has(file)) {
        errors.push({
          rule: 'relay-write-bypass',
          file,
          line: index + 1,
          snippet: trimmed.slice(0, 140),
        });
      }
      if (file !== 'apps/im-server/src/message-input.ts' && HARDCODED_ATTACHMENT_LIMIT_RE.test(line)) {
        errors.push({
          rule: 'hardcoded-attachment-limit',
          file,
          line: index + 1,
          snippet: trimmed.slice(0, 140),
        });
      }
    }
  }
  return errors;
}
