import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from '../../../i18n';
import { useAuthStore } from '../../auth/auth-store';
import { getPersonalAgent, type PersonalAgentState } from '../../personal-agent/personal-agent-api';
import { PersonalAgentDialog } from '../../personal-agent/personal-agent-dialog';
import { listNodes } from '../im-settings-api';
import type { publicAgentsFromContacts } from './public-agents';
import type { AgentRowProps } from './agent-row';
import { AgentLifecycleRow as AgentRow } from './agent-lifecycle';
import { isOwnedAgentContact, ownerIdForUser } from './agent-ownership';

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

/**
 * Compute adaptive polling interval for `/im/v1/personal-agent`:
 * fast-poll only during active creation, pending/unavailable binding recovery, or error recovery
 * while the document is visible; pause once settled because WebSocket events and mutations push updates.
 */
export function personalAgentRefetchInterval(
  state: PersonalAgentState | undefined,
  hasError: boolean,
  isVisible: boolean,
  fastIntervalMs: number,
): number | false {
  if (!isVisible || (typeof document !== 'undefined' && document.visibilityState !== 'visible')) {
    return false;
  }
  if (hasError) return fastIntervalMs;
  if (!state) return false;
  if (state.creation || state.binding?.status === 'pending' || state.binding?.status === 'unavailable') {
    return fastIntervalMs;
  }
  return false;
}

export function usePersonalAgentEntry() {
  const self = useAuthStore(s => s.user?.id);
  const isVisible = useDocumentVisible();
  return useQuery({
    queryKey: ['personal-agent', self],
    queryFn: getPersonalAgent,
    enabled: !!self,
    retry: false,
    refetchInterval: (query) =>
      personalAgentRefetchInterval(
        query.state.data,
        query.state.status === 'error',
        isVisible,
        3000,
      ),
  });
}

export function configuredPersonalAgent(state?: PersonalAgentState) {
  return !state?.creation && state?.binding && state.binding.status !== 'pending' ? state.binding : null;
}

/** One owner entry shared by the list and detail/create navigation rails. */
export function PersonalAgentEntry({state, failed, search, agent, isMobile, isActive = false, showDevice = true, onRetry, onSelect}: {
  state?: PersonalAgentState; failed: boolean; search: string; agent?: AgentRowProps['agent']; isMobile: boolean; isActive?: boolean; showDevice?: boolean; onRetry: () => void; onSelect: (id: string) => void;
}) {
  const {t, i18n} = useTranslation();
  const zh = i18n.language.startsWith('zh');
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const ownerId = useAuthStore(s => ownerIdForUser(s.user));
  const binding = configuredPersonalAgent(state);
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const canOfferCreate = !failed && state !== undefined && !binding && !state.creation && !search.trim();
  const nodesQuery = useQuery({
    queryKey: ['chat', 'nodes'],
    queryFn: ({ signal }) => listNodes(signal),
    enabled: canOfferCreate || showCreateDialog,
  });
  const matches = binding && `${binding.display_name} ${binding.agent_id} ${t('pa.label')} ${agent?.description ?? ''}`.toLowerCase().includes(search.trim().toLowerCase());
  return <>
    {failed && <div className="agents-pa-feedback" role="status"><span>{t('pa.retry')}</span><button onClick={onRetry} type="button">{t('agents.retry')}</button></div>}
    {state?.creation && <div className="agents-pa-feedback" role="status"><span>{t('agents.paSettingUp')}</span><Link to="/onboarding">{t('firstUse.continue')}</Link></div>}
    {canOfferCreate && <section className="agents-pa-section agents-pa-create-card" aria-label={zh ? '个人助手' : 'Personal assistant'}>
      <strong>{zh ? '尚未创建个人助手' : 'No personal assistant yet'}</strong>
      <p>{zh ? '可随时选择运行电脑、主引擎与名称，创建你的专属个人助手。' : 'Choose a computer, engine, and name to create your personal assistant.'}</p>
      <button type="button" className="im-settings-action agents-pa-create-btn" onClick={() => setShowCreateDialog(true)}>
        {zh ? '创建个人助手' : 'Create personal assistant'}
      </button>
    </section>}
    {showCreateDialog && state && <PersonalAgentDialog
      state={state}
      nodes={nodesQuery.data ?? []}
      onClose={() => setShowCreateDialog(false)}
      onCreated={(conversationId) => {
        setShowCreateDialog(false);
        void queryClient.invalidateQueries({ queryKey: ['personal-agent'] });
        void queryClient.invalidateQueries({ queryKey: ['contacts'] });
        void queryClient.invalidateQueries({ queryKey: ['chat', 'conversations'] });
        navigate(`/chat/${encodeURIComponent(conversationId)}`);
      }}
    />}
    {matches && <section className="agents-pa-section" aria-label={t('pa.create')}>
      <h2>{t('pa.create')}</h2>
      <AgentRow
        agent={{
          ...(agent ?? { node_status: null, health: null }),
          agent_id: binding.agent_id,
          display_name: binding.display_name,
          description: agent?.description ?? '',
          role: 'personal',
          owner_id: agent?.owner_id ?? ownerId,
          runtime_unavailable: Boolean(agent?.runtime_unavailable || binding.status === 'unavailable'),
        }}
        nodes={[]}
        isActive={isActive}
        isMobile={isMobile}
        showDevice={showDevice}
        onSelect={onSelect}
      />
    </section>}
  </>;
}

type DirectoryAgent = ReturnType<typeof publicAgentsFromContacts>[number];

export function matchesAgent(agent: DirectoryAgent, query: string) {
  return `${agent.display_name} ${agent.agent_id} ${agent.description} ${agent.signature ?? ""}`.toLowerCase().includes(query);
}

/** Group only visible contacts. A personal binding already rendered above is excluded. */
export function AgentGroups({agents, activeId, isMobile, showDevice = true, onSelect}: {
  agents: DirectoryAgent[]; activeId?: string;
  isMobile: boolean; showDevice?: boolean; onSelect: (id: string) => void;
}) {
  const {t} = useTranslation();
  const user = useAuthStore(s => s.user);
  const personal: DirectoryAgent[] = [], managed: DirectoryAgent[] = [], others: DirectoryAgent[] = [];
  for (const agent of agents) {
    if (!isOwnedAgentContact(agent, user)) others.push(agent);
    else if (agent.role === 'personal') personal.push(agent);
    else managed.push(agent);
  }
  // Keep a contact-only PA separate even while the binding is still loading.
  return [
    {label:t('pa.create'), rows:personal},
    {label:t('agents.managedGroup'), rows:managed},
    {label:t('agents.othersGroup'), rows:others, team:true},
  ].map(({label, rows, team}) => rows.length ? (
    <section className="agent-directory-group" aria-label={label} key={label}>
      <h2>{label}</h2>
      <div className="agent-group-rows">
        {rows.map(agent => <AgentRow key={agent.agent_id} team={team} agent={agent} nodes={[]}
          isActive={agent.agent_id === activeId} isMobile={isMobile} showDevice={showDevice} onSelect={onSelect} />)}
      </div>
    </section>
  ) : null);
}
