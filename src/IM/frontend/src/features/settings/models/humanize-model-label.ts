/**
 * Human-readable display helpers for model identifiers and provider monograms.
 *
 * These helpers only format UI labels when no explicit human-friendly display_name
 * was configured; wire IDs stored in drafts, node setup payloads, and agent configs
 * remain untouched.
 */

const NODE_SCOPE_PREFIX_RE = /^nano-[0-9a-f-]{8,}\//i;

/**
 * Tag-like suffixes (e.g. Ollama `qwen2.5:7b`, `llama3:8b`, `mistral:latest`,
 * OpenRouter `deepseek-r1:free`) must NOT be mistaken for `<provider>:<modelId>`
 * routing prefixes.
 */
const MODEL_TAG_SUFFIX_RE =
  /^(?:\d+(?:\.\d+)?[bmk](?:[-_].*)?|latest|free|nitro|extended|thinking|beta|online|exacto|fp\d+.*|q\d+.*|instruct.*)$/i;

const PROVIDER_PREFIX_RE = /^([a-zA-Z][a-zA-Z0-9_-]*):(.+)$/;

/** Strip internal `nano-<uuid>/` and `<provider>:` routing prefixes for human UI display. */
export function humanizeModelLabel(raw: string | null | undefined): string {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return '';
  const withoutNodeScope = trimmed.replace(NODE_SCOPE_PREFIX_RE, '');
  const match = PROVIDER_PREFIX_RE.exec(withoutNodeScope);
  if (!match) return withoutNodeScope;
  const [, prefix, rest] = match;
  if (!prefix || !rest || MODEL_TAG_SUFFIX_RE.test(rest)) {
    return withoutNodeScope;
  }
  return rest;
}

/** Pick a crisp 1-character brand monogram for a model service card avatar. */
export function serviceMonogram(title: string, provider?: string): string {
  if (provider === 'openai-codex' || /^chatgpt$/i.test(title.trim())) {
    return '✦';
  }
  const alnum = /[A-Za-z0-9\u4e00-\u9fa5]/.exec(title.trim());
  return alnum ? alnum[0]!.toUpperCase() : 'M';
}
