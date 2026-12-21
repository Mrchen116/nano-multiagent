import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { CatalogProvider, DiscoveredModel, ModelProtocol, ModelService, ServiceModel } from '../../onboarding/onboarding-api';
import { isImeComposing } from '../../chat/ime-guard';
import { ModelIdCombobox, ModelSelect } from './model-select';

type Text = (zh: string, en: string) => string;

export const REASONING_EFFORT_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export const GEMINI_REASONING_EFFORT_LEVELS = ['minimal', 'low', 'medium', 'high'] as const;
export type ReasoningEffortLevel = (typeof REASONING_EFFORT_LEVELS)[number];
export type ReasoningEffortRow = { level: ReasoningEffortLevel; value: string };

export interface EditableServiceModel extends Omit<ServiceModel, 'name'> {
  /** Local editable rows while reasoning is enabled; undefined means untouched/off (see reasoning_enabled). */
  reasoning_rows?: ReasoningEffortRow[];
  /** Tracks whether the user explicitly toggled or edited reasoning on this row. */
  reasoning_touched?: boolean;
}

export interface ServiceDraft {
  revision: string; provider?: string; source: string; display_name: string; protocol?: ModelProtocol;
  base_url: string; api_key: string; credential_stored: boolean; models: EditableServiceModel[];
}

export function protocolBaseUrlPlaceholder(protocol?: ModelProtocol): string {
  if (protocol === 'anthropic-messages') return 'https://api.example.com';
  if (protocol === 'google-generative-ai') return 'https://api.example.com/v1beta';
  return 'https://api.example.com/v1';
}

export function hasAnthropicTrailingV1(protocol: ModelProtocol | undefined, baseUrl: string): boolean {
  return protocol === 'anthropic-messages' && /\/v1\/?$/i.test(baseUrl.trim());
}

function rowsFromMap(map: ServiceModel['reasoning_efforts']): ReasoningEffortRow[] | undefined {
  if (!map || typeof map !== 'object') return undefined;
  const rows: ReasoningEffortRow[] = [];
  for (const level of REASONING_EFFORT_LEVELS) {
    const val = map[level];
    if (val === undefined) continue;
    rows.push({ level, value: val === null ? '' : val });
  }
  return rows.length > 0 ? rows : undefined;
}

export function serializeReasoningEfforts(model: EditableServiceModel, custom: boolean): ServiceModel['reasoning_efforts'] {
  if (!custom) return undefined;
  if (!model.reasoning_rows) {
    return model.reasoning_touched ? null : undefined;
  }
  const out: Partial<Record<ReasoningEffortLevel, string | null>> = {};
  for (const row of model.reasoning_rows) {
    out[row.level] = row.level === 'off' ? null : row.value.trim();
  }
  return out;
}

export function reasoningRowsError(
  rows: ReasoningEffortRow[] | undefined,
  protocol: ModelProtocol | undefined,
  text: Text,
): string | null {
  if (!rows) return null;
  if (protocol === 'google-generative-ai') {
    const allowed = new Set<string>(GEMINI_REASONING_EFFORT_LEVELS);
    if (rows.some(row => !allowed.has(row.level) || row.value.trim() !== row.level)) {
      return text(
        'Gemini API 协议仅支持 minimal、low、medium、high 四档，且每档 API 参数值须与档位名相同。请调整或删除其他档位。',
        'Gemini API accepts only minimal, low, medium, and high levels, each with its level name as the API value.',
      );
    }
  }
  if (rows.some(row => row.level !== 'off' && !row.value.trim())) {
    return text(
      '除 off 以外的档位都需要填写非空的 API 参数值。',
      'Every level besides off requires a non-empty API value.',
    );
  }
  if (!rows.some(row => row.level !== 'off')) {
    return text(
      '至少保留一个 off 以外的推理档位，或直接关闭推理等级开关。',
      'Keep at least one reasoning level besides off, or turn reasoning levels off.',
    );
  }
  return null;
}

export function validateDraftReasoningEfforts(
  models: readonly EditableServiceModel[],
  protocol: ModelProtocol | undefined,
  text: Text,
): string | null {
  for (const [index, model] of models.entries()) {
    const err = reasoningRowsError(model.reasoning_rows, protocol, text);
    if (err) return `${text('模型', 'Model')} ${index + 1}: ${err}`;
  }
  return null;
}

function defaultReasoningRows(protocol?: ModelProtocol): ReasoningEffortRow[] {
  if (protocol === 'google-generative-ai') {
    return GEMINI_REASONING_EFFORT_LEVELS.map(level => ({ level, value: level }));
  }
  return [
    { level: 'off', value: '' },
    { level: 'low', value: 'low' },
    { level: 'medium', value: 'medium' },
    { level: 'high', value: 'high' },
  ];
}

/** Open a non-secret service snapshot as an independent, revision-bound draft. */
export function serviceDraft(service: ModelService, revision: string): ServiceDraft {
  return {
    revision, provider: service.provider, source: service.source, display_name: service.display_name,
    protocol: service.protocol, base_url: service.base_url ?? '', api_key: '', credential_stored: service.credential_stored,
    models: service.models.map(({ name: _name, ...model }) => ({
      ...model,
      reasoning_rows: rowsFromMap(model.reasoning_efforts),
      reasoning_touched: false,
    })),
  };
}

const KNOWN_PROVIDER_BRAND_NAMES: Readonly<Record<string, string>> = {
  openai: 'OpenAI',
  'openai-codex': 'ChatGPT',
  anthropic: 'Anthropic',
  deepseek: 'DeepSeek',
  google: 'Google Gemini',
  'google-vertex': 'Google Vertex AI',
  openrouter: 'OpenRouter',
  xai: 'xAI',
  groq: 'Groq',
  mistral: 'Mistral',
  cerebras: 'Cerebras',
  together: 'Together AI',
  fireworks: 'Fireworks AI',
  perplexity: 'Perplexity',
  cohere: 'Cohere',
  bedrock: 'Amazon Bedrock',
  'amazon-bedrock': 'Amazon Bedrock',
  azure: 'Azure OpenAI',
  'azure-openai': 'Azure OpenAI',
  moonshot: 'Moonshot',
  siliconflow: 'SiliconFlow',
  zhipu: 'Zhipu AI',
  qwen: 'Qwen',
  dashscope: 'Qwen',
  minimax: 'MiniMax',
  volcengine: 'Volcengine',
  ark: 'Volcengine',
};

export function formatCatalogProviderName(provider: string, displayName?: string): string {
  const trimmed = displayName?.trim();
  if (trimmed && trimmed !== provider) return trimmed;
  const known = KNOWN_PROVIDER_BRAND_NAMES[provider.toLowerCase()];
  if (known) return known;
  return provider
    .split(/[-_]+/)
    .filter(Boolean)
    .map(part => (part.toLowerCase() === 'ai' ? 'AI' : part.charAt(0).toUpperCase() + part.slice(1)))
    .join(' ');
}

type CatalogFields = {
  [K in 'id' | 'display_name' | 'context_window' | 'max_tokens' | 'input']: ServiceModel[K]
};

function catalogFields(model: CatalogProvider['models'][number]): CatalogFields {
  return {
    id: model.id,
    display_name: model.name,
    context_window: model.contextWindow,
    max_tokens: model.maxTokens,
    input: model.inputModalities,
  };
}

function manualFields(id: string, current: EditableServiceModel, previous: CatalogProvider['models'][number]): CatalogFields {
  const defaults = catalogFields(previous);
  return {
    id,
    display_name: current.display_name === defaults.display_name ? undefined : current.display_name,
    context_window: current.context_window === defaults.context_window ? undefined : current.context_window,
    max_tokens: current.max_tokens === defaults.max_tokens ? undefined : current.max_tokens,
    input: current.input?.join() === defaults.input?.join() ? undefined : current.input,
  };
}

/** Initialize a catalog service using its declared model metadata, or a custom API. */
export function newServiceDraft(revision: string, provider?: CatalogProvider): ServiceDraft {
  const model = provider?.models[0];
  return {
    revision,
    source: provider?.provider ?? 'custom',
    display_name: provider ? formatCatalogProviderName(provider.provider, provider.display_name) : '',
    protocol: provider ? undefined : 'openai-completions', base_url: '', api_key: '', credential_stored: false,
    models: [model ? catalogFields(model) : { id: '', input: ['text'] }],
  };
}

/** Merge confirmed discovered candidates into the draft while preserving hand-entered models not in candidates. */
export function mergeDiscoveredModels(
  existing: readonly EditableServiceModel[],
  candidates: readonly DiscoveredModel[],
  selectedIds: ReadonlySet<string>,
): EditableServiceModel[] {
  const candidateIds = new Set(candidates.map(item => item.id));
  const existingById = new Map(existing.filter(m => m.id.trim()).map(m => [m.id.trim(), m]));
  // Keep hand-entered models that are absent from the upstream candidate list intact.
  const preservedManual = existing.filter(m => m.id.trim() && !candidateIds.has(m.id.trim()));
  const adopted: EditableServiceModel[] = [];
  for (const candidate of candidates) {
    if (!selectedIds.has(candidate.id)) continue;
    const prev = existingById.get(candidate.id);
    if (prev) {
      adopted.push(prev);
    } else {
      adopted.push({
        id: candidate.id,
        ...(candidate.name ? { display_name: candidate.name } : {}),
        ...(candidate.context_window ? { context_window: candidate.context_window } : {}),
        ...(candidate.max_tokens ? { max_tokens: candidate.max_tokens } : {}),
        input: candidate.input?.length ? [...candidate.input] : ['text'],
      });
    }
  }
  return [...preservedManual, ...adopted];
}

export function ModelDiscoveryModal({
  candidates,
  existingModels,
  text,
  onConfirm,
  onClose,
}: {
  candidates: readonly DiscoveredModel[];
  existingModels: readonly EditableServiceModel[];
  text: Text;
  onConfirm: (nextModels: EditableServiceModel[]) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const existingIds = useMemo(() => new Set(existingModels.map(m => m.id.trim()).filter(Boolean)), [existingModels]);
  const [selected, setSelected] = useState<Set<string>>(() => {
    const initial = new Set<string>();
    for (const c of candidates) if (existingIds.has(c.id)) initial.add(c.id);
    return initial;
  });
  const preservedManualCount = useMemo(() => {
    const candidateIds = new Set(candidates.map(c => c.id));
    return existingModels.filter(m => m.id.trim() && !candidateIds.has(m.id.trim())).length;
  }, [candidates, existingModels]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposing(e)) return;
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const trimmed = query.trim().toLowerCase();
  const visible = useMemo(
    () => trimmed
      ? candidates.filter(c => c.id.toLowerCase().includes(trimmed) || (c.name ?? '').toLowerCase().includes(trimmed))
      : candidates,
    [candidates, trimmed],
  );
  const allVisibleSelected = visible.length > 0 && visible.every(c => selected.has(c.id));
  const resultingCount = preservedManualCount + selected.size;

  const toggle = (id: string) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  const toggleVisible = () => {
    setSelected(prev => {
      const next = new Set(prev);
      if (allVisibleSelected) { for (const c of visible) next.delete(c.id); }
      else { for (const c of visible) next.add(c.id); }
      return next;
    });
  };

  return (
    <div className="model-discovery-backdrop" role="presentation" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="model-discovery-dialog" role="dialog" aria-modal="true" aria-label={text('选择可用模型', 'Choose available models')}>
        <div className="model-discovery-header">
          <h3>{text('选择可用模型', 'Choose available models')}</h3>
          <button type="button" className="model-remove" aria-label={text('关闭', 'Close')} onClick={onClose}>×</button>
        </div>
        <p className="model-hint">
          {text(
            '勾选要加入当前服务的模型；不在列表中的已有手填模型会保持不变。',
            'Select models to include in this service. Existing hand-entered models not listed here are preserved.',
          )}
        </p>
        <div className="model-discovery-toolbar">
          <input
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={text('搜索模型 ID 或名称', 'Search model ID or name')}
            aria-label={text('搜索模型', 'Search models')}
          />
          <button type="button" disabled={!visible.length} onClick={toggleVisible}>
            {allVisibleSelected
              ? text(`取消全选 (${visible.length})`, `Deselect shown (${visible.length})`)
              : text(`全选当前 (${visible.length})`, `Select shown (${visible.length})`)}
          </button>
        </div>
        <div className="model-discovery-list">
          {visible.length === 0
            ? <p className="model-hint">{text('没有匹配的模型。', 'No matching models.')}</p>
            : visible.map(candidate => (
              <label key={candidate.id} className="model-checkbox model-discovery-item">
                <input type="checkbox" checked={selected.has(candidate.id)} onChange={() => toggle(candidate.id)} />
                <span className="model-discovery-item-text">
                  <strong>{candidate.id}</strong>
                  {candidate.name && candidate.name !== candidate.id ? <small>{candidate.name}</small> : null}
                </span>
              </label>
            ))}
        </div>
        {resultingCount === 0 && (
          <p className="model-field-error" role="alert">{text('请至少保留一个模型。', 'Keep at least one model selected.')}</p>
        )}
        <div className="model-footer">
          <button type="button" onClick={onClose}>{text('取消', 'Cancel')}</button>
          <button
            type="button"
            className="model-primary"
            disabled={resultingCount === 0}
            onClick={() => onConfirm(mergeDiscoveredModels(existingModels, candidates, selected))}
          >
            {text('更新列表', 'Update list')}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Keep native <details> toggle state intact while auto-opening when an inline validation error appears. */
function ModelCapabilitiesDetails({
  summary,
  forceOpen,
  children,
}: {
  summary: string;
  forceOpen: boolean;
  children: ReactNode;
}) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (forceOpen && detailsRef.current) detailsRef.current.open = true;
  }, [forceOpen]);
  return (
    <details ref={detailsRef}>
      <summary>{summary}</summary>
      {children}
    </details>
  );
}

/** Render API fields shared by first-run setup and continuing model management. */
export function ModelServiceEditor({
  draft, catalog, disabled, onChange, text, firstRun = false,
  onDiscover, discovering = false, discoverError, proxyAction,
}: {
  draft: ServiceDraft; catalog: CatalogProvider[]; disabled: boolean;
  onChange: (draft: ServiceDraft) => void; text: Text; firstRun?: boolean;
  onDiscover?: () => void; discovering?: boolean; discoverError?: ReactNode; proxyAction?: ReactNode;
}) {
  const prefix = useId();
  const custom = draft.source === 'custom';
  const isGemini = custom && draft.protocol === 'google-generative-ai';
  const showAnthropicV1Warning = custom && hasAnthropicTrailingV1(draft.protocol, draft.base_url);
  const provider = catalog.find(p => p.provider === draft.source);
  const change = (patch: Partial<ServiceDraft>) => onChange({ ...draft, ...patch });
  const typing = useRef<{ start: EditableServiceModel; latest: EditableServiceModel } | null>(null);
  const replaceModel = (index: number, model: EditableServiceModel) =>
    change({ models: draft.models.map((m, i) => i === index ? model : m) });
  const changeModel = (index: number, patch: Partial<EditableServiceModel>) =>
    replaceModel(index, { ...draft.models[index], ...patch });

  function selectModel(index: number, id: string) {
    const selected = provider?.models.find(item => item.id === id);
    if (selected) changeModel(index, catalogFields(selected));
  }

  function typeModelId(index: number, id: string) {
    const current = draft.models[index];
    if (!provider) return changeModel(index, { id });
    // A prefix can itself match a model. Keep the row from the start of this edit
    // until a selection or another field edit replaces it.
    const start = typing.current?.latest === current ? typing.current.start : current;
    const selected = provider.models.find(item => item.id === id.trim());
    const previous = provider.models.find(item => item.id === start.id.trim());
    let latest = { ...start, id };
    if (start.id.trim() !== id.trim()) {
      if (selected) latest = { ...start, ...catalogFields(selected), id };
      else if (previous) latest = { ...start, ...manualFields(id, start, previous) };
    }
    typing.current = { start, latest };
    replaceModel(index, latest);
  }

  const offeredLevels: readonly ReasoningEffortLevel[] = isGemini ? GEMINI_REASONING_EFFORT_LEVELS : REASONING_EFFORT_LEVELS;

  const updateReasoningRows = (index: number, rows: ReasoningEffortRow[] | undefined) => {
    changeModel(index, { reasoning_rows: rows, reasoning_touched: true });
  };

  return <fieldset disabled={disabled} className="model-fields">
    {firstRun && (
      <div className="model-field">
        <label htmlFor={`${prefix}-first-source`}>{text('服务商', 'Provider')}</label>
        <ModelSelect
          id={`${prefix}-first-source`}
          ariaLabel={text('服务商', 'Provider')}
          value={draft.source}
          disabled={disabled}
          options={[
            ...catalog.map(p => ({ value: p.provider, label: formatCatalogProviderName(p.provider, p.display_name) })),
            { value: 'custom', label: text('自定义 API', 'Custom API') },
          ]}
          onValueChange={val => onChange(newServiceDraft(draft.revision, catalog.find(p => p.provider === val)))}
        />
      </div>
    )}
    {!firstRun && !draft.provider && <div className="model-tabs" role="group" aria-label={text('连接方式', 'Connection type')}>
      <button type="button" aria-pressed={!custom} disabled={!catalog.length} onClick={() => onChange(newServiceDraft(draft.revision, catalog.find(p => p.provider === 'openai') ?? catalog[0]))}>{text('内置服务商', 'Built-in provider')}</button>
      <button type="button" aria-pressed={custom} onClick={() => onChange(newServiceDraft(draft.revision))}>{text('自定义 API', 'Custom API')}</button>
    </div>}
    {!firstRun && !custom && (
      <div className="model-field">
        <label htmlFor={`${prefix}-provider`}>{text('服务商', 'Provider')}</label>
        <ModelSelect
          id={`${prefix}-provider`}
          ariaLabel={text('服务商', 'Provider')}
          value={draft.source}
          disabled={disabled || !!draft.provider}
          options={[
            ...(!provider ? [{ value: draft.source, label: formatCatalogProviderName(draft.source) }] : []),
            ...catalog.map(p => ({ value: p.provider, label: formatCatalogProviderName(p.provider, p.display_name) })),
          ]}
          onValueChange={val => onChange(newServiceDraft(draft.revision, catalog.find(p => p.provider === val)))}
        />
        {!firstRun && <small>{draft.provider ? text('服务商创建后固定。其他地址或凭据可添加自定义服务。', 'The provider is fixed. Add a custom API for another endpoint or credential.') : text('使用服务商默认连接方式和模型目录。多套凭据请添加自定义服务。', 'Uses provider defaults and its model catalog. Use a custom API for additional credentials.')}</small>}
      </div>
    )}
    {!firstRun && <label>{text('服务名称', 'Service name')}<input value={draft.display_name} required maxLength={100} onChange={e => change({ display_name: e.target.value })} placeholder={text('例如：团队模型服务', 'For example: Team models')} /></label>}
    {custom && <div className="model-grid">
      <div className="model-field">
        <label htmlFor={`${prefix}-base-url`}>{text('API 地址', 'API URL')}</label>
        <input
          id={`${prefix}-base-url`}
          type="url"
          required
          value={draft.base_url}
          onChange={e => change({ base_url: e.target.value })}
          placeholder={protocolBaseUrlPlaceholder(draft.protocol)}
        />
        {showAnthropicV1Warning && (
          <small className="model-field-warning" role="status">
            {text(
              'Anthropic Messages 协议会自动拼接 /v1/messages，通常不需要在地址末尾填写 /v1。',
              'Anthropic Messages appends /v1/messages automatically; omit the trailing /v1 from the base URL.',
            )}
          </small>
        )}
      </div>
      <div className="model-field">
        <label htmlFor={`${prefix}-protocol`}>{text('协议', 'Protocol')}</label>
        <ModelSelect
          id={`${prefix}-protocol`}
          ariaLabel={text('协议', 'Protocol')}
          value={draft.protocol ?? 'openai-completions'}
          disabled={disabled}
          options={[
            { value: 'openai-completions', label: 'OpenAI Chat Completions' },
            { value: 'openai-responses', label: 'OpenAI Responses' },
            { value: 'anthropic-messages', label: 'Anthropic Messages' },
            { value: 'google-generative-ai', label: 'Gemini API' },
          ]}
          onValueChange={val => change({ protocol: val as ModelProtocol })}
        />
      </div>
    </div>}
    <div className="model-field">
      <div className="model-key-row">
        <label htmlFor={`${prefix}-api-key`}>API Key</label>
        {proxyAction}
      </div>
      <input
        id={`${prefix}-api-key`}
        aria-label="API Key"
        type="password"
        autoComplete="off"
        value={draft.api_key}
        onChange={e => change({ api_key: e.target.value })}
        placeholder={draft.credential_stored ? text('留空保留当前密钥', 'Leave blank to keep the saved key') : text('粘贴 API Key', 'Paste your API key')}
      />
      <small>
        {draft.credential_stored
          ? text('已保存 · 留空保留，输入新密钥则替换。', 'Key saved · leave blank to keep it, or enter a replacement.')
          : isGemini
            ? text('Gemini API 协议必须填写 API Key；凭据只保存在本机。', 'Gemini API requires an API key. Stored on this computer only.')
            : firstRun
              ? text('仅保存在当前节点；本地免密服务可留空。', 'Stored on this node only · leave blank for keyless local services.')
              : text('凭据只保存在所选节点，保存后不会回显。免密服务可留空。', 'Credentials stay on the selected node and are never shown again. Leave blank for a keyless service.')}
      </small>
    </div>
    {!firstRun && <>
      <div className="model-subhead">
        <h3>{text('模型', 'Models')}</h3>
        <div className="model-subhead-actions">
          {custom && onDiscover && (
            <button type="button" className="model-link" disabled={disabled || discovering} onClick={onDiscover}>
              {discovering ? text('正在获取…', 'Fetching…') : text('获取可用模型', 'Fetch available models')}
            </button>
          )}
          <button type="button" className="model-link" onClick={() => change({ models: [...draft.models, { id: '', input: ['text'] }] })}>
            {text('＋ 添加模型', '+ Add model')}
          </button>
        </div>
      </div>
      <p className="model-hint">{text('填写服务提供的模型 ID；显示名称只影响界面。', 'Use the upstream model ID. Display names only change its label.')}</p>
      {discoverError && <div className="model-notice model-error" role="alert">{discoverError}</div>}
    </>}
    {draft.models.map((model, index) => {
      const reasoningRows = model.reasoning_rows;
      const usedLevels = new Set((reasoningRows ?? []).map(row => row.level));
      const reasoningErr = custom ? reasoningRowsError(reasoningRows, draft.protocol, text) : null;
      return <div className="model-entry" key={index}>
        <div className={`model-entry-fields${firstRun ? ' model-entry-fields-simple' : ''}`}>
          {firstRun && !custom && provider?.models.length ? (
            <div className="model-field">
              <label htmlFor={`${prefix}-first-model-${index}`}>{text('模型', 'Model')}</label>
              <ModelSelect
                id={`${prefix}-first-model-${index}`}
                ariaLabel={text('模型', 'Model')}
                value={model.id}
                disabled={disabled}
                options={provider.models.map(item => ({ value: item.id, label: item.name || item.id }))}
                onValueChange={id => selectModel(index, id)}
              />
            </div>
          ) : (
            <div className="model-field">
              <label htmlFor={`${prefix}-model-id-${index}`}>{text('模型 ID', 'Model ID')}</label>
              <ModelIdCombobox
                id={`${prefix}-model-id-${index}`}
                required
                disabled={disabled}
                value={model.id}
                options={!custom && provider ? provider.models : []}
                emptyText={text('没有匹配的内置模型，可直接输入模型 ID。', 'No matching catalog model. Type any model ID directly.')}
                toggleAriaLabel={text('展开内置模型列表', 'Toggle catalog models')}
                onChange={id => typeModelId(index, id)}
                onSelectOption={id => selectModel(index, id)}
              />
            </div>
          )}
          {!firstRun && <><label>{text('模型显示名称', 'Model display name')}<input value={model.display_name ?? ''} onChange={e => changeModel(index, { display_name: e.target.value })} placeholder={text('可选', 'Optional')} /></label>
          <button type="button" className="model-remove" aria-label={`${text('移除模型', 'Remove model')} ${index + 1}`} onClick={() => change({ models: draft.models.filter((_, i) => i !== index) })}>×</button></>}
        </div>
        {!firstRun && <ModelCapabilitiesDetails summary={text('模型能力', 'Model capabilities')} forceOpen={Boolean(reasoningErr)}>
          <div className="model-grid">
            <label>{text('上下文窗口', 'Context window')}<input type="number" min={1} step={1} value={model.context_window ?? ''} onChange={e => changeModel(index, { context_window: e.target.value ? Number(e.target.value) : undefined })} placeholder={text('使用默认值', 'Use default')} /></label>
            <label>{text('最大输出 token', 'Maximum output tokens')}<input type="number" min={1} step={1} value={model.max_tokens ?? ''} onChange={e => changeModel(index, { max_tokens: e.target.value ? Number(e.target.value) : undefined })} placeholder={text('使用默认值', 'Use default')} /></label>
          </div>
          <label className="model-checkbox">
            <input type="checkbox" checked={model.input?.includes('image') ?? false} onChange={e => changeModel(index, { input: e.target.checked ? ['text', 'image'] : ['text'] })} />
            {text('支持图片输入', 'Supports image input')}
          </label>
          {custom && (
            <div className="model-reasoning" role="group" aria-label={`${text('推理等级', 'Reasoning levels')} ${index + 1}`}>
              <label className="model-checkbox model-reasoning-toggle">
                <input
                  type="checkbox"
                  checked={reasoningRows !== undefined}
                  onChange={e => updateReasoningRows(index, e.target.checked ? defaultReasoningRows(draft.protocol) : undefined)}
                />
                {text('推理等级', 'Reasoning levels')}
              </label>
              {reasoningRows !== undefined && (
                <div className="model-reasoning-body">
                  <p className="model-hint">
                    {isGemini
                      ? text('Gemini API 仅支持 minimal、low、medium、high 四个固定档位。', 'Gemini API supports minimal, low, medium, and high with fixed API values.')
                      : text('API 参数值默认与档位名相同；off 表示关闭思考，无需填写参数值。', 'API value defaults to the level name; off disables reasoning and needs no value.')}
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
                      ...offeredLevels.filter(choice => choice === row.level || !usedLevels.has(choice)),
                    ];
                    return (
                      <div className="model-reasoning-row" key={rowIndex}>
                        <ModelSelect
                          ariaLabel={`${text('档位', 'Level')} ${rowIndex + 1}`}
                          value={row.level}
                          disabled={disabled}
                          triggerClassName="model-reasoning-select"
                          options={choices.map(choice => ({ value: choice, label: choice }))}
                          onValueChange={val => {
                            const nextLevel = val as ReasoningEffortLevel;
                            const carried = !isGemini && row.value.trim() && row.value.trim() !== row.level && row.level !== 'off' && nextLevel !== 'off';
                            const nextValue = nextLevel === 'off' ? '' : (carried ? row.value : nextLevel);
                            updateReasoningRows(index, reasoningRows.map((r, ri) => ri === rowIndex ? { level: nextLevel, value: nextValue } : r));
                          }}
                        />
                        <input
                          type="text"
                          aria-label={`${row.level} ${text('API 参数值', 'API value')}`}
                          value={row.level === 'off' ? '' : row.value}
                          placeholder={row.level === 'off' ? text('关闭思考', 'Turns reasoning off') : row.level}
                          disabled={disabled || row.level === 'off' || isGemini}
                          onChange={e => updateReasoningRows(index, reasoningRows.map((r, ri) => ri === rowIndex ? { ...r, value: e.target.value } : r))}
                        />
                        <button
                          type="button"
                          className="model-remove"
                          aria-label={`${text('删除档位', 'Remove level')} ${row.level}`}
                          onClick={() => updateReasoningRows(index, reasoningRows.filter((_, ri) => ri !== rowIndex))}
                        >×</button>
                      </div>
                    );
                  })}
                  {reasoningErr && (
                    <p className="model-field-error" role="alert">
                      {reasoningErr}
                      {isGemini && reasoningRows.some(r => (GEMINI_REASONING_EFFORT_LEVELS as readonly string[]).includes(r.level) && r.value.trim() !== r.level) && (
                        <>
                          {' '}
                          <button
                            type="button"
                            className="model-link"
                            disabled={disabled}
                            onClick={() => updateReasoningRows(index, reasoningRows.map(r => (GEMINI_REASONING_EFFORT_LEVELS as readonly string[]).includes(r.level) ? { ...r, value: r.level } : r))}
                          >
                            {text('重置为 Gemini 固定值', 'Reset to Gemini fixed values')}
                          </button>
                        </>
                      )}
                    </p>
                  )}
                  <button
                    type="button"
                    className="model-link"
                    disabled={disabled || offeredLevels.every(level => usedLevels.has(level))}
                    onClick={() => {
                      const nextLevel = offeredLevels.find(level => !usedLevels.has(level));
                      if (!nextLevel) return;
                      updateReasoningRows(index, [...reasoningRows, { level: nextLevel, value: nextLevel === 'off' ? '' : nextLevel }]);
                    }}
                  >
                    {text('＋ 添加档位', '+ Add level')}
                  </button>
                </div>
              )}
            </div>
          )}
        </ModelCapabilitiesDetails>}
      </div>;
    })}
    {!custom && <details><summary>{text('高级设置', 'Advanced settings')}</summary><label>{text('API 地址覆盖（可选）', 'API URL override (optional)')}<input type="url" value={draft.base_url} onChange={e => change({ base_url: e.target.value })} placeholder={text('留空使用服务商默认地址', 'Leave blank for the provider default')} /></label></details>}
  </fieldset>;
}
