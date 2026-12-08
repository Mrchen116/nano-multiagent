import { useState } from 'react';
import {
  BookmarkCheck,
  Check,
  Clock3,
  FolderGit2,
  KeyRound,
  Laptop,
  Lock,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { useTranslation } from '../../i18n';
import './feature-showcase.css';

type PaContext = 'work' | 'life';
type NodeState = 'online' | 'offline';

/** Editorial 4-card Bento showcase making Crewden's core product values scannable on scroll.
 *
 * Every pillar is visible without hiding behind tabs, while lightweight local interactions
 * (approval sign-off, PA work/life boundary switch, local node online/offline toggle)
 * remain strictly client-side with zero network calls and zero auto-stepping timers.
 */
export function FeatureShowcase() {
  const { t } = useTranslation();
  const cap = (key: string) => t(`crewdenHome.capabilities.${key}`);

  const [approved, setApproved] = useState(false);
  const [paContext, setPaContext] = useState<PaContext>('work');
  const [nodeState, setNodeState] = useState<NodeState>('online');

  return (
    <section className="crew-band crew-band--white" id="capabilities" aria-labelledby="crew-capabilities-title">
      <div className="crew-shell">
        <div className="crew-section-head crew-bento-head">
          <h2 id="crew-capabilities-title">{cap('title')}</h2>
          <p>{cap('subtitle')}</p>
        </div>

        <div className="crew-bento-grid">
          {/* Card 1 · Full-width Flagship: One Shared Room, Parallel Human + AI Teamwork */}
          <article className="crew-bento-card crew-bento-card--wide" data-testid="bento-card-room">
            <div className="crew-bento-copy">
              <span className="crew-bento-eyebrow crew-bento-eyebrow--lilac">{cap('room.eyebrow')}</span>
              <h3>{cap('room.title')}</h3>
              <p>{cap('room.body')}</p>
              <div className="crew-bento-takeaway">
                <ShieldCheck size={15} strokeWidth={2} aria-hidden="true" />
                <span>{cap('room.takeaway')}</span>
              </div>
            </div>

            <div className="crew-mini-window">
              <div className="crew-mini-window-bar">
                <div className="crew-mini-room-id">
                  <strong>{cap('room.windowTitle')}</strong>
                  <span>{cap('room.windowMeta')}</span>
                </div>
                <span
                  className={`crew-bento-status${approved ? ' is-done' : ''}`}
                  data-testid="collab-status-chip"
                >
                  {cap(approved ? 'room.statusApproved' : 'room.statusPending')}
                </span>
              </div>

              <div className="crew-mini-window-body">
                <div className="crew-mini-trigger">
                  <span className="crew-mini-av crew-mini-av--human" aria-hidden="true">
                    {cap('room.humanInitial')}
                  </span>
                  <div className="crew-mini-trigger-text">
                    <div className="crew-mini-trigger-meta">
                      <strong>{cap('room.humanName')}</strong>
                      <span>{cap('room.humanRole')}</span>
                    </div>
                    <p>{cap('room.humanMessage')}</p>
                  </div>
                </div>

                <div className="crew-mini-lanes" aria-label={cap('room.eyebrow')}>
                  <div className="crew-mini-lane crew-mini-lane--pa">
                    <span className="crew-mini-av crew-mini-av--pa" aria-hidden="true">
                      {cap('room.lanes.pa.initial')}
                    </span>
                    <div className="crew-mini-lane-copy">
                      <div className="crew-mini-lane-head">
                        <strong>{cap('room.lanes.pa.name')}</strong>
                        <span className="crew-lane-tag crew-lane-tag--pa">{cap('room.lanes.pa.tag')}</span>
                      </div>
                      <p>{cap('room.lanes.pa.action')}</p>
                    </div>
                  </div>

                  <div className="crew-mini-lane crew-mini-lane--spec">
                    <span className="crew-mini-av crew-mini-av--spec" aria-hidden="true">
                      {cap('room.lanes.dev.initial')}
                    </span>
                    <div className="crew-mini-lane-copy">
                      <div className="crew-mini-lane-head">
                        <strong>{cap('room.lanes.dev.name')}</strong>
                        <span className="crew-lane-tag crew-lane-tag--spec">{cap('room.lanes.dev.tag')}</span>
                      </div>
                      <p>{cap('room.lanes.dev.action')}</p>
                    </div>
                  </div>

                  <div className="crew-mini-lane crew-mini-lane--spec">
                    <span className="crew-mini-av crew-mini-av--spec" aria-hidden="true">
                      {cap('room.lanes.qa.initial')}
                    </span>
                    <div className="crew-mini-lane-copy">
                      <div className="crew-mini-lane-head">
                        <strong>{cap('room.lanes.qa.name')}</strong>
                        <span className="crew-lane-tag crew-lane-tag--spec">{cap('room.lanes.qa.tag')}</span>
                      </div>
                      <p>{cap('room.lanes.qa.action')}</p>
                    </div>
                  </div>
                </div>

                <div className={`crew-mini-signoff${approved ? ' is-done' : ''}`}>
                  <span>{cap(approved ? 'room.decisionDone' : 'room.decisionPending')}</span>
                  <div className="crew-mini-signoff-actions">
                    {!approved ? (
                      <button
                        type="button"
                        className="crew-bento-btn-primary"
                        onClick={() => setApproved(true)}
                        data-testid="collab-approve-btn"
                      >
                        {cap('room.approveAction')}
                      </button>
                    ) : (
                      <>
                        <span className="crew-mini-approved-pill">
                          <Check size={13} strokeWidth={2.5} aria-hidden="true" />
                          {cap('room.approvedState')}
                        </span>
                        <button
                          type="button"
                          className="crew-bento-btn-ghost"
                          onClick={() => setApproved(false)}
                          data-testid="collab-reset-btn"
                        >
                          {cap('room.resetAction')}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </article>

          {/* Card 2 · Left Half (Warm Butter): Personal Assistant + Airtight Private Boundary */}
          <article className="crew-bento-card crew-bento-card--butter" data-testid="bento-card-pa">
            <div className="crew-bento-copy">
              <span className="crew-bento-eyebrow crew-bento-eyebrow--butter">{cap('pa.eyebrow')}</span>
              <h3>{cap('pa.title')}</h3>
              <p>{cap('pa.body')}</p>
            </div>

            <div className="crew-pa-scene">
              <div className="crew-pa-identity">
                <span className="crew-pa-identity-pill">{cap('pa.identityPill')}</span>
                <span className="crew-pa-identity-note">{cap('pa.scopeNote')}</span>
              </div>

              <div className="crew-pa-tabs" role="group" aria-label={cap('pa.switchAria')}>
                {(['work', 'life'] as const).map(ctx => (
                  <button
                    key={ctx}
                    type="button"
                    aria-pressed={paContext === ctx}
                    onClick={() => setPaContext(ctx)}
                    data-testid={`pa-context-${ctx}`}
                  >
                    {cap(`pa.contexts.${ctx}.tab`)}
                  </button>
                ))}
              </div>

              <div className="crew-pa-flow" data-testid="pa-context-panel">
                <p className="crew-pa-event">{cap(`pa.contexts.${paContext}.event`)}</p>

                <div className="crew-pa-memory">
                  <BookmarkCheck size={14} strokeWidth={2} aria-hidden="true" />
                  <div>
                    <strong>{cap(`pa.contexts.${paContext}.memoryLabel`)}</strong>
                    <span>{cap(`pa.contexts.${paContext}.memoryBody`)}</span>
                  </div>
                </div>

                <div className="crew-pa-vault">
                  <Lock size={14} strokeWidth={2.1} aria-hidden="true" />
                  <span>{cap(`pa.contexts.${paContext}.vault`)}</span>
                </div>
              </div>
            </div>
          </article>

          {/* Card 3 · Right Half (Airy Lilac): Specialist Colleagues + Proactive Continuity Timeline */}
          <article className="crew-bento-card crew-bento-card--lilac" data-testid="bento-card-specialist">
            <div className="crew-bento-copy">
              <span className="crew-bento-eyebrow crew-bento-eyebrow--lilac">{cap('specialist.eyebrow')}</span>
              <h3>{cap('specialist.title')}</h3>
              <p>{cap('specialist.body')}</p>
            </div>

            <div className="crew-spec-scene">
              <div className="crew-spec-roster">
                <span>{cap('specialist.roster.dev')}</span>
                <span>{cap('specialist.roster.qa')}</span>
              </div>

              <ol className="crew-timeline">
                {(['memory', 'overnight', 'morning'] as const).map((step, idx) => (
                  <li key={step} className={`crew-timeline-step${idx === 2 ? ' is-ready' : ''}`}>
                    <div className="crew-timeline-dot" aria-hidden="true" />
                    <div className="crew-timeline-content">
                      <div className="crew-timeline-head">
                        <time>
                          <Clock3 size={12} strokeWidth={2} aria-hidden="true" />
                          {cap(`specialist.timeline.${step}.time`)}
                        </time>
                        <strong>{cap(`specialist.timeline.${step}.label`)}</strong>
                      </div>
                      <p>{cap(`specialist.timeline.${step}.detail`)}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          </article>

          {/* Card 4 · Full-width Architectural Card: Local Node Execution & Honest Boundaries */}
          <article className="crew-bento-card crew-bento-card--wide crew-bento-card--node" data-testid="bento-card-node">
            <div className="crew-bento-copy">
              <span className="crew-bento-eyebrow crew-bento-eyebrow--neutral">{cap('node.eyebrow')}</span>
              <h3>{cap('node.title')}</h3>
              <p>{cap('node.body')}</p>

              <ul className="crew-boundary-chips">
                <li>
                  <KeyRound size={14} strokeWidth={2} aria-hidden="true" />
                  <span>{cap('node.boundaries.byok')}</span>
                </li>
                <li>
                  <ShieldCheck size={14} strokeWidth={2} aria-hidden="true" />
                  <span>{cap('node.boundaries.confirm')}</span>
                </li>
                <li>
                  <Lock size={14} strokeWidth={2} aria-hidden="true" />
                  <span>{cap('node.boundaries.privacy')}</span>
                </li>
              </ul>
            </div>

            <div className="crew-node-console">
              <div className="crew-node-console-bar">
                <div className="crew-node-device">
                  <span className={`crew-node-led${nodeState === 'online' ? ' is-online' : ' is-offline'}`} aria-hidden="true" />
                  <Laptop size={15} strokeWidth={2} aria-hidden="true" />
                  <strong>{cap('node.consoleName')}</strong>
                </div>

                <div className="crew-node-switch" role="group" aria-label={cap('node.toggleAria')}>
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
              </div>

              <div className="crew-node-meta-strip">
                <div className="crew-node-path">
                  <span>{cap('node.workspaceLabel')}</span>
                  <code>{cap('node.workspacePath')}</code>
                </div>
                <div className="crew-node-tools">
                  <span><Terminal size={12} strokeWidth={2} aria-hidden="true" />{cap('node.tools.claude')}</span>
                  <span><Terminal size={12} strokeWidth={2} aria-hidden="true" />{cap('node.tools.codex')}</span>
                  <span><FolderGit2 size={12} strokeWidth={2} aria-hidden="true" />{cap('node.tools.branch')}</span>
                </div>
              </div>

              <div className={`crew-node-readout${nodeState === 'offline' ? ' is-offline' : ''}`} data-testid="node-status-box">
                <strong>{cap(nodeState === 'online' ? 'node.onlineLabel' : 'node.offlineLabel')}</strong>
                <p>{cap(nodeState === 'online' ? 'node.onlineDesc' : 'node.offlineDesc')}</p>
              </div>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}
