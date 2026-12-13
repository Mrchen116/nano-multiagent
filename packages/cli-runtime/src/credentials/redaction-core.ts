const REDACTED_MARKER = '[redacted]';
const MIN_SECRET_LENGTH = 6;

/**
 * Process-lifetime exact-value secret redaction registry (zero-DSH core).
 *
 * Stores every resolved or probed secret value (plus URL-encoded and JSON-escaped variants)
 * for the rest of the process lifetime so late outputs cannot leak recently-cleared secrets.
 */
export class SecretRedactionCore {
  private readonly tokens = new Set<string>();
  private sortedCache: string[] | undefined;

  /** Register secret values for exact-match redaction (values shorter than 6 chars are ignored). */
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
}
