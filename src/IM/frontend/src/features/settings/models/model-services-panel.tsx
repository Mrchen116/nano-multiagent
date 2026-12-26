import { randomUuid } from "../../../random-uuid";
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Copy, KeyRound, Sparkles } from 'lucide-react';
import { Link } from 'react-router-dom';
import { getCurrentLanguage, useTranslation } from '../../../i18n';
import { copyText } from '../../../clipboard';
import { useDesktopUnsavedForm } from '../../../desktop/use-desktop-unsaved-form';
import { useAuthStore } from '../../auth/auth-store';
import { setupNode, type DiscoveredModel, type ModelService, type OnboardingNode, type SetupError, type SetupInput, type SetupStatus } from '../../onboarding/onboarding-api';
import {
  ModelDiscoveryModal,
  ModelServiceEditor,
  newServiceDraft,
  serializeReasoningEfforts,
  serviceDraft,
  validateDraftReasoningEfforts,
  type ServiceDraft,
} from './model-service-editor';
import { ModelProxyDialog } from './model-proxy-dialog';
import './models.css';

const PREFERRED_CHATGPT_MODEL_IDS = ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-sol', 'gpt-6-sol'] as const;

export interface LiftedModelPrimaryAction {
  formId: string;
  label: string;
  disabled: boolean;
}

function isProxyRecoverableError(error: SetupError | null | undefined): boolean {
  if (!error) return false;
  if (error.code === 'network_unreachable' || error.code === 'proxy_auth_required') return true;
  if (error.http_status === 407) return true;
  if (error.http_status === 502 && /proxy|407|auth/i.test(error.message ?? '')) return true;
  return false;
}

/** Map redacted setup and discovery error codes into actionable localized text. */
export function formatSetupError(error: SetupError | null | undefined, text: (zh: string, en: string) => string): string | undefined {
  if (!error) return undefined;
  const message = setupErrorMessage(error, text);
  return error.failed_model
    ? text(`模型「${error.failed_model}」：${message}`, `Model "${error.failed_model}": ${message}`)
    : message;
}

function localizeInvalidSetupMessage(message: string, text: (zh: string, en: string) => string): string {
  switch (message) {
    case 'Enter a valid API base URL':
      return text('请输入有效的 API 地址。', message);
    case 'Use an HTTP or HTTPS base URL without embedded credentials':
      return text('请使用不含内嵌凭据的 HTTP 或 HTTPS 地址。', message);
    case 'Enter an API base URL':
      return text('请输入 API 地址。', message);
    case 'Choose an API protocol':
      return text('请选择 API 协议。', message);
    case 'Enter an API key for Gemini API':
      return text('Gemini API 协议必须填写 API Key。', message);
    case 'Enter an API key for this service':
      return text('请为此服务填写 API Key。', message);
    case 'Enter an API key for the new address. The previous key cannot be sent to a different origin.':
      return text('服务地址已更换，请输入新地址的 API Key。', message);
    case 'Add at least one model':
      return text('请至少添加一个模型。', message);
    case 'Model IDs must be nonempty and unique within this service':
      return text('模型 ID 不能为空，且同一服务内不能重复。', message);
    case 'Token limits must be positive whole numbers':
      return text('上下文窗口和最大输出 token 必须为正整数。', message);
    case 'Choose text or image model input':
      return text('模型输入能力仅支持文本或图片。', message);
    case 'This service is already configured. Edit its connection or add a custom service.':
      return text('此服务商已配置，请编辑现有连接或添加自定义服务。', message);
    case 'Choose an installed API service':
      return text('请选择可用的内置 API 服务商。', message);
    case 'Choose an available ChatGPT model':
      return text('请选择可用的 ChatGPT 模型。', message);
    case 'Choose an unconfigured subscription service':
      return text('请选择尚未配置的订阅服务。', message);
    case 'Subscription services use the login flow':
      return text('订阅服务请使用登录授权流程。', message);
    case 'This service uses subscription authorization':
      return text('此服务使用订阅授权，不能直接替换为 API Key。', message);
    case 'This model service no longer exists':
      return text('该模型服务已不存在，请刷新后重试。', message);
    case 'Choose a model service to remove':
      return text('请选择要移除的模型服务。', message);
    case 'Unsupported model setup action':
      return text('不支持的模型配置操作，请刷新后重试。', message);
    case 'Gemini API supports only minimal, low, medium, and high reasoning levels with fixed level values':
      return text('Gemini API 仅支持 minimal、low、medium、high 四个固定推理档位。', message);
    case 'Add at least one reasoning level besides off, or turn reasoning levels off':
      return text('请至少保留一个除 off 以外的推理档位，或关闭推理等级配置。', message);
    default: {
      const unsupportedLevel = /^Unsupported reasoning level: (.+)$/.exec(message);
      if (unsupportedLevel) return text(`不支持的推理档位：${unsupportedLevel[1]}。`, message);
      const emptyLevel = /^Reasoning level "(.+)" requires a non-empty API value$/.exec(message);
      if (emptyLevel) return text(`推理档位「${emptyLevel[1]}」需要填写非空的 API 参数值。`, message);
      return message;
    }
  }
}

function setupErrorMessage(error: SetupError, text: (zh: string, en: string) => string): string {
  const statusTag = error.http_status ? ` (HTTP ${error.http_status})` : '';
  switch (error.code) {
    case 'anthropic_base_url_v1':
      return text(
        `Anthropic Messages 协议会自动拼接 /v1/messages${statusTag}，当前 API 地址末尾包含 /v1。请去掉末尾 /v1 后重试，未保存修改。`,
        `Anthropic Messages appends /v1/messages automatically${statusTag}. Remove the trailing /v1 from the API URL and retry.`,
      );
    case 'access_denied':
      return text(
        `服务拒绝了请求${statusTag}。请检查模型权限和服务访问策略。草稿已保留，原配置未更改。`,
        `The service denied access${statusTag}. Check model permissions and service access policies. Your draft and settings are preserved.`,
      );
    case 'auth_failed':
      return text(
        `API 密钥鉴权失败${statusTag}。请检查 API Key 或权限后重试，未保存修改。`,
        `Authentication failed${statusTag}. Check the API key and permissions, then retry.`,
      );
    case 'endpoint_not_found':
      return text(
        `接口地址路径不可用${statusTag}。请检查 API 地址和协议是否匹配后重试，未保存修改。`,
        `The API endpoint path was not found${statusTag}. Check the API URL and protocol, then retry.`,
      );
    case 'model_not_found':
      return text(
        `上游服务不支持模型或无权访问${statusTag}。请检查模型 ID 后重试，未保存修改。`,
        `Model was not found or is not accessible${statusTag}. Check the model ID and retry.`,
      );
    case 'quota_or_rate_limited':
      return text(
        `上游服务触发限流或额度不足${statusTag}。请检查额度或稍后重试，未保存修改。`,
        `The service rate-limited or rejected the request due to quota${statusTag}. Check quota or retry shortly.`,
      );
    case 'invalid_request':
      return text(
        `上游服务拒绝了测试请求${statusTag}。请检查协议、模型 ID 与推理等级配置是否匹配后重试，未保存修改。`,
        `The upstream service rejected the request${statusTag}. Check the protocol, model ID, and reasoning levels, then retry.`,
      );
    case 'upstream_server_error':
      return text(
        `上游模型服务暂时异常${statusTag}。请稍后重试，未保存修改。`,
        `The upstream model service returned a server error${statusTag}. Retry shortly.`,
      );
    case 'network_unreachable':
      return text(
        '这台电脑无法连接到模型服务地址。请检查域名、网络或代理设置后重试，未保存修改。',
        'Could not reach the model service from this computer. Check the URL, network, or proxy settings and retry.',
      );
    case 'empty_response':
      return text(
        `模型未返回有效文本回复。请确认该模型支持文本对话后重试，未保存修改。`,
        `Model returned no text response. Check that it supports text replies and retry.`,
      );
    case 'discovery_unsupported':
      return text(
        '当前协议或接口不支持自动获取模型列表，请手动填写模型 ID。',
        'Automatic model listing is not supported for this protocol. Enter model IDs manually.',
      );
    case 'connection_failed':
      return text(
        `连接验证失败${statusTag}。请检查 API 地址、模型和密钥后重试，未保存修改。`,
        `Connection verification failed${statusTag}. Check the API URL, models and credentials and retry.`,
      );
    case 'verifier_unavailable':
      return text('本机模型验证器未能启动或已退出。请重试或检查这台电脑的运行环境。', error.message);
    case 'verifier_prepare_timeout':
      return text('准备模型服务超时。请检查这台电脑的运行环境后重试。', error.message);
    case 'verification_timeout':
      return text(`模型验证超时${statusTag}。请确认这台电脑可以访问模型服务后重试。`, `Verification timed out${statusTag}. Check that this computer can reach the service and retry.`);
    case 'in_use':
      return text('此模型仍被助手或安全审核模型使用，请先更换对应模型，再移除。', error.message);
    case 'busy':
      return text('这台电脑正在处理另一项模型修改，请等待完成。', error.message);
    case 'conflict':
      return text('模型配置已在另一页面更新，请核对最新配置后再保存。', error.message);
    case 'invalid':
      return localizeInvalidSetupMessage(error.message, text);
    default:
      return error.message;
  }
}

/** Manage one computer's services while keeping editable drafts independent of polling. */
export function ModelServicesPanel({ node, initialAdd = false, proxyContainer, formId, onPrimaryActionChange, onEditingChange, onConnectionBusy, onConnected, heading, children }: {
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
  const [opened, setOpened] = useState(false);
  const [removing, setRemoving] = useState<{ service: ModelService; revision: string } | null>(null);
  const [error, setError] = useState<SetupError | null>(null);
  const [notice, setNotice] = useState('');
  const [tracked, setTracked] = useState<{ id: string; action: SetupInput['action']; onConnected?: (verifiedOperation?: string) => void } | null>(null);
  const [reviewReason, setReviewReason] = useState<'none' | 'unconfirmed' | 'offline'>('none');
  const [comparison, setComparison] = useState<SetupStatus | null>(null);
  const [subscriptionFeedback, setSubscriptionFeedback] = useState(false);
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
  const offline = node.status !== 'online' || status.isError;
  const catalog = (data?.catalog ?? []).filter(p => p.provider !== 'openai-codex');
  const availableCatalog = catalog.filter(p => !data?.services.some(s => s.provider === p.provider));
  const operation = data?.operation;
  const running = operation?.state === 'testing' || operation?.state === 'waiting';
  const authorization = subscriptionFeedback || operation?.state === 'waiting' || Boolean(operation?.url);
  useEffect(() => {
    if (operation?.state === 'waiting') {
      setSubscriptionFeedback(true);
      setAccessMethod('subscription');
    }
  }, [operation?.state]);
  const hasRevisionConflict = Boolean(draft && (error?.code === 'conflict' || (data && draft.revision !== data.revision)));
  const conflict = Boolean(draft && (reviewReason !== 'none' || hasRevisionConflict));
  const pendingSave = useRef<string | null>(null);
  useLayoutEffect(() => () => {
    const operation_id = pendingSave.current;
    pendingSave.current = null;
    if (operation_id) void setupNode(node.node_id, {action:"cancel", operation_id}).catch(() => {});
  }, [node.node_id, draft]);
  const mutation = useMutation({
    mutationFn: (input: SetupInput) => setupNode(node.node_id, input),
    onMutate: () => ({onConnected}),
    onSuccess: (result, input, submitted) => {
      if (input.action === "verify_save" && pendingSave.current !== input.operation_id) return;
      cache.setQueryData(queryKey, result);
      if (result.error || !result.operation) pendingSave.current = null;
      if (result.error) { setError(result.error); return; }
      if ((input.action === "verify_save" || input.action === "confirm_save") && result.operation?.id !== input.operation_id) {
        pendingSave.current = null;
        setError({ code:"unavailable", message:text("电脑尚未确认本次修改。请刷新并核对设置。","The computer has not confirmed this change. Refresh and check the settings.") });
        return;
      }
      setError(null);
      if (result.operation && input.action !== 'cancel') setTracked({ id: result.operation.id, action: input.action, onConnected: submitted?.onConnected });
    },
    onError: (_,input) => {
      if (input.action === "verify_save" && pendingSave.current !== input.operation_id) return;
      pendingSave.current = null;
      setError({ code: 'unavailable', message: text('电脑尚未确认结果。草稿已保留，请检查连接后重试。', 'Your computer has not confirmed the result. Your draft is preserved; check the connection and retry.') });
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
  useEffect(() => {
    if (initialAdd && data && !data.services.length && !opened && !offline && !running) {
      setDraft(newServiceDraft(data.revision, availableCatalog.find(p => p.provider === 'openai') ?? availableCatalog[0])); setOpened(true);
    }
  }, [initialAdd, data, opened, offline, running]);
  useEffect(() => {
    if (!tracked || operation?.id !== tracked.id || running) return;
    pendingSave.current = null;
    if (operation?.state === 'succeeded') {
      setSubscriptionFeedback(false);
      setDraft(null); setRemoving(null); setComparison(null); setReviewReason('none'); setError(null);
      setDiscoveredModels(null); setDiscoverError(null);
      setNotice(operation.unverified ? text('已保存，尚未验证能否回复。', 'Saved without verifying replies.') : tracked.action === 'remove' ? text('服务已移除。其他连接保持不变。', 'Service removed. Other connections are unchanged.') : text('模型服务已保存。可在助手设置中选择模型。', 'Model service saved. Choose a model in assistant settings.'));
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
  const add = () => { if (!data) return; resetFeedback(); setDraft(newServiceDraft(data.revision, availableCatalog.find(p => p.provider === 'openai') ?? availableCatalog[0])); };
  const edit = (service: ModelService) => { if (!data) return; resetFeedback(); setDraft(serviceDraft(service, data.revision)); };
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
    if (!draft || !canWrite || conflict || pendingSave.current) return;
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
      setError({ code: 'invalid', message: text('至少填写一个模型 ID，同一服务内不能重复。', 'Add at least one model ID; IDs must be unique within a service.') }); return;
    }
    if (custom) {
      const reasoningErr = validateDraftReasoningEfforts(draft.models, draft.protocol, text);
      if (reasoningErr) {
        setError({ code: 'invalid', message: reasoningErr }); return;
      }
    }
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
      action: 'verify_save', operation_id:pendingSave.current, revision: draft.revision, provider: draft.provider, source: draft.source,
      display_name: resolvedDisplayName, protocol: draft.protocol, base_url: draft.base_url.trim() || undefined,
      ...(draft.api_key.trim() ? { api_key: draft.api_key.trim() } : {}),
      models: draft.models.map(({ reasoning_rows: _rows, reasoning_touched: _touched, ...m }, idx) => {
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
  const primaryDisabled = Boolean(!canWrite || conflict || discovering);
  useEffect(() => {
    if (!onPrimaryActionChange) return;
    if (!liftPrimaryAction || !formId) {
      onPrimaryActionChange(null);
      return;
    }
    onPrimaryActionChange({ formId, label: primaryLabel, disabled: primaryDisabled });
  }, [onPrimaryActionChange, liftPrimaryAction, formId, primaryLabel, primaryDisabled]);
  useEffect(() => () => { onPrimaryActionChange?.(null); }, [onPrimaryActionChange]);
  const proxyAction = <button type="button" aria-haspopup="dialog" className="model-link model-proxy-link" disabled={busy || discovering}
    onClick={event => { proxyTrigger.current = event.currentTarget; setProxyOpen(true); }}>
    {text('配置网络代理', 'Configure network proxy')}
  </button>;
  const operationFeedback = <>
    {error && <div ref={testError} className="model-notice model-error" role="alert"><p>{errorMessage}</p>{draft && !authorization && isProxyRecoverableError(error) && proxyAction}{error.dependencies?.length ? <><strong>{text('请先为以下助手更换模型：', 'Choose another model for these assistants first:')}</strong><ul>{error.dependencies.map(a => <li key={a.agent_id}>{a.agent_id.startsWith('system:') ? a.display_name : <Link to={`/settings/agents/${encodeURIComponent(a.agent_id)}`}>{a.display_name}</Link>}</li>)}</ul></> : null}</div>}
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
    {offline && !proxyOpen && <div className="model-notice model-error" role="alert"><strong>{text('电脑暂时无法连接', 'Computer unavailable')}</strong><p>{text('请在这台电脑上打开 Crewden。你的草稿和已保存配置都已保留。', 'Open Crewden on this computer. Your draft and saved configuration are preserved.')}</p><button type="button" onClick={() => void status.refetch()}>{text('重新检查连接', 'Check connection again')}</button> <Link to="/onboarding">{text('查看连接指引', 'Connection guide')}</Link></div>}
    {!authorization && operationFeedback}
    {data?.catalog_error && <div className="model-notice" role="status"><p>{text('服务商目录暂不可用。可继续使用自定义 API，或重试读取目录。', 'The provider catalog is unavailable. Use a custom API or retry loading the catalog.')}</p><button type="button" onClick={() => void status.refetch()}>{text('重新读取目录', 'Retry catalog')}</button></div>}
  </>;
  const addButton = <button className="model-primary" disabled={!canWrite || !!removing} onClick={add}>{text('＋ 添加服务', '+ Add service')}</button>;
  const subscriptionFields = <>
    {authorization && operationFeedback}
    {offline && <p className="model-notice model-error" role="alert">{text('电脑暂时无法连接，请恢复连接后重试。', 'Your computer is unavailable. Reconnect and retry.')}</p>}
    {!running && <div className="model-subscription-card">
      <div className="model-subscription-hero">
        <span className="model-subscription-badge" aria-hidden="true"><Sparkles size={16} /></span>
        <div>
          <strong>{text('直接用你的 ChatGPT 账号开聊', 'Use your existing ChatGPT account')}</strong>
          <p className="model-subscription-lead">{text('在浏览器一键登录授权，无需找 API Key；连接后可在对话里随时切换可用模型。', 'Authorize once in your browser with zero API keys, and switch available models anytime in chat.')}</p>
        </div>
      </div>
      <div className="model-subscription-pills" aria-hidden="true">
        <span>{text('✦ 免填 API Key', '✦ No API key needed')}</span>
        <span>{text('✦ 自动挂载全部可用模型', '✦ All models unlocked')}</span>
      </div>
      <div className="model-subscription-fields">
        <p className="model-hint">{text("登录后将验证所选模型能否回复，可能使用少量额度。","After sign-in, a test reply from the selected model may use a small amount of credit.")}</p>
        <button className="model-primary model-subscription-submit" disabled={!canWrite || !preferredChatGptModelId || (!firstConnection && conflict)} onClick={() => { setNotice(''); setError(null); setCodeCopied(false); setSubscriptionFeedback(true); mutation.mutate({ action: 'login', revision: data!.revision, provider: 'openai-codex', model: preferredChatGptModelId }); }}>{text('登录 ChatGPT 账号', 'Sign in with ChatGPT')}</button>
      </div>
    </div>}
  </>;
  return <div className="model-services">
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
        setNotice(text('代理设置已免重启立即生效，请直接再次验证模型连接。', 'Network proxy updated and applied immediately. Test the model connection again.'));
        void cache.invalidateQueries({queryKey:['desktop','network-proxy']});
        void cache.invalidateQueries({queryKey:['desktop','local-node',userId]});
      }}
    />}
    {heading && <header className="model-settings-heading"><div><h1>{heading}</h1><p>{t('settings.models.subtitle')}</p></div>{!draft && addButton}</header>}
    {children}
    {firstConnection && codex && !codexConnected && <div className="model-access-options" role="group" aria-label={text('模型接入方式', 'Model access method')}><button disabled={busy} aria-pressed={accessMethod === 'api'} onClick={() => { setAccessMethod('api'); setSubscriptionFeedback(false); setError(null); setNotice(''); }}><KeyRound size={14} aria-hidden="true" /><span>{text('使用 API 服务', 'Use an API service')}</span></button><button disabled={busy} aria-pressed={accessMethod === 'subscription'} onClick={() => setAccessMethod('subscription')}><Sparkles size={14} aria-hidden="true" /><span>{text('使用 ChatGPT 订阅', 'Use ChatGPT subscription')}</span></button></div>}
    {firstConnection && accessMethod === 'subscription' && codex ? <div className="model-first-subscription">{subscriptionFields}</div> : draft ? <form id={liftPrimaryAction ? formId : undefined} className="model-card model-editor" onSubmit={e => { e.preventDefault(); save(); }}>
      {!(initialAdd && !data?.services.length) && <><button type="button" className="model-link model-back" disabled={busy} onClick={() => { setDraft(null); resetFeedback(); }}>{t('settings.models.backToModels')}</button>
      <h2>{draft.provider ? text('编辑模型服务', 'Edit model service') : text('添加模型服务', 'Add model service')}</h2>
      </>}
      {!catalog.length && <p className="model-hint">{text('服务商目录暂不可用。可继续使用自定义 API，或重新检查连接。', 'The provider catalog is unavailable. You can use a custom API or check the connection again.')}</p>}
      <ModelServiceEditor
        draft={draft}
        catalog={draft.provider ? catalog : availableCatalog}
        disabled={busy}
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
      {!busy && <p className="model-hint">{draft.provider
        ? text("只改名称无需测试。新增或修改模型时只测试相关模型，更改连接设置时测试全部模型。测试可能使用少量额度。", "Renaming needs no test. Only new or changed models are tested unless connection settings change, which tests all models. Testing may use a small amount of credit.")
        : text("先验证所选模型能否回复，可能使用少量额度。","Verifying replies from the selected models may use a small amount of credit.")}</p>}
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
        {!comparison ? <button type="button" onClick={() => void compare()}>{text('查看电脑上的最新配置', 'Compare latest configuration')}</button> : <>
          <div className="model-comparison"><div><strong>{text('电脑上的配置', 'On the computer')}</strong>{latestService ? <p>{latestService.display_name}<br />{latestService.base_url || text('服务商默认地址', 'Provider default URL')}<br />{latestService.models.map(m => m.id).join(', ')}</p> : <p>{draft.provider ? text('此服务已被移除。草稿仍保留，可复制内容后添加新服务。', 'This service was removed. Your draft is preserved; copy it into a new service.') : comparison.services.map(s => `${s.display_name}: ${s.models.map(m => m.id).join(', ')}`).join('; ') || text('还没有服务', 'No services')}</p>}</div>
            <div><strong>{text('你的草稿', 'Your draft')}</strong><p>{draft.display_name}<br />{draft.base_url || text('服务商默认地址', 'Provider default URL')}<br />{draft.models.map(m => m.id).join(', ')}</p></div></div>
          <div className="model-actions"><button type="button" onClick={() => { setDraft(latestService ? serviceDraft(latestService, comparison.revision) : null); resetFeedback(); }}>{text('使用电脑上的配置', 'Use computer configuration')}</button>
            <button type="button" disabled={!!draft.provider && !latestService} onClick={() => { setDraft({ ...draft, revision: comparison.revision }); resetFeedback(); setNotice(text('已核对最新版本。保存即可重新应用草稿。', 'Latest version reviewed. Save to reapply your draft.')); }}>{text('核对后重新应用我的修改', 'Reapply my changes after review')}</button></div>
        </>}</div>;
      })()}
      {!liftPrimaryAction && <div className={`model-footer${firstConnection ? ' model-footer-first' : ''}`}>{!firstConnection && <button type="button" disabled={busy} onClick={() => { setDraft(null); resetFeedback(); }}>{text('取消', 'Cancel')}</button>}<button className="model-primary" disabled={primaryDisabled}>{primaryLabel}</button></div>}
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
      {removing && <div className="model-notice model-error" data-testid="model-remove-confirm"><strong>{text('确认移除', 'Remove')} {removing.service.display_name}?</strong><p>{removing.service.provider === 'openai-codex' ? text('只移除这台电脑上的模型路由，保留订阅授权。在用模型需先为助手更换。', 'Only the model routes are removed; subscription authorization is kept. Assistants must switch away from models in use first.') : text('移除服务及其 API 密钥。在用模型需先为助手更换。', 'Remove this service and its API key. Assistants must switch away from models in use first.')}</p>
        {data && data.services.length === 1 && (
          <p data-testid="model-remove-last-guardrail-warning" style={{ fontWeight: 600 }}>
            {text(
              '注意：这是这台电脑上最后一个模型 API。移除后，现有外部助手仍可继续使用，但对外协作与电脑操作将不再运行额外的 AI 安全把关（基础权限与公开范围设置仍正常生效）。',
              'Note: this is the last model API on this computer. External assistants keep working after removal, but extra AI safety checks for team chats and computer actions will turn off (your regular permissions and visibility settings still apply).',
            )}
          </p>
        )}
        {data && removing.revision !== data.revision && <p>{text('配置已更新。请保留并重新选择最新列表中的服务。', 'Configuration changed. Keep this service and select it again from the latest list.')}</p>}
        <div className="model-actions"><button disabled={!canWrite || removing.revision !== data?.revision} onClick={() => mutation.mutate({ action: 'remove', provider: removing.service.provider, revision: removing.revision })}>{text('确认移除', 'Confirm removal')}</button><button disabled={busy} onClick={() => { setRemoving(null); resetFeedback(); }}>{text('保留', 'Keep service')}</button></div></div>}
      {heading && !!data?.services.length && !offline && <p className="model-list-hint">
        {data.guardrail?.enabled
          ? <>
              {text(
                `AI 安全把关已开启（当前审核模型：${data.guardrail.model_display_name || data.guardrail.model || ''}）；`,
                `AI safety review is on (${data.guardrail.model_display_name || data.guardrail.model || ''}). `,
              )}
              <Link
                to={`/settings/nodes?node=${encodeURIComponent(node.node_id)}`}
                data-testid="models-guardrail-node-link"
                style={{ fontWeight: 600, color: 'var(--im-accent, #2e6b4f)', textDecoration: 'underline', textUnderlineOffset: 2 }}
              >
                {text('去电脑详情调整 →', 'Adjust in Computer settings →')}
              </Link>
            </>
          : text('在「助手设置」里选择这台电脑上已配置的模型。', 'Choose a model configured on this computer in assistant settings.')}
      </p>}
      <div className="model-card">
        {!data ? <p>{offline ? text('连接后即可读取模型服务。', 'Reconnect to load model services.') : text('正在读取模型服务…', 'Loading model services…')}</p> : data.services.length ? data.services.map(service => {
          const serviceTitle = service.provider === 'openai-codex' && (!service.display_name || service.display_name === 'openai-codex' || /codex/i.test(service.display_name))
            ? 'ChatGPT'
            : service.display_name;
          const activeGuardrailModel = data.guardrail?.enabled ? data.guardrail.model : null;
          const serviceHasGuardrail = Boolean(
            activeGuardrailModel &&
              service.models.some(m => m.name === activeGuardrailModel || m.id === activeGuardrailModel || `${service.provider}:${m.id}` === activeGuardrailModel),
          );
          return <div className="model-service-row" key={service.provider}>
          <div className="model-service-info"><h3>{serviceTitle}{serviceHasGuardrail && <span className="pa-guardrail-pill enabled" style={{ marginLeft: 8 }} data-testid="model-service-guardrail-badge">{text('✓ 安全审核', '✓ Safety review')}</span>}</h3>
            <small>{service.provider === 'openai-codex' ? text('ChatGPT 订阅', 'ChatGPT subscription') : service.source === 'custom' ? text('自定义 API', 'Custom API') : catalog.find(p => p.provider === service.source)?.display_name || service.source}</small>
          </div>
          <div className="model-row-actions">
            {service.provider !== 'openai-codex' && <button aria-label={`${text('编辑', 'Edit')} ${serviceTitle}`} disabled={!canWrite || !!removing} onClick={() => edit(service)}>{text('编辑', 'Edit')}</button>}
            <button aria-label={`${text('移除', 'Remove')} ${serviceTitle}`} className="model-remove-service" disabled={!canWrite || !!removing} onClick={() => { resetFeedback(); setRemoving({ service: { ...service, display_name: serviceTitle }, revision: data.revision }); }}>{text('移除', 'Remove')}</button>
          </div>
          <details className="model-inventory">
            <summary>{text(`已配置 ${service.models.length} 个模型`, `${service.models.length} model${service.models.length === 1 ? '' : 's'} configured`)}</summary>
            <ul>
              {service.models.map(model => {
                const isGuardrailModel = Boolean(
                  activeGuardrailModel &&
                    (model.name === activeGuardrailModel || model.id === activeGuardrailModel || `${service.provider}:${model.id}` === activeGuardrailModel),
                );
                return (
                  <li key={model.id}>
                    {model.display_name && model.display_name !== model.id && <strong>{model.display_name}</strong>}
                    <code>{model.id}</code>
                    {isGuardrailModel && <span className="pa-guardrail-pill enabled" style={{ marginLeft: 6 }} data-testid="model-item-guardrail-badge">{text('✓ 安全审核', '✓ Safety review')}</span>}
                  </li>
                );
              })}
            </ul>
          </details>
        </div>;
        }) : !offline && <div className="model-empty" data-testid="models-empty-dual-purpose">
          <h3>{text('还没有配置模型 API 服务', 'No model API services yet')}</h3>
          <p>{text('在这台电脑添加模型 API 服务有两个用途：', 'Adding a model API service on this computer serves two purposes:')}</p>
          <p style={{ marginTop: 6 }}>
            {text(
              '1. 供内置引擎助手直接对话；2. 为这台电脑开启 AI 隐私与安全把关，在助手和同事协作或操作电脑前多一层复查。',
              '1. Power built-in engine assistants; 2. Turn on AI privacy and safety checks on this computer for team chats and computer actions.',
            )}
          </p>
        </div>}
      </div>
    </>}
    {!firstConnection && codex && !codexConnected && <details className="model-subscription" open={authorization || undefined}>
      <summary>{text('登录 ChatGPT 订阅', 'Sign in with ChatGPT subscription')}</summary>
      {subscriptionFields}
    </details>}
  </div>;
}
