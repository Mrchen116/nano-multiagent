import { useState } from 'react';
import { useTranslation } from '../../i18n';
import './feature-showcase.css';

type ShowcaseTab = 'collab' | 'memory' | 'node';
type MemoryRole = 'pa' | 'spec';
type NodeState = 'online' | 'offline';

const TABS: readonly ShowcaseTab[] = ['collab', 'memory', 'node'];
const MEMORY_CHATS: Record<MemoryRole, readonly string[]> = {
  pa: ['release', 'weekend', 'proposal'],
  spec: ['export', 'client', 'canary'],
};

/** Upgraded Act 3 interactive capabilities showcase replacing legacy TeamScene & CompanionScene.
 *
 * All interactions stay strictly local inside the browser with zero server calls and zero
 * automatic stepping timers (honoring prefers-reduced-motion by design).
 */
export function FeatureShowcase() {
  const { t } = useTranslation();
  const cap = (key: string) => t(`crewdenHome.capabilities.${key}`);

  const [tab, setTab] = useState<ShowcaseTab>('collab');
  const [approved, setApproved] = useState(false);
  const [role, setRole] = useState<MemoryRole>('pa');
  const [chatIndex, setChatIndex] = useState(0);
  const [nodeState, setNodeState] = useState<NodeState>('online');

  const roleChats = MEMORY_CHATS[role];
  const activeChatKey = roleChats[chatIndex] ?? roleChats[0]!;

  function handleRoleChange(nextRole: MemoryRole) {
    setRole(nextRole);
    setChatIndex(0);
  }

  return (
    <section className="crew-band crew-band--white" id="capabilities" aria-labelledby="crew-capabilities-title">
      <div className="crew-shell">
        <div className="crew-section-head">
          <h2 id="crew-capabilities-title">{cap('title')}</h2>
          <p>{cap('subtitle')}</p>
        </div>

        <div className="crew-cap-tabs" role="tablist" aria-label={cap('tabsAria')}>
          {TABS.map(item => (
            <button
              key={item}
              type="button"
              role="tab"
              id={`cap-tab-${item}`}
              aria-selected={tab === item}
              aria-controls={`cap-panel-${item}`}
              className="crew-cap-tab"
              onClick={() => setTab(item)}
              data-testid={`cap-tab-${item}`}
            >
              {cap(`tabs.${item}`)}
            </button>
          ))}
        </div>

        <div className="crew-cap-stage">
          <div className="crew-cap-topbar">
            <span>
              <strong>{cap('stageTitle')}</strong> · {cap('stageHint')}
            </span>
            <span className="crew-cap-local-badge">{cap('localDisclosure')}</span>
          </div>

          {tab === 'collab' && (
            <div
              id="cap-panel-collab"
              role="tabpanel"
              aria-labelledby="cap-tab-collab"
              className="crew-cap-panel crew-collab-grid"
              data-testid="cap-panel-collab"
            >
              <div className="crew-msg-stream">
                <div className="crew-msg-row">
                  <span className="crew-av crew-av--human" aria-hidden="true">
                    {cap('collab.human.initial')}
                  </span>
                  <div className="crew-msg-body">
                    <div className="crew-msg-meta">
                      <strong>{cap('collab.human.name')}</strong>
                      <span className="crew-role-tag crew-role-tag--human">{cap('collab.human.role')}</span>
                    </div>
                    <div className="crew-msg-bubble">{cap('collab.human.text')}</div>
                  </div>
                </div>

                <div className="crew-msg-row">
                  <span className="crew-av crew-av--pa" aria-hidden="true">
                    {cap('collab.pa.initial')}
                  </span>
                  <div className="crew-msg-body">
                    <div className="crew-msg-meta">
                      <strong>{cap('collab.pa.name')}</strong>
                      <span className="crew-role-tag crew-role-tag--pa">{cap('collab.pa.role')}</span>
                    </div>
                    <div className="crew-msg-bubble crew-msg-bubble--pa">{cap('collab.pa.text')}</div>
                  </div>
                </div>

                <div className="crew-msg-row">
                  <span className="crew-av crew-av--spec" aria-hidden="true">
                    {cap('collab.spec.initial')}
                  </span>
                  <div className="crew-msg-body">
                    <div className="crew-msg-meta">
                      <strong>{cap('collab.spec.name')}</strong>
                      <span className="crew-role-tag crew-role-tag--spec">{cap('collab.spec.role')}</span>
                    </div>
                    <div className="crew-msg-bubble crew-msg-bubble--spec">{cap('collab.spec.text')}</div>
                  </div>
                </div>
              </div>

              <aside className="crew-decision-card">
                <div className="crew-decision-head">
                  <h3>{cap('collab.cardTitle')}</h3>
                  <span
                    className={`crew-status-chip${approved ? ' is-done' : ''}`}
                    role="status"
                    data-testid="collab-status-chip"
                  >
                    {approved ? cap('collab.statusApproved') : cap('collab.statusPending')}
                  </span>
                </div>
                <ul className="crew-check-list">
                  <li>
                    <div>
                      <strong>{cap('collab.items.draft.title')}</strong>
                      <small>{cap('collab.items.draft.desc')}</small>
                    </div>
                    <span className="crew-check-state">{cap('collab.items.draft.state')}</span>
                  </li>
                  <li>
                    <div>
                      <strong>{cap('collab.items.qa.title')}</strong>
                      <small>{cap('collab.items.qa.desc')}</small>
                    </div>
                    <span className="crew-check-state">{cap('collab.items.qa.state')}</span>
                  </li>
                  <li>
                    <div>
                      <strong>{cap('collab.items.approval.title')}</strong>
                      <small>{approved ? cap('collab.items.approval.descDone') : cap('collab.items.approval.descPending')}</small>
                    </div>
                    <span className="crew-check-state">
                      {approved ? cap('collab.items.approval.stateDone') : cap('collab.items.approval.statePending')}
                    </span>
                  </li>
                </ul>
                <div className="crew-decision-actions">
                  {!approved ? (
                    <button
                      type="button"
                      className="crew-btn-action"
                      onClick={() => setApproved(true)}
                      data-testid="collab-approve-btn"
                    >
                      {cap('collab.approveAction')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="crew-btn-ghost"
                      onClick={() => setApproved(false)}
                      data-testid="collab-reset-btn"
                    >
                      {cap('collab.resetAction')}
                    </button>
                  )}
                </div>
              </aside>
            </div>
          )}

          {tab === 'memory' && (
            <div
              id="cap-panel-memory"
              role="tabpanel"
              aria-labelledby="cap-tab-memory"
              className="crew-cap-panel crew-memory-grid"
              data-testid="cap-panel-memory"
            >
              <div>
                <div className="crew-role-switch" role="group" aria-label={cap('memory.roleAria')}>
                  <button
                    type="button"
                    data-role="pa"
                    aria-pressed={role === 'pa'}
                    onClick={() => handleRoleChange('pa')}
                    data-testid="memory-role-pa"
                  >
                    {cap('memory.roles.pa.button')}
                  </button>
                  <button
                    type="button"
                    data-role="spec"
                    aria-pressed={role === 'spec'}
                    onClick={() => handleRoleChange('spec')}
                    data-testid="memory-role-spec"
                  >
                    {cap('memory.roles.spec.button')}
                  </button>
                </div>

                <div className="crew-chat-list" role="group" aria-label={cap('memory.chatAria')}>
                  {roleChats.map((chatKey, index) => (
                    <button
                      key={chatKey}
                      type="button"
                      className={`crew-chat-item crew-chat-item--${role}`}
                      aria-pressed={chatIndex === index}
                      onClick={() => setChatIndex(index)}
                      data-testid={`memory-chat-${role}-${chatKey}`}
                    >
                      <strong>{cap(`memory.roles.${role}.chats.${chatKey}.title`)}</strong>
                      <small>{cap(`memory.roles.${role}.chats.${chatKey}.preview`)}</small>
                    </button>
                  ))}
                </div>
              </div>

              <div className="crew-memory-card">
                <div className="crew-memory-head">
                  <strong data-testid="memory-active-title">
                    {cap(`memory.roles.${role}.chats.${activeChatKey}.title`)}
                  </strong>
                  <span>{cap(`memory.roles.${role}.label`)}</span>
                </div>
                <div className="crew-memory-banner">
                  <strong>{cap(`memory.roles.${role}.chats.${activeChatKey}.recallLabel`)}</strong>
                  <span>{cap(`memory.roles.${role}.chats.${activeChatKey}.recallBody`)}</span>
                </div>
                <div className="crew-msg-bubble">
                  {cap(`memory.roles.${role}.chats.${activeChatKey}.trigger`)}
                </div>
                <div className={`crew-msg-bubble ${role === 'pa' ? 'crew-msg-bubble--pa' : 'crew-msg-bubble--spec'}`}>
                  {cap(`memory.roles.${role}.chats.${activeChatKey}.result`)}
                </div>
                <div className="crew-dest-bar">
                  {cap(`memory.roles.${role}.chats.${activeChatKey}.destination`)}
                </div>
                <div className="crew-parallel-strip">
                  {(['p1', 'p2', 'p3'] as const).map(pKey => (
                    <span key={pKey}>{cap(`memory.roles.${role}.parallel.${pKey}`)}</span>
                  ))}
                </div>
              </div>
            </div>
          )}

          {tab === 'node' && (
            <div
              id="cap-panel-node"
              role="tabpanel"
              aria-labelledby="cap-tab-node"
              className="crew-cap-panel crew-node-grid"
              data-testid="cap-panel-node"
            >
              <div className="crew-node-card">
                <h3>{cap('node.localTitle')}</h3>
                <p>{cap('node.localBody')}</p>
                <div className="crew-node-toggle" role="group" aria-label={cap('node.toggleAria')}>
                  <button
                    type="button"
                    aria-pressed={nodeState === 'online'}
                    onClick={() => setNodeState('online')}
                    data-testid="node-state-online"
                  >
                    {cap('node.onlineButton')}
                  </button>
                  <button
                    type="button"
                    aria-pressed={nodeState === 'offline'}
                    onClick={() => setNodeState('offline')}
                    data-testid="node-state-offline"
                  >
                    {cap('node.offlineButton')}
                  </button>
                </div>
                <div className="crew-node-status-box" role="status" data-testid="node-status-box">
                  <strong>{cap(`node.${nodeState}Label`)}</strong>
                  <span>{cap(`node.${nodeState}Desc`)}</span>
                </div>
              </div>

              <div className="crew-node-card">
                <h3>{cap('node.boundaryTitle')}</h3>
                <p>{cap('node.boundaryBody')}</p>
                <div className="crew-node-status-box">
                  <strong>{cap('node.listHeading')}</strong>
                  <ol className="crew-node-boundary-list">
                    <li>{cap('node.b1')}</li>
                    <li>{cap('node.b2')}</li>
                    <li>{cap('node.b3')}</li>
                  </ol>
                </div>
              </div>
            </div>
          )}

          <div className="crew-cap-foot">
            <span>{cap('footTagline')}</span>
            <span>{cap('footNote')}</span>
          </div>
        </div>
      </div>
    </section>
  );
}
