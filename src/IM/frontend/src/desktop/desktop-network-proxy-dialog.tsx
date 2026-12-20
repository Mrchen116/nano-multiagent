import * as Dialog from '@radix-ui/react-dialog';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { DEFAULT_DESKTOP_NO_PROXY, type DesktopProxySettings } from '@nano/product-contracts/desktop-local';
import { desktopWindowEvents } from '@nano/product-contracts/window-bridge';
import { useTranslation } from '../i18n';
import {
  DesktopApiError,
  getDesktopContext,
  getDesktopNetworkProxy,
  updateDesktopNetworkProxy,
  type DesktopNetworkProxyAuthRequiredSummary,
  type DesktopNetworkProxyMode,
  type DesktopNetworkProxySnapshot,
  type DesktopNetworkProxyUpdateInput,
} from './desktop-api';
import { isDesktopClient } from './desktop-context';
import {
  buildProxyConfigPayload,
  DesktopProxyFields,
  isProxyDraftChanged,
  localizeProxyErrorCode,
  sanitizeUiErrorText,
  type DesktopProxyFormDraft,
} from './desktop-proxy-fields';
import './desktop-network-proxy.css';

declare global {
  interface Window {
    __crewdenPendingOpenNetworkProxy?: boolean;
  }
}

type OpenDialogOptions = { focusAuth?: boolean };
type OpenDialogListener = (options?: OpenDialogOptions) => void;

const openListeners = new Set<OpenDialogListener>();

/** Imperatively open the global Crewden Desktop Network Proxy dialog from any route (signed in or signed out). */
export function openDesktopNetworkProxyDialog(options?: OpenDialogOptions): void {
  if (!isDesktopClient()) return;
  if (openListeners.size === 0 && typeof window !== 'undefined') {
    window.__crewdenPendingOpenNetworkProxy = true;
    return;
  }
  openListeners.forEach((listener) => listener(options));
}

function subscribeOpenNetworkProxyDialog(listener: OpenDialogListener): () => void {
  openListeners.add(listener);
  return () => {
    openListeners.delete(listener);
  };
}

function manualSettingsFromSnapshot(snapshot: DesktopNetworkProxySnapshot): DesktopProxySettings {
  return {
    enabled: true,
    url: snapshot.manual.url,
    no_proxy: snapshot.manual.no_proxy || DEFAULT_DESKTOP_NO_PROXY,
    username: snapshot.manual.username,
    has_password: snapshot.manual.has_password,
  };
}

function manualDraftFromSnapshot(snapshot: DesktopNetworkProxySnapshot): DesktopProxyFormDraft {
  return {
    enabled: true,
    url: snapshot.manual.url,
    no_proxy: snapshot.manual.no_proxy || DEFAULT_DESKTOP_NO_PROXY,
    username: snapshot.manual.username ?? '',
    password: '',
    clear_password: false,
  };
}

function localizeNetworkProxyApiError(err: unknown, zh: boolean): string {
  if (err instanceof DesktopApiError) {
    if (
      err.code === 'invalid_proxy_scheme' ||
      err.code === 'invalid_proxy_credentials' ||
      err.code === 'invalid_proxy_url'
    ) {
      return localizeProxyErrorCode(err.code, zh);
    }
    if (err.code === 'proxy_conflict' || err.code === 'revision_conflict') {
      return zh
        ? '网络代理配置刚刚在其他位置更新，请刷新最新配置后重试。'
        : 'Network proxy settings were updated elsewhere. Reload the latest settings and try again.';
    }
    if (err.code === 'system_proxy_origin_mismatch') {
      return zh
        ? '当前系统代理地址已变化，请刷新后再填写对应代理的认证凭据。'
        : 'The active system proxy address changed. Refresh before saving credentials for it.';
    }
  }
  const safe = sanitizeUiErrorText(err instanceof Error ? err.message : '');
  return safe || (zh ? '保存网络代理设置失败，请检查后重试。' : 'Failed to save network proxy settings. Check and retry.');
}

function effectiveRouteSummary(snapshot: DesktopNetworkProxySnapshot, zh: boolean): {
  label: string;
  url: string | null;
  dotClass: 'active' | 'direct' | 'warn';
} {
  if (snapshot.auth_required) {
    return {
      label: zh ? '代理需要认证' : 'Proxy authentication required',
      url: snapshot.auth_required.proxy_url,
      dotClass: 'warn',
    };
  }
  if (snapshot.effective.route === 'system_proxy') {
    return {
      label: zh ? '系统代理' : 'System proxy',
      url: snapshot.effective.display_url,
      dotClass: 'active',
    };
  }
  if (snapshot.effective.route === 'manual_proxy') {
    return {
      label: zh ? '手动代理' : 'Manual proxy',
      url: snapshot.effective.display_url,
      dotClass: 'active',
    };
  }
  if (snapshot.mode === 'system') {
    return {
      label: zh ? '直连（系统未开启代理）' : 'Direct (system proxy is off)',
      url: null,
      dotClass: 'direct',
    };
  }
  return {
    label: zh ? '直接连接（已忽略系统代理）' : 'Direct (ignoring system proxy)',
    url: null,
    dotClass: 'direct',
  };
}

export interface DesktopNetworkProxyEditorProps {
  variant: 'dialog' | 'onboarding' | 'card';
  focusAuth?: boolean;
  onSaved?: (snapshot: DesktopNetworkProxySnapshot) => void;
  onCancel?: () => void;
  cancelLabel?: string;
}

/** Shared machine-wide Desktop network proxy editor supporting System / Manual / Direct, SOCKS5, and 407 auth recovery. */
export function DesktopNetworkProxyEditor({
  variant,
  focusAuth = false,
  onSaved,
  onCancel,
  cancelLabel,
}: DesktopNetworkProxyEditorProps) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith('zh');
  const text = (cn: string, en: string) => (zh ? cn : en);
  const queryClient = useQueryClient();
  const baseId = useId();
  const sysUserRef = useRef<HTMLInputElement>(null);

  const query = useQuery({
    queryKey: ['desktop', 'network-proxy'],
    queryFn: () => getDesktopNetworkProxy(),
    enabled: isDesktopClient(),
    retry: false,
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
  });

  const snapshot = query.data;
  const [mode, setMode] = useState<DesktopNetworkProxyMode>('system');
  const [manualDraft, setManualDraft] = useState<DesktopProxyFormDraft>({
    enabled: true,
    url: '',
    no_proxy: DEFAULT_DESKTOP_NO_PROXY,
    username: '',
    password: '',
    clear_password: false,
  });
  const [splitNotice, setSplitNotice] = useState('');
  const [sysUsername, setSysUsername] = useState('');
  const [sysPassword, setSysPassword] = useState('');
  const [sysClearPassword, setSysClearPassword] = useState(false);
  const [hydratedSnapshot, setHydratedSnapshot] = useState<DesktopNetworkProxySnapshot | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [conflictError, setConflictError] = useState(false);
  const [notice, setNotice] = useState('');

  // Keep live system observation & effective status synced when host notifies context update.
  useEffect(() => {
    if (!isDesktopClient()) return;
    const onContext = () => {
      void queryClient.invalidateQueries({ queryKey: ['desktop', 'network-proxy'] });
    };
    window.addEventListener(desktopWindowEvents.context, onContext);
    return () => window.removeEventListener(desktopWindowEvents.context, onContext);
  }, [queryClient]);

  function hydrateFromSnapshot(next: DesktopNetworkProxySnapshot) {
    setMode(next.mode);
    setManualDraft(manualDraftFromSnapshot(next));
    setSplitNotice('');
    setSysUsername(next.system_observed.saved_username ?? '');
    setSysPassword('');
    setSysClearPassword(false);
    setHydratedSnapshot(next);
    setError('');
    setConflictError(false);
  }

  const systemAuthOrigin =
    snapshot?.auth_required?.source === 'system'
      ? snapshot.auth_required.proxy_url
      : snapshot?.system_observed.active_origin ?? null;

  // Compare dirtiness against the snapshot baseline that was hydrated into the form so background
  // refetches (e.g. stale cache -> fresh network snapshot on reopen) cleanly re-hydrate untouched drafts.
  const baseline = hydratedSnapshot ?? snapshot;
  const baselineManualSettings = baseline ? manualSettingsFromSnapshot(baseline) : undefined;
  const baselineSysOrigin =
    baseline?.auth_required?.source === 'system'
      ? baseline.auth_required.proxy_url
      : baseline?.system_observed.active_origin ?? null;
  const manualChanged = Boolean(
    baseline &&
      mode === 'manual' &&
      isProxyDraftChanged(baselineManualSettings, { ...manualDraft, enabled: true }),
  );
  const sysAuthChanged = Boolean(
    baseline &&
      mode === 'system' &&
      baselineSysOrigin &&
      (sysUsername.trim() !== (baseline.system_observed.saved_username ?? '').trim() ||
        sysPassword.length > 0 ||
        (baseline.system_observed.has_saved_password && sysClearPassword)),
  );
  const modeChanged = Boolean(baseline && mode !== baseline.mode);
  const isDirty = modeChanged || manualChanged || sysAuthChanged;

  useEffect(() => {
    if (!snapshot) return;
    if (!hydratedSnapshot) {
      hydrateFromSnapshot(snapshot);
      return;
    }
    const prevOrigin =
      hydratedSnapshot.system_observed.active_origin ?? hydratedSnapshot.auth_required?.proxy_url ?? null;
    const nextOrigin =
      snapshot.system_observed.active_origin ?? snapshot.auth_required?.proxy_url ?? null;
    const originChanged = prevOrigin !== nextOrigin;
    const revisionChanged = hydratedSnapshot.revision !== snapshot.revision;
    if (!isDirty && (revisionChanged || originChanged)) {
      hydrateFromSnapshot(snapshot);
    }
  }, [snapshot, hydratedSnapshot, isDirty]);

  useEffect(() => {
    if (focusAuth && snapshot?.auth_required?.source === 'system') {
      sysUserRef.current?.focus();
    }
  }, [focusAuth, snapshot?.auth_required?.source]);

  if (query.isPending && !snapshot) {
    return (
      <div className="dnp-editor" data-testid="desktop-network-proxy-loading">
        <p className="dnp-scope-note">{text('正在读取网络代理状态…', 'Loading network proxy status…')}</p>
      </div>
    );
  }

  if (query.isError && !snapshot) {
    return (
      <div className="dnp-editor" data-testid="desktop-network-proxy-error">
        <div className="dnp-feedback-err" role="alert">
          <span>{text('无法读取网络代理设置，请重试。', 'Could not read network proxy settings. Try again.')}</span>
          <button type="button" className="desktop-btn compact" onClick={() => void query.refetch()}>
            {text('重试', 'Retry')}
          </button>
        </div>
      </div>
    );
  }

  if (!snapshot) return null;

  const routeInfo = effectiveRouteSummary(snapshot, zh);
  const leavingManualWithPassword =
    snapshot.mode === 'manual' && snapshot.manual.has_password && mode !== 'manual';
  const sysHasSavedPassword = Boolean(snapshot.system_observed.has_saved_password);
  const sysAutoClearPassword = Boolean(
    sysHasSavedPassword &&
      snapshot.system_observed.saved_username?.trim() &&
      sysUsername.trim() === '' &&
      sysPassword.length === 0,
  );
  const showSystemAuthExpanded = Boolean(
    snapshot.auth_required?.source === 'system' ||
      snapshot.system_observed.has_saved_password ||
      Boolean(snapshot.system_observed.saved_username?.trim()),
  );
  const canSave = !saving && (isDirty || Boolean(snapshot.auth_required && (sysPassword.length > 0 || manualDraft.password.length > 0)));

  async function handleSave() {
    if (!snapshot || saving) return;
    setError('');
    setConflictError(false);
    setNotice('');

    const payload: DesktopNetworkProxyUpdateInput = {
      expected_revision: (hydratedSnapshot ?? snapshot).revision,
      mode,
    };

    if (mode === 'manual') {
      const built = buildProxyConfigPayload(
        { ...manualDraft, enabled: true },
        baselineManualSettings,
        zh,
      );
      if (!built.ok) {
        setError(built.error);
        return;
      }
      if (built.normalizedDraft) {
        setManualDraft(built.normalizedDraft);
      }
      payload.manual = {
        url: built.payload.url,
        no_proxy: built.payload.no_proxy,
        ...(built.payload.username !== undefined ? { username: built.payload.username } : {}),
        ...(built.payload.password !== undefined ? { password: built.payload.password } : {}),
        ...(built.payload.clear_password ? { clear_password: true } : {}),
      };
    } else if (mode === 'system' && systemAuthOrigin && sysAuthChanged) {
      if (/[\0\r\n]/.test(sysUsername) || /[\0\r\n]/.test(sysPassword)) {
        setError(localizeProxyErrorCode('invalid_proxy_credentials', zh));
        return;
      }
      const trimmedUser = sysUsername.trim();
      payload.system_auth = {
        proxy_url: systemAuthOrigin,
        username: trimmedUser,
        ...(sysPassword.length > 0 ? { password: sysPassword } : {}),
        ...(sysClearPassword || sysAutoClearPassword ? { clear_password: true } : {}),
      };
    }

    setSaving(true);
    try {
      const updated = await updateDesktopNetworkProxy(payload);
      queryClient.setQueryData(['desktop', 'network-proxy'], updated);
      hydrateFromSnapshot(updated);
      setNotice(text('代理设置已免重启立即生效。', 'Network proxy updated and applied immediately.'));
      onSaved?.(updated);
    } catch (err) {
      if (err instanceof DesktopApiError && (err.code === 'proxy_conflict' || err.code === 'revision_conflict')) {
        setConflictError(true);
      }
      setError(localizeNetworkProxyApiError(err, zh));
    } finally {
      setSaving(false);
    }
  }

  const bypassField = (
    <div className={variant === 'card' ? 'local-field' : 'model-field'}>
      <label htmlFor={`${baseId}-no-proxy`}>
        {variant === 'onboarding'
          ? text('不走代理的地址', 'Addresses to bypass')
          : text('直连排除地址 (NO_PROXY)', 'Bypass hosts (NO_PROXY)')}
      </label>
      <input
        id={`${baseId}-no-proxy`}
        className={variant === 'card' ? 'desktop-text-input' : undefined}
        autoComplete="off"
        spellCheck={false}
        disabled={saving}
        value={manualDraft.no_proxy}
        onChange={(e) => {
          setManualDraft((prev) => ({ ...prev, no_proxy: e.target.value }));
          setError('');
          setNotice('');
        }}
      />
    </div>
  );

  const systemAuthFields = systemAuthOrigin ? (
    <div className="dnp-system-auth-box" data-testid="desktop-proxy-system-auth">
      <div className="dnp-system-auth-origin">
        {text('绑定代理地址：', 'Scoped to proxy: ')}
        <code>{systemAuthOrigin}</code>
      </div>
      <div className="desktop-proxy-cred-grid">
        <div className={variant === 'card' ? 'local-field' : 'model-field'}>
          <label htmlFor={`${baseId}-sys-user`}>{text('代理账号', 'Proxy username')}</label>
          <input
            ref={sysUserRef}
            id={`${baseId}-sys-user`}
            className={variant === 'card' ? 'desktop-text-input' : undefined}
            type="text"
            autoComplete="off"
            spellCheck={false}
            disabled={saving}
            placeholder={text('请输入代理账号', 'Enter proxy username')}
            value={sysUsername}
            onChange={(e) => {
              setSysUsername(e.target.value);
              setError('');
              setNotice('');
            }}
          />
        </div>
        <div className={variant === 'card' ? 'local-field' : 'model-field'}>
          <label htmlFor={`${baseId}-sys-pass`}>{text('代理密码', 'Proxy password')}</label>
          <input
            id={`${baseId}-sys-pass`}
            className={variant === 'card' ? 'desktop-text-input' : undefined}
            type="password"
            autoComplete="new-password"
            disabled={saving}
            placeholder={
              sysClearPassword || sysAutoClearPassword
                ? text('保存后将清除已保存密码', 'Saved password will be cleared')
                : sysHasSavedPassword
                  ? text('已保存密码（留空沿用）', 'Saved password (leave blank to keep)')
                  : text('请输入代理密码', 'Enter proxy password')
            }
            value={sysPassword}
            onChange={(e) => {
              const val = e.target.value;
              setSysPassword(val);
              if (val.length > 0) setSysClearPassword(false);
              setError('');
              setNotice('');
            }}
          />
        </div>
      </div>
      {sysHasSavedPassword && (
        <div className="desktop-proxy-password-meta" data-testid="desktop-proxy-system-password-status">
          {sysPassword.length > 0 ? (
            <span className="desktop-proxy-password-state">
              {text('保存后将替换为新输入的密码。', 'Saving will replace the saved password.')}
            </span>
          ) : sysAutoClearPassword ? (
            <span className="desktop-proxy-password-state warn">
              {text('已清空账号，保存后将清除已保存密码。', 'Username cleared — saved password will be cleared on save.')}
            </span>
          ) : sysClearPassword ? (
            <>
              <span className="desktop-proxy-password-state warn">
                {text('保存后将清除已保存密码。', 'Saved password will be cleared on save.')}
              </span>
              <button
                type="button"
                className="desktop-proxy-inline-btn"
                onClick={() => setSysClearPassword(false)}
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
                onClick={() => {
                  setSysPassword('');
                  setSysClearPassword(true);
                }}
              >
                {text('清除已保存密码', 'Clear saved password')}
              </button>
            </>
          )}
        </div>
      )}
      <small className="desktop-proxy-field-hint">
        {text(
          '凭据仅用于上述代理地址；切换到其他系统代理时不会自动发送。',
          'Credentials are strictly bound to this proxy address and will never be sent to another proxy.',
        )}
      </small>
    </div>
  ) : null;

  const saveButtonLabel = saving
    ? text('正在保存…', 'Saving…')
    : variant === 'onboarding'
      ? text('保存并返回', 'Save and return')
      : text('保存并立即生效', 'Save & apply');

  return (
    <div className="dnp-editor" data-testid="desktop-network-proxy-editor">
      <div className="dnp-status-bar" data-testid="desktop-network-proxy-status" role="status">
        <div className="dnp-status-main">
          <span className={`dnp-status-dot ${routeInfo.dotClass}`} aria-hidden="true" />
          <span>
            {text('当前生效：', 'Active: ')}
            <strong>{routeInfo.label}</strong>
          </span>
          {routeInfo.url && <code className="dnp-status-url">{routeInfo.url}</code>}
        </div>
      </div>

      {snapshot.auth_required && (
        <div className="dnp-auth-alert" role="alert" data-testid="desktop-network-proxy-auth-alert">
          <strong>{text('上游代理要求身份认证（HTTP 407）', 'Proxy authentication required (HTTP 407)')}</strong>
          <span>
            {text(
              `代理 ${snapshot.auth_required.proxy_url}${snapshot.auth_required.realm ? `（${snapshot.auth_required.realm}）` : ''} 拒绝了未认证连接。请填写对应账号和密码并保存以立即恢复联网。`,
              `Proxy ${snapshot.auth_required.proxy_url}${snapshot.auth_required.realm ? ` (${snapshot.auth_required.realm})` : ''} rejected unauthenticated requests. Enter credentials and save to restore connectivity.`,
            )}
          </span>
        </div>
      )}

      <div
        className="dnp-mode-group"
        role="radiogroup"
        aria-label={text('代理模式', 'Proxy mode')}
        data-testid="desktop-proxy-mode-group"
      >
        {(
          [
            { id: 'system', zh: '跟随系统代理', en: 'Follow system' },
            { id: 'manual', zh: '手动代理', en: 'Manual proxy' },
            { id: 'direct', zh: '直接连接', en: 'Direct' },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            role="radio"
            aria-checked={mode === item.id}
            data-testid={`desktop-proxy-mode-${item.id}`}
            className="dnp-mode-option"
            disabled={saving}
            onClick={() => {
              setMode(item.id);
              setError('');
              setConflictError(false);
              setNotice('');
            }}
          >
            {zh ? item.zh : item.en}
          </button>
        ))}
      </div>

      {mode === 'system' && (
        <div className="dnp-system-box" data-testid="desktop-proxy-system-observed">
          {snapshot.system_observed.enabled ? (
            <>
              <div className="dnp-system-row">
                <span className="dnp-system-label">{text('已检测到系统代理：', 'Detected system proxy:')}</span>
                <code>
                  {snapshot.system_observed.active_origin ||
                    snapshot.system_observed.https_url ||
                    snapshot.system_observed.http_url ||
                    snapshot.system_observed.socks_url}
                </code>
              </div>
              {snapshot.system_observed.socks_url &&
                snapshot.system_observed.socks_url !== snapshot.system_observed.active_origin && (
                  <div className="dnp-system-row">
                    <span className="dnp-system-label">SOCKS5：</span>
                    <code>{snapshot.system_observed.socks_url}</code>
                  </div>
                )}
              {snapshot.system_observed.bypass_list && (
                <div className="dnp-system-row">
                  <span className="dnp-system-label">{text('系统直连排除：', 'OS bypass list:')}</span>
                  <code>{snapshot.system_observed.bypass_list}</code>
                </div>
              )}
            </>
          ) : (
            <span>
              {text(
                '当前未检测到开启的系统代理。开启 Clash、Surge 或系统网络代理后，Crewden 会自动热切换生效，无需重启。',
                'No active system proxy detected. When you turn on Clash, Surge, or OS proxy settings, Crewden will switch automatically without restarting.',
              )}
            </span>
          )}
          {snapshot.system_observed.pac_detected && (
            <p className="dnp-pac-warn" data-testid="desktop-proxy-pac-warning">
              {text(
                '检测到系统启用了自动代理脚本（PAC），当前版本暂不执行 PAC 脚本。如需通过代理联网，请改为系统固定代理或切换为「手动代理」。',
                'An automatic proxy script (PAC) is enabled in your OS, which is not executed yet. Configure a fixed OS proxy or switch to Manual proxy.',
              )}
            </p>
          )}
        </div>
      )}

      {mode === 'system' && systemAuthOrigin && (
        showSystemAuthExpanded ? (
          systemAuthFields
        ) : (
          <details className="dnp-system-auth-details">
            <summary>{text('系统代理需要账号密码？展开填写认证凭据', 'Does this system proxy require authentication?')}</summary>
            <div style={{ marginTop: 8 }}>{systemAuthFields}</div>
          </details>
        )
      )}

      {mode === 'manual' && (
        <div className="dnp-manual-section" data-testid="desktop-proxy-manual-section">
          <DesktopProxyFields
            draft={{ ...manualDraft, enabled: true }}
            initial={baselineManualSettings}
            disabled={saving}
            autoEnable={false}
            autoFocusUrl={variant === 'onboarding'}
            zh={zh}
            variant={variant === 'card' ? 'card' : 'dialog'}
            urlInputId={`${baseId}-manual-url`}
            splitNotice={splitNotice}
            onChange={(next, meta) => {
              setManualDraft({ ...next, enabled: true });
              setSplitNotice(
                meta?.split
                  ? text('已自动拆分代理地址与认证凭据。', 'Automatically split proxy address and credentials.')
                  : '',
              );
              setError('');
              setNotice('');
            }}
          />
          {variant === 'onboarding' ? (
            <details>
              <summary>{text('高级设置', 'Advanced settings')}</summary>
              {bypassField}
            </details>
          ) : (
            bypassField
          )}
        </div>
      )}

      {mode === 'direct' && (
        <div className="dnp-direct-note" data-testid="desktop-proxy-direct-note">
          {text(
            'Crewden 桌面端、本机节点、网页抓取及本机命令行工具将全部直接联网，忽略系统代理与外部终端环境变量。',
            'Crewden Desktop, the local node, web fetching, and local CLI tools will connect directly, ignoring OS proxy settings and inherited shell proxy variables.',
          )}
        </div>
      )}

      {leavingManualWithPassword && (
        <p className="dnp-leave-manual-note" data-testid="desktop-proxy-leave-manual-note">
          {text(
            '切离「手动代理」后，之前保存的手动代理密码将自动清除。',
            'Switching away from Manual proxy will automatically clear the previously saved manual proxy password.',
          )}
        </p>
      )}

      {variant === 'dialog' && (
        <p className="dnp-scope-note">
          {text(
            '本机全局生效（同步覆盖所有工作区、模型请求、网页抓取与命令行工具），保存后免重启立即生效，不中断正在运行的任务。',
            'Applies machine-wide across all workspaces, model calls, web fetching, and CLI tools immediately without restarting or interrupting running tasks.',
          )}
        </p>
      )}

      {error && (
        <div className="dnp-feedback-err" role="alert" data-testid="desktop-network-proxy-save-error">
          <span>{error}</span>
          {conflictError && (
            <button
              type="button"
              className="desktop-btn compact"
              onClick={() => {
                void query.refetch().then((res) => {
                  if (res.data) hydrateFromSnapshot(res.data);
                });
              }}
            >
              {text('加载最新配置', 'Reload latest')}
            </button>
          )}
        </div>
      )}

      {notice && !error && (
        <p className="dnp-feedback-ok" role="status" data-testid="desktop-network-proxy-save-notice">
          {notice}
        </p>
      )}

      {variant === 'card' ? (
        <div className="dnp-card-actions">
          {isDirty && (
            <button
              type="button"
              className="desktop-btn compact"
              disabled={saving}
              onClick={() => hydrateFromSnapshot(snapshot)}
            >
              {text('还原', 'Reset')}
            </button>
          )}
          <button
            type="button"
            className="desktop-btn primary compact"
            data-testid="desktop-network-proxy-save-btn"
            disabled={!canSave}
            onClick={() => void handleSave()}
          >
            {saveButtonLabel}
          </button>
        </div>
      ) : (
        <div className={variant === 'onboarding' ? 'onboarding-footer' : 'dnp-dialog-footer'}>
          {onCancel && (
            <button
              type="button"
              className={variant === 'onboarding' ? 'onboarding-link' : 'desktop-btn compact'}
              disabled={saving}
              onClick={onCancel}
            >
              {cancelLabel ?? (variant === 'onboarding' ? text('← 返回', '← Back') : text('关闭', 'Close'))}
            </button>
          )}
          <button
            type="button"
            className={variant === 'onboarding' ? 'onboarding-primary' : 'desktop-btn primary compact'}
            data-testid="desktop-network-proxy-save-btn"
            disabled={!canSave}
            onClick={() => void handleSave()}
          >
            {saveButtonLabel}
          </button>
        </div>
      )}
    </div>
  );
}

/** Standalone global modal dialog for machine-wide Crewden Desktop network proxy configuration. */
export function DesktopNetworkProxyDialog({
  open,
  focusAuth = false,
  onClose,
  onSaved,
}: {
  open: boolean;
  focusAuth?: boolean;
  onClose: () => void;
  onSaved?: (snapshot: DesktopNetworkProxySnapshot) => void;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith('zh');
  const text = (cn: string, en: string) => (zh ? cn : en);

  if (!open) return null;

  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="dnp-dialog-overlay" />
        <Dialog.Content className="dnp-dialog-content" data-testid="desktop-network-proxy-dialog">
          <div className="dnp-dialog-header">
            <Dialog.Title className="dnp-dialog-title">
              {text('网络代理', 'Network proxy')}
            </Dialog.Title>
            <Dialog.Description className="dnp-dialog-desc">
              {text(
                '统一管理本机 Crewden 桌面端与后台节点的出站代理策略。',
                'Manage outbound proxy routing for Crewden Desktop and the local node on this computer.',
              )}
            </Dialog.Description>
          </div>
          <div className="dnp-dialog-body">
            <DesktopNetworkProxyEditor
              variant="dialog"
              focusAuth={focusAuth}
              onCancel={onClose}
              onSaved={(snap) => {
                onSaved?.(snap);
                if (focusAuth) {
                  onClose();
                }
              }}
            />
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Top-level global host mounted across all routes (signed out & signed in) for tray triggers and live 407 auth banners. */
export function DesktopNetworkProxyHost() {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith('zh');
  const text = (cn: string, en: string) => (zh ? cn : en);
  const desktop = isDesktopClient();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [focusAuth, setFocusAuth] = useState(false);
  const [authRequired, setAuthRequired] = useState<DesktopNetworkProxyAuthRequiredSummary | null>(null);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!desktop) return;

    const openDialog = (options?: OpenDialogOptions) => {
      setFocusAuth(Boolean(options?.focusAuth));
      setDialogOpen(true);
    };

    const unsubscribe = subscribeOpenNetworkProxyDialog(openDialog);
    const onTrayOpen = () => {
      if (typeof window !== 'undefined') {
        window.__crewdenPendingOpenNetworkProxy = false;
      }
      openDialog({ focusAuth: false });
    };
    window.addEventListener(desktopWindowEvents.openNetworkProxy, onTrayOpen);

    if (typeof window !== 'undefined' && window.__crewdenPendingOpenNetworkProxy) {
      window.__crewdenPendingOpenNetworkProxy = false;
      openDialog({ focusAuth: false });
    }

    let cancelled = false;
    const syncContext = () => {
      void getDesktopContext()
        .then((ctx) => {
          if (cancelled) return;
          const nextAuth = ctx.network_proxy_auth_required ?? null;
          setAuthRequired(nextAuth);
          if (!nextAuth) {
            setDismissedKey(null);
          }
        })
        .catch(() => {});
    };

    syncContext();
    window.addEventListener(desktopWindowEvents.context, syncContext);

    return () => {
      cancelled = true;
      unsubscribe();
      window.removeEventListener(desktopWindowEvents.openNetworkProxy, onTrayOpen);
      window.removeEventListener(desktopWindowEvents.context, syncContext);
    };
  }, [desktop]);

  if (!desktop) return null;

  const authKey = authRequired
    ? `${authRequired.source}|${authRequired.proxy_url}|${authRequired.realm ?? ''}`
    : null;
  const showBanner = Boolean(authRequired && authKey && dismissedKey !== authKey && !dialogOpen);

  return (
    <>
      {showBanner && authRequired && (
        <div className="dnp-auth-banner" role="alert" data-testid="desktop-proxy-auth-banner">
          <div className="dnp-auth-banner-text">
            {text('网络代理 ', 'Proxy ')}
            <code>{authRequired.proxy_url}</code>
            {text(' 需要身份认证，请填写代理账号和密码以恢复联网。', ' requires authentication. Enter credentials to restore connectivity.')}
          </div>
          <div className="dnp-auth-banner-actions">
            <button
              type="button"
              className="desktop-btn primary compact"
              data-testid="desktop-proxy-auth-banner-btn"
              onClick={() => {
                setFocusAuth(true);
                setDialogOpen(true);
              }}
            >
              {text('填写代理凭据', 'Enter credentials')}
            </button>
            <button
              type="button"
              className="dnp-auth-banner-dismiss"
              aria-label={text('暂时关闭提示', 'Dismiss notice')}
              onClick={() => setDismissedKey(authKey)}
            >
              ×
            </button>
          </div>
        </div>
      )}
      <DesktopNetworkProxyDialog
        open={dialogOpen}
        focusAuth={focusAuth}
        onSaved={(snap) => {
          setAuthRequired(
            snap.auth_required
              ? {
                  source: snap.auth_required.source,
                  proxy_url: snap.auth_required.proxy_url,
                  realm: snap.auth_required.realm,
                }
              : null,
          );
          if (!snap.auth_required) setDismissedKey(null);
        }}
        onClose={() => {
          setDialogOpen(false);
          setFocusAuth(false);
        }}
      />
    </>
  );
}
