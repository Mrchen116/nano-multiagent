import * as Dialog from '@radix-ui/react-dialog';
import { useQuery } from '@tanstack/react-query';
import type { DesktopLocalInspectResponse } from '@nano/product-contracts/desktop-local';
import { inspectDesktopLocalNode } from '../../../desktop/desktop-api';
import { isDesktopClient } from '../../../desktop/desktop-context';
import { DesktopNetworkProxyEditor } from '../../../desktop/desktop-network-proxy-dialog';
import { getCurrentLanguage } from '../../../i18n';
import { useAuthStore } from '../../auth/auth-store';
import type { OnboardingNode } from '../../onboarding/onboarding-api';

const text = (zh: string, en: string) => (getCurrentLanguage() === 'zh' ? zh : en);

function isLocalManagedNode(local: DesktopLocalInspectResponse, nodeId: string, owner: string): boolean {
  return Boolean(
    local.node_id === nodeId &&
    local.owner_id === owner &&
    local.desktop_managed &&
    (local.ownership === 'managed_online' || local.ownership === 'managed_stopped'),
  );
}

/** Edit machine-wide Desktop network proxy when the selected node is this computer's managed node; keep Web/remote read-only. */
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
  const name = node.alias || node.node_name;
  const inspect = useQuery({
    queryKey: ['model-proxy', owner, node.node_id],
    queryFn: () => inspectDesktopLocalNode(),
    enabled: desktop,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const local = inspect.data;
  const canEdit = Boolean(desktop && local && isLocalManagedNode(local, node.node_id, owner));
  const guide = text(
    `请在「${name}」上打开 Crewden 桌面端，点击左下角头像 →「网络代理」（或系统托盘「网络代理…」）配置。若由他人维护，请联系节点管理员。`,
    `On “${name}”, open Crewden Desktop → profile menu → Network proxy (or system tray → Network Proxy…), or contact the node administrator.`,
  );

  let description = guide;
  if (desktop) {
    if (inspect.isPending) {
      description = text('正在读取代理设置…', 'Loading proxy settings…');
    } else if (inspect.isError) {
      description = text('无法读取本机节点信息，请重试。', 'Could not read local node information. Try again.');
    } else if (setup && canEdit) {
      description = text(
        '默认跟随系统代理；如需指定代理，支持 HTTP、HTTPS 或 SOCKS5 地址及账号密码，保存后免重启立即生效。',
        'Follows system proxy by default. Supports HTTP, HTTPS, or SOCKS5 with credentials and applies immediately without restarting.',
      );
    } else if (canEdit) {
      description = text(
        `调整本机「${name}」的全局网络代理，保存后免重启立即生效，不中断正在运行的任务。`,
        `Update the machine-wide network proxy on “${name}”. Changes apply immediately without restarting or interrupting running tasks.`,
      );
    } else if (local?.node_id === node.node_id && local.ownership === 'takeover_available') {
      description = text(`请先在「节点」中接管「${name}」，或联系节点管理员。`, `Take over “${name}” under Nodes first, or contact the node administrator.`);
    } else if (local?.ownership === 'foreign_owner') {
      description = text(`当前账号无法管理本机节点。请在「${name}」上使用节点所属账号配置代理，或联系节点管理员。`, `Use the node owner's account on “${name}” to configure its proxy, or contact the administrator.`);
    }
  }

  return (
    <Dialog.Root open modal={!setup} onOpenChange={open => { if (!open) onClose(); }}>
      <Dialog.Portal container={container}>
        {!setup && <Dialog.Overlay className="model-discovery-backdrop" />}
        <Dialog.Content
          className={setup ? 'onboarding-proxy' : 'model-services model-discovery-dialog model-proxy-dialog'}
          onInteractOutside={event => {
            // The setup pane is part of the page. Clicking its margins must not discard edits.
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
            {canEdit && (
              <DesktopNetworkProxyEditor
                variant={setup ? 'onboarding' : 'dialog'}
                onCancel={onClose}
                cancelLabel={setup ? text('← 返回', '← Back') : text('取消', 'Cancel')}
                onSaved={() => onSaved()}
              />
            )}
          </div>
          {!canEdit && (
            <div className={setup ? 'onboarding-footer' : 'model-footer'}>
              <Dialog.Close className={setup ? 'onboarding-link' : undefined}>
                {setup ? text('← 返回', '← Back') : text('返回', 'Back')}
              </Dialog.Close>
              {inspect.isError && (
                <button
                  type="button"
                  className={setup ? 'onboarding-primary' : undefined}
                  onClick={() => void inspect.refetch()}
                >
                  {text('重试', 'Retry')}
                </button>
              )}
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
