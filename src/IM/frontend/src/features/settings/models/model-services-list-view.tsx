import { ModelUsage } from './model-impact';
import { ChevronDown, ShieldCheck } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type {
  ModelService,
  OnboardingNode,
  SetupStatus,
} from '../../onboarding/onboarding-api';
import { humanizeModelLabel, serviceMonogram } from './humanize-model-label';
import { formatCatalogProviderName } from './model-service-editor';
import { ModelReasoningHint, ModelReasoningSummary } from './model-reasoning-summary';

export interface ConnectedModelServicesListProps {
  embedded?:boolean;
  node: OnboardingNode;
  data: SetupStatus | undefined;
  catalog: SetupStatus['catalog'];
  heading?: string;
  nodeOffline: boolean;
  statusFailed: boolean;
  offline: boolean;
  canWrite: boolean;
  removingActive: boolean;
  openInventories: Record<string, boolean>;
  onToggleInventory: (provider: string, nextOpen: boolean) => void;
  onEdit: (service: ModelService) => void;
  onRequestRemove: (service: ModelService, revision: string) => void;
  text: (zh: string, en: string) => string;
  /** Optional custom brand badge renderer (used by brand-logo layer to swap monogram for vector tiles). */
  renderBrandBadge?: (service: ModelService, serviceTitle: string) => ReactNode;
}

/** Render the connected model services list, guardrail summary banner, and dual-purpose empty state. */
export function ConnectedModelServicesList({
  embedded,
  node,
  data,
  catalog,
  heading,
  nodeOffline,
  statusFailed,
  offline,
  canWrite,
  removingActive,
  openInventories,
  onToggleInventory,
  onEdit,
  onRequestRemove,
  text,
  renderBrandBadge,
}: ConnectedModelServicesListProps) {
  return (
    <>
      {heading && !!data?.services.length && !offline && (
        <div className="model-list-hint">
          {data.guardrail?.enabled ? (
            <>
              <span className="model-guardrail-copy">
                <ShieldCheck size={15} className="model-guardrail-icon" aria-hidden="true" />
                <span>
                  {text('AI 安全把关已开启 · 当前审核模型', 'AI safety review is on · Review model')}{' '}
                  <strong className="model-guardrail-tag">
                    {humanizeModelLabel(data.guardrail.model_display_name || data.guardrail.model || '')}
                  </strong>
                </span>
              </span>
              {!embedded && <Link
                to={`/settings/nodes?node=${encodeURIComponent(node.node_id)}`}
                data-testid="models-guardrail-node-link"
              >
                {text('去节点详情调整 →', 'Adjust in Node settings →')}
              </Link>}
            </>
          ) : (
            <span>{text('在「助手设置」里选择该节点上已配置的模型。', 'Choose a model configured on this node in assistant settings.')}</span>
          )}
        </div>
      )}
      <div className="model-card">
        {!data ? (
          <p>
            {nodeOffline
              ? text('连接后即可读取模型服务。', 'Reconnect to load model services.')
              : statusFailed
                ? text(
                    '节点在线，但暂时无法读取模型服务，请点击上方「重新读取状态」重试。',
                    'This node is online, but model services could not be loaded yet. Use "Retry loading status" above.',
                  )
                : text('正在读取模型服务…', 'Loading model services…')}
          </p>
        ) : data.services.length ? (
          data.services.map((service) => {
            const serviceTitle =
              service.provider === 'openai-codex' &&
              (!service.display_name || service.display_name === 'openai-codex' || /codex/i.test(service.display_name))
                ? 'ChatGPT'
                : service.display_name === service.provider
                  ? formatCatalogProviderName(service.provider, service.display_name)
                  : service.display_name;
            const activeGuardrailModel = data.guardrail?.enabled ? data.guardrail.model : null;
            const serviceHasGuardrail = Boolean(
              activeGuardrailModel &&
                service.models.some(
                  (m) =>
                    m.name === activeGuardrailModel ||
                    m.id === activeGuardrailModel ||
                    `${service.provider}:${m.id}` === activeGuardrailModel,
                ),
            );
            const invOpen = Boolean(openInventories[service.provider]);
            const serviceSubtitle =
              service.provider === 'openai-codex'
                ? text('ChatGPT 订阅', 'ChatGPT subscription')
                : service.source === 'custom'
                  ? text('自定义 API', 'Custom API')
                  : formatCatalogProviderName(service.source, catalog.find((p) => p.provider === service.source)?.display_name);
            return (
              <div className="model-service-row" key={service.provider}>
                <div className="model-service-brand">
                  {renderBrandBadge ? (
                    renderBrandBadge(service, serviceTitle)
                  ) : (
                    <span className="model-service-monogram" aria-hidden="true">
                      {serviceMonogram(serviceTitle, service.provider)}
                    </span>
                  )}
                  <div className="model-service-info">
                    <h3>
                      {serviceTitle}
                      {serviceHasGuardrail && (
                        <span
                          className="pa-guardrail-pill enabled"
                          style={{ marginLeft: 8 }}
                          data-testid="model-service-guardrail-badge"
                        >
                          {text('✓ 安全审核', '✓ Safety review')}
                        </span>
                      )}
                    </h3>
                    <small>{serviceSubtitle}</small>
                  </div>
                </div>
                <div className="model-row-actions">
                  {service.provider !== 'openai-codex' && (
                    <button
                      aria-label={`${text('编辑', 'Edit')} ${serviceTitle}`}
                      disabled={!canWrite || removingActive}
                      onClick={() => onEdit(service)}
                    >
                      {text('编辑', 'Edit')}
                    </button>
                  )}
                  <button
                    aria-label={`${text('移除', 'Remove')} ${serviceTitle}`}
                    className="model-remove-service"
                    disabled={!canWrite || removingActive}
                    onClick={() => onRequestRemove({ ...service, display_name: serviceTitle }, data.revision)}
                  >
                    {text('移除', 'Remove')}
                  </button>
                </div>
                <div className="model-inventory">
                  {service.models.some(model => model.legacy_capabilities) && (
                    <p className="model-hint">{text(
                      '部分模型的旧上下文或输入设置已停用。编辑服务可查看当前能力。',
                      'Previous context or input settings are inactive for some models. Edit this service to see current capabilities.',
                    )}</p>
                  )}
                  <div className="model-inventory-bar">
                    {!invOpen && (
                      <div className="model-preview-chips" data-testid="model-service-preview-chips">
                        {service.models.slice(0, 3).map((m) => (
                          <span key={m.id} className="model-preview-chip">
                            {humanizeModelLabel(m.display_name || m.id)}
                          </span>
                        ))}
                        {service.models.length > 3 && (
                          <span className="model-preview-chip is-more">+{service.models.length - 3}</span>
                        )}
                      </div>
                    )}
                    <button
                      type="button"
                      className="model-inventory-toggle"
                      aria-expanded={invOpen}
                      onClick={() => onToggleInventory(service.provider, !invOpen)}
                    >
                      <span>
                        {text(
                          `已配置 ${service.models.length} 个模型`,
                          `${service.models.length} model${service.models.length === 1 ? '' : 's'} configured`,
                        )}
                      </span>
                      <ChevronDown size={14} className={invOpen ? 'is-open' : ''} aria-hidden="true" />
                    </button>
                  </div>
                  <ul hidden={!invOpen}>
                    {service.models.map((model) => {
                      const isGuardrailModel = Boolean(
                        activeGuardrailModel &&
                          (model.name === activeGuardrailModel ||
                            model.id === activeGuardrailModel ||
                            `${service.provider}:${model.id}` === activeGuardrailModel),
                      );
                      return (
                        <li key={model.id}>
                          {model.display_name && model.display_name !== model.id && (
                            <strong>{model.display_name}</strong>
                          )}
                          <code>{model.id}</code>
                          {model.usage && model.usage.length > 0 && <ModelUsage usage={model.usage} text={text} />}
                          {service.native && (
                            <ModelReasoningSummary reasoning={model.reasoning} text={text} />
                          )}
                          {model.legacy_reasoning && (
                            <span className="model-hint">{text(
                              '旧版推理档位已跟随当前模型目录更新。',
                              'Previous reasoning levels now follow the current model catalog.',
                            )}</span>
                          )}
                          {isGuardrailModel && (
                            <span
                              className="pa-guardrail-pill enabled"
                              style={{ marginLeft: 6 }}
                              data-testid="model-item-guardrail-badge"
                            >
                              {text('✓ 安全审核', '✓ Safety review')}
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                  {invOpen && service.native && service.models.some(model => model.reasoning?.kind === 'selectable') && (
                    <ModelReasoningHint text={text} />
                  )}
                </div>
              </div>
            );
          })
        ) : (
          !offline && (
            <div className="model-empty" data-testid="models-empty-dual-purpose">
              <h3>{text('还没有配置模型 API 服务', 'No model API services yet')}</h3>
              <p>{text('在该节点添加模型 API 服务有两个用途：', 'Adding a model API service on this node serves two purposes:')}</p>
              <p style={{ marginTop: 6 }}>
                {text(
                  '1. 供内置引擎助手直接对话；2. 为该节点开启 AI 隐私与安全把关，在助手和同事协作或操作电脑前多一层复查。',
                  '1. Power built-in engine assistants; 2. Turn on AI privacy and safety checks on this node for team chats and computer actions.',
                )}
              </p>
            </div>
          )
        )}
      </div>
    </>
  );
}
