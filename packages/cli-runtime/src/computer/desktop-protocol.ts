import { basename } from 'node:path';
import { z } from 'zod';
import type { ComputerContent } from './backend.js';
import type { openMcp } from './mcp.js';

export const macAppId = z
  .string()
  .max(255)
  .regex(/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/);
export const winAppId = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine((value) => !/[\r\n\0]/.test(value), 'Invalid application identifier.');
export const id = z.number().int().positive();
export const element = z.string().regex(/^s[0-9a-f]{8}:\d+$/);
export const coord = z.number().int().nonnegative();
export const point = { x: coord, y: coord };
export const deliveryModeSchema = z.enum(['background', 'foreground']);
export const noArgs = z.strictObject({});
export const modifierSchema = z.enum(['cmd', 'command', 'ctrl', 'control', 'shift', 'alt', 'option', 'win', 'meta', 'super']);

const NAV_KEYS = new Set(['tab', 'pageup', 'pagedown']);
const ALLOWED_PLAIN_KEYS = new Set([
  'tab',
  'pageup',
  'pagedown',
  'enter',
  'return',
  'escape',
  'esc',
  'backspace',
  'delete',
  'space',
  'up',
  'down',
  'left',
  'right',
  'home',
  'end',
]);
const ALLOWED_EDIT_SHORTCUT_KEYS = new Set(['a', 'c', 'v', 'x', 'z', 'y', 's', 'f']);

/** Build platform-tailored live action descriptions for desktop `describe`. */
export function descriptionsForPlatform(platform: NodeJS.Platform): Record<string, string> {
  const isWin = platform === 'win32';
  return {
    status: isWin
      ? 'Show local Windows CuaDriver availability and interactive session readiness.'
      : 'Show local macOS CuaDriver permission status (Accessibility & Screen Recording) and setup guidance.',
    list_apps: isWin
      ? '{}: list running non-restricted Windows applications with normalized app identifiers (exe/AUMID), names, and PIDs.'
      : '{}: list running non-restricted macOS applications with bundle identifiers, names, and PIDs.',
    launch_app: isWin
      ? '{app}: silently launch a non-restricted Windows app without stealing focus (pass an exe name, AUMID, or app name from list_apps; no URLs or arguments).'
      : '{app}: silently launch a non-restricted macOS app without stealing focus (pass a bundle_id or app name; no URLs or arguments).',
    list_windows: isWin
      ? '{app, title?}: Windows app identifier (exe or AUMID from list_apps) and optional exact window title. Returns matching window IDs.'
      : '{app, title?}: exact macOS bundle identifier and optional exact window title. Returns matching window IDs.',
    bind: '{app, pid, window_id}: bind this specific window for observation and actions.',
    snapshot: '{query?, since?, max_elements?}: read visible accessibility elements and element_tokens in the bound window. Pass since:"latest" for incremental diffs.',
    screenshot: '{max_image_dimension?}: capture the bound window image and save a workspace-private PNG path.',
    click:
      '{element_token | x+y, button?, count?, delivery_mode?}: click by element_token or screenshot pixel coordinates (button: left|right, count: 1|2). Default delivery_mode is "background"; use "foreground" only after explicit owner confirmation.',
    type:
      '{element_token | x+y, text, replace?, delivery_mode?}: type into a control or screenshot point; replace:true with element_token uses semantic set_value. Default delivery_mode is "background".',
    drag: '{from_x, from_y, to_x, to_y, button?, delivery_mode?}: drag between screenshot pixel coordinates inside the bound window.',
    scroll: '{direction, amount?, x?, y?, delivery_mode?}: scroll the bound window up, down, left, or right.',
    move: '{x, y}: move the synthetic background cursor to screenshot pixel coordinates (hover).',
    key:
      '{key, modifiers?, delivery_mode?}: send a safe key (enter/return/escape/backspace/delete/space/tab/pageup/pagedown/home/end/arrows) or safe editing shortcut (cmd/ctrl + a/c/v/x/z/y/s/f). OS window-switch/quit hotkeys are blocked.',
    run_steps:
      '{steps, observe?, delivery_mode?}: execute up to 16 flat step objects in order on the bound window (e.g. [{action:"click", element_token}, {action:"type", element_token, text}, {action:"key", key, modifiers?}, {action:"scroll", direction}, {action:"move", x, y}] — do not nest fields under input) with optional incremental observation.',
    read_clipboard: '{}: read system clipboard text once on the node owner’s explicit clipboard assignment.',
  };
}

export const rawAppSchema = z.object({
  bundle_id: z.string().nullable().optional(),
  aumid: z.string().nullable().optional(),
  kind: z.string().nullable().optional(),
  name: z.string().nullable().optional(),
  launch_path: z.string().nullable().optional(),
  executable_path: z.string().nullable().optional(),
  pid: z.number().int(),
  running: z.boolean().nullable().optional(),
  active: z.boolean().nullable().optional(),
});

export const appsResponseSchema = z.object({
  apps: z.array(rawAppSchema),
});

export const rawWindowSchema = z.object({
  pid: id,
  window_id: id,
  title: z.string().nullable().optional(),
  layer: z.number().nullable().optional(),
  is_on_screen: z.boolean().nullable().optional(),
  z_index: z.number().nullable().optional(),
  app: z.string().nullable().optional(),
  app_name: z.string().nullable().optional(),
  bundle_id: z.string().nullable().optional(),
  aumid: z.string().nullable().optional(),
  executable_path: z.string().nullable().optional(),
  launch_path: z.string().nullable().optional(),
});

export const windowsResponseSchema = z.object({
  windows: z.array(rawWindowSchema),
});

export type RawApp = z.infer<typeof rawAppSchema>;
export type RawWindow = z.infer<typeof rawWindowSchema>;
export type DesktopMcpClient = Awaited<ReturnType<typeof openMcp>>;

export type WindowTarget = { app: string; pid: number; window_id: number };
export type BoundWindow = WindowTarget & {
  title: string;
  foreground: number | undefined;
  pixels: boolean;
  snapshotId?: string;
  priorIncrementalIds: Set<string>;
  rowLabels: Map<number, string>;
  refs: Map<string, string>;
};

export type NavigationLease = { window: BoundWindow; key: string; until: number };

export const text = (value: unknown): ComputerContent[] => [{ type: 'text', text: JSON.stringify(value) }];
export const navigationTTL = 30_000;

function normalizeModifier(mod: z.infer<typeof modifierSchema>): 'cmd' | 'ctrl' | 'shift' | 'alt' | 'win' {
  switch (mod) {
    case 'command':
    case 'cmd':
      return 'cmd';
    case 'control':
    case 'ctrl':
      return 'ctrl';
    case 'option':
    case 'alt':
      return 'alt';
    case 'meta':
    case 'super':
    case 'win':
      return 'win';
    case 'shift':
      return 'shift';
  }
}

/** Validate a key/modifier combination against the safe allowlist and OS destructive/switch hotkey blocklist. */
export function validateSafeDesktopKey(
  rawKey: string,
  rawModifiers?: readonly z.infer<typeof modifierSchema>[],
): { key: string; modifiers: ('cmd' | 'ctrl' | 'shift' | 'alt')[]; isNavigation: boolean } {
  const key = rawKey.trim().toLowerCase();
  if (!key || /[+\s]/.test(key)) {
    throw new Error('Pass a single key name in `key` and separate modifier keys in `modifiers`.');
  }
  const canonicalKey = key === 'esc' ? 'escape' : key === 'return' ? 'enter' : key;
  const modifiers = [...new Set((rawModifiers ?? []).map(normalizeModifier))];

  if (modifiers.includes('win')) {
    throw new Error('OS-level Windows/Meta shortcuts are forbidden in desktop control.');
  }
  const hasCmd = modifiers.includes('cmd');
  const hasCtrl = modifiers.includes('ctrl');
  const hasAlt = modifiers.includes('alt');
  const hasShift = modifiers.includes('shift');

  // Hard block destructive, window-switching, launcher, and OS shell hotkeys.
  if (
    (hasAlt && ['tab', 'f4', 'escape', 'space'].includes(canonicalKey)) ||
    (hasCmd && ['q', 'tab', 'space', 'h', 'm'].includes(canonicalKey)) ||
    (hasCtrl && hasAlt && ['delete', 'del'].includes(canonicalKey)) ||
    (hasCtrl && hasShift && canonicalKey === 'escape') ||
    (hasCtrl && canonicalKey === 'escape') ||
    canonicalKey === 'printscreen' ||
    /^f\d{1,2}$/.test(canonicalKey)
  ) {
    throw new Error('System-level quit, window-switching, or shell hotkeys are forbidden in desktop control.');
  }

  const safeMods = modifiers as ('cmd' | 'ctrl' | 'shift' | 'alt')[];

  // Plain or shift-modified navigation & editing keys.
  if (ALLOWED_PLAIN_KEYS.has(canonicalKey)) {
    if (hasAlt) {
      throw new Error('Alt-modified key combinations are not permitted in desktop control.');
    }
    if (hasCmd || hasCtrl) {
      if (!['enter', 'up', 'down', 'left', 'right', 'home', 'end', 'backspace', 'delete'].includes(canonicalKey)) {
        throw new Error(`Key combination with "${canonicalKey}" is not permitted in desktop control.`);
      }
      return { key: canonicalKey === 'enter' ? 'return' : canonicalKey, modifiers: safeMods, isNavigation: false };
    }
    const isNavigation =
      (canonicalKey === 'tab' && (!hasShift || safeMods.length === 1)) ||
      (NAV_KEYS.has(canonicalKey) && safeMods.length === 0);
    return {
      key: canonicalKey === 'enter' ? 'return' : canonicalKey,
      modifiers: safeMods,
      isNavigation,
    };
  }

  // Standard in-app editing shortcuts (cmd/ctrl + a/c/v/x/z/y/s/f, optionally with shift for redo/save-as).
  if (ALLOWED_EDIT_SHORTCUT_KEYS.has(canonicalKey) && (hasCmd || hasCtrl) && !hasAlt) {
    return { key: canonicalKey, modifiers: safeMods, isNavigation: false };
  }

  throw new Error(`Unsupported or restricted key "${rawKey}". Use describe for permitted desktop keys.`);
}

export function extractShellAppsFolderAumid(pathValue: string | null | undefined): string | null {
  if (!pathValue) return null;
  const trimmed = pathValue.trim();
  const match = /^shell:appsfolder\\([^\\\r\n]+![^\\\r\n]+)$/i.exec(trimmed);
  return match ? match[1]! : null;
}

export function normalizeComparableTitle(title: string, platform: NodeJS.Platform): string {
  // Windows editors (e.g. Notepad) prepend `*` when an untitled or open file becomes dirty after the first edit.
  return platform === 'win32' ? title.replace(/^\*\s*/, '') : title;
}

export function normalizeWindowsAppId(entry: RawApp): { app: string; kind: 'aumid' | 'exe' | 'name' } | null {
  if (entry.aumid?.trim()) {
    return { app: entry.aumid.trim(), kind: 'aumid' };
  }
  const folderAumid = extractShellAppsFolderAumid(entry.launch_path);
  if (folderAumid) {
    return { app: folderAumid, kind: 'aumid' };
  }
  if (entry.bundle_id?.trim() && entry.bundle_id.includes('!')) {
    return { app: entry.bundle_id.trim(), kind: 'aumid' };
  }
  const pathCandidate = entry.executable_path?.trim() || entry.launch_path?.trim();
  if (pathCandidate) {
    const base = basename(pathCandidate.replaceAll('\\', '/')).toLowerCase();
    if (base) return { app: base, kind: 'exe' };
  }
  if (entry.name?.trim()) {
    return { app: entry.name.trim(), kind: 'name' };
  }
  return null;
}

export function windowsExeOrNameMatches(candidate: string | null | undefined, target: string): boolean {
  if (!candidate) return false;
  const normCandidate = candidate.trim().toLowerCase();
  const normTarget = target.trim().toLowerCase();
  if (!normCandidate || !normTarget) return false;
  if (normCandidate === normTarget) return true;
  const baseCandidate = basename(normCandidate.replaceAll('\\', '/'));
  const baseTarget = basename(normTarget.replaceAll('\\', '/'));
  if (baseCandidate === baseTarget) return true;
  if (baseCandidate.replace(/\.exe$/i, '') === baseTarget.replace(/\.exe$/i, '')) return true;
  return false;
}

export function formatDriverActionError(error: unknown, mode: 'background' | 'foreground'): Error {
  const message = error instanceof Error ? error.message : String(error);
  if (/background_uipi_blocked|ui\s*privilege\s*isolation|elevated.*integrity|higher-integrity/i.test(message)) {
    return new Error(
      'This window belongs to an elevated (Administrator) process protected by Windows UIPI. Stop and inform the owner; do not attempt to bypass UAC or privilege isolation.',
    );
  }
  if (/background_unavailable|pixel (?:click|input|drag|type) unavailable|retry this action with delivery_mode:"foreground"/i.test(message)) {
    return new Error(
      'Background input was refused by this window (background_unavailable). Try an accessibility element action (snapshot + click/type with element_token) first, or ask the owner for explicit confirmation before retrying this single step with delivery_mode="foreground".',
    );
  }
  if (mode === 'foreground' && /foreground swap.*rejected|foreground lock/i.test(message)) {
    return new Error(
      'Windows rejected bringing this window to the foreground (foreground lock). Inform the owner so they can focus or complete the step manually.',
    );
  }
  return error instanceof Error ? error : new Error(message);
}

export const rawElementSchema = z.object({
  element_token: element.nullable().optional(),
  row: z.number().int().nonnegative().nullable().optional(),
  index: z.number().int().nonnegative().nullable().optional(),
  element_index: z.number().int().nonnegative().nullable().optional(),
  role: z.string().nullable().optional(),
  label: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  value: z.unknown().optional(),
});

function parseTokenRow(token: string): { snapshotId: string; rowIndex: number } | null {
  const match = /^(s[0-9a-f]{8}):(\d+)$/.exec(token);
  if (!match) return null;
  return { snapshotId: match[1]!, rowIndex: Number(match[2]) };
}

export function updateBoundRefsFromState(
  bound: BoundWindow,
  result: Record<string, unknown>,
  requestedSince: string | undefined,
): z.infer<typeof rawElementSchema>[] {
  const parsedElements = z.array(rawElementSchema).safeParse(result.elements);
  const elements = parsedElements.success ? parsedElements.data : [];

  const sinceStatus = typeof result.since_status === 'string' ? result.since_status : undefined;
  const reindexed = result.reindexed === true;
  const isIncremental =
    Boolean(requestedSince) &&
    !reindexed &&
    (!sinceStatus || sinceStatus === 'diff' || sinceStatus === 'unchanged' || sinceStatus === 'no_change');

  let snapshotId = typeof result.snapshot_id === 'string' ? result.snapshot_id : undefined;
  if (!snapshotId) {
    for (const item of elements) {
      if (item.element_token) {
        const parsed = parseTokenRow(item.element_token);
        if (parsed) {
          snapshotId = parsed.snapshotId;
          break;
        }
      }
    }
  }

  if (!isIncremental) {
    bound.rowLabels.clear();
    bound.priorIncrementalIds.clear();
  } else if (bound.snapshotId && snapshotId && bound.snapshotId !== snapshotId) {
    // Preserve prior snapshot IDs from the same non-reindexed incremental chain so callers holding
    // a token from before a `since: "latest"` `no_change`/`diff` call can continue without a wasted re-snapshot.
    bound.priorIncrementalIds.add(bound.snapshotId);
  }

  const removedList = Array.isArray(result.removed_rows)
    ? result.removed_rows
    : Array.isArray(result.removed)
      ? result.removed
      : [];
  for (const item of removedList) {
    if (typeof item === 'number' && Number.isInteger(item)) {
      bound.rowLabels.delete(item);
    } else if (typeof item === 'string') {
      const parsed = parseTokenRow(item);
      if (parsed) bound.rowLabels.delete(parsed.rowIndex);
    }
  }

  for (const item of elements) {
    const label = [item.role, item.label ?? item.title].filter(Boolean).join(' ') || 'control';
    if (item.element_token) {
      const parsed = parseTokenRow(item.element_token);
      if (parsed) {
        bound.rowLabels.set(parsed.rowIndex, label);
      }
    } else if (typeof item.row === 'number') {
      bound.rowLabels.set(item.row, label);
    } else if (typeof item.index === 'number') {
      bound.rowLabels.set(item.index, label);
    } else if (typeof item.element_index === 'number') {
      bound.rowLabels.set(item.element_index, label);
    }
  }

  if (snapshotId) {
    bound.snapshotId = snapshotId;
  }

  bound.refs.clear();
  if (bound.snapshotId) {
    for (const [rowIndex, label] of bound.rowLabels.entries()) {
      bound.refs.set(`${bound.snapshotId}:${rowIndex}`, label);
    }
  }
  for (const item of elements) {
    if (item.element_token) {
      const label = [item.role, item.label ?? item.title].filter(Boolean).join(' ') || 'control';
      bound.refs.set(item.element_token, label);
    }
  }
  return elements;
}

export function resolveElementToken(bound: BoundWindow, rawToken: string): { token: string; control: string } {
  const direct = bound.refs.get(rawToken);
  if (direct) return { token: rawToken, control: direct };
  if (bound.snapshotId) {
    const parsed = parseTokenRow(rawToken);
    if (parsed && bound.priorIncrementalIds.has(parsed.snapshotId)) {
      const upgraded = `${bound.snapshotId}:${parsed.rowIndex}`;
      const control = bound.refs.get(upgraded);
      if (control) return { token: upgraded, control };
    }
  }
  throw new Error('Observe the target window again for a fresh element token.');
}

export const clickInputSchema = z
  .strictObject({
    element_token: element.optional(),
    x: coord.optional(),
    y: coord.optional(),
    button: z.enum(['left', 'right']).optional(),
    count: z.number().int().min(1).max(2).optional(),
    delivery_mode: deliveryModeSchema.optional(),
  })
  .refine(
    (v) => Boolean(v.element_token) !== (v.x !== undefined && v.y !== undefined),
    'Specify either element_token or both x and y.',
  )
  .refine((v) => (v.x === undefined) === (v.y === undefined), 'Provide both x and y together.');

export const typeInputSchema = z
  .strictObject({
    element_token: element.optional(),
    x: coord.optional(),
    y: coord.optional(),
    text: z.string().min(1).max(32_768),
    replace: z.boolean().optional(),
    delivery_mode: deliveryModeSchema.optional(),
  })
  .refine(
    (v) => Boolean(v.element_token) !== (v.x !== undefined && v.y !== undefined),
    'Specify either element_token or both x and y.',
  )
  .refine((v) => (v.x === undefined) === (v.y === undefined), 'Provide both x and y together.');

export const dragInputSchema = z.strictObject({
  from_x: coord,
  from_y: coord,
  to_x: coord,
  to_y: coord,
  button: z.enum(['left', 'right']).optional(),
  delivery_mode: deliveryModeSchema.optional(),
});

export const scrollInputSchema = z
  .strictObject({
    direction: z.enum(['up', 'down', 'left', 'right']),
    amount: z.number().int().min(1).max(50).optional(),
    x: coord.optional(),
    y: coord.optional(),
    delivery_mode: deliveryModeSchema.optional(),
  })
  .refine((v) => (v.x === undefined) === (v.y === undefined), 'Provide both x and y together.');

export const keyInputSchema = z.strictObject({
  key: z.string().min(1).max(40),
  modifiers: z.array(modifierSchema).max(4).optional(),
  delivery_mode: deliveryModeSchema.optional(),
});

export const moveInputSchema = z.strictObject(point);

export const runStepItemSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('click'),
    element_token: element.optional(),
    x: coord.optional(),
    y: coord.optional(),
    button: z.enum(['left', 'right']).optional(),
    count: z.number().int().min(1).max(2).optional(),
    delivery_mode: deliveryModeSchema.optional(),
  }),
  z.strictObject({
    action: z.literal('type'),
    element_token: element.optional(),
    x: coord.optional(),
    y: coord.optional(),
    text: z.string().min(1).max(32_768),
    replace: z.boolean().optional(),
    delivery_mode: deliveryModeSchema.optional(),
  }),
  z.strictObject({
    action: z.literal('scroll'),
    direction: z.enum(['up', 'down', 'left', 'right']),
    amount: z.number().int().min(1).max(50).optional(),
    x: coord.optional(),
    y: coord.optional(),
    delivery_mode: deliveryModeSchema.optional(),
  }),
  z.strictObject({
    action: z.literal('key'),
    key: z.string().min(1).max(40),
    modifiers: z.array(modifierSchema).max(4).optional(),
    delivery_mode: deliveryModeSchema.optional(),
  }),
  z.strictObject({
    action: z.literal('move'),
    x: coord,
    y: coord,
  }),
]);

export const runStepsInputSchema = z.strictObject({
  steps: z.array(runStepItemSchema).min(1).max(16),
  observe: z
    .union([
      z.boolean(),
      z.strictObject({
        query: z.string().min(1).max(250).optional(),
        since: z.string().min(1).max(64).optional(),
        max_elements: z.number().int().min(1).max(500).optional(),
      }),
    ])
    .optional(),
  delivery_mode: deliveryModeSchema.optional(),
});
