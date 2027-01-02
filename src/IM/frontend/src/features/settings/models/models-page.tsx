import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { SoloToTeamBridgeDialog, useDesktopSoloBridgeAssets } from '../../../desktop/solo-to-team-bridge-dialog';
import { useIsMobile } from '../../../hooks/use-is-mobile';
import { getCurrentLanguage, useTranslation } from '../../../i18n';
import { useAuthStore } from '../../auth/auth-store';
import { getOnboarding } from '../../onboarding/onboarding-api';
import { formatNodeOptionLabel, selectPreferredNode } from '../../onboarding/node-option-label';
import { ModelServicesPanel } from './model-services-panel';
import { ModelSelect } from './model-select';

function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState(
    () => typeof document === 'undefined' || document.visibilityState === 'visible',
  );
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const sync = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, []);
  return visible;
}

/** Provide a permanent, computer-scoped home for model service management. */
export function ModelsPage() {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const isDocumentVisible = useDocumentVisible();
  const text = (zh: string, en: string) => getCurrentLanguage() === 'zh' ? zh : en;
  const userId = useAuthStore(s => s.user!.id);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const requestedNodeId = searchParams.get('node')?.trim() || '';
  const rawReturnTo = searchParams.get('returnTo')?.trim() || '';
  const safeReturnTo = rawReturnTo.startsWith('/') && !rawReturnTo.startsWith('//') ? rawReturnTo : '';
  const guardrailPurpose = searchParams.get('purpose') === 'guardrail';
  const [nodeId, setNodeId] = useState(requestedNodeId);
  const [guardrailCompleted, setGuardrailCompleted] = useState(false);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (requestedNodeId) setNodeId(requestedNodeId);
  }, [requestedNodeId]);
  const [soloBridgeOpen, setSoloBridgeOpen] = useState(false);
  const soloAssets = useDesktopSoloBridgeAssets();
  const canImportFromSolo = Boolean(
    soloAssets.data?.solo_initialized &&
      soloAssets.data.team_node_status.ownership !== 'foreign_owner',
  );
  const importSoloBtn = canImportFromSolo ? (
    <button
      type="button"
      className="desktop-btn compact"
      data-testid="models-open-solo-bridge-btn"
      onClick={() => setSoloBridgeOpen(true)}
    >
      {text('从其他团队导入模型', 'Import from another crew')}
    </button>
  ) : null;
  const state = useQuery({
    queryKey: ['onboarding', userId],
    queryFn: getOnboarding,
    refetchInterval: () =>
      isDocumentVisible && (typeof document === 'undefined' || document.visibilityState === 'visible')
        ? 3000
        : false,
  });
  const hasData = state.data !== undefined;
  const nodes = state.data?.nodes ?? [];
  const node = (nodeId ? nodes.find(n => n.node_id === nodeId) : undefined) ?? selectPreferredNode(nodes);
  const title = t('settings.models.title');
  const staleNotice = hasData && state.isError ? <div className="model-notice" role="status"><p>{text('刷新节点状态失败，当前显示上次读取的结果；正在编辑的内容已保留。', 'Could not refresh node status. Showing the last known state; your edits are preserved.')}</p><button type="button" onClick={() => void state.refetch()}>{text('重试', 'Retry')}</button></div> : null;
  return <section className="model-settings-page"><div className="model-settings-inner">
    {isMobile && <Link className="model-page-back" data-testid="models-page-back" to="/me">‹ {t('me.title')}</Link>}
    {(state.isPending || (!hasData && state.isError) || !node) && <header className="model-settings-heading" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}><h1>{title}</h1>{importSoloBtn}</header>}
    {state.isPending ? <p>{text('正在读取节点…', 'Loading nodes…')}</p> : !hasData && state.isError ? <div className="model-notice model-error" role="alert"><p>{text('暂时无法读取节点列表。', 'Could not load your nodes.')}</p><button onClick={() => void state.refetch()}>{text('重试', 'Retry')}</button></div> : !node ? <>{staleNotice}<div className="model-card model-empty"><h2>{text('先连接运行助手的节点', 'Connect a node first')}</h2><p>{text('模型连接和凭据保存在你选择的节点上。', 'Model connections and credentials stay on the node you choose.')}</p><Link to="/onboarding">{text('连接节点 →', 'Connect node →')}</Link></div></> :
      <ModelServicesPanel
        key={node.node_id}
        node={node}
        heading={title}
        onEditingChange={active => { setEditing(active); if (active) setNodeId(node.node_id); }}
        onConnected={() => {
          if (guardrailPurpose) setGuardrailCompleted(true);
        }}
      >
        {guardrailPurpose && (
          <div
            className={`pa-guardrail-card ${guardrailCompleted ? 'enabled' : 'private'}`}
            style={{ marginBottom: 12 }}
            data-testid="models-guardrail-purpose-banner"
          >
            <div className="pa-guardrail-head">
              <strong>
                {guardrailCompleted
                  ? text('AI 安全把关已自动开启', 'AI safety review is now on')
                  : text('配置轻量模型 API，开启 AI 安全把关', 'Add a lightweight model API for AI safety review')}
              </strong>
            </div>
            <p>
              {guardrailCompleted
                ? text('该节点的 AI 隐私与安全把关已生效，可以返回原页面继续。', 'AI privacy and safety review is now active on this node. You can return to the previous page.')
                : text('连好任意轻量模型服务后，助手在和同事协作或操作电脑时会自动多一层隐私与安全把关。', 'Once connected, assistants on this node automatically get an extra AI privacy and safety check for team chats and computer actions.')}
            </p>
            {safeReturnTo && (
              <div className="pa-guardrail-actions">
                <button
                  type="button"
                  className="pa-guardrail-cta"
                  data-testid="models-return-to-origin-btn"
                  onClick={() => navigate(safeReturnTo)}
                >
                  {guardrailCompleted ? text('完成并返回原页面 →', 'Done, return to previous page →') : text('← 返回原页面', '← Return to previous page')}
                </button>
              </div>
            )}
          </div>
        )}
        <div className="model-device">
          <div className="model-device-left">
            <span className="model-device-icon" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/></svg>
            </span>
            <ModelSelect
              ariaLabel={text('选择节点', 'Choose node')}
              disabled={editing}
              value={node.node_id}
              triggerClassName="model-device-select"
              options={nodes.map(n => ({ value: n.node_id, label: formatNodeOptionLabel(n, nodes, t) }))}
              onValueChange={setNodeId}
            />
          </div>
          <div className="model-device-right">
            <span className={`model-device-status ${node.status !== 'online' ? 'offline' : ''}`}>{node.status === 'online' ? text('在线', 'Online') : node.status === 'degraded' ? t('settings.nodes.statusDegraded') : text('离线', 'Offline')}</span>
            {importSoloBtn}
          </div>
        </div>
        {staleNotice}
      </ModelServicesPanel>}
    <SoloToTeamBridgeDialog open={soloBridgeOpen} mode="models" onClose={() => setSoloBridgeOpen(false)} />
  </div></section>;
}
