import { z } from 'zod';

export const MAX_CUSTOM_ACP_MODES = 32;
export const MAX_CUSTOM_ACP_MODE_DESCRIPTION_CHARS = 240;

export const runtimeModeRiskTiers = ['conservative', 'balanced', 'elevated'] as const;
export type RuntimeModeRiskTier = (typeof runtimeModeRiskTiers)[number];
export const runtimeModeRiskTierSchema = z.enum(runtimeModeRiskTiers);

export const runtimeModeOptionSchema = z.object({
  id: z.string().min(1).max(80),
  name: z.string().max(120).optional(),
  description: z.string().max(MAX_CUSTOM_ACP_MODE_DESCRIPTION_CHARS).optional(),
  risk_tier: runtimeModeRiskTierSchema.optional(),
});
export type RuntimeModeOption = z.output<typeof runtimeModeOptionSchema>;
export const customAcpModeOptionSchema = runtimeModeOptionSchema;
export type CustomAcpModeOption = RuntimeModeOption;

/** Built-in Crewden DSH permission mode presets exposed in product UI and node catalogs. */
export const DSH_MODE_PRESETS: readonly RuntimeModeOption[] = [
  {
    id: 'ask',
    name: '手动确认',
    description: '修改文件或执行命令前需经主人逐次确认；适合初次使用或高敏任务。',
    risk_tier: 'conservative',
  },
  {
    id: 'smart',
    name: '智能守护（推荐）',
    description: '专为多助手与团队协作设计，结合主人身份、PA 委托与角色约定自动把关并放行工作区常规文件修改。',
    risk_tier: 'balanced',
  },
  {
    id: 'full-auto',
    name: '本地全自动',
    description: '本助手在工作区执行常规文件与命令不再弹窗确认；PA 入站出站审核、凭据保护与外部事件红线仍独立生效。',
    risk_tier: 'elevated',
  },
];

/** Built-in Claude Code native `--permission-mode` presets. */
export const CLAUDE_MODE_PRESETS: readonly RuntimeModeOption[] = [
  {
    id: 'default',
    name: 'default',
    description: 'Claude Code 默认模式：编辑文件或执行命令前逐次请求确认。',
    risk_tier: 'conservative',
  },
  {
    id: 'acceptEdits',
    name: 'acceptEdits',
    description: '自动接受工作区文件编辑，执行高风险命令仍需确认。',
    risk_tier: 'balanced',
  },
  {
    id: 'auto',
    name: 'auto',
    description: '由 Claude Code 自动分类审核常规文件与命令操作。',
    risk_tier: 'balanced',
  },
  {
    id: 'bypassPermissions',
    name: 'bypassPermissions',
    description: '跳过本地工具权限确认弹窗；Crewden 级 PA 与安全红线仍独立生效。',
    risk_tier: 'elevated',
  },
];

/** Built-in Codex native sandbox x approvalPolicy x approvalsReviewer presets. */
export const CODEX_MODE_PRESETS: readonly RuntimeModeOption[] = [
  {
    id: 'read-only',
    name: 'read-only · on-request',
    description: '只读沙箱，任何写入或越界操作均需主人确认。',
    risk_tier: 'conservative',
  },
  {
    id: 'on-request',
    name: 'workspace-write · on-request',
    description: '工作区可写，需审批的命令由主人逐次确认。',
    risk_tier: 'conservative',
  },
  {
    id: 'auto-review',
    name: 'workspace-write · auto_review',
    description: '工作区可写，默认由 Codex auto_review 自动审核命令审批。',
    risk_tier: 'balanced',
  },
  {
    id: 'workspace-full-auto',
    name: 'workspace-write · never',
    description: '工作区可写且本地工具不弹窗确认；受限于工作区沙箱。',
    risk_tier: 'elevated',
  },
  {
    id: 'danger-full-access',
    name: 'danger-full-access · never',
    description: '关闭本地沙箱与工具确认弹窗，具备完整本机操作权限，请谨慎开启。',
    risk_tier: 'elevated',
  },
];

/** Classify an engine-native runtime mode ID into conservative, balanced, or elevated risk tier.
 *
 * Args:
 *   modeId: Native mode identifier reported by DSH, external CLI, or ACP engine.
 * Returns:
 *   Canonical risk tier used consistently by Node, IM, Web, and iOS.
 */
export function inferRuntimeModeRiskTier(modeId: string): RuntimeModeRiskTier {
  const normalized = modeId.trim().toLowerCase();
  if (
    normalized === 'ask'
    || normalized === 'safe'
    || normalized === 'plan'
    || normalized === 'default'
    || normalized === 'read-only'
    || normalized === 'readonly'
    || normalized === 'on-request'
    || normalized === 'manual'
    || normalized === 'strict'
    || normalized === 'confirm'
    || normalized === 'suggest'
  ) {
    return 'conservative';
  }
  if (
    normalized === 'full-auto'
    || normalized === 'full_auto'
    || normalized === 'workspace-full-auto'
    || normalized === 'danger-full-access'
    || normalized === 'bypasspermissions'
    || normalized === 'bypass'
    || normalized === 'turbo'
    || normalized === 'yolo'
    || normalized === 'unrestricted'
    || normalized === 'allow-all'
    || normalized === 'never'
  ) {
    return 'elevated';
  }
  if (
    normalized.includes('turbo')
    || normalized.includes('yolo')
    || normalized.includes('bypass')
    || normalized.includes('full-auto')
    || normalized.includes('full_auto')
    || normalized.includes('danger')
    || normalized.includes('unrestricted')
  ) {
    return 'elevated';
  }
  if (
    normalized.includes('read-only')
    || normalized.includes('readonly')
    || normalized.includes('on-request')
    || normalized.includes('ask')
    || normalized.includes('plan')
    || normalized.includes('safe')
  ) {
    return 'conservative';
  }
  return 'balanced';
}

/** Return the canonical safe default mode ID for a built-in runtime. */
export function defaultModeForBuiltinRuntime(runtime: string): string | null {
  switch (runtime) {
    case 'dsh':
      return 'smart';
    case 'codex':
      return 'auto-review';
    case 'claude':
      return 'auto';
    case 'antigravity':
      return 'auto';
    default:
      return null;
  }
}

/** Validate and normalize a single-line runtime_mode identifier or null (inherit engine default). */
export function normalizeRuntimeMode(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') throw new Error('Invalid runtime_mode');
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > 80 || /[\r\n\0]/.test(trimmed)) {
    throw new Error('Invalid runtime_mode');
  }
  return trimmed;
}

/** Resolve a display label for a runtime mode using catalog options, built-in presets, or raw ID. */
export function resolveRuntimeModeOption(
  runtime: string,
  modeId: string | null | undefined,
  availableModes?: readonly RuntimeModeOption[],
): RuntimeModeOption | null {
  const clean = typeof modeId === 'string' && modeId.trim() ? modeId.trim() : null;
  if (!clean) return null;
  const fromCatalog = availableModes?.find(option => option.id === clean);
  if (fromCatalog) {
    return {
      ...fromCatalog,
      name: fromCatalog.name || fromCatalog.id,
      risk_tier: fromCatalog.risk_tier ?? inferRuntimeModeRiskTier(fromCatalog.id),
    };
  }
  const presets = runtime === 'dsh'
    ? DSH_MODE_PRESETS
    : runtime === 'claude'
      ? CLAUDE_MODE_PRESETS
      : runtime === 'codex'
        ? CODEX_MODE_PRESETS
        : [];
  const fromPreset = presets.find(option => option.id === clean);
  if (fromPreset) return fromPreset;
  return { id: clean, name: clean, risk_tier: inferRuntimeModeRiskTier(clean) };
}
