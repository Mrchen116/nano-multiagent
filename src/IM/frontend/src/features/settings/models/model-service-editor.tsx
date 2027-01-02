import { ChevronRight, RefreshCw } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { CatalogProvider, DiscoveredModel, ModelProtocol, ModelService, ServiceModel } from '../../onboarding/onboarding-api';
import { isImeComposing } from '../../chat/ime-guard';
import { ProviderBrandTile } from '../shared/brand-logo';
import { CompactModelRow } from './compact-model-row';
import { ModelSelect } from './model-select';

type Text = (zh: string, en: string) => string;

export const REASONING_EFFORT_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export const GEMINI_REASONING_EFFORT_LEVELS = ['minimal', 'low', 'medium', 'high'] as const;
export type ReasoningEffortLevel = (typeof REASONING_EFFORT_LEVELS)[number];
export type ReasoningEffortRow = { level: ReasoningEffortLevel; value: string };

let nextModelRowKeySeq = 0;
export function allocateModelRowKey(): string {
  nextModelRowKeySeq += 1;
  return `mrow-${nextModelRowKeySeq}`;
}

export interface EditableServiceModel extends Omit<ServiceModel, 'name' | 'usage' | 'reasoning' | 'legacy_capabilities' | 'legacy_reasoning'> {
  original_name?: string;
  /** Stable local row identifier so expand/collapse state survives row insertions and deletions. */
  row_key?: string;
  /** Local editable rows while reasoning is enabled; undefined means untouched/off (see reasoning_enabled). */
  reasoning_rows?: ReasoningEffortRow[];
  /** Tracks whether the user explicitly toggled or edited reasoning on this row. */
  reasoning_touched?: boolean;
}

export interface ServiceDraft {
  usage_revision?: string;
  revision: string; provider?: string; source: string; display_name: string; protocol?: ModelProtocol;
  base_url: string; api_key: string; credential_stored: boolean; models: EditableServiceModel[];
  /** Keep the saved capability tied to the model ID and out of editable request fields. */
  savedModels?: ReadonlyMap<string, ServiceModel>;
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
export function serviceDraft(service: ModelService, revision: string, usage_revision?:string): ServiceDraft {
  return {
    revision, usage_revision, provider: service.provider, source: service.source, display_name: service.display_name,
    protocol: service.protocol, base_url: service.base_url ?? '', api_key: '', credential_stored: service.credential_stored,
    savedModels: new Map(service.models.map(model => [model.id, model])),
    models: service.models.map(({ name, usage: _usage, reasoning: _reasoning, legacy_capabilities: _legacy,
      legacy_reasoning: _legacyReasoning, reply_limit: _savedLimit, ...model }) => ({
      ...(usage_revision && name ? {original_name:name} : {}),
      ...model,
      row_key: allocateModelRowKey(),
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
  'deepseek-official': 'DeepSeek',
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
    models: [model ? { ...catalogFields(model), row_key: allocateModelRowKey() } : { id: '', input: ['text'], row_key: allocateModelRowKey() }],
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
        row_key: allocateModelRowKey(),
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

/** Render API fields shared by first-run setup and continuing model management. */
export function ModelServiceEditor({
  draft, catalog, disabled, onChange, text, firstRun = false, legacyHint, supportsReplyLimit = false,
  onDiscover, discovering = false, discoverError, proxyAction, validationAttempt = 0,
}: {
  legacyHint: string | null; draft: ServiceDraft; catalog: CatalogProvider[]; disabled: boolean;
  onChange: (draft: ServiceDraft) => void; text: Text; firstRun?: boolean;
  onDiscover?: () => void; discovering?: boolean; discoverError?: ReactNode; proxyAction?: ReactNode;
  validationAttempt?: number; supportsReplyLimit?: boolean;
}) {
  const prefix = useId();
  const custom = draft.source === 'custom';
  const isGemini = custom && draft.protocol === 'google-generative-ai';
  const showAnthropicV1Warning = custom && hasAnthropicTrailingV1(draft.protocol, draft.base_url);
  const provider = catalog.find(p => p.provider === draft.source);
  const change = (patch: Partial<ServiceDraft>) => onChange({ ...draft, ...patch });
  const typing = useRef<{ start: EditableServiceModel; latest: EditableServiceModel } | null>(null);
  const fieldsetRef = useRef<HTMLFieldSetElement>(null);
  const pendingFocusRowKey = useRef<string | null>(null);
  const fallbackKeys = useRef(new WeakMap<EditableServiceModel, string>());
  const [openRows, setOpenRows] = useState<Record<string, boolean>>({});
  const [openCaps, setOpenCaps] = useState<Record<string, boolean>>({});
  const [advancedOpen, setAdvancedOpen] = useState(() => Boolean(draft.base_url.trim()));

  function resolveRowKey(model: EditableServiceModel): string {
    if (model.row_key) return model.row_key;
    let cached = fallbackKeys.current.get(model);
    if (!cached) {
      cached = allocateModelRowKey();
      fallbackKeys.current.set(model, cached);
    }
    return cached;
  }

  const duplicateModelIds = useMemo(() => {
    const counts = new Map<string, number>();
    for (const model of draft.models) {
      const id = model.id.trim();
      if (!id) continue;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    const dups = new Set<string>();
    for (const [id, count] of counts) {
      if (count > 1) dups.add(id);
    }
    return dups;
  }, [draft.models]);

  // Latch any row that becomes blank or invalid open so typing into it never collapses mid-keystroke.
  useEffect(() => {
    let changed = false;
    const next: Record<string, boolean> = { ...openRows };
    for (const model of draft.models) {
      const key = resolveRowKey(model);
      const err = custom ? reasoningRowsError(model.reasoning_rows, draft.protocol, text) : null;
      const isDup = duplicateModelIds.has(model.id.trim());
      if ((!model.id.trim() || isDup || Boolean(err)) && !next[key]) {
        next[key] = true;
        changed = true;
      }
    }
    if (changed) setOpenRows(next);
  }, [draft.models, draft.protocol, custom, duplicateModelIds]);

  // On save validation failure, expand all conflicting rows and focus the first invalid model row.
  useEffect(() => {
    if (validationAttempt <= 0) return;
    let firstInvalidKey: string | null = null;
    const nextOpen: Record<string, boolean> = { ...openRows };
    let changed = false;
    for (const model of draft.models) {
      const key = resolveRowKey(model);
      const trimmedId = model.id.trim();
      const err = custom ? reasoningRowsError(model.reasoning_rows, draft.protocol, text) : null;
      const isInvalid = !trimmedId || duplicateModelIds.has(trimmedId) || Boolean(err);
      if (isInvalid) {
        if (!firstInvalidKey) firstInvalidKey = key;
        if (!nextOpen[key]) {
          nextOpen[key] = true;
          changed = true;
        }
      }
    }
    if (changed) setOpenRows(nextOpen);
    if (firstInvalidKey) {
      const targetKey = firstInvalidKey;
      window.requestAnimationFrame(() => {
        const rowEl = fieldsetRef.current?.querySelector<HTMLElement>(`[data-row-key="${targetKey}"]`);
        if (!rowEl) return;
        rowEl.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
        const idInput = rowEl.querySelector<HTMLInputElement>('.model-combobox-control input, input');
        idInput?.focus();
      });
    }
  }, [validationAttempt]);

  const replaceModel = (index: number, model: EditableServiceModel) => {
    const previous = draft.models[index]!;
    const stamped = model.row_key ? model : { ...model, row_key: resolveRowKey(previous) };
    // Typing reuses the original catalog fields. Only the current ID owns the pending limit.
    if (draft.source === 'deepseek-official' && previous.id !== model.id) {
      stamped.reply_limit = previous.id.trim() === model.id.trim() ? previous.reply_limit : undefined;
    }
    change({ models: draft.models.map((m, i) => i === index ? stamped : m) });
  };
  const changeModel = (index: number, patch: Partial<EditableServiceModel>) =>
    replaceModel(index, { ...draft.models[index]!, ...patch });

  function selectModel(index: number, id: string) {
    const selected = provider?.models.find(item => item.id === id);
    if (selected) changeModel(index, catalogFields(selected));
  }

  function typeModelId(index: number, id: string) {
    const current = draft.models[index]!;
    if (!provider) return changeModel(index, { id });
    const start = typing.current?.latest === current ? typing.current.start : current;
    const selected = provider.models.find(item => item.id === id.trim());
    const previous = provider.models.find(item => item.id === start.id.trim());
    let latest: EditableServiceModel = { ...start, id, row_key: resolveRowKey(current) };
    if (start.id.trim() !== id.trim()) {
      if (selected) latest = { ...start, ...catalogFields(selected), id, row_key: resolveRowKey(current) };
      else if (previous) latest = { ...start, ...manualFields(id, start, previous), row_key: resolveRowKey(current) };
    }
    typing.current = { start, latest };
    replaceModel(index, latest);
  }

  const offeredLevels: readonly ReasoningEffortLevel[] = isGemini ? GEMINI_REASONING_EFFORT_LEVELS : REASONING_EFFORT_LEVELS;

  const updateReasoningRows = (index: number, rows: ReasoningEffortRow[] | undefined) => {
    changeModel(index, { reasoning_rows: rows, reasoning_touched: true });
  };

  function handleAddModel() {
    const newKey = allocateModelRowKey();
    pendingFocusRowKey.current = newKey;
    setOpenRows(prev => ({ ...prev, [newKey]: true }));
    change({ models: [...draft.models, { id: '', input: ['text'], row_key: newKey }] });
  }

  useEffect(() => {
    const targetKey = pendingFocusRowKey.current;
    if (!targetKey) return;
    const rowEl = fieldsetRef.current?.querySelector<HTMLElement>(`[data-row-key="${targetKey}"]`);
    if (!rowEl) return;
    pendingFocusRowKey.current = null;
    rowEl.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    const idInput = rowEl.querySelector<HTMLInputElement>('.model-combobox-control input, input');
    idInput?.focus();
  }, [draft.models]);

  const connectionFields = <>
    {firstRun && (
      <div className="model-field">
        <label htmlFor={`${prefix}-first-source`}>{text('服务商', 'Provider')}</label>
        <ModelSelect
          id={`${prefix}-first-source`}
          ariaLabel={text('服务商', 'Provider')}
          value={draft.source}
          disabled={disabled}
          options={[
            ...catalog.map(p => {
              const label = formatCatalogProviderName(p.provider, p.display_name);
              return {
                value: p.provider,
                label,
                icon: <ProviderBrandTile provider={p.provider} displayName={label} size="xs" />,
              };
            }),
            {
              value: 'custom',
              label: text('自定义 API', 'Custom API'),
              icon: <ProviderBrandTile provider="custom" displayName="API" size="xs" />,
            },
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
            ...(!provider
              ? [{
                  value: draft.source,
                  label: formatCatalogProviderName(draft.source),
                  icon: <ProviderBrandTile provider={draft.source} displayName={formatCatalogProviderName(draft.source)} size="xs" />,
                }]
              : []),
            ...catalog.map(p => {
              const label = formatCatalogProviderName(p.provider, p.display_name);
              return {
                value: p.provider,
                label,
                icon: <ProviderBrandTile provider={p.provider} displayName={label} size="xs" />,
              };
            }),
          ]}
          onValueChange={val => onChange(newServiceDraft(draft.revision, catalog.find(p => p.provider === val)))}
        />
        <small>{draft.provider ? text('服务商创建后固定。其他地址或凭据可添加自定义服务。', 'The provider is fixed. Add a custom API for another endpoint or credential.') : text('使用服务商默认连接方式和模型目录。多套凭据请添加自定义服务。', 'Uses provider defaults and its model catalog. Use a custom API for additional credentials.')}</small>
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
          : text('免密服务可留空。','Leave blank for keyless services.')}
        {legacyHint && <> {legacyHint}</>}
      </small>
    </div>
    {!firstRun && !custom && draft.source !== 'deepseek-official' && (
      <div className="model-advanced-disclosure">
        <button
          type="button"
          className="model-disclosure-btn"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen(v => !v)}
        >
          <ChevronRight size={14} className={advancedOpen ? 'is-open' : ''} aria-hidden="true" />
          <span>{text('高级设置', 'Advanced settings')}</span>
        </button>
        <div className="model-advanced-body" hidden={!advancedOpen}>
          <label>
            {text('API 地址覆盖（可选）', 'API URL override (optional)')}
            <input
              type="url"
              value={draft.base_url}
              onChange={e => change({ base_url: e.target.value })}
              placeholder={text('留空使用服务商默认地址', 'Leave blank for the provider default')}
            />
          </label>
        </div>
      </div>
    )}
  </>;

  const modelRows = draft.models.map((model, index) => {
    const rowKey = resolveRowKey(model);
    const trimmedId = model.id.trim();
    const idError = duplicateModelIds.has(trimmedId)
      ? text('模型 ID 重复，同一服务内不能重复。', 'Duplicate model ID within this service.')
      : validationAttempt > 0 && !trimmedId
        ? text('请填写模型 ID。', 'Enter a model ID.')
        : null;
    const reasoningErr = custom ? reasoningRowsError(model.reasoning_rows, draft.protocol, text) : null;
    const autoExpanded = firstRun || draft.models.length === 1 || !trimmedId || Boolean(idError) || Boolean(reasoningErr);
    const isExpanded = autoExpanded || Boolean(openRows[rowKey]);
    const canCollapse = !firstRun && draft.models.length > 1 && Boolean(trimmedId) && !idError && !reasoningErr;
    const takenModelIds = draft.models
      .filter((_, i) => i !== index)
      .map(item => item.id.trim())
      .filter(Boolean);

    return (
      <CompactModelRow
        key={rowKey}
        rowKey={rowKey}
        model={model}
        index={index}
        totalCount={draft.models.length}
        isExpanded={isExpanded}
        canCollapse={canCollapse}
        capOpen={Boolean(openCaps[rowKey])}
        onToggleExpand={() => {
          const nextOpen = !isExpanded;
          setOpenRows(prev => ({ ...prev, [rowKey]: nextOpen }));
          if (nextOpen) {
            setOpenCaps(prev => ({ ...prev, [rowKey]: true }));
          }
        }}
        onToggleCap={() => setOpenCaps(prev => ({ ...prev, [rowKey]: !prev[rowKey] }))}
        onRemove={() => change({ models: draft.models.filter((_, i) => i !== index) })}
        firstRun={firstRun}
        custom={custom}
        isGemini={isGemini}
        disabled={disabled}
        prefix={prefix}
        provider={provider}
        official={draft.source === 'deepseek-official'}
        supportsReplyLimit={supportsReplyLimit}
        saved={draft.savedModels?.get(trimmedId)}
        takenModelIds={takenModelIds}
        offeredLevels={offeredLevels}
        idError={idError}
        reasoningErr={reasoningErr}
        text={text}
        onSelectModel={id => selectModel(index, id)}
        onTypeModelId={id => typeModelId(index, id)}
        onChangeModel={patch => changeModel(index, patch)}
        onUpdateReasoningRows={rows => updateReasoningRows(index, rows)}
        defaultReasoningRowsForProtocol={() => defaultReasoningRows(draft.protocol)}
      />
    );
  });

  if (firstRun) {
    return (
      <fieldset ref={fieldsetRef} disabled={disabled} className="model-fields">
        {connectionFields}
        {modelRows}
      </fieldset>
    );
  }

  return (
    <fieldset ref={fieldsetRef} disabled={disabled} className="model-fields model-fields-layered">
      <div className="model-editor-section">
        <div className="model-editor-section-head">
          <h3>{text('连接与凭据', 'Connection & credentials')}</h3>
        </div>
        {connectionFields}
      </div>

      <div className="model-editor-section">
        <div className="model-subhead">
          <div className="model-subhead-copy">
            <h3>
              <span>{text('可用模型', 'Models')}</span>
              <span className="model-count-pill">{draft.models.length}</span>
            </h3>
            <p className="model-hint">
              {draft.models.length > 1
                ? text('展开模型可修改显示名称、查看模型能力。', 'Expand a model to edit its display name or view its capabilities.')
                : text('填写服务提供的模型 ID；显示名称只影响界面展示。', 'Use the upstream model ID. Display names only change its UI label.')}
            </p>
          </div>
          <div className="model-subhead-actions">
            {custom && onDiscover && (
              <button
                type="button"
                className="model-btn-sm model-btn-tint"
                disabled={disabled || discovering}
                onClick={onDiscover}
              >
                <RefreshCw size={13} className={discovering ? 'animate-spin' : ''} aria-hidden="true" />
                <span>{discovering ? text('正在获取…', 'Fetching…') : text('获取可用模型', 'Fetch available models')}</span>
              </button>
            )}
            <button type="button" className="model-btn-sm model-btn-outline" onClick={handleAddModel}>
              {text('＋ 添加模型', '+ Add model')}
            </button>
          </div>
        </div>
        {discoverError && <div className="model-notice model-error" role="alert">{discoverError}</div>}
        <div className={`model-compact-list${draft.models.length > 1 ? ' is-multi' : ''}`}>
          {modelRows}
        </div>
      </div>
    </fieldset>
  );
}
