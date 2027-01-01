import { useTranslation } from '../../../i18n';
import type { ServiceModel } from '../../onboarding/onboarding-api';
import { reasoningLevelLabel } from '../agents/model-reasoning-field';

type Text = (zh: string, en: string) => string;

/** Show the model's supported levels and default, independent of any assistant's current selection. */
export function ModelReasoningSummary({ reasoning, text }: { reasoning?: ServiceModel['reasoning']; text: Text }) {
  const { t } = useTranslation();
  const levels = reasoning?.kind === 'selectable' && reasoning.levels.length
    ? reasoning.levels.map(level =>
        reasoningLevelLabel(level, t) + (level === reasoning.default ? text('（默认）', ' (default)') : ''),
      ).join(' / ')
    : reasoning?.kind === 'fixed'
      ? text('固定（由模型自动控制）', 'Fixed (managed by the model)')
      : text('暂未获取档位信息', 'Level information unavailable');
  return <span className="model-reasoning-summary">{text('推理强度', 'Reasoning')} · {levels}</span>;
}

export function ModelReasoningHint({ text }: { text: Text }) {
  return <p className="model-hint">{text(
    '在「助手设置」中切换，或在聊天输入 /effort。',
    'Use assistant settings or /effort in chat.',
  )}</p>;
}
