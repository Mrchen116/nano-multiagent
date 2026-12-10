import { useEffect, useState } from 'react';
import { Check, Lock, RotateCw, Laptop, Users, Zap } from 'lucide-react';
import { useTranslation } from '../../i18n';
import {
  AssistantPortrait,
  DeliverableThumb,
  DeskSceneVignette,
  ToolGlyph,
  type DeskSceneKind,
  type ToolBrand,
} from './showcase-illustrations';
import './hero-stage.css';

export type HeroStageMode = 'team' | 'solo';
type MachineKey = 'm1' | 'm2' | 'm3' | 'm4';

const MACHINE_KEYS: readonly MachineKey[] = ['m1', 'm2', 'm3', 'm4'];

const TEAM_DESKS: readonly {
  key: MachineKey;
  scene: DeskSceneKind;
  tools: readonly ToolBrand[];
}[] = [
  { key: 'm1', scene: 'sunny-mac', tools: ['codex', 'git'] },
  { key: 'm2', scene: 'geek-linux', tools: ['claude', 'git'] },
  { key: 'm3', scene: 'qa-lab', tools: ['playwright', 'antigravity'] },
  { key: 'm4', scene: 'night-mini', tools: ['claude'] },
];

const SOLO_DESKS: readonly {
  key: MachineKey;
  scene: DeskSceneKind;
  tools: readonly ToolBrand[];
}[] = [
  { key: 'm1', scene: 'coffee-mobile', tools: ['feishu', 'wechat'] },
  { key: 'm2', scene: 'geek-linux', tools: ['claude', 'git'] },
  { key: 'm3', scene: 'sunny-mac', tools: ['codex'] },
  { key: 'm4', scene: 'night-mini', tools: ['playwright'] },
];

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/** Playful clickable headline with dashed-underline cycling tokens + tilted sticker & peeking buddy. */
export function InteractiveHeroHeadline({
  mode,
  onModeChange,
}: {
  mode: HeroStageMode;
  onModeChange(mode: HeroStageMode): void;
}) {
  const { t } = useTranslation();
  const h = (key: string) => t(`crewdenHome.interactiveTitle.${key}`);

  const [whoIdx, setWhoIdx] = useState(0);
  const [teamIdx, setTeamIdx] = useState(0);

  // Keep headline token and Hero stage mode bidirectionally synchronized.
  useEffect(() => {
    setWhoIdx(prev => (mode === 'solo' ? 1 : prev === 1 ? 0 : prev));
  }, [mode]);

  const resolvedWhoIdx = mode === 'solo' ? 1 : whoIdx === 1 ? 0 : whoIdx;

  function cycleWho() {
    const next = (resolvedWhoIdx + 1) % 3;
    setWhoIdx(next);
    // Token index 1 ("你的 3 台电脑" / "your laptop & home server") previews Solo mode; 0 & 2 preview Team mode.
    onModeChange(next === 1 ? 'solo' : 'team');
  }

  function cycleTeam() {
    setTeamIdx(prev => (prev + 1) % 3);
  }

  return (
    <h1 id="home-title" className="crew-play-h1">
      <span className="crew-play-h1-line">
        <span>{h('prefix1')}</span>
        <button
          type="button"
          className="crew-token-btn crew-token-btn--mint"
          onClick={cycleWho}
          title={h('clickHint')}
          data-testid="hero-title-who-token"
        >
          {h(`who.${resolvedWhoIdx}`)}
        </button>
        {h('suffix1') ? <span>{h('suffix1')}</span> : null}
      </span>{' '}
      <br className="crew-hero-br" />
      <span className="crew-play-h1-line">
        <span>{h('prefix2')}</span>
        <button
          type="button"
          className="crew-token-btn crew-token-btn--amber"
          onClick={cycleTeam}
          title={h('clickHint')}
          data-testid="hero-title-team-token"
        >
          {h(`team.${teamIdx}`)}
        </button>
        {h('suffix2') ? <span className="crew-play-h1-tail">{h('suffix2')}</span> : null}
        {' '}
        <span className="crew-h1-sticker">
          <span className="crew-h1-sticker-buddy" aria-hidden="true">
            <AssistantPortrait personal variant={5} size={32} />
          </span>
          <span className="crew-h1-sticker-box">{h('sticker')}</span>
        </span>
      </span>
    </h1>
  );
}

/** Mira-inspired illustrated multi-desk live playground:
 *  4 colorful room vignettes -> flowing packet streams -> Crewden Hub with peeking buddies -> 3 tilted deliverables.
 */
export function HeroMultiMachineStage({
  mode: controlledMode,
  onModeChange,
}: {
  mode?: HeroStageMode;
  onModeChange?(mode: HeroStageMode): void;
} = {}) {
  const { t } = useTranslation();
  const h = (key: string) => t(`crewdenHome.heroStage.${key}`);

  const [internalMode, setInternalMode] = useState<HeroStageMode>('team');
  const mode = controlledMode ?? internalMode;

  const [selectedMachine, setSelectedMachine] = useState<MachineKey | null>(null);
  const [merged, setMerged] = useState(false);
  const [activeCount, setActiveCount] = useState<number>(4);
  const [replaySeed, setReplaySeed] = useState(0);

  useEffect(() => {
    if (replaySeed === 0) return undefined;
    if (prefersReducedMotion()) {
      setActiveCount(4);
      return undefined;
    }
    setActiveCount(1);
    const t1 = window.setTimeout(() => setActiveCount(2), 260);
    const t2 = window.setTimeout(() => setActiveCount(3), 520);
    const t3 = window.setTimeout(() => setActiveCount(4), 780);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.clearTimeout(t3);
    };
  }, [replaySeed]);

  function setMode(next: HeroStageMode) {
    if (next === mode) return;
    setInternalMode(next);
    onModeChange?.(next);
    setMerged(false);
    setSelectedMachine(null);
    setActiveCount(4);
  }

  function handleReplay() {
    setMerged(false);
    setSelectedMachine(null);
    setReplaySeed(s => s + 1);
  }

  const desks = mode === 'team' ? TEAM_DESKS : SOLO_DESKS;
  const deliverables = ['d1', 'd2', 'd3'] as const;
  const deliverableKinds = ['code', 'ui', 'qa'] as const;

  return (
    <div
      className="crew-playground"
      data-testid="hero-multi-machine-stage"
      data-mode={mode}
    >
      <div className="crew-playground-canvas">
        <div className="crew-playground-flow">
          {/* LEFT: 4 Illustrated Circular Desk Worlds (2x2 Staggered Cluster) */}
          <div className="crew-desk-cluster" role="group" aria-label={h('machinesAria')}>
            {desks.map((desk, idx) => {
              const mk = desk.key;
              const isFocused = selectedMachine === mk;
              const isSpawned = idx < activeCount;
              return (
                <button
                  key={`${mode}-${mk}`}
                  type="button"
                  className={`crew-desk-orb${isFocused ? ' is-focused' : ''}${!isSpawned ? ' is-spawning' : ''}`}
                  aria-pressed={isFocused}
                  onClick={() => setSelectedMachine(prev => (prev === mk ? null : mk))}
                  data-testid={`hero-machine-${mk}`}
                >
                  <div className="crew-desk-orb-art">
                    <DeskSceneVignette scene={desk.scene} size={78} />
                    {desk.scene !== 'coffee-mobile' && (
                      <span className="crew-desk-lock" title={h('localDiskBadge')}>
                        <Lock size={10} strokeWidth={2.5} aria-hidden="true" />
                      </span>
                    )}
                  </div>

                  <div className="crew-desk-pill">
                    <span className="crew-desk-tools" aria-hidden="true">
                      {desk.tools.map(brand => (
                        <ToolGlyph key={brand} brand={brand} size={13} />
                      ))}
                    </span>
                    <strong>{h(`modes.${mode}.machines.${mk}.name`)}</strong>
                  </div>
                </button>
              );
            })}
          </div>

          {/* STREAM 1: Animated Multi-Color Packet Streams -> Central Crewden Hub */}
          <div className="crew-stream-wires" aria-hidden="true">
            <svg viewBox="0 0 88 240" preserveAspectRatio="none">
              <path
                className={`crew-pstream crew-pstream--1${selectedMachine === 'm1' ? ' is-hot' : ''}`}
                d="M 0 46 C 42 46, 44 112, 88 116"
              />
              <path
                className={`crew-pstream crew-pstream--2${selectedMachine === 'm2' ? ' is-hot' : ''}`}
                d="M 0 92 C 36 92, 48 116, 88 120"
              />
              <path
                className={`crew-pstream crew-pstream--3${selectedMachine === 'm3' ? ' is-hot' : ''}`}
                d="M 0 154 C 36 154, 48 124, 88 124"
              />
              <path
                className={`crew-pstream crew-pstream--4${selectedMachine === 'm4' ? ' is-hot' : ''}`}
                d="M 0 198 C 42 198, 44 130, 88 128"
              />
            </svg>
          </div>

          {/* CENTER: Tactile Crewden Room Hub with Peeking Cartoon Buddies */}
          <div className="crew-hub-wrap">
            <div className="crew-hub-buddies" aria-hidden="true">
              <AssistantPortrait personal variant={0} size={38} />
              <AssistantPortrait personal={false} variant={2} size={38} />
              <AssistantPortrait personal={false} variant={7} size={38} />
            </div>

            <div className="crew-hub-box" data-testid="hero-room-panel">
              <div className="crew-hub-top">
                <span className="crew-hub-room">#{h(`modes.${mode}.windowTitle`)}</span>
                <span className="crew-hub-live">
                  <i aria-hidden="true" />
                  {h(`modes.${mode}.onlineMeta`)}
                </span>
              </div>

              <div className="crew-hub-prompt-bubble">
                <span className="crew-hub-you">{h('youBadge')}</span>
                <p>{h(`modes.${mode}.prompt`)}</p>
              </div>

              <div className="crew-hub-status-pill">
                <Zap size={13} strokeWidth={2.4} aria-hidden="true" />
                <span>
                  {selectedMachine
                    ? h(`modes.${mode}.machines.${selectedMachine}.done`)
                    : h(`modes.${mode}.bridgeBadge`)}
                </span>
              </div>

              <div className={`crew-hub-action${merged ? ' is-merged' : ''}`}>
                {!merged ? (
                  <button
                    type="button"
                    className="crew-hub-merge-btn"
                    onClick={() => setMerged(true)}
                    data-testid="hero-approve-btn"
                  >
                    <Zap size={14} strokeWidth={2.5} aria-hidden="true" />
                    <span>{h('mergeAction')}</span>
                  </button>
                ) : (
                  <div className="crew-hub-merged-row">
                    <span className="crew-hub-done-badge" data-testid="hero-approved-pill">
                      <Check size={14} strokeWidth={2.8} aria-hidden="true" />
                      {h('mergedState')}
                    </span>
                    <button
                      type="button"
                      className="crew-hub-reset-btn"
                      onClick={() => setMerged(false)}
                      data-testid="hero-reset-btn"
                    >
                      {h('resetAction')}
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* STREAM 2: Radiating Output Rays -> 3 Tilted Illustrated Deliverable Stickers */}
          <div className="crew-stream-wires crew-stream-wires--out" aria-hidden="true">
            <svg viewBox="0 0 64 240" preserveAspectRatio="none">
              <path className="crew-pstream crew-pstream--out1" d="M 0 116 C 28 116, 30 52, 64 52" />
              <path className="crew-pstream crew-pstream--out2" d="M 0 120 L 64 120" />
              <path className="crew-pstream crew-pstream--out3" d="M 0 124 C 28 124, 30 188, 64 188" />
            </svg>
          </div>

          {/* RIGHT: 3 Tilted Illustrated Deliverable Stickers */}
          <div className="crew-deliverables" aria-label={h('deliverablesAria')}>
            {deliverables.map((dk, idx) => (
              <div
                key={`${mode}-${dk}`}
                className={`crew-deliv-sticker crew-deliv-sticker--${idx + 1}${merged ? ' is-shipped' : ''}`}
              >
                <DeliverableThumb kind={deliverableKinds[idx]!} />
                <div className="crew-deliv-copy">
                  <strong>{h(`modes.${mode}.deliverables.${dk}.title`)}</strong>
                  <span>{h(`modes.${mode}.deliverables.${dk}.tag`)}</span>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Bottom Playful Mode Switch + Color Segment Throughput Bar + Replay */}
        <div className="crew-playground-bar">
          <div className="crew-play-switch" role="group" aria-label={h('modeAria')}>
            <button
              type="button"
              className={mode === 'team' ? 'is-active' : ''}
              aria-pressed={mode === 'team'}
              onClick={() => setMode('team')}
              data-testid="hero-mode-team"
            >
              <Users size={13} strokeWidth={2.3} aria-hidden="true" />
              <span>{h('modes.team.tab')}</span>
            </button>
            <button
              type="button"
              className={mode === 'solo' ? 'is-active' : ''}
              aria-pressed={mode === 'solo'}
              onClick={() => setMode('solo')}
              data-testid="hero-mode-solo"
            >
              <Laptop size={13} strokeWidth={2.3} aria-hidden="true" />
              <span>{h('modes.solo.tab')}</span>
            </button>
          </div>

          <div className="crew-throughput-meter" aria-label={h('equationAria')}>
            <div className="crew-meter-segments" aria-hidden="true">
              {MACHINE_KEYS.map((mk, idx) => (
                <i
                  key={mk}
                  className={`crew-meter-seg crew-meter-seg--${idx + 1}${idx < activeCount ? ' is-lit' : ''}`}
                />
              ))}
            </div>
            <strong>{h(`modes.${mode}.equationOutput`)}</strong>
          </div>

          <button
            type="button"
            className="crew-play-replay"
            onClick={handleReplay}
            title={h('replayAction')}
            aria-label={h('replayAction')}
            data-testid="hero-replay-btn"
          >
            <RotateCw size={13.5} strokeWidth={2.3} aria-hidden="true" />
            <span>{h('replayAction')}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
