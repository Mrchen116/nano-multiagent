import { AssistantIllustration as AssistantPortrait } from '../chat/components/avatar';

export { AssistantPortrait };

/** Greyed-out confused X-eyed buddy representing blank amnesia threads & legacy tools. */
export function DizzyBuddy({ size = 44 }: { size?: number }) {
  return (
    <svg
      className="crew-illus-buddy crew-illus-buddy--dizzy"
      width={size}
      height={size}
      viewBox="0 0 80 80"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M15 38C15 19 25 10 42 11c18 1 27 13 25 30-2 18-16 28-33 25C20 64 13 53 15 38Z"
        fill="#CBC8D8"
      />
      <g stroke="#565368" strokeWidth="3.2" strokeLinecap="round">
        <path d="M25 32l9 9M34 32l-9 9" />
        <path d="M46 32l9 9M55 32l-9 9" />
        <path d="M31 53c3-3 6 3 9 0s6 3 9 0" fill="none" strokeWidth="2.6" />
      </g>
    </svg>
  );
}

/** Frazzled human character juggling 6 noisy terminal windows. */
export function StressedHumanFace({ size = 54 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 80 80" fill="none" aria-hidden="true">
      <circle cx="40" cy="42" r="28" fill="#FFE0B2" stroke="#18171C" strokeWidth="2.5" />
      {/* Frazzled hair */}
      <path
        d="M18 28c3-10 14-16 24-15 11 1 19 7 21 16-6-4-14-5-22-4-9 1-16 0-23 3Z"
        fill="#2C2938"
      />
      {/* Sweat drop */}
      <path
        d="M64 21c0 4-3 7-5 7s-5-3-5-7c0-3 5-9 5-9s5 6 5 9Z"
        fill="#5BC0F8"
        stroke="#18171C"
        strokeWidth="1.8"
      />
      {/* Frantic spiral/wide eyes */}
      <circle cx="30" cy="42" r="5.5" fill="#FFFFFF" stroke="#18171C" strokeWidth="2" />
      <circle cx="50" cy="42" r="5.5" fill="#FFFFFF" stroke="#18171C" strokeWidth="2" />
      <circle cx="30" cy="42" r="2.2" fill="#18171C" />
      <circle cx="50" cy="42" r="2.2" fill="#18171C" />
      <path d="M24 34l9 3M56 34l-9 3" stroke="#18171C" strokeWidth="2.2" strokeLinecap="round" />
      {/* Wavy stressed mouth */}
      <path
        d="M30 56c3-3 6 3 10 0s7 3 10 0"
        stroke="#18171C"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Relaxed, smiling human character when AI teammates handle coordination. */
export function ChillHumanFace({ size = 54 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 80 80" fill="none" aria-hidden="true">
      <circle cx="40" cy="42" r="28" fill="#FFE7BA" stroke="#18171C" strokeWidth="2.5" />
      <path
        d="M17 30c3-11 13-17 24-16 11 0 19 6 22 16-7-4-15-6-23-5-8 0-16 2-23 5Z"
        fill="#2C2938"
      />
      {/* Happy curved eyes */}
      <path d="M25 41c2-3 7-3 9 0" stroke="#18171C" strokeWidth="2.6" strokeLinecap="round" />
      <path d="M46 41c2-3 7-3 9 0" stroke="#18171C" strokeWidth="2.6" strokeLinecap="round" />
      {/* Rosy cheeks */}
      <ellipse cx="24" cy="47" rx="4" ry="2.3" fill="#F59E8B" opacity="0.7" />
      <ellipse cx="56" cy="47" rx="4" ry="2.3" fill="#F59E8B" opacity="0.7" />
      {/* Relaxed smile */}
      <path d="M33 52q7 7 14 0" stroke="#18171C" strokeWidth="2.6" strokeLinecap="round" />
    </svg>
  );
}

export type DeskSceneKind = 'sunny-mac' | 'geek-linux' | 'qa-lab' | 'night-mini' | 'coffee-mobile';

/** Mira-inspired circular illustrated room/desk vignette starring Crewden's own cartoon buddies. */
export function DeskSceneVignette({ scene, size = 78 }: { scene: DeskSceneKind; size?: number }) {
  if (scene === 'sunny-mac') {
    return (
      <div className="crew-vignette crew-vignette--sunny" style={{ width: size, height: size }}>
        <svg viewBox="0 0 96 96" width={size} height={size} fill="none" aria-hidden="true">
          <circle cx="48" cy="48" r="45" fill="#FFF6D6" stroke="#E8C967" strokeWidth="3" />
          {/* Sunny window */}
          <rect x="54" y="15" width="22" height="24" rx="4" fill="#FFFDF5" stroke="#E5C45A" strokeWidth="1.6" />
          <circle cx="65" cy="25" r="5" fill="#F7C948" />
          {/* Desk */}
          <path d="M12 68h72v14c0 4-14 11-36 11S12 86 12 82V68Z" fill="#F2D492" />
          <line x1="10" y1="68" x2="86" y2="68" stroke="#18171C" strokeWidth="2.2" />
          {/* Sleek Laptop */}
          <rect x="44" y="45" width="28" height="19" rx="3" fill="#23212B" stroke="#18171C" strokeWidth="2" />
          <rect x="47" y="48" width="22" height="13" rx="1.5" fill="#FFF3B8" />
          <path d="M39 65h38l-3 3H42l-3-3Z" fill="#C9C6D6" stroke="#18171C" strokeWidth="1.6" />
        </svg>
        <span className="crew-vignette-buddy">
          <AssistantPortrait personal variant={5} size={Math.round(size * 0.54)} />
        </span>
      </div>
    );
  }

  if (scene === 'geek-linux') {
    return (
      <div className="crew-vignette crew-vignette--linux" style={{ width: size, height: size }}>
        <svg viewBox="0 0 96 96" width={size} height={size} fill="none" aria-hidden="true">
          <circle cx="48" cy="48" r="45" fill="#E9F2FE" stroke="#7FB2E5" strokeWidth="3" />
          {/* Dual dark code monitor */}
          <rect x="42" y="34" width="34" height="24" rx="3.5" fill="#1A1924" stroke="#18171C" strokeWidth="2" />
          <line x1="47" y1="41" x2="62" y2="41" stroke="#7EE2A8" strokeWidth="2.4" strokeLinecap="round" />
          <line x1="47" y1="47" x2="69" y2="47" stroke="#B69FF8" strokeWidth="2.4" strokeLinecap="round" />
          <line x1="47" y1="52" x2="57" y2="52" stroke="#7FC3FF" strokeWidth="2.4" strokeLinecap="round" />
          <path d="M56 58v9M49 67h14" stroke="#18171C" strokeWidth="2.2" strokeLinecap="round" />
          {/* Desk */}
          <path d="M12 68h72v14c0 4-14 11-36 11S12 86 12 82V68Z" fill="#C8DDF6" />
          <line x1="10" y1="68" x2="86" y2="68" stroke="#18171C" strokeWidth="2.2" />
        </svg>
        <span className="crew-vignette-buddy">
          <AssistantPortrait personal={false} variant={2} size={Math.round(size * 0.54)} />
        </span>
      </div>
    );
  }

  if (scene === 'qa-lab') {
    return (
      <div className="crew-vignette crew-vignette--qa" style={{ width: size, height: size }}>
        <svg viewBox="0 0 96 96" width={size} height={size} fill="none" aria-hidden="true">
          <circle cx="48" cy="48" r="45" fill="#E8F8F0" stroke="#76C59E" strokeWidth="3" />
          {/* Browser QA Window */}
          <rect x="43" y="33" width="33" height="25" rx="4" fill="#FFFFFF" stroke="#18171C" strokeWidth="2" />
          <line x1="43" y1="40" x2="76" y2="40" stroke="#18171C" strokeWidth="1.6" />
          <path d="M49 48l3 3 6-6" stroke="#1B8A52" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
          <line x1="61" y1="48" x2="70" y2="48" stroke="#76C59E" strokeWidth="2.4" strokeLinecap="round" />
          <path d="M12 68h72v14c0 4-14 11-36 11S12 86 12 82V68Z" fill="#BFEAD4" />
          <line x1="10" y1="68" x2="86" y2="68" stroke="#18171C" strokeWidth="2.2" />
        </svg>
        <span className="crew-vignette-buddy">
          <AssistantPortrait personal={false} variant={7} size={Math.round(size * 0.54)} />
        </span>
      </div>
    );
  }

  if (scene === 'coffee-mobile') {
    return (
      <div className="crew-vignette crew-vignette--mobile" style={{ width: size, height: size }}>
        <svg viewBox="0 0 96 96" width={size} height={size} fill="none" aria-hidden="true">
          <circle cx="48" cy="48" r="45" fill="#FFF0E8" stroke="#EA9D7A" strokeWidth="3" />
          {/* Tilted Smartphone */}
          <g transform="rotate(8 60 48)">
            <rect x="49" y="31" width="21" height="34" rx="4.5" fill="#1F1D28" stroke="#18171C" strokeWidth="2" />
            <rect x="52" y="35" width="15" height="25" rx="2" fill="#FFFDF8" />
            <rect x="54" y="39" width="11" height="7" rx="2" fill="#FFE484" />
            <rect x="54" y="49" width="9" height="6" rx="2" fill="#DCD2FA" />
          </g>
          <path d="M12 68h72v14c0 4-14 11-36 11S12 86 12 82V68Z" fill="#F8D2BF" />
          <line x1="10" y1="68" x2="86" y2="68" stroke="#18171C" strokeWidth="2.2" />
        </svg>
        <span className="crew-vignette-buddy">
          <AssistantPortrait personal variant={3} size={Math.round(size * 0.54)} />
        </span>
      </div>
    );
  }

  // night-mini: Cozy moonlit room + 24/7 Mac Mini
  return (
    <div className="crew-vignette crew-vignette--night" style={{ width: size, height: size }}>
      <svg viewBox="0 0 96 96" width={size} height={size} fill="none" aria-hidden="true">
        <circle cx="48" cy="48" r="45" fill="#231F38" stroke="#8C74E8" strokeWidth="3" />
        {/* Crescent Moon & Stars */}
        <path
          d="M66 18a9 9 0 1 0 9 12 7 7 0 0 1-9-12Z"
          fill="#FFE484"
        />
        <circle cx="26" cy="22" r="1.6" fill="#FFF4C2" />
        <circle cx="52" cy="20" r="1.4" fill="#D5C8FF" />
        {/* Mac Mini Chassis */}
        <rect x="44" y="54" width="32" height="11" rx="3.5" fill="#E6E4F0" stroke="#18171C" strokeWidth="2" />
        <circle cx="70" cy="59.5" r="2.2" fill="#32D583" />
        <path d="M12 68h72v14c0 4-14 11-36 11S12 86 12 82V68Z" fill="#352F52" />
        <line x1="10" y1="68" x2="86" y2="68" stroke="#9B86EE" strokeWidth="2" />
      </svg>
      <span className="crew-vignette-buddy">
        <AssistantPortrait personal variant={0} size={Math.round(size * 0.54)} />
      </span>
    </div>
  );
}

export type ToolBrand = 'claude' | 'codex' | 'antigravity' | 'playwright' | 'feishu' | 'wechat' | 'git';

/** Recognizable vector icons for coding agents & channels so users scan logos in 0.1s. */
export function ToolGlyph({ brand, size = 15 }: { brand: ToolBrand; size?: number }) {
  if (brand === 'claude') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="12" cy="12" r="3" fill="#D97757" />
        <g stroke="#D97757" strokeWidth="2.3" strokeLinecap="round">
          <line x1="12" y1="2.5" x2="12" y2="6.5" />
          <line x1="12" y1="17.5" x2="12" y2="21.5" />
          <line x1="2.5" y1="12" x2="6.5" y2="12" />
          <line x1="17.5" y1="12" x2="21.5" y2="12" />
          <line x1="5.3" y1="5.3" x2="8.2" y2="8.2" />
          <line x1="15.8" y1="15.8" x2="18.7" y2="18.7" />
          <line x1="18.7" y1="5.3" x2="15.8" y2="8.2" />
          <line x1="8.2" y1="15.8" x2="5.3" y2="18.7" />
        </g>
      </svg>
    );
  }
  if (brand === 'codex') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <polygon
          points="12,2.5 20.2,7.2 20.2,16.8 12,21.5 3.8,16.8 3.8,7.2"
          stroke="#10A37F"
          strokeWidth="2.2"
          fill="rgba(16, 163, 127, 0.14)"
        />
        <path d="M9 9.5L6.5 12 9 14.5M15 9.5l2.5 2.5-2.5 2.5" stroke="#10A37F" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (brand === 'antigravity') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M12 2.5c1.4 5.4 4.1 8.1 9.5 9.5-5.4 1.4-8.1 4.1-9.5 9.5-1.4-5.4-4.1-8.1-9.5-9.5 5.4-1.4 8.1-4.1 9.5-9.5Z"
          fill="#635BFF"
        />
      </svg>
    );
  }
  if (brand === 'feishu') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M4 6.5l9.5 2.2 6.5-4.2-3.5 13-7-4.3-3.5 3.3L4 6.5Z" fill="#2970FF" />
        <path d="M9.5 13.2l7-4.5-3 8.8-4-4.3Z" fill="#00D6B9" />
      </svg>
    );
  }
  if (brand === 'wechat') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <ellipse cx="9.5" cy="10" rx="6.5" ry="5.5" fill="#07C160" />
        <ellipse cx="15.5" cy="14.5" rx="5.5" ry="4.5" fill="#2BD97C" stroke="#FFFFFF" strokeWidth="1.2" />
        <circle cx="7.5" cy="9.5" r="1" fill="#FFFFFF" />
        <circle cx="11.5" cy="9.5" r="1" fill="#FFFFFF" />
      </svg>
    );
  }
  if (brand === 'git') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="7" cy="6" r="2.5" stroke="#F05032" strokeWidth="2.2" />
        <circle cx="7" cy="18" r="2.5" stroke="#F05032" strokeWidth="2.2" />
        <circle cx="17" cy="9" r="2.5" stroke="#F05032" strokeWidth="2.2" />
        <path d="M7 8.5v7M17 11.5c0 3-3 3.5-10 4" stroke="#F05032" strokeWidth="2.2" strokeLinecap="round" />
      </svg>
    );
  }
  // playwright / browser
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="3.5" stroke="#1E9E5A" strokeWidth="2.2" fill="rgba(30, 158, 90, 0.12)" />
      <path d="M8.5 12.5l2.5 2.5 5-5" stroke="#1E9E5A" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Illustrated mini-deliverable icon graphic for tilted right-hand Hero stickers. */
export function DeliverableThumb({ kind }: { kind: 'code' | 'ui' | 'qa' }) {
  if (kind === 'code') {
    return (
      <svg width="38" height="32" viewBox="0 0 38 32" fill="none" aria-hidden="true">
        <rect x="1" y="1" width="36" height="30" rx="7" fill="#191822" stroke="#18171C" strokeWidth="1.8" />
        <rect x="6" y="7" width="18" height="3.5" rx="1.7" fill="#5CE09B" />
        <rect x="6" y="14" width="25" height="3.5" rx="1.7" fill="#5CE09B" />
        <rect x="6" y="21" width="12" height="3.5" rx="1.7" fill="#FF8B8B" />
      </svg>
    );
  }
  if (kind === 'ui') {
    return (
      <svg width="38" height="32" viewBox="0 0 38 32" fill="none" aria-hidden="true">
        <rect x="1" y="1" width="36" height="30" rx="7" fill="#FFF7D6" stroke="#18171C" strokeWidth="1.8" />
        <rect x="6" y="6" width="26" height="6" rx="2" fill="#B69FF8" />
        <rect x="6" y="15" width="15" height="10" rx="2.5" fill="#FFFFFF" stroke="#18171C" strokeWidth="1.4" />
        <rect x="24" y="15" width="8" height="10" rx="2.5" fill="#F7C948" stroke="#18171C" strokeWidth="1.4" />
      </svg>
    );
  }
  return (
    <svg width="38" height="32" viewBox="0 0 38 32" fill="none" aria-hidden="true">
      <rect x="1" y="1" width="36" height="30" rx="7" fill="#E6F9EF" stroke="#18171C" strokeWidth="1.8" />
      <circle cx="19" cy="16" r="9.5" fill="#22A05B" />
      <path d="M14.5 16l3 3 6-6" stroke="#FFFFFF" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Illustrated Day-to-Night human window scene for Tab 3 (19:30 Sunset -> 23:15 Sleep zZz -> 08:30 Coffee). */
export function DayNightHumanScene({ stop }: { stop: 't1' | 't2' | 't3' }) {
  if (stop === 't1') {
    return (
      <svg className="crew-daynight-svg" viewBox="0 0 220 116" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="216" height="112" rx="16" fill="#FFEAD9" stroke="#18171C" strokeWidth="2" />
        {/* Setting sun */}
        <circle cx="174" cy="46" r="20" fill="#FF9E6D" />
        <path d="M4 84h212v28a14 14 0 0 1-14 2H18a14 14 0 0 1-14-14V84Z" fill="#F4C7A5" />
        <line x1="4" y1="84" x2="216" y2="84" stroke="#18171C" strokeWidth="2" />
        {/* Closed Laptop */}
        <rect x="52" y="75" width="88" height="8" rx="4" fill="#D5D2E2" stroke="#18171C" strokeWidth="2" />
        <rect x="58" y="70" width="76" height="6" rx="3" fill="#8C88A4" stroke="#18171C" strokeWidth="2" />
      </svg>
    );
  }
  if (stop === 't2') {
    return (
      <svg className="crew-daynight-svg" viewBox="0 0 220 116" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="216" height="112" rx="16" fill="#1F1B36" stroke="#18171C" strokeWidth="2" />
        {/* Moon & Stars */}
        <path d="M170 22a14 14 0 1 0 14 18 11 11 0 0 1-14-18Z" fill="#FFE484" />
        <circle cx="40" cy="28" r="2" fill="#FFF4C2" />
        <circle cx="76" cy="20" r="1.6" fill="#C9BCFF" />
        <circle cx="128" cy="30" r="2" fill="#FFF4C2" />
        {/* Floating z Z z */}
        <text x="72" y="84" fill="#B8A7FF" fontSize="18" fontWeight="800" fontFamily="Inter, sans-serif">z</text>
        <text x="94" y="68" fill="#DCD2FF" fontSize="24" fontWeight="800" fontFamily="Inter, sans-serif">Z</text>
        <text x="122" y="50" fill="#FFE484" fontSize="29" fontWeight="800" fontFamily="Inter, sans-serif">Z</text>
      </svg>
    );
  }
  return (
    <svg className="crew-daynight-svg" viewBox="0 0 220 116" fill="none" aria-hidden="true">
      <rect x="2" y="2" width="216" height="112" rx="16" fill="#FFF8DC" stroke="#18171C" strokeWidth="2" />
      <circle cx="178" cy="32" r="16" fill="#FFD447" />
      <line x1="4" y1="88" x2="216" y2="88" stroke="#18171C" strokeWidth="2" />
      {/* Coffee Mug */}
      <path d="M58 58h26v22a9 9 0 0 1-9 9h-8a9 9 0 0 1-9-9V58Z" fill="#FFFFFF" stroke="#18171C" strokeWidth="2.2" />
      <path d="M84 63h6a5 5 0 0 1 0 10h-6" stroke="#18171C" strokeWidth="2.2" />
      <path d="M66 50c0-4 3-5 3-9M76 50c0-4 3-5 3-9" stroke="#D99B52" strokeWidth="2" strokeLinecap="round" />
      {/* Glowing Phone with Check */}
      <rect x="114" y="38" width="32" height="50" rx="6" fill="#18171C" />
      <rect x="118" y="43" width="24" height="39" rx="3" fill="#E6F9EF" />
      <circle cx="130" cy="62" r="8" fill="#22A05B" />
      <path d="M126.5 62l2.4 2.5 4.8-5" stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
