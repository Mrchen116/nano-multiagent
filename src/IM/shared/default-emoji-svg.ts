/**
 * Single visual source of truth for Crewden's 64 built-in inline emojis (viewBox 0 0 64 64)
 * and 24 Crewden Buddies official stickers (viewBox 0 0 160 160).
 *
 * Visual language matches Crewden's "活泼亲和" brand (see `assistant-portrait.tsx`,
 * `portrait-palette.json`, and `showcase-illustrations.tsx`): soft pastel fills, warm
 * butter yellow, rosy cheeks, and friendly rounded `#18171C` / palette ink strokes.
 */

const FACE_BASE = (fill = '#FFE17D', stroke = '#18171C') =>
  `<circle cx="32" cy="32" r="27" fill="${fill}" stroke="${stroke}" stroke-width="2.6"/>` +
  `<path d="M18 16c4-4 10-6 16-5" stroke="#FFFDF4" stroke-width="2.6" stroke-linecap="round" opacity="0.7"/>`;

const CHEEKS =
  `<ellipse cx="17.5" cy="37.5" rx="4.2" ry="2.4" fill="#F59E8B" opacity="0.72"/>` +
  `<ellipse cx="46.5" cy="37.5" rx="4.2" ry="2.4" fill="#F59E8B" opacity="0.72"/>`;

export const INLINE_EMOJI_SVG_INNER: Readonly<Record<string, string>> = {
  // ── Emotion & Daily (18) ──────────────────────────────────────────────────
  smile:
    FACE_BASE() +
    CHEEKS +
    `<circle cx="23" cy="28" r="3" fill="#18171C"/>` +
    `<circle cx="41" cy="28" r="3" fill="#18171C"/>` +
    `<circle cx="24" cy="27" r="1" fill="#FFF"/>` +
    `<circle cx="42" cy="27" r="1" fill="#FFF"/>` +
    `<path d="M22 39c3 6 17 6 20 0" stroke="#18171C" stroke-width="2.8" stroke-linecap="round" fill="none"/>`,

  grin:
    FACE_BASE() +
    CHEEKS +
    `<path d="M17 28c2-4 7-4 9 0" stroke="#18171C" stroke-width="2.8" stroke-linecap="round" fill="none"/>` +
    `<path d="M38 28c2-4 7-4 9 0" stroke="#18171C" stroke-width="2.8" stroke-linecap="round" fill="none"/>` +
    `<path d="M18 36h28c-1 11-9 15-14 15s-13-4-14-15Z" fill="#E85D75" stroke="#18171C" stroke-width="2.5" stroke-linejoin="round"/>` +
    `<path d="M20 36h24v4.5H20Z" fill="#FFFDF8"/>`,

  joy:
    FACE_BASE() +
    `<path d="M17 27c2-4 7-4 9 0" stroke="#18171C" stroke-width="2.8" stroke-linecap="round" fill="none"/>` +
    `<path d="M38 27c2-4 7-4 9 0" stroke="#18171C" stroke-width="2.8" stroke-linecap="round" fill="none"/>` +
    `<path d="M19 36h26c-1 10-8 14-13 14s-12-4-13-14Z" fill="#E85D75" stroke="#18171C" stroke-width="2.4" stroke-linejoin="round"/>` +
    `<path d="M14 31c-4 3-7 8-5 11 2 2 6 0 7-4l1-5-3-2Z" fill="#70C6FF" stroke="#18171C" stroke-width="1.9" stroke-linejoin="round"/>` +
    `<path d="M50 31c4 3 7 8 5 11-2 2-6 0-7-4l-1-5 3-2Z" fill="#70C6FF" stroke="#18171C" stroke-width="1.9" stroke-linejoin="round"/>`,

  chuckle:
    FACE_BASE() +
    CHEEKS +
    `<path d="M18 27c2-3.5 6.5-3.5 8.5 0" stroke="#18171C" stroke-width="2.7" stroke-linecap="round" fill="none"/>` +
    `<path d="M37.5 27c2-3.5 6.5-3.5 8.5 0" stroke="#18171C" stroke-width="2.7" stroke-linecap="round" fill="none"/>` +
    `<path d="M26 39c3 4 9 4 12 0" stroke="#18171C" stroke-width="2.4" stroke-linecap="round" fill="none"/>` +
    `<path d="M36 42c1-5 7-7 11-4 3 2 3 8-1 11-4 3-11 2-11-3 0-2 1-3 1-4Z" fill="#FFD166" stroke="#18171C" stroke-width="2.3" stroke-linejoin="round"/>` +
    `<path d="M40 42l3 3" stroke="#18171C" stroke-width="1.8" stroke-linecap="round"/>`,

  doge:
    `<path d="M14 25L18 9l10 9c3-1 6-1 8 0l10-9 4 16c4 5 5 12 3 18-3 10-12 15-21 15S14 53 11 43c-2-6-1-13 3-18Z" fill="#F2BE68" stroke="#18171C" stroke-width="2.5" stroke-linejoin="round"/>` +
    `<path d="M18 14l4 7-6 1Z" fill="#F5A38C"/>` +
    `<path d="M46 14l-4 7 6 1Z" fill="#F5A38C"/>` +
    `<ellipse cx="32" cy="43" rx="15" ry="11" fill="#FFF4D8"/>` +
    `<ellipse cx="23" cy="31" rx="5.5" ry="4" fill="#FFFDF8" stroke="#18171C" stroke-width="2"/>` +
    `<ellipse cx="41" cy="31" rx="5.5" ry="4" fill="#FFFDF8" stroke="#18171C" stroke-width="2"/>` +
    `<circle cx="25.5" cy="31" r="2.2" fill="#18171C"/>` +
    `<circle cx="43.5" cy="31" r="2.2" fill="#18171C"/>` +
    `<ellipse cx="32" cy="39" rx="3.8" ry="2.6" fill="#2B2528"/>` +
    `<path d="M25 45c4 3 10 3 14-1" stroke="#18171C" stroke-width="2.3" stroke-linecap="round" fill="none"/>` +
    `<ellipse cx="16" cy="39" rx="3.4" ry="2" fill="#F59E8B" opacity="0.65"/>`,

  facepalm:
    FACE_BASE() +
    `<path d="M38 27c2-3.5 6.5-3.5 8.5 0" stroke="#18171C" stroke-width="2.6" stroke-linecap="round" fill="none"/>` +
    `<path d="M49 32c3 2.5 5 6.5 3.5 9-1.5 1.8-4.5.3-5.2-3l-.3-4.5 2-1.5Z" fill="#70C6FF" stroke="#18171C" stroke-width="1.8" stroke-linejoin="round"/>` +
    `<path d="M27 42c4 4.5 11 4 14-1" stroke="#18171C" stroke-width="2.5" stroke-linecap="round" fill="none"/>` +
    `<path d="M14 23c2-2 5-1 6 2l2-3c2-2 5-1 5 2l2-1c2-1 4.5 1 4.5 3.5l-1 13c-.5 5-5 8.5-10 8-5.5-.5-9.5-5-9-11l.5-13.5Z" fill="#FFD166" stroke="#18171C" stroke-width="2.4" stroke-linejoin="round"/>` +
    `<path d="M19 25v11M24 24v12M29 26v10" stroke="#18171C" stroke-width="1.8" stroke-linecap="round"/>`,

  thinking:
    FACE_BASE() +
    `<path d="M17 23c3-2 7-2 9 0" stroke="#18171C" stroke-width="2.2" stroke-linecap="round"/>` +
    `<path d="M38 25c3-1.5 7-1 9 1" stroke="#18171C" stroke-width="2.2" stroke-linecap="round"/>` +
    `<circle cx="22.5" cy="30" r="2.8" fill="#18171C"/>` +
    `<circle cx="42" cy="31" r="2.8" fill="#18171C"/>` +
    `<path d="M27 41c3-1.5 7-1.5 10 0" stroke="#18171C" stroke-width="2.5" stroke-linecap="round" fill="none"/>` +
    `<path d="M18 47l5-4c2-1.5 4.5-.5 4.5 1.8V48h8c2.2 0 3.5 1.6 3.2 3.5-.3 2-2 3.2-4.2 3.2H22c-3 0-5.2-2.2-5.2-5 0-1.1.4-2 1.2-2.7Z" fill="#FFD166" stroke="#18171C" stroke-width="2.3" stroke-linejoin="round"/>`,

  confused:
    FACE_BASE('#FFE599') +
    `<path d="M18 24l8 2" stroke="#18171C" stroke-width="2.3" stroke-linecap="round"/>` +
    `<path d="M38 26l8-3" stroke="#18171C" stroke-width="2.3" stroke-linecap="round"/>` +
    `<circle cx="22" cy="32" r="2.8" fill="#18171C"/>` +
    `<circle cx="42" cy="32" r="2.8" fill="#18171C"/>` +
    `<path d="M25 44c2.5-2.5 5 2 7.5 0s5 2 7.5 0" stroke="#18171C" stroke-width="2.5" stroke-linecap="round" fill="none"/>` +
    `<path d="M51 11c3.5 0 6 2 6 4.8 0 2.2-1.5 3.4-3.2 4.3-1 .5-1.3 1-1.3 2" stroke="#7A5AF8" stroke-width="2.8" stroke-linecap="round" fill="none"/>` +
    `<circle cx="52.5" cy="26.5" r="1.7" fill="#7A5AF8"/>`,

  surprised:
    FACE_BASE() +
    CHEEKS +
    `<circle cx="22.5" cy="27.5" r="5" fill="#FFFDF8" stroke="#18171C" stroke-width="2.2"/>` +
    `<circle cx="41.5" cy="27.5" r="5" fill="#FFFDF8" stroke="#18171C" stroke-width="2.2"/>` +
    `<circle cx="22.5" cy="27.5" r="2.2" fill="#18171C"/>` +
    `<circle cx="41.5" cy="27.5" r="2.2" fill="#18171C"/>` +
    `<ellipse cx="32" cy="43.5" rx="5.5" ry="7" fill="#E85D75" stroke="#18171C" stroke-width="2.4"/>`,

  sweat:
    FACE_BASE() +
    `<path d="M18 29c2-3 6-3 8 0" stroke="#18171C" stroke-width="2.6" stroke-linecap="round" fill="none"/>` +
    `<path d="M38 29c2-3 6-3 8 0" stroke="#18171C" stroke-width="2.6" stroke-linecap="round" fill="none"/>` +
    `<path d="M23 42c5 3 13 3 18 0" stroke="#18171C" stroke-width="2.5" stroke-linecap="round" fill="none"/>` +
    `<path d="M51 12c0 0 6 7.5 6 11.5a6 6 0 0 1-12 0c0-4 6-11.5 6-11.5Z" fill="#70C6FF" stroke="#18171C" stroke-width="2.2" stroke-linejoin="round"/>` +
    `<path d="M49 23c0 2 1 3 2.5 3.2" stroke="#FFF" stroke-width="1.6" stroke-linecap="round"/>`,

  cracked:
    FACE_BASE('#E5DEFA') +
    `<path d="M35 5l-5 13 6 4-7 14 5 5-4 17" stroke="#18171C" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" fill="none"/>` +
    `<circle cx="20.5" cy="29" r="3" fill="#18171C"/>` +
    `<circle cx="44" cy="31" r="3" fill="#18171C"/>` +
    `<path d="M20 44c3-2 6 2 9 0" stroke="#18171C" stroke-width="2.4" stroke-linecap="round" fill="none"/>` +
    `<path d="M38 45c3-2 6 2 8 0" stroke="#18171C" stroke-width="2.4" stroke-linecap="round" fill="none"/>`,

  pout:
    FACE_BASE('#FFE4A0') +
    CHEEKS +
    `<circle cx="22.5" cy="29.5" r="5" fill="#18171C"/>` +
    `<circle cx="41.5" cy="29.5" r="5" fill="#18171C"/>` +
    `<circle cx="24" cy="27.5" r="2" fill="#FFF"/>` +
    `<circle cx="43" cy="27.5" r="2" fill="#FFF"/>` +
    `<circle cx="20.5" cy="31.5" r="1.1" fill="#A5DCFF"/>` +
    `<circle cx="39.5" cy="31.5" r="1.1" fill="#A5DCFF"/>` +
    `<path d="M25 45c3.5-3.5 10.5-3.5 14 0" stroke="#18171C" stroke-width="2.6" stroke-linecap="round" fill="none"/>`,

  blush:
    FACE_BASE('#FFE29A') +
    `<ellipse cx="16.5" cy="37" rx="5.5" ry="3.2" fill="#F28599" opacity="0.82"/>` +
    `<ellipse cx="47.5" cy="37" rx="5.5" ry="3.2" fill="#F28599" opacity="0.82"/>` +
    `<path d="M18 29c2-3.5 6.5-3.5 8.5 0" stroke="#18171C" stroke-width="2.7" stroke-linecap="round" fill="none"/>` +
    `<path d="M37.5 29c2-3.5 6.5-3.5 8.5 0" stroke="#18171C" stroke-width="2.7" stroke-linecap="round" fill="none"/>` +
    `<path d="M27 40c2.5 3.5 7.5 3.5 10 0" stroke="#18171C" stroke-width="2.5" stroke-linecap="round" fill="none"/>`,

  cool:
    FACE_BASE() +
    `<path d="M11 25h18c1 0 1.8.8 1.8 1.8v3.7c0 4.5-3.5 8-8 8h-3.8c-4.5 0-8-3.5-8-8V25Z" fill="#23212E" stroke="#18171C" stroke-width="2.2"/>` +
    `<path d="M35 25h18v5.5c0 4.5-3.5 8-8 8h-3.8c-4.5 0-8-3.5-8-8v-3.7c0-1 .8-1.8 1.8-1.8Z" fill="#23212E" stroke="#18171C" stroke-width="2.2"/>` +
    `<path d="M29 27.5h6" stroke="#18171C" stroke-width="2.6"/>` +
    `<path d="M15 29l4-2M39 29l4-2" stroke="#8CE0FF" stroke-width="1.8" stroke-linecap="round"/>` +
    `<path d="M24 44c5 3.5 12 2.5 16-2" stroke="#18171C" stroke-width="2.6" stroke-linecap="round" fill="none"/>`,

  star_eyes:
    FACE_BASE() +
    CHEEKS +
    `<path d="M22 20l2.2 4.8 5.2.6-3.9 3.6 1 5.2-4.5-2.6-4.5 2.6 1-5.2-3.9-3.6 5.2-.6L22 20Z" fill="#FF8C42" stroke="#18171C" stroke-width="1.9" stroke-linejoin="round"/>` +
    `<path d="M42 20l2.2 4.8 5.2.6-3.9 3.6 1 5.2-4.5-2.6-4.5 2.6 1-5.2-3.9-3.6 5.2-.6L42 20Z" fill="#FF8C42" stroke="#18171C" stroke-width="1.9" stroke-linejoin="round"/>` +
    `<path d="M22 41c4 7 16 7 20 0" stroke="#18171C" stroke-width="2.7" stroke-linecap="round" fill="none"/>`,

  sleepy:
    FACE_BASE('#F3E4B8') +
    `<path d="M17 31c2.5 2.5 6.5 2.5 9 0" stroke="#18171C" stroke-width="2.6" stroke-linecap="round" fill="none"/>` +
    `<path d="M38 31c2.5 2.5 6.5 2.5 9 0" stroke="#18171C" stroke-width="2.6" stroke-linecap="round" fill="none"/>` +
    `<ellipse cx="32" cy="43" rx="4" ry="4.5" fill="#E88B9A" stroke="#18171C" stroke-width="2.2"/>` +
    `<path d="M44 12h9l-9 9h9" stroke="#7A5AF8" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,

  sigh:
    FACE_BASE('#FBE3A4') +
    `<path d="M17 29l9 2" stroke="#18171C" stroke-width="2.6" stroke-linecap="round"/>` +
    `<path d="M47 29l-9 2" stroke="#18171C" stroke-width="2.6" stroke-linecap="round"/>` +
    `<path d="M26 42c3-1.5 7-1.5 10 0" stroke="#18171C" stroke-width="2.4" stroke-linecap="round"/>` +
    `<path d="M41 44c5 0 9-2 11 1.5 1.8 3-1.5 6.5-5 5.5-2-.6-3-2-6-2" fill="#E3F2FD" stroke="#18171C" stroke-width="2" stroke-linejoin="round"/>`,

  peek:
    `<path d="M9 48c0-18 10-32 23-32s23 14 23 32H9Z" fill="#8CBCE9" stroke="#18171C" stroke-width="2.6" stroke-linejoin="round"/>` +
    `<ellipse cx="24" cy="35" rx="6" ry="7.2" fill="#FFFDF8" stroke="#18171C" stroke-width="2.1"/>` +
    `<ellipse cx="40" cy="35" rx="6" ry="7.2" fill="#FFFDF8" stroke="#18171C" stroke-width="2.1"/>` +
    `<circle cx="25.5" cy="36" r="2.7" fill="#18171C"/>` +
    `<circle cx="41.5" cy="36" r="2.7" fill="#18171C"/>` +
    `<rect x="5" y="46" width="54" height="8" rx="4" fill="#FFF2C2" stroke="#18171C" stroke-width="2.4"/>`,

  cry:
    FACE_BASE() +
    `<path d="M18 30v23c0 2 3 3 5 1V30Z" fill="#70C6FF" stroke="#18171C" stroke-width="1.8" stroke-linejoin="round"/>` +
    `<path d="M41 30v23c0 2 3 3 5 1V30Z" fill="#70C6FF" stroke="#18171C" stroke-width="1.8" stroke-linejoin="round"/>` +
    `<path d="M16 26l9 4-9 2" stroke="#18171C" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>` +
    `<path d="M48 26l-9 4 9 2" stroke="#18171C" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>` +
    `<ellipse cx="32" cy="45" rx="6" ry="6.5" fill="#E85D75" stroke="#18171C" stroke-width="2.3"/>`,

  happy_squint:
    FACE_BASE('#FFE484') +
    CHEEKS +
    `<path d="M16 30c3-5.5 8-5.5 11 0" stroke="#18171C" stroke-width="3" stroke-linecap="round" fill="none"/>` +
    `<path d="M37 30c3-5.5 8-5.5 11 0" stroke="#18171C" stroke-width="3" stroke-linecap="round" fill="none"/>` +
    `<path d="M23 40c4 5.5 14 5.5 18 0" stroke="#18171C" stroke-width="2.8" stroke-linecap="round" fill="none"/>`,

  wink:
    FACE_BASE() +
    CHEEKS +
    `<circle cx="22.5" cy="28" r="3.2" fill="#18171C"/>` +
    `<circle cx="23.5" cy="27" r="1.1" fill="#FFF"/>` +
    `<path d="M37 28c2.5-4 7.5-4 10 0" stroke="#18171C" stroke-width="2.8" stroke-linecap="round" fill="none"/>` +
    `<path d="M21 38c4 5.5 18 5.5 22 0" stroke="#18171C" stroke-width="2.6" stroke-linecap="round" fill="none"/>` +
    `<path d="M33 41h9v5.5a4.5 4.5 0 0 1-9 0V41Z" fill="#F26A8D" stroke="#18171C" stroke-width="2.1" stroke-linejoin="round"/>`,

  smug:
    FACE_BASE() +
    `<path d="M16 24l10 3" stroke="#18171C" stroke-width="2.4" stroke-linecap="round"/>` +
    `<path d="M48 24l-10 3" stroke="#18171C" stroke-width="2.4" stroke-linecap="round"/>` +
    `<ellipse cx="22" cy="31" rx="4.5" ry="3.2" fill="#FFFDF8" stroke="#18171C" stroke-width="2"/>` +
    `<ellipse cx="42" cy="31" rx="4.5" ry="3.2" fill="#FFFDF8" stroke="#18171C" stroke-width="2"/>` +
    `<circle cx="24" cy="31" r="2" fill="#18171C"/>` +
    `<circle cx="44" cy="31" r="2" fill="#18171C"/>` +
    `<path d="M24 43c6 3.5 14 2 18-3.5" stroke="#18171C" stroke-width="2.7" stroke-linecap="round" fill="none"/>`,

  eyeroll:
    FACE_BASE('#FFE599') +
    `<circle cx="22.5" cy="29" r="5.5" fill="#FFFDF8" stroke="#18171C" stroke-width="2.2"/>` +
    `<circle cx="41.5" cy="29" r="5.5" fill="#FFFDF8" stroke="#18171C" stroke-width="2.2"/>` +
    `<circle cx="22.5" cy="25.5" r="2.2" fill="#18171C"/>` +
    `<circle cx="41.5" cy="25.5" r="2.2" fill="#18171C"/>` +
    `<path d="M24 44h16" stroke="#18171C" stroke-width="2.6" stroke-linecap="round"/>`,

  blank:
    FACE_BASE('#FCE7A2') +
    `<circle cx="22.5" cy="29" r="3" fill="#18171C"/>` +
    `<circle cx="41.5" cy="29" r="3" fill="#18171C"/>` +
    `<path d="M24 43h16" stroke="#18171C" stroke-width="2.6" stroke-linecap="round"/>` +
    `<circle cx="48" cy="14" r="2" fill="#9E9AB0"/>` +
    `<circle cx="53" cy="14" r="2" fill="#9E9AB0"/>`,

  petrified:
    FACE_BASE('#D4D6DF') +
    `<path d="M16 14v9M22 11v11M42 11v11M48 14v9" stroke="#6E7385" stroke-width="2.2" stroke-linecap="round"/>` +
    `<circle cx="22.5" cy="32" r="4.8" fill="#F2F3F7" stroke="#18171C" stroke-width="2.1"/>` +
    `<circle cx="41.5" cy="32" r="4.8" fill="#F2F3F7" stroke="#18171C" stroke-width="2.1"/>` +
    `<circle cx="22.5" cy="32" r="1.5" fill="#18171C"/>` +
    `<circle cx="41.5" cy="32" r="1.5" fill="#18171C"/>` +
    `<path d="M25 46h14" stroke="#18171C" stroke-width="2.5" stroke-linecap="round"/>`,

  angry:
    FACE_BASE('#FF9A76') +
    `<path d="M16 23l11 5" stroke="#18171C" stroke-width="2.8" stroke-linecap="round"/>` +
    `<path d="M48 23l-11 5" stroke="#18171C" stroke-width="2.8" stroke-linecap="round"/>` +
    `<circle cx="22.5" cy="32" r="3" fill="#18171C"/>` +
    `<circle cx="41.5" cy="32" r="3" fill="#18171C"/>` +
    `<path d="M22 46c4-5 16-5 20 0" stroke="#18171C" stroke-width="2.8" stroke-linecap="round" fill="none"/>` +
    `<path d="M48 11l3 3-3 3M55 11l-3 3 3 3" stroke="#D93848" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,

  shush:
    FACE_BASE() +
    CHEEKS +
    `<circle cx="22.5" cy="27" r="3" fill="#18171C"/>` +
    `<circle cx="41.5" cy="27" r="3" fill="#18171C"/>` +
    `<circle cx="32" cy="40" r="2.8" fill="#E85D75" stroke="#18171C" stroke-width="2"/>` +
    `<rect x="29" y="37" width="6" height="19" rx="3" fill="#FFD166" stroke="#18171C" stroke-width="2.3"/>`,

  watermelon:
    `<circle cx="32" cy="32" r="26" fill="#E8F8EE" stroke="#18171C" stroke-width="2.6"/>` +
    `<path d="M11 35c3 13 13 19 21 19s18-6 21-19H11Z" fill="#52B788" stroke="#18171C" stroke-width="2.4" stroke-linejoin="round"/>` +
    `<path d="M15 35c2.5 9.5 10 14 17 14s14.5-4.5 17-14H15Z" fill="#F26A8D" stroke="#18171C" stroke-width="2" stroke-linejoin="round"/>` +
    `<circle cx="25" cy="40" r="1.7" fill="#18171C"/>` +
    `<circle cx="32" cy="43" r="1.7" fill="#18171C"/>` +
    `<circle cx="39" cy="40" r="1.7" fill="#18171C"/>` +
    `<circle cx="24" cy="22" r="2.6" fill="#18171C"/>` +
    `<circle cx="40" cy="22" r="2.6" fill="#18171C"/>`,

  giggle:
    FACE_BASE() +
    CHEEKS +
    `<path d="M17 27c2.5-4 7-4 9.5 0" stroke="#18171C" stroke-width="2.7" stroke-linecap="round" fill="none"/>` +
    `<path d="M37.5 27c2.5-4 7-4 9.5 0" stroke="#18171C" stroke-width="2.7" stroke-linecap="round" fill="none"/>` +
    `<path d="M22 40c0-4 4-6 10-6s10 2 10 6v6c0 4-4 7-10 7s-10-3-10-7v-6Z" fill="#FFD166" stroke="#18171C" stroke-width="2.3" stroke-linejoin="round"/>` +
    `<path d="M27 36v7M32 35v8M37 36v7" stroke="#18171C" stroke-width="1.8" stroke-linecap="round"/>`,

  heart_eyes:
    FACE_BASE() +
    CHEEKS +
    `<path d="M22 33s-7-4.5-7-9c0-2.5 1.8-4 4-4 1.4 0 2.5.8 3 2 .5-1.2 1.6-2 3-2 2.2 0 4 1.5 4 4 0 4.5-7 9-7 9Z" fill="#F26A8D" stroke="#18171C" stroke-width="1.9" stroke-linejoin="round"/>` +
    `<path d="M42 33s-7-4.5-7-9c0-2.5 1.8-4 4-4 1.4 0 2.5.8 3 2 .5-1.2 1.6-2 3-2 2.2 0 4 1.5 4 4 0 4.5-7 9-7 9Z" fill="#F26A8D" stroke="#18171C" stroke-width="1.9" stroke-linejoin="round"/>` +
    `<path d="M23 41c4 6 14 6 18 0" stroke="#18171C" stroke-width="2.7" stroke-linecap="round" fill="none"/>`,

  kiss:
    FACE_BASE() +
    CHEEKS +
    `<circle cx="22" cy="28" r="3" fill="#18171C"/>` +
    `<circle cx="23" cy="27" r="1" fill="#FFF"/>` +
    `<path d="M37 28c2.5-3.5 7-3.5 9.5 0" stroke="#18171C" stroke-width="2.7" stroke-linecap="round" fill="none"/>` +
    `<path d="M28 39c3 0 5 1.5 5 3s-2 2.5-4 2.5c2 0 4 1 4 2.8s-2 2.7-5 2.7" stroke="#18171C" stroke-width="2.4" stroke-linecap="round" fill="none"/>` +
    `<path d="M51 44s-7-4.2-7-8.5c0-2.3 1.7-3.8 3.8-3.8 1.4 0 2.5.8 3.2 2 .7-1.2 1.8-2 3.2-2 2.1 0 3.8 1.5 3.8 3.8 0 4.3-7 8.5-7 8.5Z" fill="#F26A8D" stroke="#18171C" stroke-width="1.9" stroke-linejoin="round"/>`,

  dizzy:
    FACE_BASE('#EDE6FF') +
    `<path d="M22 29c0-2 2-3.5 3.8-2.2 1.8 1.3 1 4.5-1.5 5.2-3 .8-6-1.5-5.5-5 .5-3.5 4-5.5 7.2-4.2" stroke="#18171C" stroke-width="2.2" stroke-linecap="round" fill="none"/>` +
    `<path d="M42 29c0-2 2-3.5 3.8-2.2 1.8 1.3 1 4.5-1.5 5.2-3 .8-6-1.5-5.5-5 .5-3.5 4-5.5 7.2-4.2" stroke="#18171C" stroke-width="2.2" stroke-linecap="round" fill="none"/>` +
    `<path d="M24 44c2.5-3 5.5 3 8 0s5.5 3 8 0" stroke="#18171C" stroke-width="2.5" stroke-linecap="round" fill="none"/>`,

  scared:
    FACE_BASE('#CBE4FA') +
    `<ellipse cx="22.5" cy="27.5" rx="4.8" ry="5.8" fill="#FFFDF8" stroke="#18171C" stroke-width="2.1"/>` +
    `<ellipse cx="41.5" cy="27.5" rx="4.8" ry="5.8" fill="#FFFDF8" stroke="#18171C" stroke-width="2.1"/>` +
    `<circle cx="22.5" cy="28.5" r="2" fill="#18171C"/>` +
    `<circle cx="41.5" cy="28.5" r="2" fill="#18171C"/>` +
    `<ellipse cx="32" cy="44" rx="5.5" ry="7.5" fill="#2A2648" stroke="#18171C" stroke-width="2.3"/>` +
    `<path d="M12 40c2-3 5-2 6 2l1 9-5 2-3-8c-.5-1.8 0-3.5 1-5Z" fill="#FFD166" stroke="#18171C" stroke-width="2.1" stroke-linejoin="round"/>` +
    `<path d="M52 40c-2-3-5-2-6 2l-1 9 5 2 3-8c.5-1.8 0-3.5-1-5Z" fill="#FFD166" stroke="#18171C" stroke-width="2.1" stroke-linejoin="round"/>`,

  pray:
    `<circle cx="32" cy="32" r="26" fill="#FFF1DB" stroke="#18171C" stroke-width="2.6"/>` +
    `<path d="M31 15c-2.6 0-4.2 2-4.8 4.8L22 39h9V15Z" fill="#FFD166" stroke="#18171C" stroke-width="2.2" stroke-linejoin="round"/>` +
    `<path d="M33 15c2.6 0 4.2 2 4.8 4.8L42 39h-9V15Z" fill="#FFE17D" stroke="#18171C" stroke-width="2.2" stroke-linejoin="round"/>` +
    `<path d="M16 40l6-3 7 4-4 8-9-4v-5Z" fill="#8CBCE9" stroke="#18171C" stroke-width="2.1" stroke-linejoin="round"/>` +
    `<path d="M48 40l-6-3-7 4 4 8 9-4v-5Z" fill="#8CBCE9" stroke="#18171C" stroke-width="2.1" stroke-linejoin="round"/>` +
    `<path d="M32 8v3.5M18 14l2.5 2.5M46 14l-2.5 2.5" stroke="#FF9F1C" stroke-width="2.4" stroke-linecap="round"/>`,

  worship:
    `<circle cx="32" cy="32" r="26" fill="#EFEAFF" stroke="#18171C" stroke-width="2.6"/>` +
    `<path d="M14 27l7-11 11 8 11-8 7 11-4 17H18l-4-17Z" fill="#FFE066" stroke="#18171C" stroke-width="2.4" stroke-linejoin="round"/>` +
    `<circle cx="32" cy="34" r="3.5" fill="#F26A8D" stroke="#18171C" stroke-width="1.8"/>` +
    `<path d="M18 48h28" stroke="#18171C" stroke-width="2.6" stroke-linecap="round"/>`,

  bye:
    FACE_BASE() +
    CHEEKS +
    `<circle cx="21" cy="28" r="2.8" fill="#18171C"/>` +
    `<circle cx="36" cy="28" r="2.8" fill="#18171C"/>` +
    `<path d="M21 39c3 4.2 11 4.2 14 0" stroke="#18171C" stroke-width="2.5" stroke-linecap="round" fill="none"/>` +
    `<path d="M42 35l-2-10c-.4-2.2 2.4-3 3.2-.8l1.2 5.5 1-8.2c.4-2.2 3.2-2 3.2.2l-.2 7.5 2.2-6c.8-2 3.4-1.2 2.8 1l-2.8 11c-1 3.8-4.8 5.2-8.2 3.8-2.2-1-2.8-2.5-.4-4Z" fill="#FFD166" stroke="#18171C" stroke-width="2.1" stroke-linejoin="round"/>` +
    `<path d="M49 12c3.2 1.2 5.4 3.6 6.2 6.8M52 17c1.8 1 3 2.4 3.4 4.2" stroke="#FF8C5A" stroke-width="2.1" stroke-linecap="round" fill="none"/>`,

  // ── Work, Gestures & Life Symbols (28) ────────────────────────────────────
  roger:
    `<rect x="6" y="6" width="52" height="52" rx="16" fill="#8BCBB0" stroke="#18171C" stroke-width="2.6"/>` +
    `<path d="M19 33l9 9 18-19" stroke="#FFFDF8" stroke-width="6.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/>` +
    `<path d="M19 33l9 9 18-19" stroke="#1E4B3A" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,

  ok_hand:
    `<circle cx="32" cy="32" r="26" fill="#E2D8FF" stroke="#18171C" stroke-width="2.6"/>` +
    `<circle cx="27" cy="37" r="9.5" fill="#FFE082" stroke="#18171C" stroke-width="2.5"/>` +
    `<circle cx="27" cy="37" r="4" fill="#E2D8FF" stroke="#18171C" stroke-width="2"/>` +
    `<path d="M31 27l3-12c.5-2 3.5-2 4 .2l-1 12" fill="#FFE082" stroke="#18171C" stroke-width="2.2" stroke-linejoin="round"/>` +
    `<path d="M37 29l5-10c1-1.8 3.8-1 3.6 1.2l-3.5 11.5" fill="#FFE082" stroke="#18171C" stroke-width="2.2" stroke-linejoin="round"/>` +
    `<path d="M40 34l6-6c1.5-1.4 3.8.2 2.8 2.2l-5.5 9.8c-2 3.5-6 6-11 6" fill="#FFE082" stroke="#18171C" stroke-width="2.2" stroke-linejoin="round"/>`,

  thumbs_up:
    `<circle cx="32" cy="32" r="26" fill="#FFF3C4" stroke="#18171C" stroke-width="2.6"/>` +
    `<rect x="13" y="30" width="9" height="19" rx="3" fill="#8CBCE9" stroke="#18171C" stroke-width="2.3"/>` +
    `<path d="M22 31l7-14c1.2-2.2 4.8-1.8 5 .8l-.5 9.2h10.5c2.8 0 4.6 2.5 4 5.2l-2.4 11.5c-.6 2.9-3.1 5-6.1 5H22V31Z" fill="#FFD166" stroke="#18171C" stroke-width="2.4" stroke-linejoin="round"/>`,

  clap:
    `<circle cx="32" cy="32" r="26" fill="#FFE8D6" stroke="#18171C" stroke-width="2.6"/>` +
    `<path d="M16 42l8-18c1-2.2 4-1.5 3.6.8l-2 10 8-12c1.4-2 4.4-.6 3.5 1.8l-5.5 15c-2.5 6.5-10 8.5-15.6 2.4Z" fill="#FFD166" stroke="#18171C" stroke-width="2.2" stroke-linejoin="round"/>` +
    `<path d="M28 48l11-16c1.3-2 4.2-.8 3.4 1.5l-3 8.5 7-7c1.6-1.6 4.2.2 3 2.3l-8 13.2c-3.5 5-9.5 4-13.5-2.5Z" fill="#FFE17D" stroke="#18171C" stroke-width="2.2" stroke-linejoin="round"/>` +
    `<path d="M20 14l2 4M31 11v4.5M42 14l-2 4" stroke="#FF7A59" stroke-width="2.4" stroke-linecap="round"/>`,

  celebrate:
    `<circle cx="32" cy="32" r="26" fill="#FFF0F5" stroke="#18171C" stroke-width="2.6"/>` +
    `<path d="M16 49l9-25 16 16-25 9Z" fill="#EAC76A" stroke="#18171C" stroke-width="2.4" stroke-linejoin="round"/>` +
    `<path d="M21 36l8 8" stroke="#F06A8A" stroke-width="2.4"/>` +
    `<circle cx="38" cy="18" r="3" fill="#B19AEF"/>` +
    `<circle cx="47" cy="27" r="2.8" fill="#8BCBB0"/>` +
    `<path d="M31 14c2 2 1 5 3 7M44 16c2-1 4 1 6-1M43 35c3 0 5 2 7 1" stroke="#FF7A59" stroke-width="2.4" stroke-linecap="round" fill="none"/>`,

  thanks:
    `<circle cx="32" cy="32" r="26" fill="#FFE6D5" stroke="#18171C" stroke-width="2.6"/>` +
    `<circle cx="28" cy="33" r="11" fill="#FFD166" stroke="#18171C" stroke-width="2.4"/>` +
    `<path d="M31 22c6 0 13 4 13 11s-6 12-13 12c-3 0-6-1.5-7-4 4 0 8-2.5 8-8s-4-8-8-8c1.5-2 4-3 7-3Z" fill="#F0AB89" stroke="#18171C" stroke-width="2.3" stroke-linejoin="round"/>` +
    `<path d="M16 43c3 4 8 6 14 6" stroke="#18171C" stroke-width="2.3" stroke-linecap="round" fill="none"/>`,

  heart:
    `<circle cx="32" cy="32" r="26" fill="#FFE8F0" stroke="#18171C" stroke-width="2.6"/>` +
    `<path d="M32 48S15 37 15 25.5C15 19.8 19.4 16 24.5 16c3.2 0 5.9 1.7 7.5 4.4C33.6 17.7 36.3 16 39.5 16 44.6 16 49 19.8 49 25.5 49 37 32 48 32 48Z" fill="#F26A8D" stroke="#18171C" stroke-width="2.5" stroke-linejoin="round"/>` +
    `<path d="M21 24c1-2.5 3-3.5 5-3.5" stroke="#FFFDF8" stroke-width="2.4" stroke-linecap="round"/>`,

  hug:
    FACE_BASE('#FFE296') +
    CHEEKS +
    `<path d="M19 27c2-3 5.5-3 7.5 0" stroke="#18171C" stroke-width="2.6" stroke-linecap="round" fill="none"/>` +
    `<path d="M37.5 27c2-3 5.5-3 7.5 0" stroke="#18171C" stroke-width="2.6" stroke-linecap="round" fill="none"/>` +
    `<path d="M25 36c3 4 11 4 14 0" stroke="#18171C" stroke-width="2.4" stroke-linecap="round" fill="none"/>` +
    `<path d="M11 40c2-3 7-2 9 2l2 4c1 2.5-1 5-4 5-4 0-9-3-9-7.5 0-1.5.7-2.6 2-3.5Z" fill="#FFD166" stroke="#18171C" stroke-width="2.2"/>` +
    `<path d="M53 40c-2-3-7-2-9 2l-2 4c-1 2.5 1 5 4 5 4 0 9-3 9-7.5 0-1.5-.7-2.6-2-3.5Z" fill="#FFD166" stroke="#18171C" stroke-width="2.2"/>`,

  cheer:
    `<circle cx="32" cy="32" r="26" fill="#FFE9D6" stroke="#18171C" stroke-width="2.6"/>` +
    `<path d="M17 44c0-11 6-18 14-18 4 0 7 2 9 5l5-9c1.5-2.5 5-1 4 2l-5 17c-2 6.5-8 10-16 10-6 0-11-3-11-7Z" fill="#F0AB89" stroke="#18171C" stroke-width="2.4" stroke-linejoin="round"/>` +
    `<path d="M21 15l3 5M31 12v5M41 15l-3 5" stroke="#FF6B4A" stroke-width="2.6" stroke-linecap="round"/>`,

  salute:
    FACE_BASE() +
    `<circle cx="24" cy="32" r="2.8" fill="#18171C"/>` +
    `<circle cx="40" cy="32" r="2.8" fill="#18171C"/>` +
    `<path d="M26 42h12" stroke="#18171C" stroke-width="2.5" stroke-linecap="round"/>` +
    `<path d="M37 22l15-3c2.4-.4 4 1.6 3.5 4l-1.2 4.5c-.5 2-2.2 3.3-4.3 3.3H37c-2 0-3.2-1.8-2.6-3.8l.8-3.2c.3-1 1-1.6 1.8-1.8Z" fill="#FFD166" stroke="#18171C" stroke-width="2.3" stroke-linejoin="round"/>`,

  plus_one:
    `<rect x="6" y="6" width="52" height="52" rx="16" fill="#B19AEF" stroke="#18171C" stroke-width="2.6"/>` +
    `<path d="M16 32h14M23 25v14" stroke="#FFFDF8" stroke-width="5" stroke-linecap="round"/>` +
    `<path d="M38 24l6-4v24" stroke="#FFFDF8" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,

  awesome:
    `<rect x="6" y="10" width="52" height="44" rx="15" fill="#FF8C5A" stroke="#18171C" stroke-width="2.6"/>` +
    `<text x="32" y="40" text-anchor="middle" font-family="ui-rounded, system-ui, -apple-system, sans-serif" font-weight="900" font-size="22" fill="#FFFDF8" stroke="#18171C" stroke-width="1.1">666</text>`,

  coffee:
    `<circle cx="32" cy="32" r="26" fill="#FFF3E0" stroke="#18171C" stroke-width="2.6"/>` +
    `<path d="M16 28h25v13c0 5-4 9-9 9h-7c-5 0-9-4-9-9V28Z" fill="#FFFFFF" stroke="#18171C" stroke-width="2.4" stroke-linejoin="round"/>` +
    `<path d="M41 31h4c3 0 5 2 5 5s-2 5-5 5h-4" stroke="#18171C" stroke-width="2.4" fill="none"/>` +
    `<ellipse cx="28.5" cy="28" rx="12.5" ry="3.2" fill="#7D4E38" stroke="#18171C" stroke-width="2"/>` +
    `<path d="M23 19c0-2 2-2.5 2-4.5M30 18c0-2 2-2.5 2-4.5M36 19c0-2 2-2.5 2-4.5" stroke="#C68B59" stroke-width="2.2" stroke-linecap="round" fill="none"/>`,

  slacking:
    `<circle cx="32" cy="32" r="26" fill="#DCF4FA" stroke="#18171C" stroke-width="2.6"/>` +
    `<path d="M45 32c-4-9-16-12-26-6-4 2.5-6 5-6 6s2 3.5 6 6c10 6 22 3 26-6Z" fill="#8BCBB0" stroke="#18171C" stroke-width="2.4" stroke-linejoin="round"/>` +
    `<path d="M44 32l9-8v16l-9-8Z" fill="#F0AB89" stroke="#18171C" stroke-width="2.3" stroke-linejoin="round"/>` +
    `<circle cx="22" cy="30" r="2.5" fill="#18171C"/>` +
    `<circle cx="22.8" cy="29.3" r="0.9" fill="#FFF"/>` +
    `<circle cx="15" cy="20" r="2.2" fill="#FFFDF8" stroke="#18171C" stroke-width="1.5"/>` +
    `<circle cx="19" cy="14" r="1.6" fill="#FFFDF8" stroke="#18171C" stroke-width="1.3"/>`,

  idea:
    `<circle cx="32" cy="32" r="26" fill="#FFF7D6" stroke="#18171C" stroke-width="2.6"/>` +
    `<path d="M24 38c-4-3-6-7-6-11.5C18 19.5 24 14 32 14s14 5.5 14 12.5c0 4.5-2 8.5-6 11.5l-1.5 5h-13L24 38Z" fill="#FFE066" stroke="#18171C" stroke-width="2.4" stroke-linejoin="round"/>` +
    `<rect x="26" y="43" width="12" height="5" rx="2" fill="#C9C6D6" stroke="#18171C" stroke-width="2.1"/>` +
    `<path d="M32 7v3M12 24h3M49 24h3M17 13l2.2 2.2M47 13l-2.2 2.2" stroke="#FF9F1C" stroke-width="2.3" stroke-linecap="round"/>`,

  rocket:
    `<circle cx="32" cy="32" r="26" fill="#EAE4FF" stroke="#18171C" stroke-width="2.6"/>` +
    `<path d="M32 12c7 5 11 13 11 22l-4 5H25l-4-5c0-9 4-17 11-22Z" fill="#FFFDF8" stroke="#18171C" stroke-width="2.4" stroke-linejoin="round"/>` +
    `<path d="M27 17c1.6-2 3.3-3.7 5-5 1.7 1.3 3.4 3 5 5H27Z" fill="#F26A8D" stroke="#18171C" stroke-width="2"/>` +
    `<circle cx="32" cy="27" r="4.2" fill="#8CBCE9" stroke="#18171C" stroke-width="2"/>` +
    `<path d="M21 34l-6 7 8-1M43 34l6 7-8-1" fill="#F0AB89" stroke="#18171C" stroke-width="2.1" stroke-linejoin="round"/>` +
    `<path d="M28 40l4 10 4-10Z" fill="#FFB703" stroke="#18171C" stroke-width="1.9" stroke-linejoin="round"/>`,

  done:
    `<circle cx="32" cy="32" r="26" fill="#D5F5E3" stroke="#18171C" stroke-width="2.6"/>` +
    `<path d="M32 11l3.5 7 7.5 1-5.5 5.3 1.4 7.5-6.9-3.7-6.9 3.7 1.4-7.5-5.5-5.3 7.5-1L32 11Z" fill="#FFE066" stroke="#18171C" stroke-width="2.2" stroke-linejoin="round"/>` +
    `<path d="M23 42l6 6 13-13" stroke="#1B8A52" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,

  goodnight:
    `<circle cx="32" cy="32" r="26" fill="#2A2648" stroke="#18171C" stroke-width="2.6"/>` +
    `<path d="M37 15c-9 1-16 8.5-15 18 1 9 9.5 15.5 18.5 14-6.5-2-10.5-8-10-15 .5-6.8 4.8-12 10.5-14.5-1.3-1.5-2.6-2.5-4-2.5Z" fill="#FFE066" stroke="#18171C" stroke-width="2.1" stroke-linejoin="round"/>` +
    `<path d="M44 20l1.4 3 3 .5-2.2 2.2.5 3-2.7-1.4-2.7 1.4.5-3-2.2-2.2 3-.5 1.4-3Z" fill="#FFFDF8"/>` +
    `<circle cx="48" cy="34" r="2" fill="#B19AEF"/>`,

  handshake:
    `<circle cx="32" cy="32" r="26" fill="#E3F5EC" stroke="#18171C" stroke-width="2.6"/>` +
    `<path d="M8 29l9-5 5 11-9 5-5-11Z" fill="#8CBCE9" stroke="#18171C" stroke-width="2.2" stroke-linejoin="round"/>` +
    `<path d="M56 29l-9-5-5 11 9 5 5-11Z" fill="#8BCBB0" stroke="#18171C" stroke-width="2.2" stroke-linejoin="round"/>` +
    `<path d="M19 25l8-3 10 5 6-2 4 9-8 10c-3 2.8-7.5 3.4-11.5 1.5L18 39l1-14Z" fill="#FFD166" stroke="#18171C" stroke-width="2.3" stroke-linejoin="round"/>` +
    `<path d="M24 38l5 4M29 35l5 4M34 32l5 4" stroke="#18171C" stroke-width="2.1" stroke-linecap="round"/>`,

  high_five:
    `<circle cx="32" cy="32" r="26" fill="#FFF3D6" stroke="#18171C" stroke-width="2.6"/>` +
    `<path d="M13 44l5-16c.8-2.2 3.8-1.6 3.8.8l-.2 7 3.6-10.8c.8-2.2 3.8-1.4 3.6 1l-2.4 16c-.8 4.4-5 6.8-9.2 6-3-.6-4.8-2-4.2-4Z" fill="#F0AB89" stroke="#18171C" stroke-width="2.2" stroke-linejoin="round"/>` +
    `<path d="M51 44l-5-16c-.8-2.2-3.8-1.6-3.8.8l.2 7-3.6-10.8c-.8-2.2-3.8-1.4-3.6 1l2.4 16c.8 4.4 5 6.8 9.2 6 3-.6 4.8-2 4.2-4Z" fill="#FFD166" stroke="#18171C" stroke-width="2.2" stroke-linejoin="round"/>` +
    `<path d="M32 9v6M21 13l3.5 4M43 13l-3.5 4" stroke="#FF6B4A" stroke-width="2.5" stroke-linecap="round"/>`,

  peace:
    `<circle cx="32" cy="32" r="26" fill="#E6F0FF" stroke="#18171C" stroke-width="2.6"/>` +
    `<path d="M23 32l-4-16c-.6-2.4 2.8-3.6 4.2-1.4L30 28l6-14c1.2-2.4 4.6-1.2 4 1.4l-4 17h4c3 0 5 2.4 4.5 5.4l-1.5 7.6c-.8 4-4.4 6.6-8.5 6.6h-7c-4.5 0-8-3.4-8-7.8V36c0-2 1.5-4 3.5-4Z" fill="#FFD166" stroke="#18171C" stroke-width="2.3" stroke-linejoin="round"/>`,

  thumbs_down:
    `<circle cx="32" cy="32" r="26" fill="#FDE8EC" stroke="#18171C" stroke-width="2.6"/>` +
    `<rect x="13" y="15" width="9" height="19" rx="3" fill="#B19AEF" stroke="#18171C" stroke-width="2.3"/>` +
    `<path d="M22 33l7 14c1.2 2.2 4.8 1.8 5-.8l-.5-9.2h10.5c2.8 0 4.6-2.5 4-5.2l-2.4-11.5c-.6-2.9-3.1-5-6.1-5H22V33Z" fill="#FFD166" stroke="#18171C" stroke-width="2.4" stroke-linejoin="round"/>`,

  fire:
    `<circle cx="32" cy="32" r="26" fill="#FFF0E5" stroke="#18171C" stroke-width="2.6"/>` +
    `<path d="M33 11c5 7 13 13 13 24 0 8.5-6.2 15-14 15s-14-6.5-14-15c0-6 3-11 6-14 0 4 2 6 4 7 0-7 2-12 5-17Z" fill="#FF7A45" stroke="#18171C" stroke-width="2.4" stroke-linejoin="round"/>` +
    `<path d="M32 28c3.5 4 6 7.5 6 12a6 6 0 0 1-12 0c0-3.5 2-6.5 6-12Z" fill="#FFE066" stroke="#18171C" stroke-width="1.9" stroke-linejoin="round"/>`,

  rose:
    `<circle cx="32" cy="32" r="26" fill="#FFF0F5" stroke="#18171C" stroke-width="2.6"/>` +
    `<path d="M32 34v18" stroke="#2F9E66" stroke-width="3.2" stroke-linecap="round"/>` +
    `<path d="M32 44c-6 0-10-3-11-7 5-1 9 1 11 7ZM32 42c6 0 10-3 11-7-5-1-9 1-11 7Z" fill="#52B788" stroke="#18171C" stroke-width="2" stroke-linejoin="round"/>` +
    `<path d="M20 22c0-5 5-9 12-9s12 4 12 9c0 8-5 14-12 14s-12-6-12-14Z" fill="#F25C78" stroke="#18171C" stroke-width="2.4" stroke-linejoin="round"/>` +
    `<path d="M26 22c2-3 9-3 11 0-1 3.5-8 4.5-11 0Z" fill="#FFA6B8" stroke="#18171C" stroke-width="1.8"/>`,

  cake:
    `<circle cx="32" cy="32" r="26" fill="#FFF4E8" stroke="#18171C" stroke-width="2.6"/>` +
    `<rect x="16" y="30" width="32" height="19" rx="5" fill="#FFD6E0" stroke="#18171C" stroke-width="2.4"/>` +
    `<path d="M16 36c4 3 8-3 12 0s8-3 12 0 4 3 8 0v-6H16v6Z" fill="#FFFDF8" stroke="#18171C" stroke-width="2.1" stroke-linejoin="round"/>` +
    `<rect x="29.5" y="19" width="5" height="11" rx="2" fill="#8CBCE9" stroke="#18171C" stroke-width="2"/>` +
    `<path d="M32 10c2.5 3 3.5 5 3.5 6.8a3.5 3.5 0 0 1-7 0C28.5 15 29.5 13 32 10Z" fill="#FFB703" stroke="#18171C" stroke-width="1.8"/>`,

  cheers:
    `<circle cx="32" cy="32" r="26" fill="#FFF6D8" stroke="#18171C" stroke-width="2.6"/>` +
    `<g transform="rotate(-14 24 36)"><rect x="16" y="24" width="14" height="22" rx="3" fill="#FFC845" stroke="#18171C" stroke-width="2.2"/><path d="M16 24h14v5H16Z" fill="#FFFDF8"/></g>` +
    `<g transform="rotate(14 40 36)"><rect x="34" y="24" width="14" height="22" rx="3" fill="#FFC845" stroke="#18171C" stroke-width="2.2"/><path d="M34 24h14v5H34Z" fill="#FFFDF8"/></g>` +
    `<path d="M32 11v5M24 14l2 4M40 14l-2 4" stroke="#FF7A45" stroke-width="2.4" stroke-linecap="round"/>`,

  fortune:
    `<rect x="11" y="8" width="42" height="48" rx="9" fill="#E84A5F" stroke="#18171C" stroke-width="2.6"/>` +
    `<path d="M11 22c7 7 35 7 42 0" stroke="#FFE066" stroke-width="2.6" fill="none"/>` +
    `<circle cx="32" cy="29" r="9.5" fill="#FFE066" stroke="#18171C" stroke-width="2.2"/>` +
    `<text x="32" y="33.5" text-anchor="middle" font-family="ui-rounded, system-ui, sans-serif" font-weight="900" font-size="13" fill="#B52B3D">¥</text>`,

  alert:
    `<circle cx="32" cy="32" r="26" fill="#FFE8A3" stroke="#18171C" stroke-width="2.6"/>` +
    `<path d="M32 14l19 33H13l19-33Z" fill="#FF7A59" stroke="#18171C" stroke-width="2.4" stroke-linejoin="round"/>` +
    `<path d="M32 25v11" stroke="#FFFDF8" stroke-width="3.8" stroke-linecap="round"/>` +
    `<circle cx="32" cy="41.5" r="2.2" fill="#FFFDF8"/>`,
};

/**
 * 24 bespoke Crewden Buddies official stickers (viewBox 0 0 160 160).
 * Pure visual storytelling (language-agnostic) starring Crewden's pastel buddies.
 */
export const STICKER_SVG_INNER: Readonly<Record<string, string>> = {
  got_it:
    // Mint Crewden Buddy saluting with a crisp floating checkmark badge
    `<circle cx="80" cy="84" r="62" fill="#E8F8F0" opacity="0.85"/>` +
    `<path d="M34 94C34 56 54 38 82 40c30 2 46 22 43 52-3 30-26 48-56 44C44 132 31 114 34 94Z" fill="#8BCBB0" stroke="#18171C" stroke-width="4" stroke-linejoin="round"/>` +
    `<g transform="rotate(-5 80 84)">` +
    `<ellipse cx="64" cy="78" rx="10" ry="12" fill="#FFFDF8" stroke="#18171C" stroke-width="2.6"/>` +
    `<ellipse cx="94" cy="78" rx="10" ry="12" fill="#FFFDF8" stroke="#18171C" stroke-width="2.6"/>` +
    `<ellipse cx="66" cy="79" rx="4.2" ry="5.8" fill="#18171C"/>` +
    `<ellipse cx="96" cy="79" rx="4.2" ry="5.8" fill="#18171C"/>` +
    `<circle cx="67.5" cy="76.5" r="1.8" fill="#FFF"/>` +
    `<circle cx="97.5" cy="76.5" r="1.8" fill="#FFF"/>` +
    `<ellipse cx="52" cy="92" rx="7" ry="4" fill="#F59E8B" opacity="0.7"/>` +
    `<ellipse cx="106" cy="92" rx="7" ry="4" fill="#F59E8B" opacity="0.7"/>` +
    `<path d="M70 100q9 10 18 0" stroke="#18171C" stroke-width="3.6" stroke-linecap="round" fill="none"/>` +
    `</g>` +
    // Saluting arm
    `<path d="M108 62l22-10c5-2 10 2 8 7l-4 10c-2 4-6 6-11 6h-14" fill="#8BCBB0" stroke="#18171C" stroke-width="3.8" stroke-linecap="round" stroke-linejoin="round"/>` +
    // Floating OK check badge
    `<circle cx="128" cy="36" r="20" fill="#FFE066" stroke="#18171C" stroke-width="3.4"/>` +
    `<path d="M119 36l6 6 13-13" stroke="#1B8A52" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,

  thumbs_up:
    // Butter Yellow Crewden Buddy beaming with big thumbs-up and sparkles
    `<circle cx="78" cy="84" r="62" fill="#FFF6D6" opacity="0.88"/>` +
    `<path d="M28 96c-4-28 12-46 36-52 24-6 50 4 58 28 10 30-6 60-36 64-30 4-54-12-58-40Z" fill="#EAC76A" stroke="#18171C" stroke-width="4" stroke-linejoin="round"/>` +
    `<path d="M52 78c4-8 14-8 18 0" stroke="#18171C" stroke-width="4.2" stroke-linecap="round" fill="none"/>` +
    `<path d="M84 78c4-8 14-8 18 0" stroke="#18171C" stroke-width="4.2" stroke-linecap="round" fill="none"/>` +
    `<ellipse cx="47" cy="90" rx="7.5" ry="4.2" fill="#F59E8B" opacity="0.75"/>` +
    `<ellipse cx="106" cy="90" rx="7.5" ry="4.2" fill="#F59E8B" opacity="0.75"/>` +
    `<path d="M62 96c6 12 24 12 30 0" stroke="#18171C" stroke-width="4" stroke-linecap="round" fill="none"/>` +
    // Big thumbs-up hand
    `<path d="M114 82l11-22c2-4 8-3 8 2l-1 14h14c4 0 7 4 6 8l-3 17c-1 5-5 8-10 8h-25V82Z" fill="#FFE17D" stroke="#18171C" stroke-width="3.6" stroke-linejoin="round"/>` +
    // Sparkles
    `<path d="M32 34l3 7 7 3-7 3-3 7-3-7-7-3 7-3 3-7Z" fill="#FF8C5A" stroke="#18171C" stroke-width="2" stroke-linejoin="round"/>` +
    `<path d="M132 30l2 5 5 2-5 2-2 5-2-5-5-2 5-2 2-5Z" fill="#B19AEF" stroke="#18171C" stroke-width="1.8" stroke-linejoin="round"/>`,

  ship_it:
    // Peach Crewden Buddy riding a mini rocket with speed streaks
    `<circle cx="80" cy="82" r="60" fill="#FFF0E6" opacity="0.85"/>` +
    // Speed lines
    `<path d="M18 118l22-18M28 134l20-16M48 142l14-12" stroke="#F0AB89" stroke-width="4" stroke-linecap="round"/>` +
    // Rocket body
    `<g transform="rotate(35 84 82)">` +
    `<path d="M84 18c16 12 24 30 24 52l-9 12H69l-9-12c0-22 8-40 24-52Z" fill="#FFFDF8" stroke="#18171C" stroke-width="3.8" stroke-linejoin="round"/>` +
    `<path d="M72 30c4-5 8-9 12-12 4 3 8 7 12 12H72Z" fill="#F26A8D" stroke="#18171C" stroke-width="3"/>` +
    `<path d="M60 66l-14 17 18-3M108 66l14 17-18-3" fill="#B19AEF" stroke="#18171C" stroke-width="3.4" stroke-linejoin="round"/>` +
    `<path d="M75 84l9 26 9-26Z" fill="#FFB703" stroke="#18171C" stroke-width="3" stroke-linejoin="round"/>` +
    `</g>` +
    // Peach buddy peeking out cheering
    `<path d="M40 72C40 48 55 38 74 39c20 1 30 14 28 34-2 19-16 30-35 28C48 99 38 87 40 72Z" fill="#F0AB89" stroke="#18171C" stroke-width="3.8"/>` +
    `<circle cx="62" cy="67" r="4.5" fill="#18171C"/>` +
    `<circle cx="82" cy="67" r="4.5" fill="#18171C"/>` +
    `<circle cx="63.5" cy="65.5" r="1.6" fill="#FFF"/>` +
    `<circle cx="83.5" cy="65.5" r="1.6" fill="#FFF"/>` +
    `<path d="M65 81q7 8 15 0" stroke="#18171C" stroke-width="3.4" stroke-linecap="round" fill="none"/>`,

  coffee_break:
    // Sky Blue Crewden Buddy happily holding a steaming coffee mug
    `<circle cx="80" cy="84" r="62" fill="#E9F2FE" opacity="0.88"/>` +
    `<path d="M32 92C32 54 52 38 80 38s48 16 48 54v22c0 12-9 20-20 20H52c-11 0-20-8-20-20V92Z" fill="#8CBCE9" stroke="#18171C" stroke-width="4" stroke-linejoin="round"/>` +
    `<path d="M54 74c3.5-6 11-6 14.5 0" stroke="#18171C" stroke-width="3.8" stroke-linecap="round" fill="none"/>` +
    `<path d="M90 74c3.5-6 11-6 14.5 0" stroke="#18171C" stroke-width="3.8" stroke-linecap="round" fill="none"/>` +
    `<ellipse cx="50" cy="84" rx="6.5" ry="3.8" fill="#F59E8B" opacity="0.72"/>` +
    `<ellipse cx="109" cy="84" rx="6.5" ry="3.8" fill="#F59E8B" opacity="0.72"/>` +
    `<path d="M72 88q8 7 16 0" stroke="#18171C" stroke-width="3.4" stroke-linecap="round" fill="none"/>` +
    // Steaming mug
    `<path d="M56 102h46v24c0 9-7 16-16 16H72c-9 0-16-7-16-16v-24Z" fill="#FFFDF8" stroke="#18171C" stroke-width="3.6" stroke-linejoin="round"/>` +
    `<path d="M102 108h9c6 0 10 4 10 10s-4 10-10 10h-9" stroke="#18171C" stroke-width="3.6" fill="none"/>` +
    `<ellipse cx="79" cy="102" rx="23" ry="5" fill="#7D4E38" stroke="#18171C" stroke-width="2.6"/>` +
    `<path d="M68 92c0-4 4-5 4-9M80 90c0-4 4-5 4-9M92 92c0-4 4-5 4-9" stroke="#C68B59" stroke-width="2.8" stroke-linecap="round" fill="none"/>`,

  slacking:
    // Mint Crewden Buddy happily cuddling a cute peach-coral fish
    `<circle cx="80" cy="84" r="62" fill="#DCF4FA" opacity="0.88"/>` +
    `<path d="M32 90C32 54 52 38 80 39c28 1 46 18 44 50-2 29-22 46-48 45-26-1-44-16-44-44Z" fill="#8BCBB0" stroke="#18171C" stroke-width="4" stroke-linejoin="round"/>` +
    `<ellipse cx="62" cy="70" rx="8.5" ry="10" fill="#FFFDF8" stroke="#18171C" stroke-width="2.5"/>` +
    `<ellipse cx="94" cy="70" rx="8.5" ry="10" fill="#FFFDF8" stroke="#18171C" stroke-width="2.5"/>` +
    `<circle cx="64" cy="72" r="3.8" fill="#18171C"/>` +
    `<circle cx="96" cy="72" r="3.8" fill="#18171C"/>` +
    `<path d="M72 86q7 6 14 0" stroke="#18171C" stroke-width="3.2" stroke-linecap="round" fill="none"/>` +
    // Cute fish hugged in front
    `<path d="M114 114c-9-16-32-22-52-10-8 5-12 9-12 11s4 7 12 11c20 12 43 6 52-12Z" fill="#F0AB89" stroke="#18171C" stroke-width="3.6" stroke-linejoin="round"/>` +
    `<path d="M112 114l18-14v28l-18-14Z" fill="#FFE066" stroke="#18171C" stroke-width="3.4" stroke-linejoin="round"/>` +
    `<circle cx="68" cy="111" r="4" fill="#18171C"/>` +
    `<circle cx="69.5" cy="109.5" r="1.4" fill="#FFF"/>` +
    // Bubbles
    `<circle cx="34" cy="44" r="7" fill="#FFFDF8" stroke="#18171C" stroke-width="2.4"/>` +
    `<circle cx="48" cy="28" r="4.5" fill="#FFFDF8" stroke="#18171C" stroke-width="2"/>`,

  thinking:
    // Lavender Crewden Buddy squinting thoughtfully with floating thought bubbles & "?"
    `<circle cx="76" cy="88" r="58" fill="#EFEAFF" opacity="0.88"/>` +
    `<path d="M30 96C30 60 50 44 78 46c28 2 44 20 42 48-2 28-22 44-48 42-26-2-42-16-42-40Z" fill="#B19AEF" stroke="#18171C" stroke-width="4" stroke-linejoin="round"/>` +
    `<path d="M50 74l16 4" stroke="#18171C" stroke-width="3.4" stroke-linecap="round"/>` +
    `<path d="M84 78l16-4" stroke="#18171C" stroke-width="3.4" stroke-linecap="round"/>` +
    `<circle cx="58" cy="86" r="4.8" fill="#18171C"/>` +
    `<circle cx="92" cy="86" r="4.8" fill="#18171C"/>` +
    `<path d="M68 106c5-3 11-3 16 0" stroke="#18171C" stroke-width="3.5" stroke-linecap="round" fill="none"/>` +
    // Thought cloud + question mark
    `<circle cx="116" cy="54" r="5" fill="#FFFDF8" stroke="#18171C" stroke-width="2.6"/>` +
    `<circle cx="130" cy="34" r="20" fill="#FFFDF8" stroke="#18171C" stroke-width="3.2"/>` +
    `<path d="M124 28c1-4 4.5-6 8-5 3.5 1 5.5 4 4.5 7-.8 2.5-3.2 3.5-5 5-.8.8-1 1.6-1 2.8" stroke="#7A5AF8" stroke-width="3.8" stroke-linecap="round" fill="none"/>` +
    `<circle cx="130.5" cy="43" r="2.2" fill="#7A5AF8"/>`,

  thank_you:
    // Rose Crewden Buddy holding a big warm coral heart
    `<circle cx="80" cy="84" r="62" fill="#FFF0F5" opacity="0.88"/>` +
    `<path d="M32 90C32 54 52 38 80 39c28 1 46 18 44 50-2 28-22 46-48 45-26-1-44-16-44-44Z" fill="#EAA5C2" stroke="#18171C" stroke-width="4" stroke-linejoin="round"/>` +
    `<path d="M52 72c4-6 12-6 16 0" stroke="#18171C" stroke-width="3.8" stroke-linecap="round" fill="none"/>` +
    `<path d="M88 72c4-6 12-6 16 0" stroke="#18171C" stroke-width="3.8" stroke-linecap="round" fill="none"/>` +
    `<ellipse cx="48" cy="82" rx="7" ry="4" fill="#F26A8D" opacity="0.55"/>` +
    `<ellipse cx="108" cy="82" rx="7" ry="4" fill="#F26A8D" opacity="0.55"/>` +
    `<path d="M70 86q8 8 16 0" stroke="#18171C" stroke-width="3.4" stroke-linecap="round" fill="none"/>` +
    // Big heart held in front
    `<path d="M80 144S48 124 48 104c0-10 7.5-17 16.5-17 6 0 11 3.2 15.5 8.5C84.5 90.2 89.5 87 95.5 87c9 0 16.5 7 16.5 17 0 20-32 40-32 40Z" fill="#F26A8D" stroke="#18171C" stroke-width="3.8" stroke-linejoin="round"/>` +
    `<path d="M60 102c2-5 6-7 10-7" stroke="#FFFDF8" stroke-width="3.2" stroke-linecap="round"/>` +
    `<path d="M126 36l3 6 6 3-6 3-3 6-3-6-6-3 6-3 3-6Z" fill="#FFE066" stroke="#18171C" stroke-width="2"/>`,

  celebrate:
    // Butter Yellow Buddy celebrating with party hat & colorful confetti
    `<circle cx="80" cy="86" r="60" fill="#FFF7DF" opacity="0.88"/>` +
    `<path d="M32 96C32 62 52 46 80 48c28 2 44 20 42 48-2 28-22 44-48 42-26-2-42-16-42-42Z" fill="#EAC76A" stroke="#18171C" stroke-width="4" stroke-linejoin="round"/>` +
    // Party hat
    `<path d="M62 49l18-34 18 34H62Z" fill="#B19AEF" stroke="#18171C" stroke-width="3.6" stroke-linejoin="round"/>` +
    `<circle cx="80" cy="14" r="6.5" fill="#F26A8D" stroke="#18171C" stroke-width="2.6"/>` +
    // Starry joyful face
    `<path d="M52 84c4-7 12-7 16 0" stroke="#18171C" stroke-width="4" stroke-linecap="round" fill="none"/>` +
    `<path d="M90 84c4-7 12-7 16 0" stroke="#18171C" stroke-width="4" stroke-linecap="round" fill="none"/>` +
    `<path d="M62 98h34c-2 14-10 20-17 20s-15-6-17-20Z" fill="#E85D75" stroke="#18171C" stroke-width="3.4" stroke-linejoin="round"/>` +
    // Confetti pieces
    `<circle cx="26" cy="40" r="6" fill="#8BCBB0" stroke="#18171C" stroke-width="2"/>` +
    `<rect x="122" y="34" width="12" height="12" rx="3" transform="rotate(20 128 40)" fill="#F26A8D" stroke="#18171C" stroke-width="2"/>` +
    `<circle cx="136" cy="78" r="5" fill="#8CBCE9" stroke="#18171C" stroke-width="2"/>` +
    `<path d="M22 76c6-3 8 4 14 1M124 108c5-4 8 3 13 0" stroke="#FF8C5A" stroke-width="3.4" stroke-linecap="round" fill="none"/>`,

  sos:
    // Lavender Buddy with dizzy X eyes, sweat drops, and dramatic lightning
    `<circle cx="80" cy="84" r="62" fill="#F3EEFF" opacity="0.88"/>` +
    `<path d="M32 94C32 56 52 40 80 42c28 2 46 20 44 50-2 29-22 45-48 43-26-2-44-16-44-41Z" fill="#B19AEF" stroke="#18171C" stroke-width="4" stroke-linejoin="round"/>` +
    `<path d="M50 72l16 16M66 72L50 88" stroke="#18171C" stroke-width="4.4" stroke-linecap="round"/>` +
    `<path d="M92 72l16 16M108 72L92 88" stroke="#18171C" stroke-width="4.4" stroke-linecap="round"/>` +
    `<path d="M58 108c6-6 12 6 20 0s14 6 20 0" stroke="#18171C" stroke-width="4" stroke-linecap="round" fill="none"/>` +
    // Lightning bolt & sweat
    `<path d="M30 22l-10 22h11l-7 18 20-26H33l9-14H30Z" fill="#FFE066" stroke="#18171C" stroke-width="2.8" stroke-linejoin="round"/>` +
    `<path d="M132 34c0 0 11 13 11 20a11 11 0 0 1-22 0c0-7 11-20 11-20Z" fill="#70C6FF" stroke="#18171C" stroke-width="3" stroke-linejoin="round"/>`,

  peeking:
    // Sky Buddy peeking over a warm ledge holding a magnifying glass
    `<circle cx="80" cy="84" r="62" fill="#EBF4FF" opacity="0.88"/>` +
    `<path d="M28 118C28 68 50 42 80 42s52 26 52 76H28Z" fill="#8CBCE9" stroke="#18171C" stroke-width="4" stroke-linejoin="round"/>` +
    `<ellipse cx="62" cy="84" rx="12" ry="15" fill="#FFFDF8" stroke="#18171C" stroke-width="3"/>` +
    `<ellipse cx="98" cy="84" rx="12" ry="15" fill="#FFFDF8" stroke="#18171C" stroke-width="3"/>` +
    `<circle cx="65" cy="86" r="5.5" fill="#18171C"/>` +
    `<circle cx="101" cy="86" r="5.5" fill="#18171C"/>` +
    `<circle cx="67" cy="83.5" r="2" fill="#FFF"/>` +
    `<circle cx="103" cy="83.5" r="2" fill="#FFF"/>` +
    // Ledge
    `<rect x="14" y="114" width="132" height="18" rx="9" fill="#FFE79B" stroke="#18171C" stroke-width="3.8"/>` +
    // Magnifying glass
    `<circle cx="118" cy="64" r="18" fill="#DCF4FA" fill-opacity="0.7" stroke="#18171C" stroke-width="3.8"/>` +
    `<path d="M131 77l15 15" stroke="#18171C" stroke-width="6" stroke-linecap="round"/>`,

  applause:
    // Peach Crewden Buddy clapping enthusiastically with joyful sparkles
    `<circle cx="80" cy="84" r="62" fill="#FFF0E6" opacity="0.88"/>` +
    `<path d="M32 90C32 54 52 38 80 39c28 1 46 18 44 50-2 28-22 46-48 45-26-1-44-16-44-44Z" fill="#F0AB89" stroke="#18171C" stroke-width="4" stroke-linejoin="round"/>` +
    `<path d="M52 74c4-7 12-7 16 0" stroke="#18171C" stroke-width="4" stroke-linecap="round" fill="none"/>` +
    `<path d="M88 74c4-7 12-7 16 0" stroke="#18171C" stroke-width="4" stroke-linecap="round" fill="none"/>` +
    `<ellipse cx="48" cy="84" rx="7" ry="4" fill="#E85D75" opacity="0.55"/>` +
    `<ellipse cx="108" cy="84" rx="7" ry="4" fill="#E85D75" opacity="0.55"/>` +
    `<path d="M68 88q11 11 22 0" stroke="#18171C" stroke-width="3.6" stroke-linecap="round" fill="none"/>` +
    // Clapping hands
    `<ellipse cx="64" cy="124" rx="18" ry="13" transform="rotate(-18 64 124)" fill="#FFE17D" stroke="#18171C" stroke-width="3.6"/>` +
    `<ellipse cx="96" cy="124" rx="18" ry="13" transform="rotate(18 96 124)" fill="#FFE17D" stroke="#18171C" stroke-width="3.6"/>` +
    `<path d="M80 100v-10M64 106l-6-8M96 106l6-8" stroke="#FF6B4A" stroke-width="3.4" stroke-linecap="round"/>` +
    `<path d="M30 34l3 6 6 3-6 3-3 6-3-6-6-3 6-3 3-6Z" fill="#FFE066" stroke="#18171C" stroke-width="2"/>`,

  goodnight:
    // Cozy starry night circle + sleeping Lavender Buddy with nightcap & crescent moon
    `<circle cx="80" cy="82" r="64" fill="#2A254B" stroke="#18171C" stroke-width="4"/>` +
    `<path d="M38 106C38 74 56 58 80 60c24 2 40 18 38 44-2 22-18 34-40 33-22-1-40-12-40-31Z" fill="#B19AEF" stroke="#18171C" stroke-width="3.8" stroke-linejoin="round"/>` +
    // Sleeping closed eyes
    `<path d="M56 96c4 5 12 5 16 0" stroke="#18171C" stroke-width="3.8" stroke-linecap="round" fill="none"/>` +
    `<path d="M86 96c4 5 12 5 16 0" stroke="#18171C" stroke-width="3.8" stroke-linecap="round" fill="none"/>` +
    `<ellipse cx="52" cy="105" rx="6" ry="3.4" fill="#F59E8B" opacity="0.7"/>` +
    `<ellipse cx="106" cy="105" rx="6" ry="3.4" fill="#F59E8B" opacity="0.7"/>` +
    `<circle cx="79" cy="112" r="4.5" fill="#E88B9A" stroke="#18171C" stroke-width="2.6"/>` +
    // Crescent moon & stars
    `<path d="M112 30c-10 1-17 9-16 19 1 9 10 16 19 14-7-2-11-8-10-15 .5-7 5-12 11-15-1.5-2-2.6-3-4-3Z" fill="#FFE066" stroke="#18171C" stroke-width="2.6" stroke-linejoin="round"/>` +
    `<path d="M44 40h13l-13 13h13" stroke="#FFFDF8" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" fill="none"/>` +
    `<circle cx="68" cy="36" r="3" fill="#FFE066"/>` +
    `<circle cx="34" cy="70" r="2.6" fill="#FFFDF8"/>`,

  good_morning:
    // Butter Yellow Buddy stretching happily under a warm rising sun
    `<circle cx="80" cy="84" r="62" fill="#FFF5D6" opacity="0.9"/>` +
    // Rising sun in top-right corner clear of outstretched arms
    `<circle cx="132" cy="28" r="13.5" fill="#FFB703" stroke="#18171C" stroke-width="3"/>` +
    `<path d="M132 7v5M153 28h-5M116 13l3.5 3.5M148 13l-3.5 3.5M148 43l-3.5-3.5" stroke="#FF8C42" stroke-width="3" stroke-linecap="round"/>` +
    // Stretching arms
    `<path d="M36 78l-14-24c-3-5 3-11 9-7l18 14" fill="#EAC76A" stroke="#18171C" stroke-width="3.8" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<path d="M114 78l12-22c3-5-3-11-9-7l-16 13" fill="#EAC76A" stroke="#18171C" stroke-width="3.8" stroke-linecap="round" stroke-linejoin="round"/>` +
    // Buddy body
    `<path d="M36 98C36 64 54 48 80 49c26 1 42 18 40 48-2 26-20 40-44 39-24-1-40-14-40-38Z" fill="#EAC76A" stroke="#18171C" stroke-width="4" stroke-linejoin="round"/>` +
    `<path d="M56 84c3.5-6 11-6 14.5 0" stroke="#18171C" stroke-width="4" stroke-linecap="round" fill="none"/>` +
    `<path d="M88 84c3.5-6 11-6 14.5 0" stroke="#18171C" stroke-width="4" stroke-linecap="round" fill="none"/>` +
    `<ellipse cx="52" cy="95" rx="7" ry="4" fill="#F59E8B" opacity="0.75"/>` +
    `<ellipse cx="106" cy="95" rx="7" ry="4" fill="#F59E8B" opacity="0.75"/>` +
    `<path d="M68 102c5 9 19 9 24 0" stroke="#18171C" stroke-width="3.8" stroke-linecap="round" fill="none"/>`,

  off_work:
    // Mint Buddy dashing off happily carrying a briefcase with speed lines & sparkles
    `<circle cx="80" cy="84" r="62" fill="#FFF0E0" opacity="0.9"/>` +
    // Motion streaks
    `<path d="M12 72h22M8 90h20M16 108h18" stroke="#8BCBB0" stroke-width="4" stroke-linecap="round"/>` +
    // Leaping Mint Buddy
    `<path d="M36 90C36 56 54 40 80 41c26 1 42 18 40 48-2 27-20 42-44 41-24-1-40-15-40-40Z" fill="#8BCBB0" stroke="#18171C" stroke-width="4" stroke-linejoin="round"/>` +
    `<path d="M60 76c3.5-6.5 11-6.5 14.5 0" stroke="#18171C" stroke-width="4" stroke-linecap="round" fill="none"/>` +
    `<path d="M90 76c3.5-6.5 11-6.5 14.5 0" stroke="#18171C" stroke-width="4" stroke-linecap="round" fill="none"/>` +
    `<ellipse cx="56" cy="87" rx="6.5" ry="3.8" fill="#F59E8B" opacity="0.75"/>` +
    `<ellipse cx="108" cy="87" rx="6.5" ry="3.8" fill="#F59E8B" opacity="0.75"/>` +
    `<path d="M70 92h24c-1 11-7 16-12 16s-11-5-12-16Z" fill="#E85D75" stroke="#18171C" stroke-width="3.2" stroke-linejoin="round"/>` +
    // Cute work bag / briefcase swinging happily on the right
    `<path d="M118 96v-6c0-4 3-6 7-6h6c4 0 7 2 7 6v6" stroke="#18171C" stroke-width="3.4" fill="none"/>` +
    `<rect x="108" y="96" width="40" height="30" rx="8" fill="#C68B59" stroke="#18171C" stroke-width="3.6"/>` +
    `<path d="M108 108h40" stroke="#18171C" stroke-width="2.8"/>` +
    `<rect x="124" y="104" width="8" height="8" rx="2" fill="#FFE066" stroke="#18171C" stroke-width="2.2"/>` +
    // Joy sparkle
    `<path d="M132 30l3 6 6 3-6 3-3 6-3-6-6-3 6-3 3-6Z" fill="#FFE066" stroke="#18171C" stroke-width="2"/>`,

  on_the_way:
    // Sky Blue Buddy zipping on a mini scooter with speed lines
    `<circle cx="80" cy="84" r="62" fill="#E9F2FE" opacity="0.9"/>` +
    `<path d="M12 88h20M18 104h16" stroke="#8CBCE9" stroke-width="4" stroke-linecap="round"/>` +
    // Buddy leaning forward
    `<path d="M38 78C38 48 56 34 80 35c24 1 38 15 36 42-2 24-18 36-40 35-22-1-38-13-38-34Z" fill="#8CBCE9" stroke="#18171C" stroke-width="4" stroke-linejoin="round"/>` +
    `<circle cx="70" cy="68" r="4.8" fill="#18171C"/>` +
    `<circle cx="96" cy="68" r="4.8" fill="#18171C"/>` +
    `<circle cx="71.5" cy="66.5" r="1.7" fill="#FFF"/>` +
    `<circle cx="97.5" cy="66.5" r="1.7" fill="#FFF"/>` +
    `<path d="M76 84c4 6 12 6 16 0" stroke="#18171C" stroke-width="3.5" stroke-linecap="round" fill="none"/>` +
    // Scooter deck, handlebar & wheels
    `<path d="M38 122h76l10-52h12" stroke="#18171C" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" fill="none"/>` +
    `<circle cx="48" cy="132" r="11" fill="#FFE066" stroke="#18171C" stroke-width="3.6"/>` +
    `<circle cx="112" cy="132" r="11" fill="#FFE066" stroke="#18171C" stroke-width="3.6"/>`,

  hold_on:
    // Peach Buddy raising one finger with a crisp floating clock badge
    `<circle cx="80" cy="84" r="62" fill="#FFF1E6" opacity="0.9"/>` +
    `<path d="M32 94C32 58 52 42 80 43c28 1 44 18 42 48-2 28-22 44-46 43-24-1-44-15-44-40Z" fill="#F0AB89" stroke="#18171C" stroke-width="4" stroke-linejoin="round"/>` +
    `<circle cx="62" cy="80" r="5" fill="#18171C"/>` +
    `<circle cx="92" cy="80" r="5" fill="#18171C"/>` +
    `<circle cx="63.5" cy="78.5" r="1.8" fill="#FFF"/>` +
    `<circle cx="93.5" cy="78.5" r="1.8" fill="#FFF"/>` +
    `<ellipse cx="52" cy="91" rx="6.5" ry="3.8" fill="#E85D75" opacity="0.5"/>` +
    `<ellipse cx="102" cy="91" rx="6.5" ry="3.8" fill="#E85D75" opacity="0.5"/>` +
    `<circle cx="77" cy="98" r="5" fill="#E85D75" stroke="#18171C" stroke-width="2.8"/>` +
    // Raised "1 sec" hand (index finger up + curled palm)
    `<path d="M118 64c0-5 8-5 8 0v22h8c4 0 7 3 7 7v11c0 7-5 12-12 12h-11c-6 0-11-5-11-11V93c0-4 3-7 7-7h4V64Z" fill="#FFE17D" stroke="#18171C" stroke-width="3.4" stroke-linejoin="round"/>` +
    `<path d="M126 94h8M126 102h8" stroke="#18171C" stroke-width="2.4" stroke-linecap="round"/>` +
    // Floating mini clock badge
    `<circle cx="128" cy="36" r="20" fill="#FFFDF8" stroke="#18171C" stroke-width="3.4"/>` +
    `<path d="M128 24v12l8 5" stroke="#7A5AF8" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,

  watching_drama:
    // Mint Buddy munching a crisp red watermelon slice with wide curious eyes
    `<circle cx="80" cy="84" r="62" fill="#E6F8EE" opacity="0.9"/>` +
    `<path d="M32 90C32 54 52 38 80 39c28 1 46 18 44 50-2 28-22 45-48 44-26-1-44-16-44-43Z" fill="#8BCBB0" stroke="#18171C" stroke-width="4" stroke-linejoin="round"/>` +
    `<ellipse cx="62" cy="72" rx="9" ry="11" fill="#FFFDF8" stroke="#18171C" stroke-width="2.6"/>` +
    `<ellipse cx="96" cy="72" rx="9" ry="11" fill="#FFFDF8" stroke="#18171C" stroke-width="2.6"/>` +
    `<circle cx="65" cy="73" r="4.2" fill="#18171C"/>` +
    `<circle cx="99" cy="73" r="4.2" fill="#18171C"/>` +
    `<circle cx="66.5" cy="71" r="1.5" fill="#FFF"/>` +
    `<circle cx="100.5" cy="71" r="1.5" fill="#FFF"/>` +
    // Big watermelon slice held up to mouth
    `<path d="M34 102c6 26 24 40 46 40s40-14 46-40H34Z" fill="#52B788" stroke="#18171C" stroke-width="3.8" stroke-linejoin="round"/>` +
    `<path d="M44 102c5 18 18 28 36 28s31-10 36-28H44Z" fill="#F26A8D" stroke="#18171C" stroke-width="3" stroke-linejoin="round"/>` +
    `<circle cx="64" cy="112" r="3" fill="#18171C"/>` +
    `<circle cx="80" cy="118" r="3" fill="#18171C"/>` +
    `<circle cx="96" cy="112" r="3" fill="#18171C"/>`,

  overtime:
    // Lavender Buddy furiously typing at a glowing laptop under a cozy desk lamp
    `<circle cx="80" cy="84" r="62" fill="#ECE8FF" opacity="0.9"/>` +
    `<path d="M34 86C34 52 54 38 80 39c26 1 44 16 42 46-2 25-20 38-44 37-24-1-44-13-44-36Z" fill="#B19AEF" stroke="#18171C" stroke-width="4" stroke-linejoin="round"/>` +
    // Focused slightly tired eyes + dark circles
    `<circle cx="62" cy="72" r="5" fill="#18171C"/>` +
    `<circle cx="96" cy="72" r="5" fill="#18171C"/>` +
    `<path d="M55 81c4 3 10 3 14 0M89 81c4 3 10 3 14 0" stroke="#6B5B95" stroke-width="2.6" stroke-linecap="round" fill="none"/>` +
    `<path d="M72 88h14" stroke="#18171C" stroke-width="3.4" stroke-linecap="round"/>` +
    // Laptop in front
    `<rect x="38" y="96" width="84" height="44" rx="10" fill="#FFFDF8" stroke="#18171C" stroke-width="3.8"/>` +
    `<circle cx="80" cy="118" r="6" fill="#8CBCE9" stroke="#18171C" stroke-width="2.4"/>` +
    // Sweat drop + sparks
    `<path d="M128 36c0 0 9 11 9 17a9 9 0 0 1-18 0c0-6 9-17 9-17Z" fill="#70C6FF" stroke="#18171C" stroke-width="2.6"/>` +
    `<path d="M26 44l6 8M18 58h10" stroke="#FF8C5A" stroke-width="3.4" stroke-linecap="round"/>`,

  lol:
    // Butter Yellow Buddy laughing hysterically with twin joy tears
    `<circle cx="80" cy="84" r="62" fill="#FFF7D6" opacity="0.9"/>` +
    `<g transform="rotate(-8 80 86)">` +
    `<path d="M32 94C32 56 52 40 80 41c28 1 46 18 44 50-2 29-22 46-48 45-26-1-44-16-44-42Z" fill="#FFE17D" stroke="#18171C" stroke-width="4" stroke-linejoin="round"/>` +
    `<path d="M50 74c5-8 15-8 20 0" stroke="#18171C" stroke-width="4.4" stroke-linecap="round" fill="none"/>` +
    `<path d="M90 74c5-8 15-8 20 0" stroke="#18171C" stroke-width="4.4" stroke-linecap="round" fill="none"/>` +
    `<path d="M54 90h52c-2 20-14 28-26 28s-24-8-26-28Z" fill="#E85D75" stroke="#18171C" stroke-width="3.8" stroke-linejoin="round"/>` +
    `<path d="M58 90h44v9H58Z" fill="#FFFDF8"/>` +
    // Tears of joy
    `<path d="M40 82c-9 6-14 15-10 21 4 4 12 0 14-8l2-10-6-3Z" fill="#70C6FF" stroke="#18171C" stroke-width="3" stroke-linejoin="round"/>` +
    `<path d="M120 82c9 6 14 15 10 21-4 4-12 0-14-8l-2-10 6-3Z" fill="#70C6FF" stroke="#18171C" stroke-width="3" stroke-linejoin="round"/>` +
    `</g>`,

  big_cry:
    // Sky Blue Buddy dramatically crying twin waterfalls
    `<circle cx="80" cy="84" r="62" fill="#E5F3FF" opacity="0.9"/>` +
    `<path d="M32 90C32 54 52 38 80 39c28 1 46 18 44 50-2 28-22 46-48 45-26-1-44-16-44-44Z" fill="#8CBCE9" stroke="#18171C" stroke-width="4" stroke-linejoin="round"/>` +
    // Twin waterfall tear streams
    `<path d="M50 80v54c0 5 10 6 14 2V80Z" fill="#70C6FF" stroke="#18171C" stroke-width="3" stroke-linejoin="round"/>` +
    `<path d="M96 80v54c0 5 10 6 14 2V80Z" fill="#70C6FF" stroke="#18171C" stroke-width="3" stroke-linejoin="round"/>` +
    // Crying shut eyes & open wailing mouth
    `<path d="M48 70l18 8-18 5" stroke="#18171C" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round" fill="none"/>` +
    `<path d="M112 70l-18 8 18 5" stroke="#18171C" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round" fill="none"/>` +
    `<ellipse cx="80" cy="108" rx="13" ry="15" fill="#E85D75" stroke="#18171C" stroke-width="3.6"/>`,

  oops:
    // Rose Buddy blushing shyly, scratching head with a cute sweat drop
    `<circle cx="80" cy="84" r="62" fill="#FFF0F5" opacity="0.9"/>` +
    `<path d="M34 94C34 58 54 42 80 43c26 1 44 18 42 48-2 28-20 44-44 43-24-1-44-15-44-40Z" fill="#EAA5C2" stroke="#18171C" stroke-width="4" stroke-linejoin="round"/>` +
    `<path d="M54 80c3-6 11-6 14 0" stroke="#18171C" stroke-width="4" stroke-linecap="round" fill="none"/>` +
    `<path d="M90 80c3-6 11-6 14 0" stroke="#18171C" stroke-width="4" stroke-linecap="round" fill="none"/>` +
    `<ellipse cx="48" cy="92" rx="9" ry="5" fill="#F26A8D" opacity="0.7"/>` +
    `<ellipse cx="110" cy="92" rx="9" ry="5" fill="#F26A8D" opacity="0.7"/>` +
    `<path d="M70 100c3 5 11 5 14 0" stroke="#18171C" stroke-width="3.6" stroke-linecap="round" fill="none"/>` +
    // Distinct cute hand raised shyly scratching top of head
    `<path d="M108 56l10-14c4-5 12-2 11 5l-3 14c-1 5-6 9-12 8-5-1-9-6-6-13Z" fill="#FFE17D" stroke="#18171C" stroke-width="3.5" stroke-linejoin="round"/>` +
    `<path d="M114 48l4 5M119 45l3 6" stroke="#18171C" stroke-width="2.3" stroke-linecap="round"/>` +
    // Sweat drop
    `<path d="M36 42c0 0 9 11 9 17a9 9 0 0 1-18 0c0-6 9-17 9-17Z" fill="#70C6FF" stroke="#18171C" stroke-width="2.6"/>`,

  cheers:
    // Peach Buddy raising two frothy clinking glasses with celebratory burst
    `<circle cx="80" cy="84" r="62" fill="#FFF5DA" opacity="0.9"/>` +
    `<path d="M34 86C34 54 54 40 80 41c26 1 44 16 42 44-2 24-20 38-44 37-24-1-44-13-44-36Z" fill="#F0AB89" stroke="#18171C" stroke-width="4" stroke-linejoin="round"/>` +
    `<path d="M54 72c3.5-6 11-6 14.5 0" stroke="#18171C" stroke-width="3.8" stroke-linecap="round" fill="none"/>` +
    `<path d="M90 72c3.5-6 11-6 14.5 0" stroke="#18171C" stroke-width="3.8" stroke-linecap="round" fill="none"/>` +
    `<path d="M68 86q12 10 24 0" stroke="#18171C" stroke-width="3.6" stroke-linecap="round" fill="none"/>` +
    // Two clinking mugs in foreground
    `<g transform="rotate(-14 58 118)"><rect x="42" y="96" width="30" height="42" rx="7" fill="#FFC845" stroke="#18171C" stroke-width="3.4"/><path d="M42 96h30v10H42Z" fill="#FFFDF8"/></g>` +
    `<g transform="rotate(14 102 118)"><rect x="88" y="96" width="30" height="42" rx="7" fill="#FFC845" stroke="#18171C" stroke-width="3.4"/><path d="M88 96h30v10H88Z" fill="#FFFDF8"/></g>` +
    `<path d="M80 78v-10M66 82l-6-8M94 82l6-8" stroke="#FF6B4A" stroke-width="3.4" stroke-linecap="round"/>`,

  lunch_time:
    // Butter Yellow Buddy beaming with chopsticks & steaming rice bowl
    `<circle cx="80" cy="84" r="62" fill="#FFF4DE" opacity="0.9"/>` +
    `<path d="M32 88C32 54 52 38 80 39c28 1 46 18 44 48-2 26-22 42-48 41-26-1-44-15-44-40Z" fill="#EAC76A" stroke="#18171C" stroke-width="4" stroke-linejoin="round"/>` +
    `<path d="M52 70c4-6 12-6 16 0" stroke="#18171C" stroke-width="4" stroke-linecap="round" fill="none"/>` +
    `<path d="M88 70c4-6 12-6 16 0" stroke="#18171C" stroke-width="4" stroke-linecap="round" fill="none"/>` +
    `<ellipse cx="48" cy="81" rx="7" ry="4" fill="#F59E8B" opacity="0.75"/>` +
    `<ellipse cx="108" cy="81" rx="7" ry="4" fill="#F59E8B" opacity="0.75"/>` +
    `<path d="M68 84q10 9 20 0" stroke="#18171C" stroke-width="3.6" stroke-linecap="round" fill="none"/>` +
    // Rice mound & bowl
    `<path d="M50 106c6-12 54-12 60 0Z" fill="#FFFDF8" stroke="#18171C" stroke-width="3.2" stroke-linejoin="round"/>` +
    `<path d="M44 106h72c-4 22-18 32-36 32s-32-10-36-32Z" fill="#F26A8D" stroke="#18171C" stroke-width="3.8" stroke-linejoin="round"/>` +
    // Chopsticks
    `<path d="M98 98l32-24M104 104l30-16" stroke="#7D4E38" stroke-width="4.2" stroke-linecap="round"/>`,

  pro_respect:
    // Lavender Buddy wearing golden crown & shades giving star-studded respect
    `<circle cx="80" cy="86" r="60" fill="#EFEAFF" opacity="0.9"/>` +
    `<path d="M32 96C32 62 52 46 80 48c28 2 44 20 42 48-2 28-22 44-48 42-26-2-42-16-42-42Z" fill="#B19AEF" stroke="#18171C" stroke-width="4" stroke-linejoin="round"/>` +
    // Golden crown on top
    `<path d="M54 50l6-26 20 14 20-14 6 26H54Z" fill="#FFE066" stroke="#18171C" stroke-width="3.6" stroke-linejoin="round"/>` +
    `<circle cx="80" cy="40" r="4" fill="#F26A8D"/>` +
    // Cool shades
    `<rect x="46" y="74" width="30" height="18" rx="7" fill="#23212E" stroke="#18171C" stroke-width="3"/>` +
    `<rect x="84" y="74" width="30" height="18" rx="7" fill="#23212E" stroke="#18171C" stroke-width="3"/>` +
    `<path d="M76 81h8" stroke="#18171C" stroke-width="3.6"/>` +
    `<path d="M52 80l8-3M90 80l8-3" stroke="#8CE0FF" stroke-width="2.4" stroke-linecap="round"/>` +
    `<path d="M66 106c8 7 20 6 28-3" stroke="#18171C" stroke-width="3.8" stroke-linecap="round" fill="none"/>` +
    // Sparkles
    `<path d="M26 42l3 6 6 3-6 3-3 6-3-6-6-3 6-3 3-6Z" fill="#FFE066" stroke="#18171C" stroke-width="2"/>` +
    `<path d="M134 46l2.5 5 5 2.5-5 2.5-2.5 5-2.5-5-5-2.5 5-2.5 2.5-5Z" fill="#FF8C5A" stroke="#18171C" stroke-width="1.8"/>`,
};

/** Wrap an inline emoji inner markup into a standalone SVG document string. */
export function buildInlineEmojiSvgDocument(id: string): string {
  const inner = INLINE_EMOJI_SVG_INNER[id];
  if (!inner) throw new Error(`Unknown inline emoji artwork id: ${id}`);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" fill="none">${inner}</svg>`;
}

/** Wrap a Crewden Buddy sticker inner markup into a standalone SVG document string. */
export function buildStickerSvgDocument(id: string): string {
  const inner = STICKER_SVG_INNER[id];
  if (!inner) throw new Error(`Unknown sticker artwork id: ${id}`);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160" width="160" height="160" fill="none">${inner}</svg>`;
}
