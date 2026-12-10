import { useRef, useState, type KeyboardEvent } from 'react';
import {
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Lock,
  Sparkles,
} from 'lucide-react';
import { useTranslation } from '../../i18n';
import {
  AssistantPortrait,
  ChillHumanFace,
  DayNightHumanScene,
  DizzyBuddy,
  StressedHumanFace,
  ToolGlyph,
  type ToolBrand,
} from './showcase-illustrations';
import './feature-showcase.css';

export type ShowcaseTabId = 'calm' | 'memory' | 'relay' | 'native';
type PaneId = 'p1' | 'p2' | 'p3' | 'p4' | 'p5' | 'p6';
type ResolutionId = 'r1' | 'r2' | 'r3';
type PromptId = 'q1' | 'q2' | 'q3';
type TimeStopId = 't1' | 't2' | 't3';
type EngineId = 'claude' | 'codex' | 'antigravity';

const TAB_ORDER: readonly ShowcaseTabId[] = ['calm', 'memory', 'relay', 'native'];
const PANES: readonly { id: PaneId; mapsTo: ResolutionId }[] = [
  { id: 'p1', mapsTo: 'r1' },
  { id: 'p2', mapsTo: 'r1' },
  { id: 'p3', mapsTo: 'r2' },
  { id: 'p4', mapsTo: 'r2' },
  { id: 'p5', mapsTo: 'r3' },
  { id: 'p6', mapsTo: 'r3' },
];
const PROMPTS: readonly PromptId[] = ['q1', 'q2', 'q3'];
const TIME_STOPS: readonly TimeStopId[] = ['t1', 't2', 't3'];
const ENGINES: readonly { id: EngineId; brand: ToolBrand }[] = [
  { id: 'claude', brand: 'claude' },
  { id: 'codex', brand: 'codex' },
  { id: 'antigravity', brand: 'antigravity' },
];

/** Playful, character-driven 4-tab visual playground inspired by Mira's expanding tabs & tactile diagrams. */
export function FeatureShowcase() {
  const { t } = useTranslation();
  const cap = (key: string) => t(`crewdenHome.capabilities.${key}`);

  const [activeTab, setActiveTab] = useState<ShowcaseTabId>('calm');
  const [selectedPane, setSelectedPane] = useState<PaneId>('p2');
  const [merged, setMerged] = useState(false);
  const [activePrompt, setActivePrompt] = useState<PromptId>('q1');
  const [activeStop, setActiveStop] = useState<TimeStopId>('t2');
  const [activeEngine, setActiveEngine] = useState<EngineId>('claude');
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const activeIdx = TAB_ORDER.indexOf(activeTab);
  const highlightedResolution = PANES.find(p => p.id === selectedPane)?.mapsTo ?? 'r1';

  function stepTab(delta: number) {
    const nextIdx = (activeIdx + delta + TAB_ORDER.length) % TAB_ORDER.length;
    setActiveTab(TAB_ORDER[nextIdx]!);
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, idx: number) {
    let nextIdx: number | null = null;
    if (event.key === 'ArrowRight') {
      nextIdx = (idx + 1) % TAB_ORDER.length;
    } else if (event.key === 'ArrowLeft') {
      nextIdx = (idx - 1 + TAB_ORDER.length) % TAB_ORDER.length;
    } else if (event.key === 'Home') {
      nextIdx = 0;
    } else if (event.key === 'End') {
      nextIdx = TAB_ORDER.length - 1;
    }
    if (nextIdx === null) return;
    event.preventDefault();
    setActiveTab(TAB_ORDER[nextIdx]!);
    tabRefs.current[nextIdx]?.focus();
  }

  function advanceTimeStop() {
    const idx = TIME_STOPS.indexOf(activeStop);
    setActiveStop(TIME_STOPS[(idx + 1) % TIME_STOPS.length]!);
  }

  return (
    <section className="crew-band crew-band--white" id="capabilities" aria-labelledby="crew-capabilities-title">
      <div className="crew-shell">
        {/* Playful Heading with Tilted Highlight Box & Peeking Cartoon Buddies */}
        <div className="crew-toy-head">
          <h2 id="crew-capabilities-title">
            <span>{cap('titlePrefix')}</span>
            <span className="crew-toy-highlight">
              <span className="crew-toy-highlight-buddies" aria-hidden="true">
                <AssistantPortrait personal variant={1} size={34} />
                <AssistantPortrait personal={false} variant={4} size={34} />
              </span>
              <span className="crew-toy-highlight-box">{cap('titleHighlight')}</span>
            </span>
            <span>{cap('titleSuffix')}</span>
          </h2>
        </div>

        {/* Mira-Style Expanding Tactile Pill Tabs (Active Tab Expands Into Full Punchline!) */}
        <div className="crew-exp-tabs" role="tablist" aria-label={cap('tablistAria')}>
          {TAB_ORDER.map((tabId, idx) => {
            const selected = activeTab === tabId;
            return (
              <button
                key={tabId}
                ref={el => {
                  tabRefs.current[idx] = el;
                }}
                type="button"
                role="tab"
                id={`showcase-tab-${tabId}`}
                aria-selected={selected}
                aria-controls={`showcase-panel-${tabId}`}
                tabIndex={selected ? 0 : -1}
                className={`crew-exp-tab${selected ? ' is-active' : ''}`}
                onClick={() => setActiveTab(tabId)}
                onKeyDown={e => handleTabKeyDown(e, idx)}
                data-testid={`showcase-tab-${tabId}`}
              >
                {selected ? (
                  <span className="crew-exp-tab-claim">{cap(`tabs.${tabId}.expandedTab`)}</span>
                ) : (
                  <span>{cap(`tabs.${tabId}.label`)}</span>
                )}
              </button>
            );
          })}
        </div>

        <p className="crew-toy-subline">{cap(`tabs.${activeTab}.subline`)}</p>

        {/* Dot-Grid Visual Toy Stage Flanked by < and > Slide Arrows */}
        <div className="crew-toy-carousel">
          <button
            type="button"
            className="crew-toy-nav crew-toy-nav--prev"
            onClick={() => stepTab(-1)}
            aria-label={cap('prevTabAria')}
          >
            <ChevronLeft size={18} strokeWidth={2.4} aria-hidden="true" />
          </button>

          <div
            className={`crew-toy-canvas crew-toy-canvas--${activeTab}`}
            role="tabpanel"
            id={`showcase-panel-${activeTab}`}
            aria-labelledby={`showcase-tab-${activeTab}`}
            data-testid={`showcase-panel-${activeTab}`}
          >
            {/* ==============================================================
                TAB 1 · 6 Nagging Terminals Choking You vs. 3 AI Buddies Self-Coordinating
                ============================================================== */}
            {activeTab === 'calm' && (
              <div className="crew-calm-toy" data-testid="calm-contrast-stage">
                {/* LEFT: Stressed Human Surrounded by 6 Nagging Red/Amber Popups */}
                <div className="crew-calm-old">
                  <div className="crew-toy-card-head">
                    <span className="crew-pill-bad">{cap('tabs.calm.beforeTag')}</span>
                    <strong className="crew-metric-bad">{cap('tabs.calm.beforeMetric')}</strong>
                  </div>

                  <div className="crew-bottleneck-hub">
                    <div className="crew-nag-column">
                      {PANES.slice(0, 3).map(({ id }) => (
                        <button
                          key={id}
                          type="button"
                          className={`crew-nag-chip${selectedPane === id ? ' is-selected' : ''}`}
                          aria-pressed={selectedPane === id}
                          onClick={() => setSelectedPane(id)}
                          data-testid={`calm-pane-${id}`}
                        >
                          <span>{cap(`tabs.calm.panes.${id}.alert`)}</span>
                          <i aria-hidden="true">→</i>
                        </button>
                      ))}
                    </div>

                    <div className="crew-human-bottleneck">
                      <StressedHumanFace size={58} />
                      <span>{cap('tabs.calm.stressedYou')}</span>
                    </div>

                    <div className="crew-nag-column">
                      {PANES.slice(3, 6).map(({ id }) => (
                        <button
                          key={id}
                          type="button"
                          className={`crew-nag-chip${selectedPane === id ? ' is-selected' : ''}`}
                          aria-pressed={selectedPane === id}
                          onClick={() => setSelectedPane(id)}
                          data-testid={`calm-pane-${id}`}
                        >
                          <i aria-hidden="true">←</i>
                          <span>{cap(`tabs.calm.panes.${id}.alert`)}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* RIGHT: 3 Cute Crewden AI Buddies Coordinating -> Relaxed You Taps Once */}
                <div className="crew-calm-new" data-testid="calm-surface-view">
                  <div className="crew-toy-card-head">
                    <span className="crew-pill-good">{cap('tabs.calm.afterTag')}</span>
                    <strong className="crew-metric-good">{cap('tabs.calm.afterMetric')}</strong>
                  </div>

                  <div className="crew-trio-flow">
                    <div className="crew-trio-loop">
                      <div className="crew-trio-avatars" aria-hidden="true">
                        <span className="crew-trio-node">
                          <AssistantPortrait personal={false} variant={2} size={42} />
                          <small>Claude</small>
                        </span>
                        <span className="crew-trio-arrow">⇄</span>
                        <span className="crew-trio-node">
                          <AssistantPortrait personal={false} variant={5} size={42} />
                          <small>Codex</small>
                        </span>
                        <span className="crew-trio-arrow">⇄</span>
                        <span className="crew-trio-node">
                          <AssistantPortrait personal={false} variant={7} size={42} />
                          <small>QA</small>
                        </span>
                      </div>

                      <div className="crew-trio-resolutions">
                        {(['r1', 'r2', 'r3'] as const).map(rid => (
                          <div
                            key={rid}
                            className={`crew-res-pill${highlightedResolution === rid ? ' is-linked' : ''}`}
                            data-testid={`calm-resolution-${rid}`}
                          >
                            <Check size={13} strokeWidth={2.8} aria-hidden="true" />
                            <span>{cap(`tabs.calm.resolutions.${rid}`)}</span>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="crew-chill-payoff">
                      <ChillHumanFace size={54} />
                      <span className="crew-chill-status" data-testid="collab-status-chip">
                        {cap(merged ? 'tabs.calm.statusDone' : 'tabs.calm.statusReady')}
                      </span>

                      {!merged ? (
                        <button
                          type="button"
                          className="crew-bouncy-btn"
                          onClick={() => setMerged(true)}
                          data-testid="collab-approve-btn"
                        >
                          <Sparkles size={13} strokeWidth={2.4} aria-hidden="true" />
                          <span>{cap('tabs.calm.mergeAction')}</span>
                        </button>
                      ) : (
                        <div className="crew-chill-done">
                          <strong>{cap('tabs.calm.mergedState')}</strong>
                          <button
                            type="button"
                            className="crew-mini-reset"
                            onClick={() => setMerged(false)}
                            data-testid="collab-reset-btn"
                          >
                            {cap('tabs.calm.resetAction')}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* ==============================================================
                TAB 2 · Colorful Stacked Memory Bricks vs. Hollow Wiped Slots + Dizzy X-Eyed Blob
                ============================================================== */}
            {activeTab === 'memory' && (
              <div className="crew-mem-toy" data-testid="memory-canvas" data-prompt={activePrompt}>
                <div className="crew-prompt-bar" role="group" aria-label={cap('tabs.memory.pickerAria')}>
                  <span className="crew-prompt-tag">{cap('tabs.memory.pickerLabel')}</span>
                  {PROMPTS.map(pid => (
                    <button
                      key={pid}
                      type="button"
                      className={`crew-bubble-chip${activePrompt === pid ? ' is-active' : ''}`}
                      aria-pressed={activePrompt === pid}
                      onClick={() => setActivePrompt(pid)}
                      data-testid={`memory-prompt-${pid}`}
                    >
                      {cap(`tabs.memory.prompts.${pid}.input`)}
                    </button>
                  ))}
                </div>

                <div className="crew-mem-compare">
                  {/* CREWDEN: Happy Buddy + Lit-Up Memory Bricks */}
                  <div className="crew-mem-good" data-testid="memory-recall-result">
                    <div className="crew-mem-actor">
                      <AssistantPortrait personal variant={0} size={42} />
                      <strong>{cap('tabs.memory.afterTag')}</strong>
                      <span className="crew-pill-good">{cap('tabs.memory.autoRecall')}</span>
                    </div>

                    <div className="crew-brick-grid">
                      <div className="crew-mem-brick crew-mem-brick--lilac">
                        <i aria-hidden="true" />
                        <strong>{cap(`tabs.memory.prompts.${activePrompt}.brick1Title`)}</strong>
                        <span>{cap(`tabs.memory.prompts.${activePrompt}.pin1`)}</span>
                      </div>
                      <div className="crew-mem-brick crew-mem-brick--mint">
                        <i aria-hidden="true" />
                        <strong>{cap(`tabs.memory.prompts.${activePrompt}.brick2Title`)}</strong>
                        <span>{cap(`tabs.memory.prompts.${activePrompt}.pin2`)}</span>
                      </div>
                    </div>

                    <div className="crew-mem-outcome crew-mem-outcome--win">
                      <span>✓</span>
                      <strong>{cap(`tabs.memory.prompts.${activePrompt}.winResult`)}</strong>
                    </div>
                  </div>

                  {/* OLD BLANK THREAD: Dizzy X-Eyed Grey Buddy + Hollow Empty Dashed Slots */}
                  <div className="crew-mem-bad" data-testid="memory-amnesia-result">
                    <div className="crew-mem-actor">
                      <DizzyBuddy size={42} />
                      <strong>{cap('tabs.memory.beforeTag')}</strong>
                      <span className="crew-pill-muted">{cap('tabs.memory.zeroContext')}</span>
                    </div>

                    <div className="crew-brick-grid">
                      <div className="crew-ghost-slot">
                        <strong>{cap(`tabs.memory.prompts.${activePrompt}.brick1Title`)}</strong>
                        <span>{cap('tabs.memory.missingLabel')}</span>
                      </div>
                      <div className="crew-ghost-slot">
                        <strong>{cap(`tabs.memory.prompts.${activePrompt}.brick2Title`)}</strong>
                        <span>{cap('tabs.memory.missingLabel')}</span>
                      </div>
                    </div>

                    <div className="crew-mem-outcome crew-mem-outcome--fail">
                      <span>✕</span>
                      <strong>{cap(`tabs.memory.prompts.${activePrompt}.failTitle`)}</strong>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* ==============================================================
                TAB 3 · Illustrated Sunset/Sleep zZz/Coffee Scene vs. 2 AI Buddies Catching Bugs Overnight
                ============================================================== */}
            {activeTab === 'relay' && (
              <div className="crew-relay-toy" data-testid="relay-canvas" data-stop={activeStop}>
                <div className="crew-time-bar">
                  <div className="crew-time-pills" role="group" aria-label={cap('tabs.relay.trackAria')}>
                    {TIME_STOPS.map(tid => (
                      <button
                        key={tid}
                        type="button"
                        className={`crew-time-pill${activeStop === tid ? ' is-active' : ''}`}
                        aria-pressed={activeStop === tid}
                        onClick={() => setActiveStop(tid)}
                        data-testid={`relay-stop-${tid}`}
                      >
                        <time>{cap(`tabs.relay.stops.${tid}.time`)}</time>
                        <span>{cap(`tabs.relay.stops.${tid}.label`)}</span>
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    className="crew-time-next"
                    onClick={advanceTimeStop}
                    data-testid="relay-next-btn"
                  >
                    <span>{cap('tabs.relay.nextAction')}</span>
                    <ArrowRight size={13} strokeWidth={2.4} aria-hidden="true" />
                  </button>
                </div>

                <div className="crew-relay-split">
                  {/* LEFT: Illustrated Human Window (Sunset Closed Laptop -> Night zZz -> Morning Coffee) */}
                  <div className="crew-human-scene-card">
                    <span className="crew-scene-badge">{cap('tabs.relay.humanSideTag')}</span>
                    <DayNightHumanScene stop={activeStop} />
                    <div className="crew-human-scene-caption">
                      <strong>{cap(`tabs.relay.stops.${activeStop}.humanState`)}</strong>
                      <span>{cap(`tabs.relay.stops.${activeStop}.humanBadge`)}</span>
                    </div>
                  </div>

                  {/* RIGHT: 2 Energetic Crewden Buddies Relaying Work on Always-On Machines */}
                  <div className="crew-night-crew-card" data-testid="relay-machine-proof">
                    <div className="crew-toy-card-head">
                      <span className="crew-pill-good">{cap('tabs.relay.machineSideTag')}</span>
                      <span className="crew-always-on-dot">
                        <i aria-hidden="true" />
                        24/7
                      </span>
                    </div>

                    <div className="crew-buddy-relay-stage">
                      <div className="crew-relay-actor">
                        <AssistantPortrait personal={false} variant={2} size={50} />
                        <span className="crew-relay-tool">
                          <ToolGlyph brand="claude" size={12} />
                          Linux
                        </span>
                      </div>

                      <div className="crew-relay-action-pill">
                        <strong>{cap(`tabs.relay.stops.${activeStop}.badge`)}</strong>
                        <span aria-hidden="true">══▶</span>
                      </div>

                      <div className="crew-relay-actor">
                        <AssistantPortrait
                          personal={activeStop === 't3'}
                          variant={activeStop === 't3' ? 5 : 7}
                          size={50}
                        />
                        <span className="crew-relay-tool">
                          <ToolGlyph brand={activeStop === 't3' ? 'feishu' : 'playwright'} size={12} />
                          {activeStop === 't3' ? 'Phone' : 'Mac Mini'}
                        </span>
                      </div>
                    </div>

                    <div className="crew-relay-result-box">
                      <strong>{cap(`tabs.relay.stops.${activeStop}.machineTitle`)}</strong>
                      <code>{cap(`tabs.relay.stops.${activeStop}.outcome`)}</code>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* ==============================================================
                TAB 4 · Existing Plans & Skills -> Peeking Buddy Native Hub -> Trusted 3D CLI Keycaps
                ============================================================== */}
            {activeTab === 'native' && (
              <div className="crew-native-toy" data-testid="native-canvas" data-engine={activeEngine}>
                {/* LEFT: Your Existing Coding Plans, Local Skills & Private Repos */}
                <div className="crew-own-stack">
                  <span className="crew-pill-good">{cap('tabs.native.ownTag')}</span>
                  <div className="crew-own-row is-highlighted">
                    <span>{cap('tabs.native.item1Label')}</span>
                    <strong>{cap(`tabs.native.engines.${activeEngine}.plan`)}</strong>
                  </div>
                  <div className="crew-own-row">
                    <span>{cap('tabs.native.item2Label')}</span>
                    <strong>{cap('tabs.native.item2Value')}</strong>
                  </div>
                  <div className="crew-own-row">
                    <span>{cap('tabs.native.item3Label')}</span>
                    <strong>{cap('tabs.native.item3Value')}</strong>
                  </div>
                </div>

                {/* CENTER: Peeking Crewden Buddy + 100% Native Full-Power Hub */}
                <div className="crew-zero-hub">
                  <div className="crew-zero-buddy" aria-hidden="true">
                    <AssistantPortrait personal variant={5} size={46} />
                  </div>
                  <div className="crew-zero-card">
                    <strong>{cap('tabs.native.hubTitle')}</strong>
                    <span>
                      <Lock size={11.5} strokeWidth={2.5} aria-hidden="true" />
                      {cap('tabs.native.localTag')}
                    </span>
                  </div>
                </div>

                {/* RIGHT: Tactile 3D Keycaps for Trusted Local CLI Engines & Channels */}
                <div className="crew-keycap-zone">
                  <div className="crew-keycap-group">
                    <span className="crew-keycap-heading">{cap('tabs.native.pickerAria')}</span>
                    <div className="crew-keycap-row" role="group" aria-label={cap('tabs.native.pickerAria')}>
                      {ENGINES.map(({ id, brand }) => (
                        <button
                          key={id}
                          type="button"
                          className={`crew-keycap${activeEngine === id ? ' is-pressed' : ''}`}
                          aria-pressed={activeEngine === id}
                          onClick={() => setActiveEngine(id)}
                          data-testid={`native-engine-${id}`}
                        >
                          <ToolGlyph brand={brand} size={16} />
                          <span>{cap(`tabs.native.engines.${id}.name`)}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="crew-keycap-channels" aria-hidden="true">
                    <span className="crew-mini-key"><ToolGlyph brand="feishu" size={14} />Feishu</span>
                    <span className="crew-mini-key"><ToolGlyph brand="wechat" size={14} />WeChat</span>
                    <span className="crew-mini-key"><ToolGlyph brand="git" size={14} />Local Git</span>
                    <span className="crew-mini-key"><ToolGlyph brand="playwright" size={14} />Browser</span>
                  </div>

                  <div className="crew-keycap-terminal" data-testid="native-command-bar">
                    <code>{cap(`tabs.native.engines.${activeEngine}.cmd`)}</code>
                  </div>
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            className="crew-toy-nav crew-toy-nav--next"
            onClick={() => stepTab(1)}
            aria-label={cap('nextTabAria')}
          >
            <ChevronRight size={18} strokeWidth={2.4} aria-hidden="true" />
          </button>
        </div>

        {/* Playful 4-Chip Guarantee Strip */}
        <ul className="crew-toy-footline" data-testid="zero-migration-trust-strip" aria-label={cap('trustStrip.aria')}>
          <li>{cap('trustStrip.native')}</li>
          <li>{cap('trustStrip.local')}</li>
          <li>{cap('trustStrip.byok')}</li>
          <li>{cap('trustStrip.control')}</li>
        </ul>
      </div>
    </section>
  );
}
