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
          <strong>{text('独立 AI 安全审核已开启', 'Independent AI safety review is on')}</strong>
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
          <strong>{text('电脑当前离线，暂无法确认独立 AI 安全审核状态', 'Computer offline — safety review status unavailable')}</strong>
        </div>
        <p>{text('恢复在线后将自动同步此电脑的 LLM API 与独立安全审核状态。', 'Reconnect this computer to refresh its LLM API and independent safety review status.')}</p>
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
            <strong>{text('独立 AI 安全审核已开启', 'Independent AI safety review is on')}</strong>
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
          <strong>{text('独立 AI 安全审核已开启', 'Independent AI safety review is on')}</strong>
          <span className="pa-guardrail-pill enabled">{sourceTag}</span>
          {offline && <span className="pa-guardrail-pill muted">{text('离线缓存', 'Last known')}</span>}
        </div>
        <p>
          {text(
            `当前审核模型：${modelLabel}。即使使用外部引擎，同事来信防注入、外发/图片防泄密审核与电脑操作审核均由独立模型自动复查。`,
            `Active review model: ${modelLabel}. Even with an external engine, inbound anti-injection, outbound disclosure (including images), and computer-use actions are automatically reviewed.`,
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
        {text('配置轻量 LLM API 开启审核（保留当前外部引擎）', 'Add lightweight LLM API (keep current engine)')}
      </button>
    ) : nodeId ? (
      <Link
        className="pa-guardrail-cta"
        data-testid="pa-guardrail-configure-api-link"
        to={buildGuardrailModelsHref(nodeId, returnTo)}
      >
        {text('配置轻量 LLM API 开启审核（保留当前外部引擎）', 'Add lightweight LLM API (keep current engine)')}
      </Link>
    ) : null
  ) : null;

  // Private scope: lightweight calm informational card
  if (privateScope) {
    return (
      <div className="pa-guardrail-card private" data-testid={testId} data-guardrail-state="rule_only_private">
        <div className="pa-guardrail-head">
          <ShieldOff size={16} aria-hidden="true" />
          <strong>{text('当前仅基础规则保护（私有模式）', 'Basic rule protection only (Private scope)')}</strong>
          {offline && <span className="pa-guardrail-pill muted">{text('离线缓存', 'Last known')}</span>}
        </div>
        <p>{t('agents.form.behavior.paPrivateEngineNotice')}</p>
        {ctaElement && <div className="pa-guardrail-actions">{ctaElement}</div>}
      </div>
    );
  }

  // Team public scope with zero LLM API: default-expanded prominent amber risk card (non-blocking)!
  return (
    <div
      className="pa-guardrail-card warning"
      role="region"
      aria-label={text('独立 AI 安全审核未开启风险提示', 'Independent AI safety review off risk warning')}
      data-testid={testId}
      data-guardrail-state="rule_only"
    >
      <div className="pa-guardrail-head">
        <ShieldAlert size={17} aria-hidden="true" />
        <strong>{text('未开启独立 AI 安全审核（仅基础规则保护）', 'Independent AI safety review is off (basic rule protection only)')}</strong>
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
      {ctaElement && <div className="pa-guardrail-actions">{ctaElement}</div>}
    </div>
  );
}
