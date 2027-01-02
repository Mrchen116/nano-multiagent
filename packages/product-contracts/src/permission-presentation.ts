/**
 * Shared human-readable presentation rules for tool & worker permission approvals.
 *
 * Prioritizes standard ACP v1 metadata (`kind`, `locations`, `title`) before refining with
 * `tool_name` and sanitized `tool_input`, ensuring built-in Antigravity, custom `acp:<slug>`
 * harnesses, Codex, Claude Code, DSH workers, single-thread approvals, and legacy persisted
 * raw-JSON cards render consistently across Web, Desktop, Work, IM previews, and iOS.
 */

export type PermissionActionCategory =
  | 'write_file'
  | 'edit_file'
  | 'delete_file'
  | 'move_file'
  | 'read_file'
  | 'search'
  | 'execute_command'
  | 'web_fetch'
  | 'computer_use'
  | 'send_message'
  | 'mcp_tool'
  | 'generic_tool';

export type PermissionTerminalOutcome =
  | 'allow_once'
  | 'deny'
  | 'timed_out'
  | 'cancelled'
  | 'unavailable';

export type PermissionStatusTone =
  | 'pending'
  | 'submitted'
  | 'allowed'
  | 'denied'
  | 'timed_out'
  | 'neutral';

export type PermissionReasonCode = string;

export type PermissionLocale = 'zh' | 'en';

export interface PermissionWorkerMeta {
  workerId?: string;
  label?: string;
  runtime?: string;
  runtime_display_name?: string | null;
  runtimeDisplayName?: string | null;
  isMainAgent?: boolean;
}

export interface PermissionPresentationInput {
  tool_name?: string | null;
  tool_input?: unknown;
  question?: string | null;
  action_kind?: string | null;
  action_title?: string | null;
  locations?: readonly string[] | null;
  reason_code?: string | null;
  request_reason?: string | null;
  decision_reason?: string | null;
  reason?: string | null;
  status?: string | null;
  decision?: string | null;
  worker?: PermissionWorkerMeta | null;
  expires_at?: number | null;
}

export interface PermissionPresentation {
  category: PermissionActionCategory;
  /** Localized human-readable action title, e.g. "申请写入文件" / "Request to write file". */
  title: string;
  /** Concise single-line target summary (file path, command, URL, etc.), or null when absent. */
  target: string | null;
  /** Real trigger context (e.g. outside workspace or explicit non-placeholder reason), or null. */
  contextReason: string | null;
  /** User-supplied rejection reason when explicitly denied with a note, or null. */
  decisionReason: string | null;
  /** Canonical terminal outcome for resolved/terminal cards, or null while non-terminal. */
  terminalOutcome: PermissionTerminalOutcome | null;
  /** Localized status badge label (distinguishes all 5 terminal states + pending/submitted/invalidated). */
  statusLabel: string;
  /** Semantic tone driving badge color and icon choice across clients. */
  statusTone: PermissionStatusTone;
  /** Concise readable summary suitable for conversation previews, search, and notifications. */
  previewText: string;
}

const LEGACY_OUTCOME_LABELS = [
  '已允许本次操作',
  '已拒绝',
  '已取消',
  '审批不可用',
  '已超时',
] as const;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function firstStringFromArray(value: unknown): { first: string; extraCount: number } | null {
  if (!Array.isArray(value)) return null;
  const items: string[] = [];
  for (const entry of value) {
    if (typeof entry === 'string' && entry.trim()) {
      items.push(entry.trim());
    } else {
      const rec = asRecord(entry);
      const path = nonEmptyString(rec?.path ?? rec?.Path ?? rec?.file_path);
      if (path) items.push(path);
    }
  }
  if (items.length === 0) return null;
  return { first: items[0]!, extraCount: items.length - 1 };
}

function formatMultiValue(first: string, extraCount: number): string {
  return extraCount > 0 ? `${first} (+${extraCount})` : first;
}

function tryParseEmbeddedJson(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const braceIdx = trimmed.indexOf('{');
  if (braceIdx < 0) return null;
  const candidate = trimmed.slice(braceIdx);
  // Handle multi-line legacy askWorkerOwner reason where JSON occupies the middle line.
  for (const raw of [candidate, ...trimmed.split('\n').map(line => line.trim())]) {
    if (!raw.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(raw);
      const rec = asRecord(parsed);
      if (rec) return rec;
    } catch {
      // Ignore malformed fragments.
    }
  }
  return null;
}

/**
 * Determine whether a raw text string is a legacy/machine-generated placeholder rather than
 * a real human-readable explanation.
 *
 * Args:
 *   text: Candidate reason or question string.
 *   toolName: Optional tool name to match `<toolName> {...}` legacy prefixes.
 * Returns:
 *   True when the text should be suppressed from user-facing reason display.
 */
export function isMachinePlaceholderReason(text: string | null | undefined, toolName?: string | null): boolean {
  const trimmed = nonEmptyString(text);
  if (!trimmed) return true;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return true;
  if (/\n\s*\{/.test(trimmed)) return true;
  if (/^[a-zA-Z0-9_.:-]+\s+\{/.test(trimmed)) return true;
  if (toolName && trimmed.startsWith(`${toolName} {`)) return true;
  if (/^Worker requested permission\.?$/i.test(trimmed)) return true;
  if (/^Permission required for\b/i.test(trimmed)) return true;
  if (/^Allow\s+.+\?$/i.test(trimmed)) return true;
  if (/^Allow this action\??$/i.test(trimmed)) return true;
  if (/^"[^"]+"\s*\([^)]+\)\s*·\s*/.test(trimmed)) return true;
  return false;
}

/**
 * Normalize backend/client decision strings into one of the five canonical terminal outcomes.
 *
 * Args:
 *   decision: Raw decision or outcome string from wire or persistence.
 * Returns:
 *   Canonical terminal outcome, or null if not recognized.
 */
export function normalizePermissionDecision(decision: string | null | undefined): PermissionTerminalOutcome | null {
  const raw = nonEmptyString(decision)?.toLowerCase();
  if (!raw) return null;
  if (raw === 'allow' || raw === 'allow_once' || raw === 'allow_session' || raw === 'allow_always' || raw === 'allowed' || raw === 'allowed-once') {
    return 'allow_once';
  }
  if (raw === 'deny' || raw === 'denied' || raw === 'rejected') {
    return 'deny';
  }
  if (raw === 'timed_out' || raw === 'timed-out' || raw === 'timeout' || raw === 'expired') {
    return 'timed_out';
  }
  if (raw === 'cancelled' || raw === 'canceled') {
    return 'cancelled';
  }
  if (raw === 'unavailable' || raw === 'invalidated') {
    return 'unavailable';
  }
  return null;
}

function unwrapPayload(input: PermissionPresentationInput): {
  kind: string | null;
  title: string | null;
  locations: string[];
  args: Record<string, unknown>;
} {
  const topInput = asRecord(input.tool_input);
  const embedded = !topInput || Object.keys(topInput).length === 0
    ? (input.question ? tryParseEmbeddedJson(input.question) : null)
    : null;
  const source = topInput ?? embedded ?? {};
  const nestedInput = asRecord(source.input);
  const args = nestedInput ?? source;

  const kind = (
    nonEmptyString(input.action_kind) ??
    nonEmptyString(source.kind)
  )?.toLowerCase() ?? null;

  const title =
    nonEmptyString(input.action_title) ??
    nonEmptyString(source.title) ??
    null;

  const rawLocations = [
    ...(Array.isArray(input.locations) ? input.locations : []),
    ...(Array.isArray(source.locations) ? source.locations : []),
  ];
  const locations: string[] = [];
  for (const loc of rawLocations) {
    if (typeof loc === 'string' && loc.trim()) {
      if (!locations.includes(loc.trim())) locations.push(loc.trim());
    } else {
      const rec = asRecord(loc);
      const p = nonEmptyString(rec?.path ?? rec?.Path);
      if (p && !locations.includes(p)) locations.push(p);
    }
  }

  return { kind, title, locations, args };
}

function isWriteToolName(lower: string): boolean {
  return (
    lower === 'write' ||
    lower === 'write_file' ||
    lower === 'write_to_file' ||
    lower === 'create_file' ||
    lower.endsWith('_write_file') ||
    lower.endsWith(':write_file')
  );
}

function resolveCategory(
  kind: string | null,
  toolName: string | null,
): PermissionActionCategory {
  const lower = toolName?.toLowerCase() ?? '';

  // 1. Explicit host/product tools with dedicated user semantics take priority when kind is generic/absent.
  if (lower === 'computer_use') return 'computer_use';
  if (lower === 'send_message' || lower === 'send_user_message' || lower === 'thread_reply') return 'send_message';

  // 2. Standard ACP v1 ToolKind first (works for any custom `acp:<slug>` harness regardless of tool name).
  if (kind === 'edit') {
    return isWriteToolName(lower) ? 'write_file' : 'edit_file';
  }
  if (kind === 'delete') return 'delete_file';
  if (kind === 'move') return 'move_file';
  if (kind === 'execute') return 'execute_command';
  if (kind === 'fetch') return 'web_fetch';
  if (kind === 'read') return 'read_file';
  if (kind === 'search') return 'search';

  // 3. Fallback / refinement by tool_name for Codex, Claude Code, DSH, and MCP tools.
  if (isWriteToolName(lower)) return 'write_file';
  if (
    lower === 'edit' ||
    lower === 'edit_file' ||
    lower === 'apply_patch' ||
    lower === 'replace_file_content' ||
    lower === 'multi_replace_file_content' ||
    lower === 'notebookedit'
  ) {
    return 'edit_file';
  }
  if (lower === 'delete' || lower === 'delete_file' || lower === 'remove_file') return 'delete_file';
  if (lower === 'move' || lower === 'move_file' || lower === 'rename_file') return 'move_file';
  if (lower === 'read' || lower === 'read_file' || lower === 'view_file') return 'read_file';
  if (lower === 'grep' || lower === 'glob' || lower === 'search' || lower === 'web_search' || lower === 'find_by_name') {
    return 'search';
  }
  if (
    lower === 'bash' ||
    lower === 'command' ||
    lower === 'run_command' ||
    lower === 'shell' ||
    lower === 'exec_command' ||
    lower === 'terminal'
  ) {
    return 'execute_command';
  }
  if (lower === 'web_fetch' || lower === 'fetch' || lower === 'http_fetch') return 'web_fetch';
  if (lower.startsWith('mcp__')) return 'mcp_tool';
  return 'generic_tool';
}

function cleanActionTitle(rawTitle: string | null, toolName: string | null): string | null {
  if (!rawTitle) return null;
  if (isMachinePlaceholderReason(rawTitle, toolName)) return null;
  if (toolName && rawTitle.toLowerCase() === toolName.toLowerCase()) return null;
  const singleLine = rawTitle.replace(/\s+/g, ' ').trim();
  if (!singleLine) return null;
  return singleLine.length > 72 ? `${singleLine.slice(0, 71)}…` : singleLine;
}

function resolveTitle(
  category: PermissionActionCategory,
  toolName: string | null,
  actionTitle: string | null,
  args: Record<string, unknown>,
  locale: PermissionLocale,
): string {
  const en = locale === 'en';
  if (category === 'computer_use') {
    const surface = nonEmptyString(args.surface)?.toLowerCase();
    const action = nonEmptyString(args.action)?.toLowerCase();
    if (action === 'read_clipboard') {
      return en ? 'Request to read system clipboard' : '申请读取系统剪贴板';
    }
    if (surface === 'browser') {
      return en ? 'Request to control browser' : '申请操作网页';
    }
    if (surface === 'desktop') {
      return en ? 'Request to control desktop' : '申请操作桌面应用';
    }
    return en ? 'Request to control computer' : '申请操作电脑';
  }

  switch (category) {
    case 'write_file':
      return en ? 'Request to write file' : '申请写入文件';
    case 'edit_file':
      return en ? 'Request to edit file' : '申请修改文件';
    case 'delete_file':
      return en ? 'Request to delete file' : '申请删除文件';
    case 'move_file':
      return en ? 'Request to move file' : '申请移动文件';
    case 'read_file':
      return en ? 'Request to read file' : '申请读取文件';
    case 'search':
      return en ? 'Request to search' : '申请执行检索';
    case 'execute_command':
      return en ? 'Request to run command' : '申请执行命令';
    case 'web_fetch':
      return en ? 'Request to access web page' : '申请访问网页';
    case 'send_message':
      return en ? 'Request to send message' : '申请发送消息';
    case 'mcp_tool': {
      const cleaned = cleanActionTitle(actionTitle, toolName);
      if (cleaned) return cleaned;
      const label = toolName ? toolName.replace(/^mcp__/, '').replace(/__/g, ' · ') : '';
      return en
        ? (label ? `Request to call ${label}` : 'Request to call external tool')
        : (label ? `申请调用工具 ${label}` : '申请调用外部工具');
    }
    case 'generic_tool': {
      const cleaned = cleanActionTitle(actionTitle, toolName);
      if (cleaned) return cleaned;
      return en
        ? (toolName ? `Request to use ${toolName}` : 'Permission approval requested')
        : (toolName ? `申请调用工具 ${toolName}` : '申请执行操作');
    }
  }
}

function extractTarget(
  category: PermissionActionCategory,
  locations: readonly string[],
  args: Record<string, unknown>,
): string | null {
  const firstLocation = locations.length > 0 ? formatMultiValue(locations[0]!, locations.length - 1) : null;

  const pickKeys = (keys: readonly string[]): string | null => {
    for (const key of keys) {
      const value = args[key];
      const str = nonEmptyString(value);
      if (str) return str;
      const arr = firstStringFromArray(value);
      if (arr) return formatMultiValue(arr.first, arr.extraCount);
    }
    return null;
  };

  if (
    category === 'write_file' ||
    category === 'edit_file' ||
    category === 'delete_file' ||
    category === 'move_file' ||
    category === 'read_file'
  ) {
    return (
      firstLocation ??
      pickKeys(['Path', 'path', 'file_path', 'filePath', 'target_file', 'target', 'paths', 'Paths', 'files', 'directory', 'cwd', 'Cwd'])
    );
  }

  if (category === 'execute_command') {
    const desc = nonEmptyString(args.description) ?? nonEmptyString(args.toolSummary);
    if (desc) return desc;
    const cmd = pickKeys(['command', 'CommandLine', 'command_line', 'commandLine', 'cmd', 'script', 'program']);
    if (cmd) return cmd;
    if (Array.isArray(args.argv) && args.argv.length > 0) {
      return args.argv.map(v => String(v)).join(' ').trim() || null;
    }
    return firstLocation ?? pickKeys(['cwd', 'Cwd', 'WorkingDirectory']);
  }

  if (category === 'web_fetch') {
    return pickKeys(['url', 'URL', 'host', 'target']) ?? firstLocation;
  }

  if (category === 'search') {
    return pickKeys(['query', 'pattern', 'Path', 'path', 'directory', 'target']) ?? firstLocation;
  }

  if (category === 'computer_use') {
    const surface = nonEmptyString(args.surface);
    const action = nonEmptyString(args.action);
    const detail = pickKeys(['url', 'target', 'window_title', 'app', 'selector', 'text']);
    if (detail) return detail;
    if (surface && action) return `${surface}:${action}`;
    return action ?? surface;
  }

  if (category === 'send_message') {
    return pickKeys(['target', 'to', 'conversation_id', 'recipient']);
  }

  return (
    firstLocation ??
    pickKeys([
      'description',
      'toolSummary',
      'Path',
      'path',
      'file_path',
      'command',
      'CommandLine',
      'command_line',
      'url',
      'query',
      'target',
      'resource',
      'server',
      'ServerName',
      'host',
      'directory',
    ])
  );
}

function resolveContextReason(
  input: PermissionPresentationInput,
  toolName: string | null,
): string | null {
  const explicitRequestReason = nonEmptyString(input.request_reason);
  if (explicitRequestReason && !isMachinePlaceholderReason(explicitRequestReason, toolName)) {
    return explicitRequestReason;
  }
  // When still pending or submitted (non-deny), `reason` / `question` may carry a genuine reviewer explanation (e.g. DSH auto-gate).
  const normalizedDecision = normalizePermissionDecision(input.decision);
  const isDenyState =
    (input.status === 'resolved' || input.status === 'submitted') && normalizedDecision === 'deny';
  const explicitDecisionReason = isDenyState ? nonEmptyString(input.decision_reason) : null;
  if (!isDenyState && input.status !== 'invalidated') {
    const fallbackReason = nonEmptyString(input.reason);
    if (
      fallbackReason &&
      fallbackReason !== explicitDecisionReason &&
      !isMachinePlaceholderReason(fallbackReason, toolName)
    ) {
      return fallbackReason;
    }
  }
  const question = nonEmptyString(input.question);
  if (question && !isMachinePlaceholderReason(question, toolName)) {
    // Avoid duplicating a synthesized preview line as contextReason.
    if (!question.startsWith('[权限审批') && !question.startsWith('[Approval') && !question.startsWith('申请') && !question.startsWith('Request to ')) {
      return question;
    }
  }
  return null;
}

function resolveDecisionReason(
  input: PermissionPresentationInput,
  toolName: string | null,
): string | null {
  const outcome = normalizePermissionDecision(input.decision);
  // Only denial decisions carry a user-facing denial note; allow decisions ignore any typed reason.
  if (outcome !== 'deny') return null;
  const explicit = nonEmptyString(input.decision_reason);
  if (explicit) return explicit;
  // Backward compatibility: legacy cards stored user reject reason directly in `reason`.
  if (input.status === 'resolved' || input.status === 'submitted') {
    const legacy = nonEmptyString(input.reason);
    if (legacy && !isMachinePlaceholderReason(legacy, toolName)) {
      return legacy;
    }
  }
  return null;
}

function resolveStatusInfo(
  input: PermissionPresentationInput,
  locale: PermissionLocale,
): {
  terminalOutcome: PermissionTerminalOutcome | null;
  statusLabel: string;
  statusTone: PermissionStatusTone;
  shortStatusForPreview: string;
} {
  const en = locale === 'en';
  const status = nonEmptyString(input.status)?.toLowerCase() ?? 'pending';

  if (status === 'invalidated') {
    const invalidReason = nonEmptyString(input.reason);
    if (invalidReason === 'agent_disabled') {
      return {
        terminalOutcome: 'cancelled',
        statusLabel: en ? 'Cancelled · Agent disabled' : '已取消 · 助手已停用',
        statusTone: 'neutral',
        shortStatusForPreview: en ? 'Cancelled' : '已取消',
      };
    }
    if (invalidReason === 'collaboration_scope_restricted') {
      return {
        terminalOutcome: 'cancelled',
        statusLabel: en ? 'Cancelled · Access changed' : '已取消 · 权限已变更',
        statusTone: 'neutral',
        shortStatusForPreview: en ? 'Cancelled' : '已取消',
      };
    }
    return {
      terminalOutcome: 'unavailable',
      statusLabel: en ? 'Unavailable · Not run' : '已失效 · 未执行',
      statusTone: 'neutral',
      shortStatusForPreview: en ? 'Unavailable' : '已失效',
    };
  }

  if (status === 'submitted') {
    return {
      terminalOutcome: null,
      statusLabel: en ? 'Submitting' : '确认中',
      statusTone: 'submitted',
      shortStatusForPreview: en ? 'Confirming' : '确认中',
    };
  }

  const outcome =
    status === 'resolved'
      ? (normalizePermissionDecision(input.decision) ?? 'unavailable')
      : normalizePermissionDecision(status);

  if (outcome) {
    switch (outcome) {
      case 'allow_once':
        return {
          terminalOutcome: 'allow_once',
          statusLabel: en ? 'Allowed' : '已允许',
          statusTone: 'allowed',
          shortStatusForPreview: en ? 'Allowed' : '已允许',
        };
      case 'deny':
        return {
          terminalOutcome: 'deny',
          statusLabel: en ? 'Denied · Not run' : '已拒绝 · 未执行',
          statusTone: 'denied',
          shortStatusForPreview: en ? 'Denied' : '已拒绝',
        };
      case 'timed_out':
        return {
          terminalOutcome: 'timed_out',
          statusLabel: en ? 'Timed out · Not run' : '已超时 · 未执行',
          statusTone: 'timed_out',
          shortStatusForPreview: en ? 'Timed out' : '已超时',
        };
      case 'cancelled':
        return {
          terminalOutcome: 'cancelled',
          statusLabel: en ? 'Cancelled · Not run' : '已取消 · 未执行',
          statusTone: 'neutral',
          shortStatusForPreview: en ? 'Cancelled' : '已取消',
        };
      case 'unavailable':
        return {
          terminalOutcome: 'unavailable',
          statusLabel: en ? 'Unavailable · Not run' : '已失效 · 未执行',
          statusTone: 'neutral',
          shortStatusForPreview: en ? 'Unavailable' : '已失效',
        };
    }
  }

  return {
    terminalOutcome: null,
    statusLabel: en ? 'Awaiting confirmation' : '等待确认',
    statusTone: 'pending',
    shortStatusForPreview: en ? 'Action needed' : '等待确认',
  };
}

function compactTargetForPreview(target: string): string {
  const single = target.replace(/\s+/g, ' ').trim();
  if (single.length <= 56) return single;
  // Preserve filename suffix for paths.
  if (single.includes('/')) {
    const parts = single.split('/').filter(Boolean);
    const tail = parts.slice(-2).join('/');
    if (tail.length <= 52) return `…/${tail}`;
  }
  return `${single.slice(0, 55)}…`;
}

/**
 * Derive a unified human-readable presentation model for a permission request across
 * pending, submitted, invalidated, and all five terminal outcomes.
 *
 * Args:
 *   input: Permission request payload (new structured or legacy raw-JSON card).
 *   locale: Target UI language (`'zh'` or `'en'`).
 * Returns:
 *   Normalized presentation fields ready for chat cards, Work views, previews, and notifications.
 */
export function presentPermissionRequest(
  input: PermissionPresentationInput,
  locale: PermissionLocale = 'zh',
): PermissionPresentation {
  const toolName = nonEmptyString(input.tool_name);
  const { kind, title: rawActionTitle, locations, args } = unwrapPayload(input);
  const category = resolveCategory(kind, toolName);
  const title = resolveTitle(category, toolName, rawActionTitle, args, locale);
  const target = extractTarget(category, locations, args);
  const contextReason = resolveContextReason(input, toolName);
  const decisionReason = resolveDecisionReason(input, toolName);
  const { terminalOutcome, statusLabel, statusTone, shortStatusForPreview } = resolveStatusInfo(input, locale);

  const en = locale === 'en';
  const prefix = en ? `[Approval · ${shortStatusForPreview}]` : `[权限审批 · ${shortStatusForPreview}]`;
  const targetSuffix = target ? (en ? `: ${compactTargetForPreview(target)}` : `：${compactTargetForPreview(target)}`) : '';
  const notRunSuffix =
    terminalOutcome && terminalOutcome !== 'allow_once'
      ? (en ? ' (not executed)' : '（未执行）')
      : '';
  const previewText = `${prefix} ${title}${targetSuffix}${notRunSuffix}`;

  return {
    category,
    title,
    target,
    contextReason,
    decisionReason,
    terminalOutcome,
    statusLabel,
    statusTone,
    previewText,
  };
}

/**
 * Check whether a message's stored `content` is merely the system-generated fallback/preview
 * text of a standalone permission card (either new readable preview or legacy raw-JSON + outcome),
 * so clients suppress rendering a duplicate grey bubble above the card while never hiding real
 * assistant replies on single-thread tool-approval messages.
 *
 * Args:
 *   content: Stored `message.content` string.
 *   permissions: Permission requests attached to the message.
 * Returns:
 *   True when `content` duplicates the card itself rather than carrying separate assistant prose.
 */
export function isLegacyPermissionFallbackContent(
  content: string | null | undefined,
  permissions: readonly PermissionPresentationInput[],
): boolean {
  const trimmed = nonEmptyString(content);
  if (!trimmed) return true;
  if (trimmed.startsWith('[权限审批 · ') || trimmed.startsWith('[Approval · ')) return true;
  for (const perm of permissions) {
    const q = nonEmptyString(perm.question);
    if (q) {
      if (trimmed === q) return true;
      for (const label of LEGACY_OUTCOME_LABELS) {
        if (trimmed === `${q}\n\n${label}`) return true;
      }
    }
    if (isMachinePlaceholderReason(trimmed, perm.tool_name)) return true;
  }
  return false;
}
