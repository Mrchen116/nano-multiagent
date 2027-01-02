import { ModelImpact, modelImpact } from './model-impact';
import { randomUuid } from "../../../random-uuid";
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronDown, Copy, KeyRound } from 'lucide-react';
import { Link } from 'react-router-dom';
import { getCurrentLanguage, useTranslation } from '../../../i18n';
import { copyText } from '../../../clipboard';
import { useDesktopUnsavedForm } from '../../../desktop/use-desktop-unsaved-form';
import { useCredentialProtection } from '../../node-secrets';
import { useAuthStore } from '../../auth/auth-store';
import { setupNode, type DiscoveredModel, type ModelService, type OnboardingNode, type SetupError, type SetupInput, type SetupStatus } from '../../onboarding/onboarding-api';
import { ProviderBrandTile } from '../shared/brand-logo';
import {
  ModelDraftRouteBlocker,
  serializeDraftForDirtyCheck,
  UnsavedDraftModal,
} from './model-draft-guard';
import { ConnectedModelServicesList } from './model-services-list-view';
import {
  ModelDiscoveryModal,
  ModelServiceEditor,
  newServiceDraft,
  serializeReasoningEfforts,
  allocateModelRowKey,
  serviceDraft,
  validateDraftReasoningEfforts,
  type ServiceDraft,
} from './model-service-editor';
import { ModelProxyDialog } from './model-proxy-dialog';
import { formatSetupError, isProxyRecoverableError } from './setup-error-format';
import './models.css';

export { formatSetupError } from './setup-error-format';

const PREFERRED_CHATGPT_MODEL_IDS = ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-sol', 'gpt-6-sol'] as const;

export interface LiftedModelPrimaryAction {
  formId: string;
  label: string;
  disabled: boolean;
}

function isTimeoutError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const status = 'status' in err ? (err as { status?: unknown }).status : undefined;
  if (status === 504 || status === 408) return true;
  const message = err instanceof Error ? err.message : '';
  return /\b504\b|timeout/i.test(message);
}

/** Manage one computer's services while keeping editable drafts independent of polling. */
export function ModelServicesPanel({ node, embedded = false, initialAdd = false, proxyContainer, formId, onPrimaryActionChange, onEditingChange, onConnectionBusy, onConnected, heading, children }: {
  embedded?: boolean;
  node: OnboardingNode;
  initialAdd?: boolean;
  proxyContainer?: HTMLElement | null;
  formId?: string;
  onPrimaryActionChange?: (action: LiftedModelPrimaryAction | null) => void;
  heading?: string;
  children?: ReactNode;
  onEditingChange?: (editing: boolean) => void;
  onConnectionBusy?: (busy:boolean) => void;
  onConnected?: (verifiedOperation?: string) => void;
}) {
  const { t } = useTranslation();
  const text = (zh: string, en: string) => getCurrentLanguage() === 'zh' ? zh : en;
  const userId = useAuthStore(s => s.user!.id);
  const cache = useQueryClient();
  const queryKey = ['node-setup', userId, node.node_id];
  const status = useQuery({ queryKey, queryFn: () => setupNode(node.node_id, { action: 'status' }), enabled: node.status === 'online', refetchInterval: query => ['testing', 'waiting'].includes(query.state.data?.operation?.state ?? '') ? 1000 : false, retry: false });
  const [draft, setDraft] = useState<ServiceDraft | null>(null);
  const initialDraftSnapshotRef = useRef<string | null>(null);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [validationAttempt, setValidationAttempt] = useState(0);
  const [opened, setOpened] = useState(false);
  const [removing, setRemoving] = useState<{ service: ModelService; revision: string; usage_revision?:string } | null>(null);
  const [choices,setChoices] = useState<Record<string,string>>({});
  const [error, setError] = useState<SetupError | null>(null);
  const [notice, setNotice] = useState('');
  const [tracked, setTracked] = useState<{ id: string; action: SetupInput['action']; onConnected?: (verifiedOperation?: string) => void } | null>(null);
  const [reviewReason, setReviewReason] = useState<'none' | 'unconfirmed' | 'offline'>('none');
  const [comparison, setComparison] = useState<SetupStatus | null>(null);
  const [subscriptionFeedback, setSubscriptionFeedback] = useState(false);
  const [subscriptionOpen, setSubscriptionOpen] = useState(false);
  const [openInventories, setOpenInventories] = useState<Record<string, boolean>>({});
  const [accessMethod, setAccessMethod] = useState<'api' | 'subscription'>('api');
  const [codeCopied, setCodeCopied] = useState(false);
  // Independent read-only discovery state so fetching models never touches write mutation or tracked operation.
  const [discovering, setDiscovering] = useState(false);
  const [discoveredModels, setDiscoveredModels] = useState<DiscoveredModel[] | null>(null);
  const [discoverError, setDiscoverError] = useState<string | SetupError | null>(null);
  const discoverRequestId = useRef(0);
  const draftSourceRef = useRef<ServiceDraft['source'] | null>(null);
  draftSourceRef.current = draft?.source ?? null;
  useEffect(() => () => { discoverRequestId.current += 1; }, [node.node_id]);
  const [proxyOpen, setProxyOpen] = useState(false);
  const proxyTrigger = useRef<HTMLButtonElement>(null);
  const testError = useRef<HTMLDivElement>(null);
  const discoveryAlert = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (discoverError) {
      discoveryAlert.current?.parentElement?.scrollIntoView?.({block:'nearest'});
    }
  }, [discoverError]);
  useEffect(() => {
    if (error) testError.current?.scrollIntoView?.({block:'nearest'});
  }, [error]);

  const data = status.data;
  const impact = modelImpact(data,draft,removing?.service,choices);
  const usageRevision = draft?.usage_revision ?? removing?.usage_revision;
  const usageInput = usageRevision ? {usage_revision:usageRevision,replacements:impact?.replacements ?? []} : {};
  const usageChanged = !!data && !!usageRevision && data.usage_revision !== usageRevision;
  const staleRemoval = !!removing && (usageChanged || removing.revision !== data?.revision || error?.code === 'conflict');
  const nodeOffline = node.status !== 'online';
  const statusFailed = !nodeOffline && status.isError;
  const statusTimedOut = statusFailed && isTimeoutError(status.error);
  const offline = nodeOffline || statusFailed;
  const catalog = (data?.catalog ?? []).filter(p => p.provider !== 'openai-codex');
  const availableCatalog = catalog.filter(p => !data?.services.some(s => s.provider === p.provider || s.source === p.provider));
  const operation = data?.operation;
  const running = operation?.state === 'testing' || operation?.state === 'waiting';
  const authorization = subscriptionFeedback || operation?.state === 'waiting' || Boolean(operation?.url);
  useEffect(() => {
    if (operation?.state === 'waiting') {
      setSubscriptionFeedback(true);
      setAccessMethod('subscription');
    }
  }, [operation?.state]);
  const hasRevisionConflict = Boolean(draft && (usageChanged || error?.code === 'conflict' || (data && draft.revision !== data.revision)));
  const conflict = Boolean(draft && (reviewReason !== 'none' || hasRevisionConflict));
  const pendingSave = useRef<string | null>(null);
  useLayoutEffect(() => () => {
    const operation_id = pendingSave.current;
    pendingSave.current = null;
    if (operation_id) void setupNode(node.node_id, {action:"cancel", operation_id}).catch(() => {});
  }, [node.node_id, draft]);
  const mutation = useMutation({
    mutationFn: (input: SetupInput) => setupNode(node.node_id,
      input.action==='verify_save' && draft?.api_key.trim() ? {...input,api_key:draft.api_key.trim()} : input),
    onMutate: () => ({onConnected}),
    onSuccess: (result, input, submitted) => {
      if (input.action === "verify_save" && pendingSave.current !== input.operation_id) return;
      cache.setQueryData(queryKey, result);
      if (result.error || !result.operation) pendingSave.current = null;
      if (result.error) { setError(result.error); return; }
      if ((input.action === "verify_save" || input.action === "confirm_save") && result.operation?.id !== input.operation_id) {
        pendingSave.current = null;
        setError({ code:"unavailable", message:text("节点尚未确认本次修改。请刷新并核对设置。","The node has not confirmed this change. Refresh and check the settings.") });
        return;
      }
      setError(null);
      if (result.operation && input.action !== 'cancel') setTracked({ id: result.operation.id, action: input.action, onConnected: submitted?.onConnected });
    },
    onError: (caught, input) => {
      if (input.action === "verify_save" && pendingSave.current !== input.operation_id) return;
      pendingSave.current = null;
      setError({
        code: 'unavailable',
        message: isTimeoutError(caught)
          ? text('请求超时，节点尚未确认结果。草稿已保留，可重试或刷新核对最新配置。', 'The request timed out before the node confirmed the result. Your draft is preserved; retry or refresh to check the latest configuration.')
          : text('节点尚未确认结果。草稿已保留，请检查连接后重试。', 'Your node has not confirmed the result. Your draft is preserved; check the connection and retry.'),
      });
      setReviewReason('unconfirmed');
      void status.refetch();
    },
  });
  const applying = (mutation.isPending && mutation.variables?.action === "confirm_save") ||
    (running && (tracked?.action === "confirm_save" || operation?.phase === "applying"));
  const unverified = !draft?.provider && running && operation?.phase === "unverified" && pendingSave.current === operation.id;
  function confirmSave(allow: boolean) {
    const operation_id = pendingSave.current;
    if (!operation_id || operation_id !== operation?.id || offline || conflict || !running) return;
    if (operation.phase !== (allow ? "unverified" : "verified")) return;
    pendingSave.current = null;
    mutation.mutate({action:"confirm_save", operation_id, ...(allow ? {allow_unverified:true} : {})});
  }
  function cancelSave() {
    const operation_id = pendingSave.current;
    if (!operation_id || applying) return;
    pendingSave.current = null;
    setTracked({id:operation_id,action:"cancel"});
    mutation.mutate({action:"cancel",operation_id});
  }
  useEffect(() => {
    if (tracked?.action === "verify_save" && tracked.id === operation?.id) confirmSave(false);
  }, [tracked, operation, offline, conflict]);
  const busy = mutation.isPending || running;
  useEffect(() => {
    onConnectionBusy?.(busy);
    return () => onConnectionBusy?.(false);
  }, [busy, onConnectionBusy]);
  const canWrite = !!data && !offline && !busy && !proxyOpen;
  useDesktopUnsavedForm(Boolean(draft || removing));
  useEffect(() => { onEditingChange?.(!!draft || !!removing); }, [draft, removing, onEditingChange]);
  useEffect(() => {
    if (offline && draft && !proxyOpen) {
      setReviewReason(prev => prev === 'none' ? 'offline' : prev);
    }
  }, [offline, draft, proxyOpen]);
  const openDraft = (next: ServiceDraft) => {
    initialDraftSnapshotRef.current = serializeDraftForDirtyCheck(next);
    setConfirmDiscardOpen(false);
    setValidationAttempt(0);
    setDraft(next);
  };
  const closeDraftImmediately = () => {
    initialDraftSnapshotRef.current = null;
    setConfirmDiscardOpen(false);
    setValidationAttempt(0);
    setDraft(null);
    resetFeedback();
  };
  const isDraftDirty = Boolean(
    draft &&
      initialDraftSnapshotRef.current !== null &&
      serializeDraftForDirtyCheck(draft) !== initialDraftSnapshotRef.current,
  );
  const requestCloseDraft = () => {
    if (busy) return;
    if (isDraftDirty) {
      setConfirmDiscardOpen(true);
      return;
    }
    closeDraftImmediately();
  };
  useEffect(() => {
    if (initialAdd && data && !data.services.length && !opened && !offline && !running) {
      openDraft(newServiceDraft(data.revision, availableCatalog.find(p => p.provider === 'openai') ?? availableCatalog[0])); setOpened(true);
    }
  }, [initialAdd, data, opened, offline, running]);
  useEffect(() => {
    if (!tracked || operation?.id !== tracked.id || running) return;
    pendingSave.current = null;
    if (operation?.state === 'succeeded') {
      setSubscriptionFeedback(false);
      initialDraftSnapshotRef.current = null;
      setConfirmDiscardOpen(false);
      setValidationAttempt(0);
      setDraft(null); setRemoving(null); setChoices({}); setComparison(null); setReviewReason('none'); setError(null);
      setDiscoveredModels(null); setDiscoverError(null);
      setNotice(data?.mirror_pending ? text('模型已保存。助手设置尚未同步，请刷新后核对。','Models saved. Refresh to check assistant settings when synchronization resumes.') : operation.unverified ? text('已保存，尚未验证能否回复。', 'Saved without verifying replies.') : tracked.action === 'remove' ? text('服务已移除。其他连接保持不变。', 'Service removed. Other connections are unchanged.') : text('模型服务已保存。可在助手设置中选择模型。', 'Model service saved. Choose a model in assistant settings.'));
      void cache.invalidateQueries({ queryKey: ['settings'] });
      void cache.invalidateQueries({ queryKey: ['onboarding-capabilities'] });
      if (tracked.action === 'verify_save' || tracked.action === 'confirm_save' || tracked.action === 'login') tracked.onConnected?.(operation.unverified ? undefined : operation.id);
    } else if (operation?.state === 'failed') {
      setError(operation.error ?? { code: 'connection_failed', message: text('测试未通过。请检查地址、API Key 和模型后重试，未保存修改。', 'The test failed. Check the URL, API key and models, then retry. Your previous connection is preserved.') });
    } else if (operation?.state === 'cancelled') {
      setNotice(tracked.action === 'login' ? text('已取消账号连接。', 'Account connection cancelled.') : tracked.action === 'remove' ? text('已取消移除，服务保持不变。', 'Removal cancelled. This service is unchanged.') : text('验证已取消，未保存修改。草稿已保留，可以调整后重试。', 'Verification cancelled without saving. Your draft is preserved for retry.'));
    }
    setTracked(null);
  }, [tracked, operation, running, cache, onConnected]);
  const resetFeedback = () => {
    discoverRequestId.current += 1;
    setDiscovering(false);
    setProxyOpen(false); setSubscriptionFeedback(false); setCodeCopied(false); setError(null); setNotice(''); setComparison(null); setReviewReason('none');
    setDiscoveredModels(null); setDiscoverError(null);
  };
  const add = () => { if (!data) return; resetFeedback(); openDraft(newServiceDraft(data.revision, availableCatalog.find(p => p.provider === 'openai') ?? availableCatalog[0])); };
  const edit = (service: ModelService) => { if (!data) return; resetFeedback(); setChoices({}); openDraft(serviceDraft(service, data.revision, data.usage_revision)); };
  async function compare() {
    const latest = await status.refetch();
    if (latest.data && !latest.error) setComparison(latest.data);
  }
  async function handleDiscover() {
    if (!draft || discovering || busy || offline) return;
    const trimmedUrl = draft.base_url.trim();
    if (!trimmedUrl) {
      setDiscoverError(text('请先填写 API 地址，再获取可用模型。', 'Enter an API URL before fetching available models.'));
      return;
    }
    try {
      const parsed = new URL(trimmedUrl);
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('invalid');
    } catch {
      setDiscoverError(text('请输入有效的 HTTP 或 HTTPS API 地址。', 'Enter a valid HTTP or HTTPS API URL.'));
      return;
    }
    setDiscoverError(null);
    setDiscovering(true);
    const reqId = ++discoverRequestId.current;
    try {
      const result = await setupNode(node.node_id, {
        action: 'discover',
        ...(draft.provider ? { provider: draft.provider } : {}),
        protocol: draft.protocol ?? 'openai-completions',
        base_url: trimmedUrl,
        ...(draft.api_key.trim() ? { api_key: draft.api_key.trim() } : {}),
      });
      if (discoverRequestId.current !== reqId || draftSourceRef.current !== 'custom') return;
      if (result.error) {
        setDiscoverError(result.error);
        return;
      }
      const list = result.discovered_models ?? [];
      if (!list.length) {
        setDiscoverError(text('该服务没有返回可用模型，请手动添加模型 ID。', 'This service returned no models. Add model IDs manually.'));
        return;
      }
      setDiscoveredModels(list);
    } catch {
      if (discoverRequestId.current !== reqId || draftSourceRef.current !== 'custom') return;
      setDiscoverError(text('无法获取可用模型，请检查连接后重试或手动添加模型 ID。', 'Could not fetch available models. Check your connection or add model IDs manually.'));
    } finally {
      if (discoverRequestId.current === reqId) setDiscovering(false);
    }
  }
  function save() {
    if (!draft || !canWrite || conflict || impact?.incomplete || pendingSave.current) return;
    setSubscriptionFeedback(false);
    const custom = draft.source === 'custom';
    if (draft.credential_stored && !draft.api_key.trim()) {
      const savedURL = data?.services.find(service => service.provider === draft.provider)?.base_url;
      const origin = (url?: string) => url?.trim() && URL.canParse(url) ? new URL(url).origin : "";
      if (origin(savedURL) !== origin(draft.base_url)) {
        setError({code:"invalid",message:text("服务地址已更换，请输入新地址的 API Key。","The service address changed. Enter the API key for the new address.")});
        return;
      }
    }
    if (!draft.models.length || draft.models.some(m => !m.id.trim()) || new Set(draft.models.map(m => m.id.trim())).size !== draft.models.length) {
      setValidationAttempt(v => v + 1);
      setError({ code: 'invalid', message: text('至少填写一个模型 ID，同一服务内不能重复。', 'Add at least one model ID; IDs must be unique within a service.') }); return;
    }
    if (custom) {
      const reasoningErr = validateDraftReasoningEfforts(draft.models, draft.protocol, text);
      if (reasoningErr) {
        setValidationAttempt(v => v + 1);
        setError({ code: 'invalid', message: reasoningErr }); return;
      }
    }
    setValidationAttempt(0);
    setNotice(''); setError(null); setDiscoverError(null);
    const derivedCustomName = (() => {
      if (!custom) return '';
      try {
        return draft.base_url.trim() ? new URL(draft.base_url.trim()).host : '';
      } catch {
        return '';
      }
    })();
    const resolvedDisplayName = draft.display_name.trim() || derivedCustomName || text('自定义 API', 'Custom API');
    pendingSave.current = randomUuid();
    mutation.mutate({
      ...usageInput, action: 'verify_save', operation_id:pendingSave.current, revision: draft.revision, provider: draft.provider, source: draft.source,
      display_name: resolvedDisplayName, protocol: draft.protocol, base_url: draft.base_url.trim() || undefined,
      models: draft.models.map(({ row_key: _rowKey, reasoning_rows: _rows, reasoning_touched: _touched, ...m }, idx) => {
        if (draft.source === 'deepseek-official') {
          return {
            id: m.id.trim(), display_name: m.display_name?.trim() || undefined,
            ...(m.original_name ? { original_name: m.original_name } : {}),
            ...(data?.supports_reply_limit && m.reply_limit !== undefined && { reply_limit: m.reply_limit }),
          };
        }
        const serializedReasoning = serializeReasoningEfforts(draft.models[idx]!, custom);
        return {
          ...m,
          id: m.id.trim(),
          display_name: m.display_name?.trim() || undefined,
          ...(serializedReasoning !== undefined ? { reasoning_efforts: serializedReasoning } : {}),
        };
      }),
    });
  }
  const errorMessage = initialAdd && error?.code === 'network_unreachable' && !error.failed_model
    ? text('连不上模型服务。请检查 API 地址，或试试网络代理。', 'Can’t reach the model service. Check the API URL or try a network proxy.')
    : formatSetupError(error, text);
  const latestService = draft?.provider ? comparison?.services.find(s => s.provider === draft.provider) : undefined;
  const codex = data?.catalog.find(p => p.provider === 'openai-codex');
  const codexConnected = data?.services.some(s => s.provider === 'openai-codex');
  const legacyHint = useCredentialProtection(
    node.status === 'online' && (draft || (codex && !codexConnected)) ? node.node_id : null, 'model',
  ) === 'legacy' ? t('app.legacyNodeConnection') : null;
  const preferredChatGptModelId =
    PREFERRED_CHATGPT_MODEL_IDS.find(id => codex?.models.some(m => m.id === id))
    ?? codex?.models.at(-1)?.id
    ?? '';
  useEffect(() => {
    setCodeCopied(false);
  }, [operation?.code]);
  async function copyAuthorizationCode(code: string) {
    setCodeCopied(await copyText(code));
  }
  const firstConnection = initialAdd && !data?.services.length;
  const liftPrimaryAction = Boolean(firstConnection && !(accessMethod === 'subscription' && codex) && draft && formId && onPrimaryActionChange);
  const primaryLabel = draft?.provider
    ? (busy ? text('保存中…', 'Saving…') : text('保存修改', 'Save changes'))
    : applying ? text('正在保存…','Saving…') : busy ? text('正在验证…', 'Verifying…') : firstConnection ? text('验证并继续', 'Verify and continue') : text('测试并保存', 'Test and save');
  const primaryDisabled = Boolean(!canWrite || conflict || discovering || impact?.incomplete);
  useEffect(() => {
    if (!onPrimaryActionChange) return;
    if (!liftPrimaryAction || !formId) {
      onPrimaryActionChange(null);
      return;
    }
    onPrimaryActionChange({ formId, label: primaryLabel, disabled: primaryDisabled });
  }, [onPrimaryActionChange, liftPrimaryAction, formId, primaryLabel, primaryDisabled]);
  useEffect(() => () => { onPrimaryActionChange?.(null); }, [onPrimaryActionChange]);
  const proxyAction = <button type="button" aria-haspopup="dialog" className="model-btn-sm model-btn-tint model-proxy-btn" disabled={busy || discovering}
    onClick={event => { proxyTrigger.current = event.currentTarget; setProxyOpen(true); }}>
    {text('配置网络代理', 'Configure network proxy')}
  </button>;
  const renderStickyFooterError = Boolean(draft && !liftPrimaryAction && !authorization && !firstConnection && error);
  const errorAlertNode = error ? (
    <div ref={testError} className="model-notice model-error" role="alert" data-testid="model-form-error">
      <p>{errorMessage}</p>
      {draft && !authorization && isProxyRecoverableError(error) && proxyAction}
      {error.dependencies?.length ? (
        <>
          <strong>{text('受影响的助手', 'Affected assistants')}</strong>
          <ul>
            {error.dependencies.map(a => (
              <li key={a.agent_id}>
                {embedded || a.agent_id.startsWith('system:') ? a.display_name : <Link to={`/settings/agents/${encodeURIComponent(a.agent_id)}`}>{a.display_name}</Link>}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  ) : null;
  const operationFeedback = <>
    {!renderStickyFooterError && errorAlertNode}
    {notice && <div className="model-notice" role="status">{notice}</div>}
    {(running || (mutation.isPending && pendingSave.current)) && (authorization ? (
      <div className="model-auth-card" role="status">
        <div className="model-auth-head">
          <div className="model-auth-title">
            <span className="model-auth-spinner" aria-hidden="true" />
            <strong>{operation?.state === 'waiting' ? text('在浏览器完成 ChatGPT 登录', 'Complete ChatGPT sign-in in your browser') : text('正在验证账号连接…', 'Verifying account connection…')}</strong>
          </div>
        </div>
        <p className="model-auth-step">
          {operation?.code
            ? text('复制下方一次性验证码，打开授权页粘贴并登录你的 ChatGPT 账号：', 'Copy this one-time code, then open the authorization page to sign in with ChatGPT:')
            : text('请在打开的授权页登录你的 ChatGPT 账号，完成后这里会自动继续。', 'Sign in with ChatGPT on the authorization page. Setup will continue automatically once verified.')}
        </p>
        {operation?.code && (
          <div className="model-code-box">
            <code className="model-code">{operation.code}</code>
            <button
              type="button"
              className="model-code-copy-btn"
              onClick={() => void copyAuthorizationCode(operation.code!)}
            >
              {codeCopied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
              <span>{codeCopied ? text('已复制', 'Copied') : text('复制验证码', 'Copy code')}</span>
            </button>
          </div>
        )}
        <div className="model-authorization-actions">
          {operation?.url && (
            <a
              className="model-auth-primary-link"
              href={operation.url}
              target="_blank"
              rel="noreferrer"
              onClick={() => {
                if (operation.code) void copyAuthorizationCode(operation.code);
              }}
            >
              {text('打开授权页 ↗', 'Open authorization page ↗')}
            </a>
          )}
          <button
            type="button"
            className="model-auth-cancel-btn"
            disabled={mutation.isPending}
            onClick={() => mutation.mutate({ action: 'cancel', operation_id:operation?.id })}
          >
            {text('取消验证', 'Cancel verification')}
          </button>
        </div>
        <p className="model-auth-wait-hint">
          {codeCopied
            ? text('验证码已复制。网页提示授权成功后无需刷新，这里会自动进入下一步。', 'Code copied. Once the browser confirms authorization, this step advances automatically.')
            : text('点击「打开授权页」会同时复制验证码；网页授权成功后这里会自动进入下一步。', 'Opening the authorization page also copies the code. This step advances automatically once authorized.')}
        </p>
      </div>
    ) : (
      <div className="model-notice" role="status">
        {applying ? <strong>{mutation.variables?.allow_unverified || operation?.unverified
          ? text("正在保存，尚未验证…", "Saving without verification…")
          : text("已验证，正在保存…", "Verified. Saving…")}</strong> : <>
          <strong>{unverified
            ? text("验证超时或此服务不支持标准验证。", "The check timed out or this service cannot verify replies.")
            : draft?.provider ? text("正在保存修改…", "Saving changes…") : text("正在验证模型能否回复…", "Checking for a model reply…")}</strong>
          <p>{unverified ? text("尚未保存。继续后，使用此服务的助手可能无法回复。", "Nothing saved yet. Assistants using this service may not reply if you continue.")
            : text("验证期间不会更改设置。", "Settings are unchanged during verification.")}</p>
          <div className="model-authorization-actions">
            {pendingSave.current && <button type="button" className="model-link" onClick={cancelSave}>{text('取消验证', 'Cancel verification')}</button>}
            {unverified && <button type="button" className="model-link" disabled={offline || !!conflict} onClick={() => confirmSave(true)}>{text('仍然保存','Save anyway')}</button>}
          </div>
        </>}
      </div>
    ))}
  </>;
  const feedback = <>
    {nodeOffline && !proxyOpen && <div className="model-notice model-error" role="alert"><strong>{text('节点暂时无法连接', 'Node unavailable')}</strong><p>{text('请在该节点设备上打开 Crewden。你的草稿和已保存配置都已保留。', 'Open Crewden on this node. Your draft and saved configuration are preserved.')}</p><button type="button" onClick={() => void status.refetch()}>{text('重新检查连接', 'Check connection again')}</button> {!embedded && <Link to="/onboarding">{text('查看连接指引', 'Connection guide')}</Link>}</div>}
    {statusFailed && !proxyOpen && <div className="model-notice model-error" role="alert"><strong>{statusTimedOut ? text('读取节点模型状态超时', 'Model status request timed out') : text('暂时无法读取节点模型状态', 'Unable to read model status from this node')}</strong><p>{text('节点当前在线，但状态接口响应超时或正在启动恢复中。你的草稿和已保存配置都已保留，请稍后重试。', 'This node is online, but reading its model status timed out or the node is still starting or recovering. Your draft and saved configuration are preserved; retry shortly.')}</p><button type="button" onClick={() => void status.refetch()}>{text('重新读取状态', 'Retry loading status')}</button></div>}
    {!authorization && operationFeedback}
    {data?.catalog_error && <div className="model-notice" role="status"><p>{text('服务商目录暂不可用。可继续使用自定义 API，或重试读取目录。', 'The provider catalog is unavailable. Use a custom API or retry loading the catalog.')}</p><button type="button" onClick={() => void status.refetch()}>{text('重新读取目录', 'Retry catalog')}</button></div>}
  </>;
  const addButton = <button className="model-primary" disabled={!canWrite || !!removing} onClick={add}>{text('＋ 添加服务', '+ Add service')}</button>;
  const renderSubscriptionFields = (compactDrawer: boolean) => <>
    {authorization && operationFeedback}
    {nodeOffline && <p className="model-notice model-error" role="alert">{text('节点暂时无法连接，请恢复连接后重试。', 'Your node is unavailable. Reconnect and retry.')}</p>}
    {statusFailed && <p className="model-notice model-error" role="alert">{text('节点在线，但模型状态读取超时或失败，请重新读取后重试。', 'This node is online, but loading model status timed out or failed. Reload status and retry.')}</p>}
    {!running && <div className={`model-subscription-card${compactDrawer ? ' is-drawer' : ''}`}>
      {!compactDrawer && (
        <div className="model-subscription-hero">
          <ProviderBrandTile provider="openai-codex" displayName="ChatGPT" size="sm" />
          <div>
            <strong>{text('直接用你的 ChatGPT 账号开聊', 'Use your existing ChatGPT account')}</strong>
            <p className="model-subscription-lead">{text('在浏览器一键登录授权，无需找 API Key；连接后可在对话里随时切换可用模型。', 'Authorize once in your browser with zero API keys, and switch available models anytime in chat.')}</p>
          </div>
        </div>
      )}
      <div className="model-subscription-pills" aria-hidden="true">
        <span>{text('✦ 免填 API Key', '✦ No API key needed')}</span>
        <span>{text('✦ 自动挂载全部可用模型', '✦ All models unlocked')}</span>
      </div>
      <div className="model-subscription-fields">
        <p className="model-hint">{text("登录后将验证所选模型能否回复，可能使用少量额度。","After sign-in, a test reply from the selected model may use a small amount of credit.")}</p>
        {legacyHint && <p className="model-hint">{legacyHint}</p>}
        <button className="model-primary model-subscription-submit" disabled={!canWrite || !preferredChatGptModelId || (!firstConnection && conflict)} onClick={() => { setNotice(''); setError(null); setCodeCopied(false); setSubscriptionFeedback(true); mutation.mutate({ action: 'login', revision: data!.revision, provider: 'openai-codex', model: preferredChatGptModelId }); }}>{text('登录 ChatGPT 账号', 'Sign in with ChatGPT')}</button>
      </div>
    </div>}
  </>;
  const affected = new Set(impact?.changes.flatMap(change => change.usage.map(use => use.agent_id).filter(Boolean))).size;
  const affectsReview = impact?.changes.some(change => change.usage.some(use => use.role.endsWith("approval")));
  const impactPreview = impact && <ModelImpact impact={impact} disabled={busy || conflict || staleRemoval} text={text}
    choose={(from,to)=>setChoices(prev=>({...prev,[from]:to}))}
    copy={draft ? name=>{
      const original = data?.services.find(s=>s.provider === draft.provider);
      const edited = draft.models.find(m=>m.original_name === name);
      if (!original || !edited) return;
      const saved = serviceDraft(original,draft.revision,draft.usage_revision).models.find(m=>m.original_name === name);
      if (!saved) return;
      const {original_name:_original,...copy} = edited;
      const models = draft.models.map(m=>m === edited ? {...saved,row_key:edited.row_key} : m);
      setDraft({...draft,models:[...models,{...copy,row_key:allocateModelRowKey()}]});
    } : undefined}
  />;
  return <div className="model-services">
    {!embedded && <ModelDraftRouteBlocker
      when={Boolean(!firstConnection && isDraftDirty && !busy && !confirmDiscardOpen)}
      text={text}
      onProceed={closeDraftImmediately}
    />}
    {confirmDiscardOpen && (
      <UnsavedDraftModal
        text={text}
        onKeepEditing={() => setConfirmDiscardOpen(false)}
        onConfirmLeave={closeDraftImmediately}
      />
    )}
    {proxyOpen && <ModelProxyDialog
      node={node}
      container={proxyContainer}
      onClose={() => setProxyOpen(false)}
      restoreFocus={() => proxyTrigger.current?.focus()}
      onSaved={() => {
        proxyTrigger.current = null;
        setProxyOpen(false);
        setError(null);
        setDiscoverError(null);
        setNotice(text('代理设置已生效，请直接再次验证模型连接。', 'Network proxy updated and applied immediately. Test the model connection again.'));
        void cache.invalidateQueries({queryKey:['desktop','network-proxy']});
        void cache.invalidateQueries({queryKey:['desktop','local-node',userId]});
      }}
    />}
    {heading && !draft && <header className="model-settings-heading"><div><h1>{heading}</h1><p>{t('settings.models.subtitle')}</p></div>{addButton}</header>}
    {heading && draft && !(initialAdd && !data?.services.length) && (
      <header className="model-subpage-heading">
        <button type="button" className="model-link model-back" disabled={busy} onClick={requestCloseDraft}>{t('settings.models.backToModels')}</button>
        <h1>{draft.provider ? text('编辑模型服务', 'Edit model service') : text('添加模型服务', 'Add model service')}</h1>
      </header>
    )}
    {children}
    {firstConnection && codex && !codexConnected && <div className="model-access-options" role="group" aria-label={text('模型接入方式', 'Model access method')}><button disabled={busy} aria-pressed={accessMethod === 'api'} onClick={() => { setAccessMethod('api'); setSubscriptionFeedback(false); setError(null); setNotice(''); }}><KeyRound size={14} aria-hidden="true" /><span>{text('使用 API 服务', 'Use an API service')}</span></button><button disabled={busy} aria-pressed={accessMethod === 'subscription'} onClick={() => setAccessMethod('subscription')}><ProviderBrandTile provider="codexOAuth" size="xs" /><span>{text('使用 ChatGPT 订阅', 'Use ChatGPT subscription')}</span></button></div>}
    {firstConnection && accessMethod === 'subscription' && codex ? <div className="model-first-subscription">{renderSubscriptionFields(false)}</div> : draft ? <form id={liftPrimaryAction ? formId : undefined} className="model-card model-editor" onSubmit={e => { e.preventDefault(); e.stopPropagation(); save(); }}>
      {!heading && !(initialAdd && !data?.services.length) && <><button type="button" className="model-link model-back" disabled={busy} onClick={requestCloseDraft}>{t('settings.models.backToModels')}</button>
      <h2>{draft.provider ? text('编辑模型服务', 'Edit model service') : text('添加模型服务', 'Add model service')}</h2>
      </>}
      {!catalog.length && <p className="model-hint">{text('服务商目录暂不可用。可继续使用自定义 API，或重新检查连接。', 'The provider catalog is unavailable. You can use a custom API or check the connection again.')}</p>}
      <ModelServiceEditor
        legacyHint={legacyHint}
        supportsReplyLimit={data?.supports_reply_limit}
        draft={draft}
        catalog={draft.provider ? catalog : availableCatalog}
        disabled={busy}
        validationAttempt={validationAttempt}
        onChange={next => {
          if (next.source !== draft.source) {
            discoverRequestId.current += 1;
            setDiscovering(false);
            setDiscoveredModels(null);
          }
          setDraft(next);
          setDiscoverError(null);
          if (error?.code === 'invalid') setError(null);
        }}
        text={text}
        firstRun={firstConnection}
        onDiscover={!firstConnection ? () => void handleDiscover() : undefined}
        discovering={discovering}
        proxyAction={proxyAction}
        discoverError={discoverError && <>
          <p ref={discoveryAlert}>{typeof discoverError === 'string' ? discoverError : formatSetupError(discoverError, text)}</p>
          {typeof discoverError !== 'string' && isProxyRecoverableError(discoverError) && proxyAction}
        </>}
      />
      {impactPreview}
      {firstConnection && !busy && <p className="model-hint">{text("先验证所选模型能否回复，可能使用少量额度。","Verifying replies from the selected models may use a small amount of credit.")}</p>}
      {feedback}
      {conflict && !offline && (() => {
        const reviewTitle = hasRevisionConflict
          ? t('settings.models.reviewConflictTitle')
          : reviewReason === 'unconfirmed'
            ? t('settings.models.reviewUnconfirmedTitle')
            : t('settings.models.reviewReconnectTitle');
        const reviewBody = hasRevisionConflict
          ? t('settings.models.reviewConflictBody')
          : reviewReason === 'unconfirmed'
            ? t('settings.models.reviewUnconfirmedBody')
            : t('settings.models.reviewReconnectBody');
        return <div className="model-notice model-conflict" role="alert"><strong>{reviewTitle}</strong><p>{reviewBody}</p>
        {!comparison ? <button type="button" onClick={() => void compare()}>{text('查看节点上的最新配置', 'Compare latest configuration')}</button> : <>
          <div className="model-comparison"><div><strong>{text('节点上的配置', 'On the node')}</strong>{latestService ? <p>{latestService.display_name}<br />{latestService.base_url || text('服务商默认地址', 'Provider default URL')}<br />{latestService.models.map(m => m.id).join(', ')}</p> : <p>{draft.provider ? text('此服务已被移除。草稿仍保留，可复制内容后添加新服务。', 'This service was removed. Your draft is preserved; copy it into a new service.') : comparison.services.map(s => `${s.display_name}: ${s.models.map(m => m.id).join(', ')}`).join('; ') || text('还没有服务', 'No services')}</p>}</div>
            <div><strong>{text('你的草稿', 'Your draft')}</strong><p>{draft.display_name}<br />{draft.base_url || text('服务商默认地址', 'Provider default URL')}<br />{draft.models.map(m => m.id).join(', ')}</p></div></div>
          <div className="model-actions"><button type="button" onClick={() => { setDraft(latestService ? serviceDraft(latestService, comparison.revision, comparison.usage_revision) : null); resetFeedback(); }}>{text('使用节点上的配置', 'Use node configuration')}</button>
            <button type="button" disabled={!!draft.provider && !latestService} onClick={() => { setDraft({ ...draft, revision: comparison.revision, usage_revision: draft.provider ? comparison.usage_revision : undefined }); resetFeedback(); setNotice(text('已核对最新版本。保存即可重新应用草稿。', 'Latest version reviewed. Save to reapply your draft.')); }}>{text('核对后重新应用我的修改', 'Reapply my changes after review')}</button></div>
        </>}</div>;
      })()}
      {!liftPrimaryAction && <div className={`model-footer${firstConnection ? ' model-footer-first' : ''}`}>
        {renderStickyFooterError && <div className="model-footer-alert">{errorAlertNode}</div>}
        <div className="model-footer-bar">
          {!firstConnection && !busy && (
            <p className="model-footer-note">
              {impact ? <>
                <button type="button" className="model-link" onClick={event => {
                  const summary = event.currentTarget.form?.querySelector<HTMLElement>(".model-impact summary");
                  summary?.focus({preventScroll:true});
                  summary?.scrollIntoView({block:"center"});
                }}>
                  {impact.incomplete ? text("请先选择替代模型", "Choose replacements") :
                    affected ? text(`影响 ${affected} 位助手`, `Affects ${affected} assistant(s)`) : text("影响电脑设置","Affects this computer")}
                  {affectsReview && text("及安全审核"," and safety review")} ›
                </button>
                {text(" 验证可能消耗少量额度。", " Verification may use credit.")}
              </> : draft.provider && draft.source === 'deepseek-official' && data?.supports_reply_limit
                ? text("只改名称或回复上限无需测试。更改模型或连接设置时会先验证可用性，可能消耗少量额度。", "Changing only names or reply limits needs no test. Model or connection changes are verified on save and may use a small amount of credit.")
                : draft.provider
                ? text("只改名称无需测试；更改模型或连接设置时会先验证可用性，可能消耗少量额度。", "Renaming needs no test; model or connection changes are verified on save and may use a small amount of credit.")
                : text("保存前会验证所选模型能否回复，可能消耗少量额度。", "Selected models are verified before saving, which may use a small amount of credit.")}
            </p>
          )}
          <div className="model-footer-actions">
            {!firstConnection && <button type="button" disabled={busy} onClick={requestCloseDraft}>{text('取消', 'Cancel')}</button>}
            <button className="model-primary" disabled={primaryDisabled}>{primaryLabel}</button>
          </div>
        </div>
      </div>}
      {discoveredModels && (
        <ModelDiscoveryModal
          candidates={discoveredModels}
          existingModels={draft.models}
          text={text}
          onClose={() => setDiscoveredModels(null)}
          onConfirm={nextModels => {
            setDraft({ ...draft, models: nextModels });
            setDiscoveredModels(null);
            setDiscoverError(null);
          }}
        />
      )}
    </form> : <>
      {!heading && <div className="model-list-heading"><h2>{text('已连接的服务', 'Connected services')}</h2>{addButton}</div>}
      {feedback}
      {removing && <div className="model-notice model-error" data-testid="model-remove-confirm"><strong>{text('确认移除', 'Remove')} {removing.service.display_name}?</strong><p>{removing.service.provider === 'openai-codex' ? text('只移除该节点上的模型路由，保留订阅授权。', 'Only the model routes are removed; subscription authorization is kept.') : text('移除服务及其 API 密钥。', 'Remove this service and its API key.')}</p>
        {impactPreview}
        {data && data.services.length === 1 && (
          <p data-testid="model-remove-last-guardrail-warning" style={{ fontWeight: 600 }}>
            {text(
              '注意：这是该节点上最后一个模型 API。移除后，现有外部助手仍可继续使用，但对外协作与电脑操作将不再运行额外的 AI 安全把关（基础权限与公开范围设置仍正常生效）。',
              'Note: this is the last model API on this node. External assistants keep working after removal, but extra AI safety checks for team chats and computer actions will turn off (your regular permissions and visibility settings still apply).',
            )}
          </p>
        )}
        {staleRemoval && <p>{text('配置已更新。请保留并重新选择最新列表中的服务。', 'Configuration changed. Keep this service and select it again from the latest list.')}</p>}
        <div className="model-actions"><button disabled={!canWrite || staleRemoval || !!impact?.incomplete} onClick={() => mutation.mutate({ ...usageInput, action: 'remove', provider: removing.service.provider, revision: removing.revision })}>{text('确认移除', 'Confirm removal')}</button><button disabled={busy} onClick={() => { setRemoving(null); resetFeedback(); }}>{text('保留', 'Keep service')}</button></div></div>}
      <ConnectedModelServicesList
        embedded={embedded}
        node={node}
        data={data}
        catalog={catalog}
        heading={heading}
        nodeOffline={nodeOffline}
        statusFailed={statusFailed}
        offline={offline}
        canWrite={canWrite}
        removingActive={Boolean(removing)}
        openInventories={openInventories}
        onToggleInventory={(provider, nextOpen) =>
          setOpenInventories((prev) => ({ ...prev, [provider]: nextOpen }))
        }
        onEdit={edit}
        onRequestRemove={(service, revision) => {
          resetFeedback();
          setChoices({}); setRemoving({ service, revision, usage_revision:data?.usage_revision });
        }}
        text={text}
        renderBrandBadge={(service, serviceTitle) => (
          <ProviderBrandTile
            provider={service.source === 'custom' ? service.provider : service.source}
            displayName={serviceTitle}
            baseUrl={service.base_url}
          />
        )}
      />
    </>}
    {!firstConnection && !draft?.provider && codex && !codexConnected && (() => {
      const effectiveSubOpen = subscriptionOpen || authorization;
      return (
        <div className="model-subscription" data-expanded={String(effectiveSubOpen)}>
          <button
            type="button"
            className="model-subscription-toggle"
            aria-expanded={effectiveSubOpen}
            onClick={() => setSubscriptionOpen(v => !v)}
          >
            <span className="model-subscription-toggle-main">
              <ProviderBrandTile provider="openai-codex" displayName="ChatGPT" size="sm" />
              <span className="model-subscription-toggle-copy">
                <strong>{text('登录 ChatGPT 订阅', 'Sign in with ChatGPT subscription')}</strong>
                <small>{text('浏览器一键授权，免填 API Key，直接使用订阅内可用模型', 'One-click browser sign-in without API keys')}</small>
              </span>
            </span>
            <span className="model-subscription-cta">
              <span>{effectiveSubOpen ? text('收起', 'Hide') : text('立即连接', 'Connect')}</span>
              <ChevronDown size={14} className={effectiveSubOpen ? 'is-open' : ''} aria-hidden="true" />
            </span>
          </button>
          <div className="model-subscription-drawer" hidden={!effectiveSubOpen}>
            {renderSubscriptionFields(true)}
          </div>
        </div>
      );
    })()}
  </div>;
}
