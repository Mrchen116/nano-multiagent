import type { GuardrailStatus } from '@nano/product-contracts/im-control-http';
import type { MainAgentRuntime } from '@nano/product-contracts/worker-runtimes';
import { ShieldAlert, ShieldCheck, ShieldOff } from 'lucide-react';
import { Link } from 'react-router-dom';
import { getCurrentLanguage, useTranslation } from '../../i18n';
import type { PersonalAgentState } from './personal-agent-api';
import './personal-agent-privacy-note.css';

// A pending binding without a committed profile reports "dsh" even on a CLI-only node.
export function pendingMainRuntime(state: PersonalAgentState) {
  const runtime = state.binding?.main_runtime;
  return state.creation?.main_runtime ?? (runtime === 'dsh' ? undefined : runtime);
}

export interface PersonalAgentPrivacyNoteProps {
  runtime?: MainAgentRuntime;
  privateScope: boolean;
  onboarding?: boolean;
  soloMode?: boolean;
  guardrail?: GuardrailStatus | null;
  offline?: boolean;
  compact?: boolean;
  nodeId?: string | null;
  returnTo?: string;
  onConfigureGuardrailApi?: () => void;
  onSwitchToPrivate?: () => void;
}

function buildGuardrailModelsHref(nodeId: string, returnTo?: string): string {
  const params = new URLSearchParams();
  params.set('node', nodeId);
  params.set('purpose', 'guardrail');
  if (returnTo && returnTo.startsWith('/') && !returnTo.startsWith('//')) {
    params.set('returnTo', returnTo);
  }
  return `/settings/models?${params.toString()}`;
}

/** Authoritative guardrail status card for PA onboarding, overview, settings, and dialog surfaces. */
export function PersonalAgentPrivacyNote({
  runtime,
  privateScope,
  onboarding,
  soloMode = false,
  guardrail,
  offline = false,
  compact = false,
  nodeId,
  returnTo,
  onConfigureGuardrailApi,
  onSwitchToPrivate,
}: PersonalAgentPrivacyNoteProps) {
  const { t } = useTranslation();
  const zh = getCurrentLanguage() === 'zh';
  const text = (cn: string, en: string) => (zh ? cn : en);

  // Solo mode never displays irrelevant multi-user team privacy warnings.
  if (soloMode) return null;

  const isDsh = runtime === 'dsh';
  const effectiveEnabled = guardrail ? guardrail.enabled : isDsh;
  const testId = onboarding ? 'onboarding-pa-cli-risk-notice' : 'pa-external-cli-risk-notice';

  // Built-in DSH engine already uses an LLM API; only render compact green strip on overview when requested.
  if (isDsh) {
    if (!compact) return null;
    const modelLabel = guardrail?.model_display_name || guardrail?.model || text('跟随助手模型', 'Follows assistant model');
    return (
      <div className="pa-guardrail-strip enabled" data-testid="pa-guardrail-enabled" data-guardrail-state="enabled">
        <ShieldCheck size={16} aria-hidden="true" />
        <div className="pa-guardrail-strip-body">
          <strong>{text('AI 安全把关已开启', 'AI safety review is on')}</strong>
          <span>
            {text(`审核模型：${modelLabel}`, `Review model: ${modelLabel}`)}
            {offline ? text(' · 电脑离线（上次状态）', ' · Offline (last known)') : ''}
          </span>
        </div>
      </div>
    );
  }

  // Offline without persisted guardrail snapshot: stay read-only and never misreport as unconfigured.
  if (offline && !guardrail) {
    return (
      <div className="pa-guardrail-card offline" data-testid={testId} data-guardrail-state="offline_unknown">
        <div className="pa-guardrail-head">
          <ShieldOff size={16} aria-hidden="true" />
          <strong>{text('电脑当前离线，暂无法确认 AI 安全把关状态', 'Computer offline — safety review status unavailable')}</strong>
        </div>
        <p>{text('恢复在线后会自动同步这台电脑的模型与安全把关状态。', 'Reconnect this computer to refresh its model and safety review status.')}</p>
      </div>
    );
  }

  // Node has usable LLM API -> independent AI safety review is active for this external engine!
  if (effectiveEnabled) {
    const modelLabel = guardrail?.model_display_name || guardrail?.model || text('节点默认模型', 'Node default model');
    const sourceTag =
      guardrail?.source === 'explicit'
        ? text('指定安全审核模型', 'Dedicated safety review model')
        : text('自动使用默认模型', 'Auto using node default model');
    if (compact) {
      return (
        <div className="pa-guardrail-strip enabled" data-testid="pa-guardrail-enabled" data-guardrail-state="enabled">
          <ShieldCheck size={16} aria-hidden="true" />
        <div className="pa-guardrail-strip-body">
          <strong>{text('AI 安全把关已开启', 'AI safety review is on')}</strong>
          <span>
            {modelLabel} · {sourceTag}
            {offline ? text(' · 离线只读（上次状态）', ' · Offline (last known)') : ''}
          </span>
        </div>
      </div>
    );
  }
  return (
    <div className="pa-guardrail-card enabled" data-testid="pa-guardrail-enabled" data-guardrail-state="enabled">
      <div className="pa-guardrail-head">
        <ShieldCheck size={16} aria-hidden="true" />
        <strong>{text('AI 安全把关已开启', 'AI safety review is on')}</strong>
        <span className="pa-guardrail-pill enabled">{sourceTag}</span>
        {offline && <span className="pa-guardrail-pill muted">{text('离线缓存', 'Last known')}</span>}
      </div>
      <p>
        {text(
          `当前由 ${modelLabel} 自动把关：同事发来消息、助手对外发送内容/图片，以及需要操作电脑时，都会先做一次隐私与安全复查。`,
          `Reviewed automatically by ${modelLabel}: teammate messages, outbound replies or images, and computer actions get an extra privacy and safety check.`,
        )}
      </p>
    </div>
  );
  }

  // Zero LLM API on external engine:
  const ctaElement = !offline ? (
    onConfigureGuardrailApi ? (
      <button
        type="button"
        className="pa-guardrail-cta"
        data-testid="pa-guardrail-configure-api-btn"
        onClick={onConfigureGuardrailApi}
      >
        {text('配置轻量模型 API 开启把关', 'Add a lightweight model API')}
      </button>
    ) : nodeId ? (
      <Link
        className="pa-guardrail-cta"
        data-testid="pa-guardrail-configure-api-link"
        to={buildGuardrailModelsHref(nodeId, returnTo)}
      >
        {text('配置轻量模型 API 开启把关', 'Add a lightweight model API')}
      </Link>
    ) : null
  ) : null;

  // Private scope: lightweight calm informational card
  if (privateScope) {
    return (
      <div className="pa-guardrail-card private" data-testid={testId} data-guardrail-state="rule_only_private">
        <div className="pa-guardrail-head">
          <ShieldOff size={16} aria-hidden="true" />
          <strong>{text('私有模式 · 仅你可见', 'Private · Only visible to you')}</strong>
          {offline && <span className="pa-guardrail-pill muted">{text('离线缓存', 'Last known')}</span>}
        </div>
        <p>{t('agents.form.behavior.paPrivateEngineNotice')}</p>
        {ctaElement && <div className="pa-guardrail-actions">{ctaElement}</div>}
      </div>
    );
  }

  // Team public scope with zero LLM API: default-expanded calm amber heads-up (non-blocking)
  return (
    <div
      className="pa-guardrail-card warning"
      role="region"
      aria-label={text('对外协作隐私把关提示', 'Team collaboration privacy notice')}
      data-testid={testId}
      data-guardrail-state="rule_only"
    >
      <div className="pa-guardrail-head">
        <ShieldAlert size={17} aria-hidden="true" />
        <strong>{text('对外协作建议加一层 AI 隐私把关', 'Add AI privacy review for team chats')}</strong>
        {offline && <span className="pa-guardrail-pill muted">{text('离线缓存', 'Last known')}</span>}
      </div>
      <p>
        {runtime
          ? onboarding
            ? t('agents.form.behavior.paTeamEngineNotice')
            : t('agents.form.behavior.paTeamEngineSavedNotice')
          : t('agents.form.behavior.paUnknownEngineNotice')}
      </p>
      <p className="pa-guardrail-sub">{t('agents.form.behavior.paEnginePrivacyDetails')}</p>
      {(ctaElement || onSwitchToPrivate) && (
        <div className="pa-guardrail-actions">
          {ctaElement}
          {onSwitchToPrivate && (
            <button
              type="button"
              className="pa-guardrail-cta secondary"
              data-testid="pa-guardrail-switch-private-btn"
              onClick={onSwitchToPrivate}
            >
              {text('先设为私有', 'Switch to Private')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
