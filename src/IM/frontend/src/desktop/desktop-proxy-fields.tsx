import { useId, type ClipboardEvent } from 'react';
import {
  DEFAULT_DESKTOP_NO_PROXY,
  redactUrlCredentials,
  splitDesktopProxyUrl,
  type DesktopProxyConfigInput,
  type DesktopProxySettings,
} from '@nano/product-contracts/desktop-local';
import './desktop-proxy-fields.css';

export interface DesktopProxyFormDraft {
  enabled: boolean;
  url: string;
  no_proxy: string;
  username: string;
  password: string;
  clear_password: boolean;
}

export type ProxyValidationErrorCode =
  | 'invalid_proxy_scheme'
  | 'invalid_proxy_credentials'
  | 'invalid_proxy_url';

/** Initialize an editable proxy draft from desensitized `inspect` output without ever echoing passwords. */
export function proxyDraftFromInspect(initial?: DesktopProxySettings | null): DesktopProxyFormDraft {
  return {
    enabled: Boolean(initial?.enabled),
    url: initial?.url ?? '',
    no_proxy: initial?.no_proxy ?? DEFAULT_DESKTOP_NO_PROXY,
    username: initial?.username ?? '',
    password: '',
    clear_password: false,
  };
}

/** Compare two desensitized `inspect` proxy snapshots for concurrent modification detection. */
export function sameInspectProxy(
  a?: DesktopProxySettings | null,
  b?: DesktopProxySettings | null,
): boolean {
  return (
    Boolean(a?.enabled) === Boolean(b?.enabled) &&
    (a?.url ?? '') === (b?.url ?? '') &&
    (a?.no_proxy ?? '') === (b?.no_proxy ?? '') &&
    (a?.username ?? '') === (b?.username ?? '') &&
    Boolean(a?.has_password) === Boolean(b?.has_password)
  );
}

/** Determine whether the proxy form draft differs from the active saved settings (driving dirty state & restart gating). */
export function isProxyDraftChanged(
  initial: DesktopProxySettings | undefined,
  draft: DesktopProxyFormDraft,
): boolean {
  if (Boolean(initial?.enabled) !== draft.enabled) return true;
  if (!draft.enabled) return false;
  if ((initial?.url ?? '').trim() !== draft.url.trim()) return true;
  if ((initial?.no_proxy ?? DEFAULT_DESKTOP_NO_PROXY).trim() !== draft.no_proxy.trim()) return true;
  if ((initial?.username ?? '').trim() !== draft.username.trim()) return true;
  if (draft.password.length > 0) return true;
  if (Boolean(initial?.has_password) && draft.clear_password) return true;
  return false;
}

/** Determine whether clearing a previously non-empty username will automatically clear the saved password on save. */
export function willAutoClearSavedPassword(
  initial: DesktopProxySettings | undefined,
  draft: DesktopProxyFormDraft,
): boolean {
  return (
    Boolean(initial?.has_password) &&
    Boolean(initial?.username?.trim()) &&
    draft.username.trim() === '' &&
    draft.password.length === 0
  );
}

/** Classify a thrown proxy validation error message into a canonical proxy error code. */
export function classifyProxyErrorMessage(message: string): ProxyValidationErrorCode {
  if (message.includes('socks://') || message.includes('socks4://') || message.includes('must use http://')) {
    return 'invalid_proxy_scheme';
  }
  if (message.includes('Proxy credentials')) return 'invalid_proxy_credentials';
  return 'invalid_proxy_url';
}

/** Return a consistent, credential-free localized message for proxy validation/API error codes. */
export function localizeProxyErrorCode(code: ProxyValidationErrorCode, zh: boolean): string {
  if (code === 'invalid_proxy_scheme') {
    return zh
      ? '仅支持 http://、https:// 或 socks5:// 代理地址（不支持 socks:// 或 socks4://）。'
      : 'Only http://, https://, or socks5:// proxy URLs are supported (socks:// and socks4:// are not supported).';
  }
  if (code === 'invalid_proxy_credentials') {
    return zh
      ? '代理账号或密码存在冲突或格式不合法：请只在一处填写凭据，且勿包含空凭据或换行字符。'
      : 'Conflicting or invalid proxy credentials: provide credentials in one place without empty credentials or line breaks.';
  }
  return zh
    ? '请填写合法的 http://、https:// 或 socks5:// 代理地址和端口（例如 http://127.0.0.1:7890 或 socks5://127.0.0.1:7891，不要包含路径、查询参数或锚点）。'
    : 'Enter a valid http://, https://, or socks5:// proxy host and port (e.g. http://127.0.0.1:7890 or socks5://127.0.0.1:7891, without path, query, or hash).';
}

/** Localize a caught proxy validation error without ever echoing raw credentials. */
export function localizeProxyError(error: unknown, zh: boolean): string {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return localizeProxyErrorCode(classifyProxyErrorMessage(message), zh);
}

/** Redact any URL credentials before displaying a fallback error message in the UI. */
export function sanitizeUiErrorText(raw: string): string {
  return redactUrlCredentials(raw).replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/-]+=*/gi, '[redacted-auth]');
}

/**
 * Attempt to split a pasted full proxy URL (`http(s)://user:pass@host:port`) into clean fields.
 *
 * Splits only when separate credential inputs are either empty or untouched from the initial `inspect`
 * snapshot, so manually entered conflicting credentials are never silently overwritten.
 */
export function trySplitProxyDraftOnPaste(
  pastedText: string,
  draft: DesktopProxyFormDraft,
  initial: DesktopProxySettings | undefined,
  autoEnable: boolean,
): { split: true; nextDraft: DesktopProxyFormDraft } | { split: false } {
  const separateEmpty =
    draft.username.trim() === '' && draft.password.length === 0 && !draft.clear_password;
  const separateUntouched =
    draft.username === (initial?.username ?? '') &&
    draft.password.length === 0 &&
    !draft.clear_password;
  if (!separateEmpty && !separateUntouched) {
    return { split: false };
  }
  try {
    const parsed = splitDesktopProxyUrl(pastedText);
    if (!parsed.hasCredentials) return { split: false };
    return {
      split: true,
      nextDraft: {
        ...draft,
        enabled: autoEnable ? true : draft.enabled,
        url: parsed.origin,
        username: parsed.username ?? '',
        password: parsed.password ?? '',
        clear_password: parsed.password ? false : Boolean(initial?.has_password),
      },
    };
  } catch {
    return { split: false };
  }
}

/**
 * Fallback split when leaving the URL input after typing/autofilling a full credentialed proxy URL.
 *
 * Only runs when separate credential fields are completely empty and clear-password is not selected,
 * preserving user-entered separate credentials for explicit conflict validation on save.
 */
export function trySplitProxyDraftOnBlur(
  draft: DesktopProxyFormDraft,
  autoEnable: boolean,
): { split: true; nextDraft: DesktopProxyFormDraft } | { split: false } {
  if (draft.username.trim() !== '' || draft.password.length > 0 || draft.clear_password) {
    return { split: false };
  }
  try {
    const parsed = splitDesktopProxyUrl(draft.url);
    if (!parsed.hasCredentials) return { split: false };
    return {
      split: true,
      nextDraft: {
        ...draft,
        enabled: autoEnable ? true : draft.enabled,
        url: parsed.origin,
        username: parsed.username ?? '',
        password: parsed.password ?? '',
        clear_password: false,
      },
    };
  } catch {
    return { split: false };
  }
}

/**
 * Validate a proxy draft and build the wire payload for `PUT /desktop/v1/local-node/config`.
 *
 * Returns a credential-free localized error on invalid scheme/URL/credentials or conflicts while
 * keeping the caller's draft intact.
 */
export function buildProxyConfigPayload(
  draft: DesktopProxyFormDraft,
  initial: DesktopProxySettings | undefined,
  zh: boolean,
):
  | { ok: true; payload: DesktopProxyConfigInput; normalizedDraft?: DesktopProxyFormDraft }
  | { ok: false; code: ProxyValidationErrorCode; error: string } {
  if (!draft.enabled) {
    return {
      ok: true,
      payload: {
        enabled: false,
        url: '',
        no_proxy: draft.no_proxy,
      },
    };
  }

  let parsed: ReturnType<typeof splitDesktopProxyUrl>;
  try {
    parsed = splitDesktopProxyUrl(draft.url);
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    const code = classifyProxyErrorMessage(message);
    return { ok: false, code, error: localizeProxyErrorCode(code, zh) };
  }

  const hasSeparateCredentialIntent =
    Boolean(draft.username.trim()) || draft.password.length > 0 || draft.clear_password;
  if (parsed.hasCredentials && hasSeparateCredentialIntent) {
    return {
      ok: false,
      code: 'invalid_proxy_credentials',
      error: localizeProxyErrorCode('invalid_proxy_credentials', zh),
    };
  }

  if (parsed.hasCredentials) {
    const username = parsed.username ?? '';
    const password = parsed.password ?? '';
    if (/[\0\r\n]/.test(username) || /[\0\r\n]/.test(password)) {
      return {
        ok: false,
        code: 'invalid_proxy_credentials',
        error: localizeProxyErrorCode('invalid_proxy_credentials', zh),
      };
    }
    const normalizedDraft: DesktopProxyFormDraft = {
      ...draft,
      url: parsed.origin,
      username,
      password,
      clear_password: false,
    };
    const payload: DesktopProxyConfigInput = {
      enabled: true,
      url: parsed.origin,
      no_proxy: draft.no_proxy,
      ...(username || initial?.username ? { username } : {}),
      ...(password ? { password } : {}),
    };
    return { ok: true, payload, normalizedDraft };
  }

  if (/[\0\r\n]/.test(draft.username) || /[\0\r\n]/.test(draft.password)) {
    return {
      ok: false,
      code: 'invalid_proxy_credentials',
      error: localizeProxyErrorCode('invalid_proxy_credentials', zh),
    };
  }

  const trimmedUsername = draft.username.trim();
  const hadUsername = Boolean(initial?.username?.trim());
  const payload: DesktopProxyConfigInput = {
    enabled: true,
    url: parsed.origin,
    no_proxy: draft.no_proxy,
    ...(trimmedUsername || hadUsername ? { username: trimmedUsername } : {}),
    ...(draft.password.length > 0 ? { password: draft.password } : {}),
    ...(draft.clear_password ? { clear_password: true } : {}),
  };
  return { ok: true, payload };
}

export interface DesktopProxyFieldsProps {
  draft: DesktopProxyFormDraft;
  initial?: DesktopProxySettings;
  disabled?: boolean;
  /** In onboarding mode, typing/pasting a non-empty URL automatically enables the proxy without a separate checkbox. */
  autoEnable?: boolean;
  autoFocusUrl?: boolean;
  zh: boolean;
  variant: 'dialog' | 'card';
  urlInputId?: string;
  splitNotice?: string;
  onChange(next: DesktopProxyFormDraft, meta?: { split?: boolean }): void;
}

/** Shared HTTP(S) proxy URL + optional username + write-only masked password fields for Desktop settings and onboarding. */
export function DesktopProxyFields({
  draft,
  initial,
  disabled = false,
  autoEnable = false,
  autoFocusUrl = false,
  zh,
  variant,
  urlInputId,
  splitNotice,
  onChange,
}: DesktopProxyFieldsProps) {
  const generatedId = useId();
  const addressId = urlInputId ?? `${generatedId}-url`;
  const usernameId = `${generatedId}-username`;
  const passwordId = `${generatedId}-password`;
  const text = (cn: string, en: string) => (zh ? cn : en);

  const inputsDisabled = disabled || (!autoEnable && !draft.enabled);
  const hasSavedPassword = Boolean(initial?.has_password);
  const autoClearPassword = willAutoClearSavedPassword(initial, draft);
  const fieldClass = variant === 'card' ? 'local-field' : 'model-field';
  const inputClass = variant === 'card' ? 'desktop-text-input' : undefined;

  const passwordPlaceholder = draft.clear_password || autoClearPassword
    ? text('保存后将清除已保存密码', 'Saved password will be cleared')
    : hasSavedPassword
      ? text('已保存密码（留空沿用）', 'Saved password (leave blank to keep)')
      : text('可选', 'Optional');

  function handlePaste(event: ClipboardEvent<HTMLInputElement>) {
    const pasted = event.clipboardData?.getData('text') ?? '';
    if (!pasted) return;
    const result = trySplitProxyDraftOnPaste(pasted, draft, initial, autoEnable);
    if (result.split) {
      event.preventDefault();
      onChange(result.nextDraft, { split: true });
    }
  }

  function handleBlur() {
    const result = trySplitProxyDraftOnBlur(draft, autoEnable);
    if (result.split) {
      onChange(result.nextDraft, { split: true });
    }
  }

  return (
    <div className="desktop-proxy-fields">
      <div className={fieldClass}>
        <label htmlFor={addressId}>{text('代理地址', 'Proxy URL')}</label>
        <input
          id={addressId}
          className={inputClass}
          type="text"
          autoComplete="off"
          spellCheck={false}
          autoFocus={autoFocusUrl}
          disabled={inputsDisabled}
          placeholder="http://127.0.0.1:7890 / socks5://127.0.0.1:7891"
          value={draft.url}
          onPaste={handlePaste}
          onBlur={handleBlur}
          onChange={(e) => {
            const url = e.target.value;
            onChange({
              ...draft,
              url,
              enabled: autoEnable ? Boolean(url.trim()) : draft.enabled,
            });
          }}
        />
        <small className="desktop-proxy-field-hint">
          {text(
            '支持 http://、https://、socks5://；可直接粘贴含账号密码的链接自动拆分，或分别填写下方凭据。',
            'Supports http://, https://, and socks5://. Paste user:pass@host:port to auto-split, or fill credentials below.',
          )}
        </small>
      </div>

      {splitNotice && (
        <p className="desktop-proxy-split-notice" role="status">
          {splitNotice}
        </p>
      )}

      <div className="desktop-proxy-cred-grid">
        <div className={fieldClass}>
          <label htmlFor={usernameId}>{text('代理账号（可选）', 'Proxy username (optional)')}</label>
          <input
            id={usernameId}
            className={inputClass}
            type="text"
            autoComplete="off"
            spellCheck={false}
            disabled={inputsDisabled}
            placeholder={text('可选', 'Optional')}
            value={draft.username}
            onChange={(e) =>
              onChange({
                ...draft,
                username: e.target.value,
              })
            }
          />
        </div>

        <div className={fieldClass}>
          <label htmlFor={passwordId}>{text('代理密码（可选）', 'Proxy password (optional)')}</label>
          <input
            id={passwordId}
            className={inputClass}
            type="password"
            autoComplete="new-password"
            disabled={inputsDisabled}
            placeholder={passwordPlaceholder}
            value={draft.password}
            onChange={(e) => {
              const password = e.target.value;
              onChange({
                ...draft,
                password,
                clear_password: password.length > 0 ? false : draft.clear_password,
              });
            }}
          />
        </div>
      </div>

      {hasSavedPassword && !inputsDisabled && (
        <div className="desktop-proxy-password-meta" data-testid="desktop-proxy-password-status">
          {draft.password.length > 0 ? (
            <span className="desktop-proxy-password-state">
              {text('保存后将替换为新输入的密码。', 'Saving will replace the saved password.')}
            </span>
          ) : autoClearPassword ? (
            <span className="desktop-proxy-password-state warn">
              {text(
                '已清空原代理账号，保存后将清除已保存密码。',
                'Username cleared — saved password will be cleared on save.',
              )}
            </span>
          ) : draft.clear_password ? (
            <>
              <span className="desktop-proxy-password-state warn">
                {text('保存后将清除已保存密码。', 'Saved password will be cleared on save.')}
              </span>
              <button
                type="button"
                className="desktop-proxy-inline-btn"
                onClick={() => onChange({ ...draft, clear_password: false })}
              >
                {text('撤销清除', 'Undo clear')}
              </button>
            </>
          ) : (
            <>
              <span className="desktop-proxy-password-state">
                {text('已保存密码（留空沿用）', 'Saved password (leave blank to keep)')}
              </span>
              <button
                type="button"
                className="desktop-proxy-inline-btn danger"
                onClick={() => onChange({ ...draft, password: '', clear_password: true })}
              >
                {text('清除已保存密码', 'Clear saved password')}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
