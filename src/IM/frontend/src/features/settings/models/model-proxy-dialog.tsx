import * as Dialog from '@radix-ui/react-dialog';
import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { validateDesktopProxyUrl, type DesktopLocalInspectResponse, type DesktopProxySettings } from '@nano/product-contracts/desktop-local';
import { DesktopApiError, inspectDesktopLocalNode, saveDesktopLocalNodeConfig } from '../../../desktop/desktop-api';
import { isDesktopClient } from '../../../desktop/desktop-context';
import { getCurrentLanguage } from '../../../i18n';
import { useAuthStore } from '../../auth/auth-store';
import type { OnboardingNode } from '../../onboarding/onboarding-api';

const text = (zh: string, en: string) => getCurrentLanguage() === 'zh' ? zh : en;

function editableProxy(local: DesktopLocalInspectResponse, nodeId: string, owner: string) {
  return local.node_id === nodeId && local.owner_id === owner && local.desktop_managed &&
    local.ownership === 'managed_online' && local.running && local.environment &&
    local.worker_runtimes?.length && local.tool_approval_model !== undefined ? local.proxy : undefined;
}

function sameProxy(a: DesktopProxySettings, b: DesktopProxySettings) {
  return a.enabled === b.enabled && a.url === b.url && a.no_proxy === b.no_proxy;
}

function safeAddress(value: string) {
  try {
    const url = new URL(validateDesktopProxyUrl(value));
    return !url.username && !url.password && !url.search && !url.hash && url.pathname === '/';
  } catch {
    return false;
  }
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
  const addressId = useId();
  const bypassId = useId();
  const name = node.alias || node.node_name;
  const inspect = useQuery({
    queryKey: ['model-proxy', owner, node.node_id],
    queryFn: () => inspectDesktopLocalNode(),
    enabled: desktop, retry: false, gcTime: 0, refetchOnWindowFocus: false,
  });
  const [draft, setDraft] = useState<DesktopProxySettings>();
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  const local = inspect.data;
  const initial = local && editableProxy(local, node.node_id, owner);
  const proxy = draft ?? initial;
  const guide = text(
    `请在「${name}」上打开 Crewden 桌面端，点击头像 → 节点 → 本机节点 → 高级运行设置。若由他人维护，请联系节点管理员。`,
    `On “${name}”, open Crewden Desktop → profile → Nodes → Local node → Advanced runtime settings, or contact the node administrator.`,
  );

  function change(patch: Partial<DesktopProxySettings>) {
    setDraft({ ...proxy!, ...patch });
    setError('');
    setConfirm(false);
  }

  async function save() {
    if (!initial || !proxy || saving) return;
    if (proxy.enabled && !safeAddress(proxy.url)) {
      setError(text('请只填 HTTP/HTTPS 地址和端口，例如 http://127.0.0.1:7890。请勿包含账号或密码。', 'Use an HTTP/HTTPS host and port, e.g. http://127.0.0.1:7890. Omit credentials.'));
      return;
    }
    setSaving(true);
    setError('');
    try {
      // The desktop endpoint replaces all runtime settings. Carry forward unrelated edits.
      const latest = await inspectDesktopLocalNode();
      const current = editableProxy(latest, node.node_id, owner);
      if (!current || !sameProxy(initial, current)) {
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
        proxy: proxy.enabled ? proxy : { ...proxy, url: '' },
        confirm_restart: confirm,
      });
      onSaved();
    } catch (err) {
      if (err instanceof DesktopApiError && err.code === 'active_tasks_running') {
        setConfirm(true);
      } else {
        setConfirm(false);
        setError(err instanceof DesktopApiError && err.code === 'restart_rolled_back'
          ? text('未能重新连接，已恢复原设置。请检查代理地址后重试。', 'Could not reconnect. Previous settings were restored. Check the address and retry.')
          : text('未能确认代理设置已生效。请检查网络和代理地址后重试。', 'Could not confirm the change. Check the network and proxy URL, then retry.'));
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
      '填写公司或代理软件提供的 HTTP 或 HTTPS 代理地址。',
      'Enter the HTTP or HTTPS proxy address from your organization or proxy app.',
    );
    else if (canEdit) description = text(
      `保存后会重启本机节点「${name}」，影响该节点上的所有助手和命令行工具。`,
      `Saving restarts the local node “${name}” and affects all its assistants and CLI tools.`,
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
    <input id={bypassId} autoComplete="off" disabled={!setup && !proxy.enabled} value={proxy.no_proxy} onChange={e => change({no_proxy:e.target.value})} />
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
        <div className={setup ? 'onboarding-card-body' : undefined}>
          <Dialog.Title>{text('网络代理', 'Network proxy')}</Dialog.Title>
          <Dialog.Description className={setup ? 'onboarding-sub' : 'model-hint'}>{description}</Dialog.Description>
          {initial && proxy && <fieldset className="model-fields model-services" disabled={saving}>
            {!setup && <label className="model-checkbox"><input type="checkbox" checked={proxy.enabled} onChange={e => change({enabled:e.target.checked})} />
              {text('启用 HTTP/HTTPS 代理', 'Enable HTTP/HTTPS proxy')}</label>}
            <div className="model-field">
              <label htmlFor={addressId}>{text('代理地址', 'Proxy URL')}</label>
              <input id={addressId} autoComplete="off" spellCheck={false} autoFocus={setup} disabled={!setup && !proxy.enabled} placeholder="http://127.0.0.1:7890"
                type={/[@?#]/.test(proxy.url) ? 'password' : 'text'} value={proxy.url}
                onChange={e => change({url:e.target.value, enabled:setup ? Boolean(e.target.value.trim()) : proxy.enabled})} />
            </div>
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
          {text('保存后，这台电脑上的 Crewden 会自动重连，已填内容会保留。', 'Crewden will reconnect on this computer. Your entries will be kept.')}
        </p>}
        <div className={setup ? 'onboarding-footer' : 'model-footer'}>
          <Dialog.Close className={setup ? 'onboarding-link' : undefined} disabled={saving}>
            {setup ? text('← 返回', '← Back') : canEdit ? text('取消', 'Cancel') : text('返回', 'Back')}
          </Dialog.Close>
          {inspect.isError && <button type="button" className={setup ? 'onboarding-primary' : undefined} onClick={() => void inspect.refetch()}>{text('重试', 'Retry')}</button>}
          {initial && proxy && <button type="button" className={setup ? 'onboarding-primary' : 'model-primary'}
            disabled={saving || sameProxy(initial, proxy) || (setup && !proxy.enabled && !initial.enabled)} onClick={() => void save()}>
            {saveLabel}
          </button>}
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
