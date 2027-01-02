import { gmailReplies, type GmailMessageResponse } from '@nano/product-contracts/event-sources';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { EventDeliveryMode, GmailEventSourceConfig } from '@nano/product-contracts';
import type { EmittedSourceEvent, EventSourceRuntime, EventSourceStatusUpdate } from './event-sources.js';

export interface GmailDriverOptions {
  sourceId: string;
  stateDir: string;
  config: GmailEventSourceConfig;
  secret: Record<string, string>;
  oauthTokenUrl?: string;
  gmailApiBaseUrl?: string;
  fetchImpl?: typeof fetch;
  requestTimeoutMs?: number;
  /** Consecutive background transient errors required before reporting error status (default 3). */
  transientErrorThreshold?: number;
  onStatus(report: EventSourceStatusUpdate): void;
  onEmit(event: EmittedSourceEvent): Promise<'inbox' | 'woken' | 'deduped' | 'dropped_disabled' | void>;
}

interface GmailCursorState {
  historyId?: string;
  emailAddress?: string;
}

const DEFAULT_IGNORE_CATEGORIES = ['CATEGORY_PROMOTIONS', 'SPAM', 'TRASH'];
const DEFAULT_GMAIL_HTTP_TIMEOUT_MS = 30_000;
const DEFAULT_TRANSIENT_ERROR_THRESHOLD = 3;

/** Classify a Gmail message according to source-level filter rules (ignore / silent_inbox / immediate_wake). */
export function classifyGmailMessage(
  message: GmailMessageResponse,
  config: GmailEventSourceConfig,
): { action: 'ignore' } | { action: 'emit'; delivery: EventDeliveryMode; subject: string; from: string } {
  const labels = new Set(message.labelIds ?? []);
  if (!labels.has('INBOX')) return { action: 'ignore' };
  const ignored = new Set(config.ignore_categories?.length ? config.ignore_categories : DEFAULT_IGNORE_CATEGORIES);
  for (const cat of ignored) {
    if (labels.has(cat)) return { action: 'ignore' };
  }

  const headers = message.payload?.headers ?? [];
  const header = (name: string) =>
    headers.find(item => item.name?.toLowerCase() === name.toLowerCase())?.value?.trim() ?? '';
  const subject = header('Subject') || '(No subject)';
  const from = header('From') || 'Unknown sender';
  const snippet = message.snippet ?? '';

  const haystack = `${subject}\n${snippet}\n${from}`.toLowerCase();
  const fromLower = from.toLowerCase();

  const senderMatched = (config.wake_senders ?? []).some(entry => {
    const needle = entry.trim().toLowerCase();
    return Boolean(needle) && fromLower.includes(needle);
  });
  const keywordMatched = (config.wake_keywords ?? []).some(entry => {
    const needle = entry.trim().toLowerCase();
    return Boolean(needle) && haystack.includes(needle);
  });

  return {
    action: 'emit',
    delivery: senderMatched || keywordMatched ? 'immediate_wake' : 'silent_inbox',
    subject,
    from,
  };
}

/** Built-in Gmail incremental cursor event source driver with future Pub/Sub trigger hook. */
export class GmailEventSourceDriver implements EventSourceRuntime {
  private readonly fetchImpl: typeof fetch;
  private readonly tokenUrl: string;
  private readonly apiBase: string;
  private readonly cursorPath: string;
  private readonly requestTimeoutMs: number;
  private readonly transientErrorThreshold: number;
  private accessToken?: string;
  private accessTokenExpiresAt = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private stopController = new AbortController();
  private stopped = false;
  private authExpired = false;
  private backoffMs = 0;
  private consecutiveTransientErrors = 0;
  private immediateErrorReport = false;
  private syncing?: Promise<void>;

  constructor(private readonly options: GmailDriverOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.tokenUrl = (options.oauthTokenUrl ?? process.env.NANO_GOOGLE_OAUTH_TOKEN_URL ?? 'https://oauth2.googleapis.com/token').replace(/\/$/, '');
    this.apiBase = (options.gmailApiBaseUrl ?? process.env.NANO_GMAIL_API_BASE_URL ?? 'https://gmail.googleapis.com/gmail/v1').replace(/\/$/, '');
    this.cursorPath = join(options.stateDir, 'gmail-cursor.json');
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_GMAIL_HTTP_TIMEOUT_MS;
    this.transientErrorThreshold = Math.max(
      1,
      Math.floor(options.transientErrorThreshold ?? DEFAULT_TRANSIENT_ERROR_THRESHOLD),
    );
  }

  async start(): Promise<void> {
    if (this.stopController.signal.aborted) {
      this.stopController = new AbortController();
    }
    this.stopped = false;
    this.authExpired = false;
    this.backoffMs = 0;
    this.consecutiveTransientErrors = 0;
    this.immediateErrorReport = false;
    if (!this.options.secret.refresh_token) {
      this.options.onStatus({
        state: 'auth_expired',
        code: 'missing_refresh_token',
        message: 'Gmail 尚未完成授权，请点击重新授权以启用邮件监听。',
      });
      this.authExpired = true;
      return;
    }
    await this.triggerSyncNow();
    this.scheduleNext();
  }

  async retry(): Promise<void> {
    if (this.stopped) return;
    this.authExpired = false;
    this.backoffMs = 0;
    this.consecutiveTransientErrors = 0;
    // Manual retry should surface an immediate failure if the upstream is still broken.
    this.immediateErrorReport = true;
    clearTimeout(this.timer);
    await this.triggerSyncNow();
    this.scheduleNext();
  }

  /** Execute one incremental historyId sync pass (also callable by future Pub/Sub push wake). */
  async triggerSyncNow(): Promise<void> {
    if (this.stopped || this.authExpired) return;
    if (this.syncing) return this.syncing;
    this.syncing = this.syncOnce().finally(() => { this.syncing = undefined; });
    return this.syncing;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.stopController.abort();
    await this.syncing?.catch(() => {});
  }

  /** Pause polling timers after host circuit-break until manual retry or re-authorization. */
  async pauseCircuit(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** Clear persisted historyId baseline on Agent disable so re-enable does not replay disabled-period mail. */
  async resetCursor(): Promise<void> {
    await rm(this.cursorPath, { force: true });
  }

  private scheduleNext(): void {
    if (this.stopped || this.authExpired) return;
    clearTimeout(this.timer);
    const baseMs = Math.max(15, Math.min(3600, this.options.config.poll_interval_seconds ?? 60)) * 1000;
    const delayMs = this.backoffMs > 0 ? Math.max(baseMs, this.backoffMs) : baseMs;
    this.timer = setTimeout(() => {
      void this.triggerSyncNow().finally(() => this.scheduleNext());
    }, delayMs);
    this.timer.unref?.();
  }

  private async readCursor(): Promise<GmailCursorState> {
    try {
      const raw = await readFile(this.cursorPath, 'utf8');
      const parsed = JSON.parse(raw) as GmailCursorState;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  private async writeCursor(state: GmailCursorState): Promise<void> {
    if (this.stopped) return;
    await mkdir(dirname(this.cursorPath), { recursive: true });
    if (this.stopped) return;
    await writeFile(this.cursorPath, JSON.stringify(state, null, 2), 'utf8');
  }

  private requestSignal(): AbortSignal {
    return AbortSignal.any([this.stopController.signal, AbortSignal.timeout(this.requestTimeoutMs)]);
  }

  private async ensureAccessToken(): Promise<string> {
    if (this.accessToken && Date.now() < this.accessTokenExpiresAt - 30_000) {
      return this.accessToken;
    }
    const refreshToken = this.options.secret.refresh_token;
    const clientId = this.options.secret.client_id ?? process.env.NANO_GOOGLE_OAUTH_CLIENT_ID ?? '';
    const clientSecret = this.options.secret.client_secret ?? process.env.NANO_GOOGLE_OAUTH_CLIENT_SECRET ?? '';
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken ?? '',
      ...(clientId ? { client_id: clientId } : {}),
      ...(clientSecret ? { client_secret: clientSecret } : {}),
    });
    const res = await this.fetchImpl(this.tokenUrl, {
      method: 'POST', redirect: 'error',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: this.requestSignal(),
    });
    const data = gmailReplies.token.parse(await res.json().catch(() => ({})));
    if (!res.ok || !data.access_token) {
      const code = data.error === 'invalid_grant' ? 'invalid_grant' : `http_${res.status}`;
      if (code === 'invalid_grant' || res.status === 400 || res.status === 401) {
        const err = new Error('Gmail refresh token expired or revoked');
        (err as Error & { authExpired?: boolean; code?: string }).authExpired = true;
        (err as Error & { code?: string }).code = code;
        throw err;
      }
      const err = new Error(`OAuth token refresh failed (${res.status})`);
      (err as Error & { status?: number; code?: string }).status = res.status;
      (err as Error & { code?: string }).code = code;
      throw err;
    }
    this.accessToken = data.access_token;
    this.accessTokenExpiresAt = Date.now() + Math.max(60, Number(data.expires_in ?? 3600)) * 1000;
    return this.accessToken;
  }

  private async gmailGet<T>(
    path: string,
    accessToken: string,
    schema: { parse(value: unknown): T },
    query?: Record<string, string | undefined>,
  ): Promise<{ status: number; data?: T }> {
    const extra = query
      ? Object.entries(query)
        .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].length > 0)
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
        .join('&')
      : '';
    const targetPath = extra ? `${path}${path.includes('?') ? '&' : '?'}${extra}` : path;
    const res = await this.fetchImpl(`${this.apiBase}${targetPath}`, {
      redirect: 'error', headers: { authorization: `Bearer ${accessToken}` },
      signal: this.requestSignal(),
    });
    const data = res.ok ? schema.parse(await res.json()) : undefined;
    return { status: res.status, data };
  }

  private async syncOnce(): Promise<void> {
    try {
      const accessToken = await this.ensureAccessToken();
      if (this.stopped) return;
      let cursor = await this.readCursor();
      // A new grant may be for a different account. History IDs only apply to one mailbox.
      if (this.options.config.account_email && cursor.emailAddress !== this.options.config.account_email) cursor = {};

      // Bootstrap cursor on first run without replaying existing old mail.
      if (!cursor.historyId) {
        const profile = await this.gmailGet('/users/me/profile', accessToken, gmailReplies.profile);
        if (this.stopped) return;
        if (profile.status === 401) {
          this.handleAuthExpired('invalid_grant', 'Gmail 授权已失效或被撤销，请重新授权以恢复监听。');
          return;
        }
        if (profile.status < 200 || profile.status >= 300 || !profile.data?.historyId) {
          this.handleTransientError(profile.status, `Gmail profile request failed (${profile.status})`);
          return;
        }
        cursor = { historyId: String(profile.data.historyId), emailAddress: profile.data.emailAddress };
        await this.writeCursor(cursor);
        if (this.stopped) return;
        this.backoffMs = 0;
        this.consecutiveTransientErrors = 0;
        this.immediateErrorReport = false;
        const nowIso = new Date().toISOString();
        this.options.onStatus({
          state: 'running',
          checkSucceeded: true,
          coverageComplete: true,
          coveredThrough: nowIso,
          code: null,
          message: null,
          lastActivityAt: nowIso,
          accountEmail: cursor.emailAddress ?? null,
        });
        return;
      }

      const seenIds = new Set<string>();
      const seenPageTokens = new Set<string>();
      let pageToken: string | undefined;
      let latestHistoryId: string | undefined;

      do {
        if (this.stopped) return;
        const historyRes = await this.gmailGet(
          `/users/me/history?startHistoryId=${encodeURIComponent(cursor.historyId)}&historyTypes=messageAdded`,
          accessToken,
          gmailReplies.history,
          { pageToken },
        );
        if (this.stopped) return;

        if (historyRes.status === 401) {
          this.accessToken = undefined;
          this.handleAuthExpired('invalid_grant', 'Gmail 授权已失效或被撤销，请重新授权以恢复监听。');
          return;
        }

        // 404 means historyId expired after prolonged offline gap; reset cleanly to current baseline without replaying old mail.
        if (historyRes.status === 404) {
          const profile = await this.gmailGet('/users/me/profile', accessToken, gmailReplies.profile);
          if (this.stopped) return;
          if (profile.status >= 200 && profile.status < 300 && profile.data?.historyId) {
            cursor = { historyId: String(profile.data.historyId), emailAddress: profile.data.emailAddress ?? cursor.emailAddress };
            await this.writeCursor(cursor);
            if (this.stopped) return;
            this.backoffMs = 0;
            this.consecutiveTransientErrors = 0;
            this.immediateErrorReport = false;
            const nowIso = new Date().toISOString();
            this.options.onStatus({
              state: 'running',
              checkSucceeded: true,
              coverageComplete: false,
              coveredThrough: nowIso,
              code: 'cursor_reset',
              message: '长期离线后已自动重置至最新邮件基线，将持续监听新到达邮件。',
              lastActivityAt: nowIso,
              accountEmail: cursor.emailAddress ?? null,
            });
            return;
          }
        }

        if (!historyRes.data) {
          this.handleTransientError(historyRes.status, `Gmail history sync failed (${historyRes.status})`);
          return;
        }

        if (historyRes.data.historyId) {
          latestHistoryId = String(historyRes.data.historyId);
        }
        for (const entry of historyRes.data.history ?? []) {
          for (const added of entry.messagesAdded ?? []) {
            const msgId = added.message?.id;
            if (msgId) seenIds.add(msgId);
          }
        }

        const nextToken = historyRes.data.nextPageToken?.trim() || undefined;
        if (nextToken && !seenPageTokens.has(nextToken)) {
          seenPageTokens.add(nextToken);
          pageToken = nextToken;
        } else {
          pageToken = undefined;
        }
      } while (pageToken);

      for (const msgId of seenIds) {
        if (this.stopped) return;
        const msgRes = await this.gmailGet(
          `/users/me/messages/${encodeURIComponent(msgId)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`,
          accessToken, gmailReplies.message,
        );
        if (this.stopped) return;
        if (msgRes.status === 404) continue;
        if (msgRes.status === 401) {
          this.handleAuthExpired('invalid_grant', 'Gmail 授权已失效或被撤销，请重新授权以恢复监听。');
          return;
        }
        if (msgRes.status === 429 || msgRes.status >= 500) {
          this.handleTransientError(msgRes.status, `Gmail message fetch transient error (${msgRes.status})`);
          return;
        }
        if (!msgRes.data) continue;

        const decision = classifyGmailMessage(msgRes.data, this.options.config);
        if (decision.action === 'ignore') continue;

        const occurredAt = msgRes.data.internalDate && /^\d+$/.test(msgRes.data.internalDate)
          ? new Date(Number(msgRes.data.internalDate)).toISOString()
          : new Date().toISOString();

        await this.options.onEmit({
          external_event_id: `gmail:${msgRes.data.id}`,
          delivery: decision.delivery,
          title: decision.subject,
          summary: `发件人：${decision.from}${msgRes.data.snippet ? ` — ${msgRes.data.snippet}` : ''}`,
          payload: {
            gmail_message_id: msgRes.data.id,
            thread_id: msgRes.data.threadId,
            from: decision.from,
            subject: decision.subject,
            snippet: msgRes.data.snippet ?? '',
            labels: msgRes.data.labelIds ?? [],
          },
          occurred_at: occurredAt,
        });
      }

      if (this.stopped) return;
      if (latestHistoryId) {
        cursor = { ...cursor, historyId: latestHistoryId };
        await this.writeCursor(cursor);
        if (this.stopped) return;
      }

      this.backoffMs = 0;
      this.consecutiveTransientErrors = 0;
      this.immediateErrorReport = false;
      const nowIso = new Date().toISOString();
      this.options.onStatus({
        state: 'running',
        checkSucceeded: true,
        coverageComplete: true,
        coveredThrough: nowIso,
        code: null,
        message: null,
        lastActivityAt: nowIso,
        accountEmail: cursor.emailAddress ?? null,
      });
    } catch (error) {
      if (this.stopped) return;
      const typed = error as Error & { authExpired?: boolean; status?: number; code?: string };
      if (typed.authExpired) {
        this.handleAuthExpired(typed.code ?? 'invalid_grant', 'Gmail 授权已失效或被撤销，请重新授权以恢复监听。');
        return;
      }
      this.handleTransientError(typed.status ?? 0, 'Gmail 同步失败，请检查网络并重试。');
    }
  }

  private handleAuthExpired(code: string, message: string): void {
    this.authExpired = true;
    this.immediateErrorReport = false;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.options.onStatus({ state: 'auth_expired', code, message });
  }

  private handleTransientError(status: number, message: string): void {
    this.consecutiveTransientErrors += 1;
    const backoffSteps = [15_000, 30_000, 60_000, 300_000, 900_000];
    this.backoffMs = backoffSteps[Math.min(this.consecutiveTransientErrors - 1, backoffSteps.length - 1)]!;
    const shouldReport = this.immediateErrorReport || this.consecutiveTransientErrors >= this.transientErrorThreshold;
    this.immediateErrorReport = false;
    const nextProbeAt = new Date(Date.now() + this.backoffMs).toISOString();
    if (!shouldReport) return;
    this.options.onStatus({
      state: 'error',
      transient: true,
      code: status === 429 ? 'rate_limited' : 'sync_error',
      message,
      nextProbeAt,
    });
  }
}
