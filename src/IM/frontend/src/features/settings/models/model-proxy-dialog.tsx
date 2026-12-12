import * as Dialog from '@radix-ui/react-dialog';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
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
export function ModelProxyDialog({ node, onClose, onSaved, restoreFocus }: {
  node: OnboardingNode;
  onClose: () => void;
  onSaved: () => void;
  restoreFocus: () => void;
}) {
  const owner = useAuthStore(s => s.user!.owner_id);
  const desktop = isDesktopClient();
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
        setError(text('节点或代理设置已变化，请关闭后重新打开核对。', 'The node or proxy settings changed. Close and reopen to review.'));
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
          ? text('重启失败，已恢复原设置。请检查代理地址后重试。', 'Restart failed. Previous settings were restored. Check the address and retry.')
          : text('未能确认代理设置已生效。请检查节点和代理地址后重试。', 'Could not confirm the change. Check the node and proxy URL, then retry.'));
      }
    } finally {
      setSaving(false);
    }
  }

  const canEdit = Boolean(initial && proxy);
  let description = guide;
  if (desktop) {
    if (inspect.isPending) description = text('正在读取本机节点…', 'Checking the local node…');
    else if (inspect.isError) description = text('无法读取本机节点，请重试。', 'Could not read local node settings. Try again.');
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
  return <Dialog.Root open onOpenChange={open => { if (!open && !saving) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="model-discovery-backdrop" />
      <Dialog.Content
        className="model-services model-discovery-dialog model-proxy-dialog"
        onCloseAutoFocus={event => {
          event.preventDefault();
          restoreFocus();
        }}
      >
        <Dialog.Title>{text('网络代理', 'Network proxy')}</Dialog.Title>
        <Dialog.Description className="model-hint">{description}</Dialog.Description>
        {initial && proxy && <fieldset className="model-fields" disabled={saving}>
          <label className="model-checkbox"><input type="checkbox" checked={proxy.enabled} onChange={e => change({enabled:e.target.checked})} />
            {text('启用 HTTP/HTTPS 代理', 'Enable HTTP/HTTPS proxy')}</label>
          <label>{text('代理地址', 'Proxy URL')}
            <input autoComplete="off" spellCheck={false} disabled={!proxy.enabled} placeholder="http://127.0.0.1:7890"
              type={/[@?#]/.test(proxy.url) ? 'password' : 'text'} value={proxy.url} onChange={e => change({url:e.target.value})} />
          </label>
          <label>{text('直连排除地址 (NO_PROXY)', 'Bypass hosts (NO_PROXY)')}
            <input autoComplete="off" disabled={!proxy.enabled} value={proxy.no_proxy} onChange={e => change({no_proxy:e.target.value})} />
          </label>
          {confirm && <p className="model-notice" role="alert">{text('有任务正在运行，重启可能中断任务。可取消并等任务结束后再保存。', 'Restarting may interrupt running tasks. Cancel to wait until they finish.')}</p>}
          {error && <p className="model-notice model-error" role="alert">{error}</p>}
        </fieldset>}
        <div className="model-footer">
          <Dialog.Close disabled={saving}>{canEdit ? text('取消', 'Cancel') : text('返回', 'Back')}</Dialog.Close>
          {inspect.isError && <button type="button" onClick={() => void inspect.refetch()}>{text('重试', 'Retry')}</button>}
          {initial && proxy && <button type="button" className="model-primary" disabled={saving || sameProxy(initial, proxy)} onClick={() => void save()}>
            {saving ? text('正在保存…', 'Saving…') : confirm ? text('确认重启', 'Confirm restart') : text('保存并重启', 'Save and restart')}
          </button>}
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
