import type { Context } from '@deepseek-ai/cordis';
import type { ContentBlock } from '@deepseek-ai/dsh-llm';
import type { PostToolDecision } from '@deepseek-ai/dsh-tools';

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

const REDACTED_MARKER = '[redacted]';
const MIN_SECRET_LENGTH = 6;
const MAX_BLOCK_ERROR_BYTES = 16 * 1024;

/**
 * Process-lifetime exact-value secret redaction registry.
 *
 * Stores every secret value resolved or probed in this DSH partition (together with
 * its `encodeURIComponent` and JSON-escaped variants) and keeps entries for the rest
 * of the process lifetime even after credential clear/revocation so late outputs
 * cannot leak recently-cleared secrets.
 */
export class SecretRedactionRegistry {
  private readonly tokens = new Set<string>();
  private sortedCache: string[] | undefined;

  /**
   * Register secret values for exact-match redaction.
   *
   * Values shorter than 6 characters are ignored to avoid corrupting normal text.
   *
   * Args:
   *   values: Iterable of raw secret strings.
   */
  registerValues(values: Iterable<string>): void {
    let added = false;
    for (const raw of values) {
      if (typeof raw !== 'string') continue;
      const trimmed = raw.trim();
      if (trimmed.length < MIN_SECRET_LENGTH) continue;
      const variants = new Set<string>([raw, trimmed, encodeURIComponent(raw), encodeURIComponent(trimmed)]);
      const jsonEscaped = JSON.stringify(raw).slice(1, -1);
      if (jsonEscaped.length >= MIN_SECRET_LENGTH) variants.add(jsonEscaped);
      for (const variant of variants) {
        if (variant.length >= MIN_SECRET_LENGTH && !this.tokens.has(variant)) {
          this.tokens.add(variant);
          added = true;
        }
      }
    }
    if (added) this.sortedCache = undefined;
  }

  /** Whether any secret tokens are currently tracked. */
  hasSecrets(): boolean {
    return this.tokens.size > 0;
  }

  private sortedTokens(): readonly string[] {
    if (!this.sortedCache) {
      this.sortedCache = [...this.tokens].sort((a, b) => b.length - a.length);
    }
    return this.sortedCache;
  }

  /** Check whether a string contains any registered secret token. */
  containsSecret(text: string): boolean {
    if (!text || this.tokens.size === 0) return false;
    for (const token of this.sortedTokens()) {
      if (text.includes(token)) return true;
    }
    return false;
  }

  /** Replace every occurrence of any registered secret (longest-first) with `[redacted]`. */
  redactText(text: string): string {
    if (!text || this.tokens.size === 0) return text;
    let out = text;
    for (const token of this.sortedTokens()) {
      if (out.includes(token)) {
        out = out.split(token).join(REDACTED_MARKER);
      }
    }
    return out;
  }

  /** Recursively redact strings inside a JSON-compatible value. */
  redactJson<T>(value: T): { changed: boolean; value: T } {
    if (this.tokens.size === 0 || value === null || value === undefined) {
      return { changed: false, value };
    }
    if (typeof value === 'string') {
      const next = this.redactText(value);
      return { changed: next !== value, value: next as unknown as T };
    }
    if (Array.isArray(value)) {
      let changed = false;
      const next = value.map(item => {
        const sub = this.redactJson(item);
        if (sub.changed) changed = true;
        return sub.value;
      });
      return { changed, value: (changed ? next : value) as unknown as T };
    }
    if (typeof value === 'object') {
      let changed = false;
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        const sub = this.redactJson(v);
        if (sub.changed) changed = true;
        out[k] = sub.value;
      }
      return { changed, value: (changed ? out : value) as T };
    }
    return { changed: false, value };
  }

  /** Redact text inside DSH `ContentBlock[]`. */
  redactContentBlocks(blocks: readonly ContentBlock[]): { changed: boolean; blocks: ContentBlock[] } {
    if (this.tokens.size === 0 || blocks.length === 0) {
      return { changed: false, blocks: [...blocks] };
    }
    let changed = false;
    const out: ContentBlock[] = blocks.map(block => {
      if (block.type === 'text') {
        const next = this.redactText(block.text);
        if (next !== block.text) {
          changed = true;
          return { ...block, text: next };
        }
        return block;
      }
      const sub = this.redactJson(block);
      if (sub.changed) changed = true;
      return sub.value;
    });
    return { changed, blocks: out };
  }
}

function boundErrorContentBlocks(blocks: readonly ContentBlock[]): ContentBlock[] {
  let remaining = MAX_BLOCK_ERROR_BYTES;
  const out: ContentBlock[] = [];
  for (const block of blocks) {
    if (block.type !== 'text') {
      out.push(block);
      continue;
    }
    if (remaining <= 0) break;
    const buf = Buffer.from(block.text, 'utf8');
    if (buf.byteLength <= remaining) {
      out.push(block);
      remaining -= buf.byteLength;
    } else {
      const sliced = buf.subarray(0, Math.max(0, remaining - 32)).toString('utf8');
      out.push({ type: 'text', text: `${sliced}\n...[truncated]` });
      remaining = 0;
    }
  }
  return out.length ? out : [{ type: 'text', text: 'Tool execution failed ([redacted]).' }];
}

/**
 * Install DSH tool output redaction hooks covering:
 * 1. `tools/post-execute` (non-prepend, running BEFORE `dsh-spill-policy` bounds/spills content):
 *    - `result.isError === true`: rebuilds `result.error.message` cleanly via `{ kind: 'block', feedback }`
 *      with bounded redacted blocks when either `content` or `error.message` matched a secret.
 *    - Native success (`exec.parent === undefined`): replaces `content` via `{ kind: 'accept', content }`
 *      so `dsh-spill-policy` stays intact (while `tool-presentation.ts` independently redacts projected views).
 *    - PTC success (`exec.parent !== undefined`): replaces `value` via `{ kind: 'accept', value }`.
 * 2. `tools/ptc-dispatch-log` (non-prepend, running BEFORE `dsh-spill-policy` spills PTC logs):
 *    - Redacts all blocks logged by PTC sub-dispatches.
 *
 * Args:
 *   ctx: Root DSH Cordis context.
 *   registry: Partition-wide SecretRedactionRegistry instance.
 */
export function installToolRedactionHooks(ctx: Context, registry: SecretRedactionRegistry): void {
  ctx.on('tools/post-execute', async (exec, result, next): Promise<PostToolDecision> => {
    const decision = await next();
    if (!registry.hasSecrets()) return decision;

    if (decision.kind === 'block') {
      const scrubbed = registry.redactContentBlocks(decision.feedback);
      if (!scrubbed.changed) return decision;
      return {
        ...decision,
        feedback: boundErrorContentBlocks(scrubbed.blocks),
        ...(decision.info
          ? {
              info: {
                ...decision.info,
                ...(decision.info.reason ? { reason: registry.redactText(decision.info.reason) } : {}),
              },
            }
          : {}),
      };
    }

    if (result.isError) {
      const sourceBlocks = decision.content ?? result.content;
      const scrubbedBlocks = registry.redactContentBlocks(sourceBlocks);
      const errorMsgHasSecret = Boolean(result.error?.message && registry.containsSecret(result.error.message));
      const errorReasonHasSecret = Boolean(result.error?.info?.reason && registry.containsSecret(result.error.info.reason));
      if (!scrubbedBlocks.changed && !errorMsgHasSecret && !errorReasonHasSecret) {
        return decision;
      }
      const feedbackBlocks = scrubbedBlocks.blocks.length
        ? scrubbedBlocks.blocks
        : [{ type: 'text' as const, text: registry.redactText(result.error?.message || 'Tool execution failed.') }];
      return {
        kind: 'block',
        feedback: boundErrorContentBlocks(feedbackBlocks),
        ...(result.error?.info
          ? {
              info: {
                ...result.error.info,
                ...(result.error.info.reason ? { reason: registry.redactText(result.error.info.reason) } : {}),
              },
            }
          : {}),
        ...(decision.additionalContexts ? { additionalContexts: decision.additionalContexts } : {}),
      };
    }

    // PTC sub-call (`exec.parent !== undefined`): scrub canonical `value` so PTC script never sees plaintext.
    if (exec.parent !== undefined) {
      const sourceValue = Object.hasOwn(decision, 'value') ? decision.value : result.value;
      const scrubbedValue = registry.redactJson(sourceValue as JsonValue);
      if (!scrubbedValue.changed) return decision;
      return {
        kind: 'accept',
        value: scrubbedValue.value,
        ...(decision.additionalContexts ? { additionalContexts: decision.additionalContexts } : {}),
      };
    }

    // Native success (`exec.parent === undefined`): scrub `content` (preserving `dsh-spill-policy`).
    // Structured `result.value` projections to IM cards are separately scrubbed in `tool-presentation.ts`.
    const sourceContent = decision.content ?? result.content;
    const scrubbedContent = registry.redactContentBlocks(sourceContent);
    if (!scrubbedContent.changed) return decision;
    return {
      kind: 'accept',
      content: scrubbedContent.blocks,
      ...(decision.additionalContexts ? { additionalContexts: decision.additionalContexts } : {}),
    };
  });

  // Also scrub PTC dispatch logs before `dsh-spill-policy` writes spill files.
  (ctx as unknown as {
    on(
      event: string,
      listener: (dispatch: unknown, next: () => Promise<ContentBlock[]>) => Promise<ContentBlock[]>,
    ): () => void;
  }).on('tools/ptc-dispatch-log', async (_dispatch, next) => {
    const blocks = await next();
    if (!registry.hasSecrets()) return blocks;
    const scrubbed = registry.redactContentBlocks(blocks);
    return scrubbed.changed ? scrubbed.blocks : blocks;
  });
}
