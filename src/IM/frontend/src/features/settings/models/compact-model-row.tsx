import { ChevronDown, ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import type { CatalogProvider, ServiceModel } from '../../onboarding/onboarding-api';
import { humanizeModelLabel } from './humanize-model-label';
import { ModelIdCombobox, ModelSelect } from './model-select';
import { ModelReasoningHint, ModelReasoningSummary } from './model-reasoning-summary';
import {
  GEMINI_REASONING_EFFORT_LEVELS,
  type EditableServiceModel,
  type ReasoningEffortLevel,
  type ReasoningEffortRow,
} from './model-service-editor';

type Text = (zh: string, en: string) => string;

function formatContextBadge(tokens?: number): string | null {
  if (!tokens || tokens <= 0) return null;
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}k`;
  return String(tokens);
}

function OfficialCapabilities({ native, saved, text, editable, inputId, edit, onEdit }: {
  native?: CatalogProvider['models'][number]; saved?: ServiceModel; text: Text;
  editable: boolean; inputId: string; edit?: number | null; onEdit: (value: number | null | undefined) => void;
}) {
  const unknown = text('暂未获取', 'Unavailable');
  const limit = edit === undefined ? saved?.reply_limit : edit;
  const change = (value: number | null) => onEdit(value === (saved?.reply_limit ?? null) ? undefined : value);
  const olderLimit = !editable && saved?.max_tokens && native?.maxTokens && saved.max_tokens < native.maxTokens
    ? saved.max_tokens : undefined;
  return <>
    <dl className="model-native-facts">
      <dt>{text('上下文窗口', 'Context window')}</dt><dd>{native?.contextWindow?.toLocaleString() ?? unknown}</dd>
      <dt>{text('原生输出上限', 'Native output limit')}</dt><dd>{native?.maxTokens?.toLocaleString() ?? unknown}</dd>
      {olderLimit && <>
        <dt>{text('已设回复上限', 'Saved reply limit')}</dt><dd>{olderLimit.toLocaleString()}</dd>
      </>}
      <dt>{text('输入类型', 'Input')}</dt>
      <dd>{!native?.inputModalities?.length ? unknown : native.inputModalities.includes('image')
        ? text('文本和图片', 'Text and images') : text('仅文本', 'Text only')}</dd>
    </dl>
    {editable && (
      <div className="model-field">
        <div className="model-key-row">
          <label htmlFor={inputId}>{text('回复上限（token）', 'Reply limit (tokens)')}</label>
          <button className="model-link" type="button" disabled={limit == null} onClick={() => change(null)}>
            {text('恢复默认', 'Restore default')}
          </button>
        </div>
        <input
          id={inputId} type="number" inputMode="numeric" min={1} max={Number.MAX_SAFE_INTEGER} step={1}
          value={limit ?? ''} placeholder={text('留空使用默认值', 'Blank for default')}
          onChange={event => change(event.target.value ? Number(event.target.value) : null)}
        />
      </div>
    )}
    {saved?.legacy_capabilities && <p className="model-hint">{text(
      '官方直连使用上方能力。原上下文或输入设置已保留，需自定义这些参数时请使用自定义 API。',
      'Direct connections use the capabilities above. Your previous context or input settings are saved but inactive. Use a custom API to set them.',
    )}</p>}
  </>;
}

function ModelCapabilitiesDisclosure({
  summary,
  open,
  onToggle,
  children,
}: {
  summary: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <div className="model-capabilities-disclosure">
      <button
        type="button"
        className="model-disclosure-btn"
        aria-expanded={open}
        onClick={onToggle}
      >
        <ChevronRight size={14} className={open ? 'is-open' : ''} aria-hidden="true" />
        <span>{summary}</span>
      </button>
      <div className="model-capabilities-body" hidden={!open}>
        {children}
      </div>
    </div>
  );
}

export function CompactModelRow({
  rowKey,
  model,
  index,
  totalCount,
  isExpanded,
  canCollapse,
  capOpen,
  onToggleExpand,
  onToggleCap,
  onRemove,
  firstRun,
  custom,
  isGemini,
  disabled,
  prefix,
  provider,
  official,
  supportsReplyLimit,
  saved,
  takenModelIds = [],
  offeredLevels,
  idError = null,
  reasoningErr,
  text,
  onSelectModel,
  onTypeModelId,
  onChangeModel,
  onUpdateReasoningRows,
  defaultReasoningRowsForProtocol,
}: {
  rowKey: string;
  model: EditableServiceModel;
  index: number;
  totalCount: number;
  isExpanded: boolean;
  canCollapse: boolean;
  capOpen: boolean;
  onToggleExpand: () => void;
  onToggleCap: () => void;
  onRemove: () => void;
  firstRun: boolean;
  custom: boolean;
  isGemini: boolean;
  disabled: boolean;
  prefix: string;
  provider?: CatalogProvider;
  official: boolean;
  supportsReplyLimit: boolean;
  saved?: ServiceModel;
  takenModelIds?: readonly string[];
  offeredLevels: readonly ReasoningEffortLevel[];
  idError?: string | null;
  reasoningErr: string | null;
  text: Text;
  onSelectModel: (id: string) => void;
  onTypeModelId: (id: string) => void;
  onChangeModel: (patch: Partial<EditableServiceModel>) => void;
  onUpdateReasoningRows: (rows: ReasoningEffortRow[] | undefined) => void;
  defaultReasoningRowsForProtocol: () => ReasoningEffortRow[];
}) {
  const reasoningRows = model.reasoning_rows;
  const usedLevels = new Set((reasoningRows ?? []).map((row) => row.level));
  const showCompactHeader = !firstRun && totalCount > 1;
  const trimmedDisplay = model.display_name?.trim() ?? '';
  const trimmedId = model.id.trim();
  const isPendingNewRow = !trimmedId && isExpanded;
  const primaryTitle =
    (trimmedDisplay ? humanizeModelLabel(trimmedDisplay) : humanizeModelLabel(trimmedId)) ||
    text('新模型', 'New model');
  const showSecondaryId = Boolean(trimmedId && primaryTitle !== trimmedId);
  const native = provider?.models.find(item => item.id === trimmedId);
  const reasoning = saved?.reasoning ?? native?.reasoning;
  const hasImage = (official ? native?.inputModalities : model.input)?.includes('image') ?? false;
  const contextTag = formatContextBadge(official ? native?.contextWindow : model.context_window);
  const effectiveCapOpen = capOpen || Boolean(reasoningErr);

  return (
    <div
      className={`model-entry model-compact-row${showCompactHeader ? ' has-summary' : ''}${
        isExpanded ? ' is-expanded' : ''
      }${idError ? ' is-invalid' : ''}`}
      data-testid="model-compact-row"
      data-row-key={rowKey}
      data-invalid={idError ? 'true' : undefined}
      data-expanded={String(isExpanded)}
    >
      {showCompactHeader && (
        <div className={`model-compact-summary${isPendingNewRow ? ' is-pending' : ''}`}>
          {isPendingNewRow ? (
            <div className="model-compact-main model-compact-main-pending">
              <span className="model-compact-name">{primaryTitle}</span>
              <span className="model-cap-pill is-neutral">
                {text('请选择或输入模型 ID', 'Select or type model ID')}
              </span>
            </div>
          ) : (
            <button
              type="button"
              className="model-compact-trigger"
              data-testid="model-compact-toggle"
              aria-expanded={isExpanded}
              aria-label={`${isExpanded ? text('收起', 'Collapse') : text('展开设置', 'Expand settings')} ${primaryTitle}`}
              disabled={disabled || (!canCollapse && isExpanded)}
              onClick={onToggleExpand}
            >
              <span className="model-compact-main">
                <span className="model-compact-name">{primaryTitle}</span>
                {showSecondaryId && <code className="model-compact-id">{trimmedId}</code>}
                {contextTag && <span className="model-cap-pill is-neutral">{contextTag}</span>}
                {hasImage && (
                  <span className="model-cap-pill">{text('图片输入', 'Image input')}</span>
                )}
                {reasoningRows !== undefined && (
                  <span className="model-cap-pill">{text('推理等级', 'Reasoning')}</span>
                )}
              </span>
              <ChevronDown
                size={15}
                className={`model-compact-chevron${isExpanded ? ' is-open' : ''}`}
                aria-hidden="true"
              />
            </button>
          )}
          <div className="model-compact-actions">
            <button
              type="button"
              className="model-remove"
              aria-label={`${text('移除模型', 'Remove model')} ${index + 1}`}
              onClick={onRemove}
            >
              ×
            </button>
          </div>
        </div>
      )}

      <div className="model-compact-drawer" hidden={!isExpanded}>
        <div
          className={`model-entry-fields${
            firstRun
              ? ' model-entry-fields-simple'
              : showCompactHeader
                ? ' model-entry-fields-two'
                : ''
          }`}
        >
          {firstRun && !custom && provider?.models.length ? (
            <div className="model-field">
              <label htmlFor={`${prefix}-first-model-${index}`}>{text('模型', 'Model')}</label>
              <ModelSelect
                id={`${prefix}-first-model-${index}`}
                ariaLabel={text('模型', 'Model')}
                value={model.id}
                disabled={disabled}
                options={provider.models.map((item) => ({
                  value: item.id,
                  label: item.name || item.id,
                }))}
                onValueChange={onSelectModel}
              />
            </div>
          ) : (
            <div className="model-field">
              <label htmlFor={`${prefix}-model-id-${index}`}>{text('模型 ID', 'Model ID')}</label>
              <ModelIdCombobox
                id={`${prefix}-model-id-${index}`}
                required={isExpanded}
                disabled={disabled}
                value={model.id}
                options={!custom && provider ? provider.models : []}
                takenIds={!custom ? takenModelIds : []}
                takenLabel={text('已添加', 'Added')}
                placeholder={text('选择或输入模型 ID', 'Select or type model ID')}
                emptyText={text(
                  '没有匹配的内置模型，可直接输入模型 ID。',
                  'No matching catalog model. Type any model ID directly.',
                )}
                toggleAriaLabel={text('展开内置模型列表', 'Toggle catalog models')}
                onChange={onTypeModelId}
                onSelectOption={onSelectModel}
              />
              {idError && (
                <p className="model-field-error" data-testid="model-row-id-error">
                  {idError}
                </p>
              )}
            </div>
          )}
          {!firstRun && (
            <>
              <div className="model-field">
                <label htmlFor={`${prefix}-model-display-${index}`}>
                  {text('模型显示名称', 'Model display name')}
                </label>
                <input
                  id={`${prefix}-model-display-${index}`}
                  value={model.display_name ?? ''}
                  onChange={(e) => onChangeModel({ display_name: e.target.value })}
                  placeholder={text('可选', 'Optional')}
                />
              </div>
              {!showCompactHeader && (
                <button
                  type="button"
                  className="model-remove"
                  aria-label={`${text('移除模型', 'Remove model')} ${index + 1}`}
                  onClick={onRemove}
                >
                  ×
                </button>
              )}
            </>
          )}
        </div>

        {!firstRun && (
          <ModelCapabilitiesDisclosure
            summary={text('模型能力', 'Model capabilities')}
            open={effectiveCapOpen}
            onToggle={onToggleCap}
          >
            {official ? (
              <OfficialCapabilities
                native={native} saved={saved} text={text} editable={supportsReplyLimit}
                inputId={`${prefix}-reply-limit-${index}`} edit={model.reply_limit}
                onEdit={reply_limit => onChangeModel({ reply_limit })}
              />
            ) : <>
              <div className="model-grid">
                <label>
                  {text('上下文窗口', 'Context window')}
                  <input
                    type="number"
                    min={1}
                    step={1}
                    value={model.context_window ?? ''}
                    onChange={(e) =>
                      onChangeModel({
                        context_window: e.target.value ? Number(e.target.value) : undefined,
                      })
                    }
                    placeholder={text('使用默认值', 'Use default')}
                  />
                </label>
                <label>
                  {text('最大输出 token', 'Maximum output tokens')}
                  <input
                    type="number"
                    min={1}
                    step={1}
                    value={model.max_tokens ?? ''}
                    onChange={(e) =>
                      onChangeModel({
                        max_tokens: e.target.value ? Number(e.target.value) : undefined,
                      })
                    }
                    placeholder={text('使用默认值', 'Use default')}
                  />
                </label>
              </div>
              <label className="model-checkbox">
                <input
                  type="checkbox"
                  checked={hasImage}
                  onChange={(e) => {
                    const nextInput: ServiceModel['input'] = e.target.checked
                      ? ['text', 'image']
                      : ['text'];
                    onChangeModel({ input: nextInput });
                  }}
                />
                {text('支持图片输入', 'Supports image input')}
              </label>
            </>}
            {!custom && trimmedId && (
              <div className="model-reasoning">
                <ModelReasoningSummary reasoning={reasoning} text={text} />
                {reasoning?.kind === 'selectable' && <ModelReasoningHint text={text} />}
              </div>
            )}
            {custom && (
              <div
                className="model-reasoning"
                role="group"
                aria-label={`${text('推理等级', 'Reasoning levels')} ${index + 1}`}
              >
                <label className="model-checkbox model-reasoning-toggle">
                  <input
                    type="checkbox"
                    checked={reasoningRows !== undefined}
                    onChange={(e) =>
                      onUpdateReasoningRows(
                        e.target.checked ? defaultReasoningRowsForProtocol() : undefined,
                      )
                    }
                  />
                  {text('推理等级', 'Reasoning levels')}
                </label>
                {reasoningRows !== undefined && (
                  <div className="model-reasoning-body">
                    <p className="model-hint">
                      {isGemini
                        ? text(
                            'Gemini API 仅支持 minimal、low、medium、high 四个固定档位。',
                            'Gemini API supports minimal, low, medium, and high with fixed API values.',
                          )
                        : text(
                            'API 参数值默认与档位名相同；off 表示关闭思考，无需填写参数值。',
                            'API value defaults to the level name; off disables reasoning and needs no value.',
                          )}
                    </p>
                    {reasoningRows.length > 0 && (
                      <div className="model-reasoning-head" aria-hidden="true">
                        <span>{text('档位', 'Level')}</span>
                        <span>{text('API 参数值', 'API value')}</span>
                        <span />
                      </div>
                    )}
                    {reasoningRows.map((row, rowIndex) => {
                      const choices: ReasoningEffortLevel[] = [
                        ...(offeredLevels.includes(row.level) ? [] : [row.level]),
                        ...offeredLevels.filter(
                          (choice) => choice === row.level || !usedLevels.has(choice),
                        ),
                      ];
                      return (
                        <div className="model-reasoning-row" key={row.level}>
                          <ModelSelect
                            ariaLabel={`${text('档位', 'Level')} ${rowIndex + 1}`}
                            value={row.level}
                            disabled={disabled}
                            triggerClassName="model-reasoning-select"
                            options={choices.map((choice) => ({ value: choice, label: choice }))}
                            onValueChange={(val) => {
                              const nextLevel = val as ReasoningEffortLevel;
                              const carried =
                                !isGemini &&
                                row.value.trim() &&
                                row.value.trim() !== row.level &&
                                row.level !== 'off' &&
                                nextLevel !== 'off';
                              const nextValue =
                                nextLevel === 'off' ? '' : carried ? row.value : nextLevel;
                              onUpdateReasoningRows(
                                reasoningRows.map((r, ri) =>
                                  ri === rowIndex ? { level: nextLevel, value: nextValue } : r,
                                ),
                              );
                            }}
                          />
                          <input
                            type="text"
                            aria-label={`${row.level} ${text('API 参数值', 'API value')}`}
                            value={row.level === 'off' ? '' : row.value}
                            placeholder={
                              row.level === 'off' ? text('关闭思考', 'Turns reasoning off') : row.level
                            }
                            disabled={disabled || row.level === 'off' || isGemini}
                            onChange={(e) =>
                              onUpdateReasoningRows(
                                reasoningRows.map((r, ri) =>
                                  ri === rowIndex ? { ...r, value: e.target.value } : r,
                                ),
                              )
                            }
                          />
                          <button
                            type="button"
                            className="model-remove"
                            aria-label={`${text('删除档位', 'Remove level')} ${row.level}`}
                            onClick={() =>
                              onUpdateReasoningRows(reasoningRows.filter((_, ri) => ri !== rowIndex))
                            }
                          >
                            ×
                          </button>
                        </div>
                      );
                    })}
                    {reasoningErr && (
                      <p className="model-field-error" role="alert">
                        {reasoningErr}
                        {isGemini &&
                          reasoningRows.some(
                            (r) =>
                              (GEMINI_REASONING_EFFORT_LEVELS as readonly string[]).includes(
                                r.level,
                              ) && r.value.trim() !== r.level,
                          ) && (
                            <>
                              {' '}
                              <button
                                type="button"
                                className="model-link"
                                disabled={disabled}
                                onClick={() =>
                                  onUpdateReasoningRows(
                                    reasoningRows.map((r) =>
                                      (
                                        GEMINI_REASONING_EFFORT_LEVELS as readonly string[]
                                      ).includes(r.level)
                                        ? { ...r, value: r.level }
                                        : r,
                                    ),
                                  )
                                }
                              >
                                {text('重置为 Gemini 固定值', 'Reset to Gemini fixed values')}
                              </button>
                            </>
                          )}
                      </p>
                    )}
                    <button
                      type="button"
                      className="model-btn-sm model-btn-outline"
                      disabled={disabled || offeredLevels.every((level) => usedLevels.has(level))}
                      onClick={() => {
                        const nextLevel = offeredLevels.find((level) => !usedLevels.has(level));
                        if (!nextLevel) return;
                        onUpdateReasoningRows([
                          ...reasoningRows,
                          { level: nextLevel, value: nextLevel === 'off' ? '' : nextLevel },
                        ]);
                      }}
                    >
                      {text('＋ 添加档位', '+ Add level')}
                    </button>
                  </div>
                )}
              </div>
            )}
          </ModelCapabilitiesDisclosure>
        )}
      </div>
    </div>
  );
}
