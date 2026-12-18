import * as Dialog from '@radix-ui/react-dialog';
import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import type { DesktopLocalInspectResponse } from '@nano/product-contracts/desktop-local';
import { DesktopApiError, inspectDesktopLocalNode, saveDesktopLocalNodeConfig } from '../../../desktop/desktop-api';
import { isDesktopClient } from '../../../desktop/desktop-context';
import {
  buildProxyConfigPayload,
  DesktopProxyFields,
  isProxyDraftChanged,
  localizeProxyErrorCode,
  proxyDraftFromInspect,
  sameInspectProxy,
  type DesktopProxyFormDraft,
} from '../../../desktop/desktop-proxy-fields';
import { getCurrentLanguage } from '../../../i18n';
import { useAuthStore } from '../../auth/auth-store';
import type { OnboardingNode } from '../../onboarding/onboarding-api';

const text = (zh: string, en: string) => (getCurrentLanguage() === 'zh' ? zh : en);

function editableProxy(local: DesktopLocalInspectResponse, nodeId: string, owner: string) {
  return local.node_id === nodeId && local.owner_id === owner && local.desktop_managed &&
    local.ownership === 'managed_online' && local.running && local.environment &&
    local.worker_runtimes?.length && local.tool_approval_model !== undefined ? local.proxy : undefined;
}

/** Edit only the selected managed node, without passing model credentials into the dialog. */
export function ModelProxyDialog({ node, container, onClose, onSaved, restoreFocus }: {
  node: OnboardingNode;
  container?: HTMLElement | null;
  onClose: () => void;
  onSaved: () => void;
  restoreFocus: () => void;
}) {
  const owner = useAuthStore(s => s.user!.owner_id);
  const desktop = isDesktopClient();
  const setup = Boolean(container);
  const zh = getCurrentLanguage() === 'zh';
  const bypassId = useId();
  const name = node.alias || node.node_name;
  const inspect = useQuery({
    queryKey: ['model-proxy', owner, node.node_id],
    queryFn: () => inspectDesktopLocalNode(),
    enabled: desktop, retry: false, gcTime: 0, refetchOnWindowFocus: false,
  });
  const [draft, setDraft] = useState<DesktopProxyFormDraft>();
  const [splitNotice, setSplitNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  const local = inspect.data;
  const initial = local && editableProxy(local, node.node_id, owner);
  const proxy = draft ?? (initial ? proxyDraftFromInspect(initial) : undefined);
  const guide = text(
    `请在「${name}」上打开 Crewden 桌面端，点击头像 → 节点 → 本机节点 → 高级运行设置。若由他人维护，请联系节点管理员。`,
    `On “${name}”, open Crewden Desktop → profile → Nodes → Local node → Advanced runtime settings, or contact the node administrator.`,
  );

  function updateDraft(next: DesktopProxyFormDraft, meta?: { split?: boolean }) {
    setDraft(next);
    setError('');
    setConfirm(false);
    setSplitNotice(
      meta?.split
        ? text('已自动拆分代理地址与认证凭据。', 'Automatically split proxy address and credentials.')
        : '',
    );
  }

  async function save() {
    if (!initial || !proxy || saving) return;
    const built = buildProxyConfigPayload(proxy, initial, zh);
    if (!built.ok) {
      setError(built.error);
      setConfirm(false);
      return;
    }
    if (built.normalizedDraft) {
      setDraft(built.normalizedDraft);
    }
    setSaving(true);
    setError('');
    try {
      // The desktop endpoint replaces all runtime settings. Carry forward unrelated edits.
      const latest = await inspectDesktopLocalNode();
      const current = editableProxy(latest, node.node_id, owner);
      if (!current || !sameInspectProxy(initial, current)) {
        setConfirm(false);
        setError(setup
          ? text('这台电脑的设置已变化，请返回后重新打开核对。', 'Settings on this computer changed. Go back and reopen to review.')
          : text('节点或代理设置已变化，请关闭后重新打开核对。', 'The node or proxy settings changed. Close and reopen to review.'));
        return;
      }
      if (latest.active_tasks && !confirm) {
        setConfirm(true);
        return;
      }
      await saveDesktopLocalNodeConfig({
        worker_runtimes: latest.worker_runtimes, worker_runtime: latest.worker_runtime,
        tool_approval_model: latest.tool_approval_model!, environment: latest.environment!,
        proxy: built.payload,
        confirm_restart: confirm,
      });
      onSaved();
    } catch (err) {
      if (err instanceof DesktopApiError && err.code === 'active_tasks_running') {
        setConfirm(true);
      } else {
        setConfirm(false);
        if (
          err instanceof DesktopApiError &&
          (err.code === 'invalid_proxy_scheme' || err.code === 'invalid_proxy_credentials' || err.code === 'invalid_proxy_url')
        ) {
          setError(localizeProxyErrorCode(err.code, zh));
        } else {
          setError(err instanceof DesktopApiError && err.code === 'restart_rolled_back'
            ? text('未能重新连接，已恢复原设置。请检查代理地址与凭据后重试。', 'Could not reconnect. Previous settings were restored. Check the proxy address and credentials, then retry.')
            : text('未能确认代理设置已生效。请检查网络和代理设置后重试。', 'Could not confirm the change. Check the network and proxy settings, then retry.'));
        }
      }
    } finally {
      setSaving(false);
    }
  }

  const canEdit = Boolean(initial && proxy);
  let description = guide;
  if (desktop) {
    if (inspect.isPending) description = text('正在读取代理设置…', 'Loading proxy settings…');
    else if (inspect.isError) description = text('无法读取代理设置，请重试。', 'Could not read proxy settings. Try again.');
    else if (setup && canEdit) description = text(
      '填写公司或代理软件提供的 HTTP 或 HTTPS 代理地址，可直接粘贴带账号密码的链接。',
      'Enter the HTTP or HTTPS proxy address from your organization or proxy app, or paste a URL with credentials.',
    );
    else if (canEdit) description = text(
      `保存后会重启本机节点「${name}」，本节点上的所有助手和本机命令行工具都会继承该代理设置。`,
      `Saving restarts the local node “${name}”. All assistants and local command-line tools on this computer will inherit this proxy.`,
    );
    else if (local?.node_id === node.node_id && local.ownership === 'managed_stopped') {
      description = text(`请先在「节点」中启动本机节点「${name}」，再回来重试。`, `Start “${name}” under Nodes, then try again.`);
    } else if (local?.node_id === node.node_id && local.ownership === 'takeover_available') {
      description = text(`请先在「节点」中接管「${name}」，或联系节点管理员。`, `Take over “${name}” under Nodes first, or contact the node administrator.`);
    } else if (local?.ownership === 'foreign_owner') {
      description = text(`当前账号无法管理本机节点。请在「${name}」上使用节点所属账号配置代理，或联系节点管理员。`, `Use the node owner's account on “${name}” to configure its proxy, or contact the administrator.`);
    }
  }
  const disabling = setup && initial?.enabled && !proxy?.enabled;
  const saveLabel = saving ? text('正在保存…', 'Saving…')
    : confirm ? text('确认重启', 'Confirm restart')
    : disabling ? text('关闭代理', 'Turn off proxy')
    : setup ? text('保存并返回', 'Save and return') : text('保存并重启', 'Save and restart');
  const exceptions = proxy && <div className="model-field">
    <label htmlFor={bypassId}>{setup ? text('不走代理的地址', 'Addresses to bypass') : text('直连排除地址 (NO_PROXY)', 'Bypass hosts (NO_PROXY)')}</label>
    <input
      id={bypassId}
      autoComplete="off"
      disabled={!setup && !proxy.enabled}
      value={proxy.no_proxy}
      onChange={e => updateDraft({ ...proxy, no_proxy: e.target.value })}
    />
  </div>;

  return <Dialog.Root open modal={!setup} onOpenChange={open => { if (!open && !saving) onClose(); }}>
    <Dialog.Portal container={container}>
      {!setup && <Dialog.Overlay className="model-discovery-backdrop" />}
      <Dialog.Content
        className={setup ? 'onboarding-proxy' : 'model-services model-discovery-dialog model-proxy-dialog'}
        onInteractOutside={event => {
          // The setup pane is part of the page. Clicking its margins must not discard an address.
          if (setup) event.preventDefault();
        }}
        onCloseAutoFocus={event => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        <div className={setup ? 'onboarding-card-body' : 'model-proxy-dialog-body'}>
          <Dialog.Title>{text('网络代理', 'Network proxy')}</Dialog.Title>
          <Dialog.Description className={setup ? 'onboarding-sub' : 'model-hint'}>{description}</Dialog.Description>
          {initial && proxy && <fieldset className="model-fields model-services" disabled={saving}>
            {!setup && <label className="model-checkbox"><input type="checkbox" checked={proxy.enabled} onChange={e => updateDraft({ ...proxy, enabled: e.target.checked })} />
              {text('启用 HTTP/HTTPS 代理', 'Enable HTTP/HTTPS proxy')}</label>}
            <DesktopProxyFields
              draft={proxy}
              initial={initial}
              disabled={saving}
              autoEnable={setup}
              autoFocusUrl={setup}
              zh={zh}
              variant="dialog"
              splitNotice={splitNotice}
              onChange={updateDraft}
            />
            {setup && initial.enabled && <p className="model-hint">{text('清空地址并保存即可关闭代理。', 'Clear the address and save to turn off the proxy.')}</p>}
            {setup ? <details>
              <summary>{text('高级设置', 'Advanced settings')}</summary>
              {exceptions}
            </details> : exceptions}
            {error && <p className="model-notice model-error" role="alert">{error}</p>}
            {confirm && <p className="model-notice" role="alert">{text('有任务正在运行，重启可能中断任务。你可以等任务结束后再保存。', 'Restarting may interrupt running tasks. You can wait until they finish before saving.')}</p>}
          </fieldset>}
        </div>
        {setup && canEdit && !confirm && <p className="onboarding-detail">
          {text(
            '保存后，这台电脑上的 Crewden 及本机命令行工具都会使用此代理；电脑会自动重连，已填内容会保留。',
            'Crewden and local command-line tools on this computer will use this proxy. It will reconnect and keep your entries.',
          )}
        </p>}
        <div className={setup ? 'onboarding-footer' : 'model-footer'}>
          <Dialog.Close className={setup ? 'onboarding-link' : undefined} disabled={saving}>
            {setup ? text('← 返回', '← Back') : canEdit ? text('取消', 'Cancel') : text('返回', 'Back')}
          </Dialog.Close>
          {inspect.isError && <button type="button" className={setup ? 'onboarding-primary' : undefined} onClick={() => void inspect.refetch()}>{text('重试', 'Retry')}</button>}
          {initial && proxy && <button type="button" className={setup ? 'onboarding-primary' : 'model-primary'}
            disabled={saving || !isProxyDraftChanged(initial, proxy) || (setup && !proxy.enabled && !initial.enabled)} onClick={() => void save()}>
            {saveLabel}
          </button>}
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
