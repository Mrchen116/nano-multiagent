import type { MainAgentRuntime } from '@nano/product-contracts/worker-runtimes';
import { CircleHelp } from 'lucide-react';
import { useTranslation } from '../../i18n';
import type { PersonalAgentState } from './personal-agent-api';
import './personal-agent-privacy-note.css';

// A pending binding without a committed profile reports "dsh" even on a CLI-only node.
export function pendingMainRuntime(state: PersonalAgentState) {
  const runtime = state.binding?.main_runtime;
  return state.creation?.main_runtime ?? (runtime === 'dsh' ? undefined : runtime);
}

export function PersonalAgentPrivacyNote({runtime, privateScope, onboarding}: {
  runtime?: MainAgentRuntime;
  privateScope: boolean;
  onboarding?: boolean;
}) {
  const {t} = useTranslation();
  if (runtime === 'dsh') return null;
  const message = privateScope ? t('agents.form.behavior.paPrivateEngineNotice')
    : runtime ? t('agents.form.behavior.paTeamEngineNotice') : t('agents.form.behavior.paUnknownEngineNotice');
  return (
    <details className="pa-privacy-note" data-testid={onboarding ? 'onboarding-pa-cli-risk-notice' : 'pa-external-cli-risk-notice'}>
      <summary>
        <span>{message}</span>
        <CircleHelp size={16} aria-hidden="true" />
      </summary>
      <p>{t('agents.form.behavior.paEnginePrivacyDetails')}</p>
    </details>
  );
}
