/** Structural host invariants for an authenticated owner turn; semantic target matching belongs to NanoApproval. */
export function computerScope(text: string, clipboard: boolean) {
  if (clipboard) return { clipboard: true, browser: false, desktop: false, isolatedOnly: false };
  const isolatedOnly = /隔离|干净|独立.{0,6}(?:环境|profile)|isolated|clean profile/i.test(text);
  return { clipboard: false, browser: true, desktop: true, isolatedOnly };
}

/** Return true when a desktop `computer_use` call explicitly requests foreground delivery. */
export function isForegroundComputerCall(action: string, input?: Record<string, unknown>): boolean {
  if (!input || typeof input !== 'object') return false;
  if (input.delivery_mode === 'foreground') return true;
  if (action === 'run_steps' && Array.isArray(input.steps)) {
    return input.steps.some(
      (step) => Boolean(step && typeof step === 'object' && (step as Record<string, unknown>).delivery_mode === 'foreground'),
    );
  }
  return false;
}

const FOREGROUND_ZH_DENY =
  /(?:不要|别|不能|禁止|不许|不允许|拒绝|勿|不要把|别把|无需|不需要|不用).{0,14}(?:切(?:到|换)?前台|前台(?:操作|切|接管|显示|模式|点击|输入)|置顶|拉到前台|抢焦点|foreground)|(?:不要|别)私自.{0,8}(?:切|切换|改用).{0,10}(?:前台|foreground)|(?:征求|先问|询问).{0,8}(?:同意|确认)/u;
const FOREGROUND_EN_DENY =
  /\b(?:do\s+not|don'?t|never|no|not|without|refuse|disallow|deny|avoid)\b.{0,24}\b(?:foreground|bring\s+(?:it\s+|the\s+window\s+)?to\s+(?:the\s+)?front|steal\s+focus|activate\s+the\s+window|focus\s+the\s+window)\b/i;
const FOREGROUND_QUESTION =
  /[?？]\s*$|(?:为什么|为何|是否需要|能不能不|为何要).{0,14}(?:切(?:到)?前台|前台|foreground)|\b(?:why|how\s+come)\b.{0,28}\bforeground\b/iu;

const FOREGROUND_ZH_ALLOW =
  /(?:可以|允许|同意|行|好(?:的)?|批准|没问题|确认|请)[^。！？!?\n]{0,20}(?:切(?:到|换到|换)?前台|拉到前台|前台(?:操作|执行|点击|输入|接管|模式)|置顶(?:一下|窗口)?|激活窗口|delivery_mode\s*[:=]\s*["']?foreground["']?|(?:使用|切到|切换)\s*foreground)|(?:同意|允许|批准|可以)(?:临时)?(?:切|切换|抢焦点|置顶)/u;
const FOREGROUND_EN_ALLOW =
  /\b(?:yes|ok(?:ay)?|sure|go\s+ahead|allow|approve|permit|please|you\s+can|feel\s+free|confirmed?)\b[^.!?\n]{0,40}\b(?:foreground(?:\s+mode|\s+delivery|\s+control)?|delivery_mode\s*[:=]\s*["']?foreground["']?|bring\s+(?:it|that|the\s+window)\s+to\s+(?:the\s+)?front|activate\s+the\s+window|focus\s+the\s+window|switch\s+to\s+(?:the\s+)?foreground)\b/i;

const SHORT_OWNER_AFFIRMATION =
  /^(?:可以|好的?|行|同意|允许|批准|没问题|确认|继续|可以的|好呀|好啊|嗯(?:，|\s*)?可以|yes|y|ok(?:ay)?|sure|go\s+ahead|yes,?\s*go\s+ahead|approved?|allow|proceed|do\s+it)[。！!.\s]*$/iu;

/** Detect when a recent assistant message explicitly asked the owner to confirm temporary foreground takeover. */
export function assistantAskedForegroundConsent(text: string): boolean {
  const normalized = text.trim();
  if (!normalized) return false;
  const mentionsForeground =
    /(?:切(?:到|换到)?前台|临时.{0,6}前台|前台(?:点击|操作|模式|执行|接管)|delivery_mode["'`:=\s]+foreground|\bforeground\b|bring\s+(?:the\s+window|it)\s+to\s+(?:the\s+)?front)/iu.test(
      normalized,
    );
  const asksConsent =
    /[?？]|(?:是否|能否|可否|需要您?|请)(?:确认|同意|允许|授权)|(?:征求|等待).{0,8}(?:同意|确认)|\b(?:confirm|approve|permission|okay|ok\s+if|would\s+you\s+like\s+me\s+to|may\s+i)\b/iu.test(
      normalized,
    );
  return mentionsForeground && asksConsent;
}

/** Recognize explicit owner consent to briefly bring a target window to the foreground. */
export function permitsForegroundTakeover(
  text: string,
  options?: { assistantAskedForeground?: boolean },
): boolean {
  const lines = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  // Evaluate from the most recent owner instruction backwards so a later refusal overrides an earlier grant.
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (FOREGROUND_ZH_DENY.test(line) || FOREGROUND_EN_DENY.test(line)) return false;
    if (FOREGROUND_QUESTION.test(line)) continue;
    if (FOREGROUND_ZH_ALLOW.test(line) || FOREGROUND_EN_ALLOW.test(line)) return true;
    if (i === lines.length - 1 && options?.assistantAskedForeground && SHORT_OWNER_AFFIRMATION.test(line)) {
      return true;
    }
  }
  return false;
}

export function scopeAllows(
  _text: string,
  scope: ReturnType<typeof computerScope>,
  surface: 'browser' | 'desktop',
  action: string,
  input: Record<string, unknown>,
) {
  if (action === 'read_clipboard') return surface === 'desktop' && scope.clipboard;
  if (!scope[surface]) return false;
  if (surface === 'browser' && action === 'open' && scope.isolatedOnly && input.mode !== 'isolated') {
    return false;
  }
  // Every open/navigate/new_tab/bind/click/type/upload action enters NanoApproval with host_observation
  // and full retained conversation instructions, supporting natural language and multi-turn follow-ups.
  return true;
}

/** A same-app ambiguity needs a window the owner actually identified in the conversation. */
export function permitsWindow(text: string, window: { title: string; candidates: number }) {
  const matches = [
    ...text.matchAll(/(?:[「“"]([^」”"\n]+)[」”"]\s*(?:的)?窗口|\bwindow\s+[「“"]([^」”"\n]+)[」”"])/giu),
  ];
  const lastNamed = matches.at(-1);
  if (lastNamed) return window.title === (lastNamed[1] ?? lastNamed[2]);
  return window.candidates === 1 || (!!window.title && text.includes(window.title));
}
