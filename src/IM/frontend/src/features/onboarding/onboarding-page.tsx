import { ExecutionModeField, superWorkerRequirement, type ExecutionMode } from "../settings/agents/execution-mode-field";
import { runtimeLabel, RuntimeFeedback, useRuntimeVerification } from "../settings/agents/runtime-verification";
import { useAssistantModel } from '../personal-agent/assistant-model';
import { pendingMainRuntime, PersonalAgentPrivacyNote } from '../personal-agent/personal-agent-privacy-note';
import { useSoloWorkspaceState } from '../../desktop/solo-mode';
import { useOnboardingUsage } from '../usage/usage-consent';
import { randomUuid } from "../../random-uuid";
import { AvatarPicker, AvatarPreview, avatarVariantFor } from "../chat/components/avatar-picker";

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { RefreshCw, Check, Copy, Plus } from 'lucide-react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  isCustomAcpWorkerRuntime,
  isExternalCliMainRuntime,
  type CustomAcpWorkerRuntime,
  type CustomAcpWorkerUpsertInput,
  type MainAgentRuntime,
  type WorkerRuntimeCatalogItem,
} from '@nano/product-contracts/worker-runtimes';
import { connectDesktopLocalNode, importDesktopSoloModels } from '../../desktop/desktop-api';
import { desktopScopedKey, isDesktopClient, isDesktopSoloMode } from '../../desktop/desktop-context';
import {
  DesktopDualInstallPicker,
  detectSuggestedOs,
  hasDesktopInstallAwareness,
  type ComputerInstallEntry,
  type ComputerOsChoice,
} from '../../desktop/desktop-install-picker';
import {
  describeUnixUnavailableReason,
  formatHeadlessPlatforms,
  isUnixHeadlessAvailableForOs,
  publishedHeadlessPlatformsForOs,
  type UnixTargetOs,
} from './install-availability';
import { DesktopNodeOnboardingBanner } from '../../desktop/desktop-node-onboarding-banner';
import { useDesktopSoloBridgeAssets } from '../../desktop/solo-to-team-bridge-dialog';
import { DesktopWorkspaceSwitchDialog } from '../../desktop/desktop-workspace-switch-dialog';
import { useDesktopUnsavedForm } from '../../desktop/use-desktop-unsaved-form';
import { useIsMobile } from '../../hooks/use-is-mobile';
import { OnboardingWelcome } from './onboarding-welcome';
import { ProductHeader } from '../home/product-header';
import { getCurrentLanguage, useTranslation } from '../../i18n';
import { copyText } from '../../clipboard';
import { useAuthStore } from '../auth/auth-store';
import { createPersonalAgent, getPersonalAgent, type CreatePersonalAgent, type PersonalAgentBinding } from '../personal-agent/personal-agent-api';
import { updateAccount } from '../settings/im-settings-api';
import { ModelProxyDialog } from '../settings/models/model-proxy-dialog';
import { ModelServicesPanel, type LiftedModelPrimaryAction } from '../settings/models/model-services-panel';
import { getAgentConfigRequestDetail, probeNodeAcpWorker, upsertNodeAcpWorker } from '../settings/agents/im-agent-config-api';
import { CustomAcpWorkerModal } from '../settings/nodes/custom-acp-worker-modal';
import { getOnboarding, setupNode } from './onboarding-api';
import { bindingTargetKey } from './binding-target';
import { formatNodeOptionLabel, selectPreferredNode } from './node-option-label';
import { InstallPlatformPicker, suggestedPlatform, WindowsInstallPanel } from './windows-install';
import './onboarding.css';

type CreationSubmission = {userId: string; bindingId?: string; ready?: () => void; input: CreatePersonalAgent};

function isPendingConfirmation(error: unknown) {
  const http = error as {status?: number; code?: string} | null;
  return http?.status === 503 && http.code === 'config_apply_pending';
}

/** First-run progress is reconstructed from the user's actual node and model state. */
export function OnboardingPage() {
  const { t } = useTranslation();
  const language = getCurrentLanguage(), zh = language === 'zh';
  const text = (cn: string, en: string) => zh ? cn : en;
  const user = useAuthStore(s => s.user)!;
  const navigate = useNavigate(), cache = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const reconnectId = searchParams.get('node') || null;
  const draftKey = desktopScopedKey(`nano-onboarding:${user.id}`);
  const [draft] = useState(() => { try { return JSON.parse(localStorage.getItem(draftKey) ?? '{}'); } catch { return {}; } });
  const isMobile = useIsMobile();
  const phoneHandoff = isMobile && suggestedPlatform() !== 'windows';
  const [platform, setPlatform] = useState(suggestedPlatform);
  const [windowsOpened, setWindowsOpened] = useState(false);
  const [pickerSelection, setPickerSelection] = useState<{ os: ComputerOsChoice; entry: ComputerInstallEntry }>(() => ({
    os: detectSuggestedOs(),
    entry: 'desktop',
  }));
  const targetKey = bindingTargetKey(user.id);
  const [bindingTarget, setBindingTarget] = useState(() => localStorage.getItem(targetKey));
  const [explicitBindingTarget, setExplicitBindingTarget] = useState(false);
  useEffect(() => {
    const onBinding = (event: StorageEvent) => {
      if (event.key === targetKey) {
        setBindingTarget(event.newValue);
        setExplicitBindingTarget(event.newValue !== null);
      }
    };
    window.addEventListener('storage', onBinding);
    return () => window.removeEventListener('storage', onBinding);
  }, [targetKey]);
  const soloMode = isDesktopSoloMode();
  const { isSoloPersonalOnly } = useSoloWorkspaceState();
  const [switchDialogOpen, setSwitchDialogOpen] = useState(false);
  const [importingSoloModels, setImportingSoloModels] = useState(false);
  const [soloImportError, setSoloImportError] = useState<string | null>(null);
  const soloBridgeAssets = useDesktopSoloBridgeAssets();
  const readySoloServices = (soloBridgeAssets.data?.model_services ?? []).filter(s => s.credential_ready);
  const canReuseSoloModels = !soloMode && isDesktopClient()
    && Boolean(soloBridgeAssets.data?.solo_initialized)
    && soloBridgeAssets.data?.team_node_status.ownership !== 'foreign_owner'
    && readySoloServices.length > 0;
  async function handleReuseSoloModels() {
    if (importingSoloModels || !soloBridgeAssets.data) return;
    setImportingSoloModels(true);
    setSoloImportError(null);
    try {
      const ownership = soloBridgeAssets.data.team_node_status.ownership;
      if (ownership === 'unbound' || ownership === 'takeover_available') {
        const connected = await connectDesktopLocalNode();
        localStorage.setItem(targetKey, connected.node_id);
        setNodeId(connected.node_id);
        setBindingTarget(connected.node_id);
        setExplicitBindingTarget(true);
      }
      await importDesktopSoloModels({ providers: readySoloServices.map(s => s.provider_name) });
      await Promise.all([
        cache.invalidateQueries({ queryKey: ['node-setup'] }),
        cache.invalidateQueries({ queryKey: ['nodes'] }),
        cache.invalidateQueries({ queryKey: ['onboarding', user.id] }),
        cache.invalidateQueries({ queryKey: ['desktop', 'solo-bridge-assets'] }),
      ]);
      setStep2Tab('api');
      modelConnected();
    } catch (err) {
      setSoloImportError(err instanceof Error ? err.message : text('导入本机团队模型服务失败', 'Could not import models from local crew'));
    } finally {
      setImportingSoloModels(false);
    }
  }
  const [started, setStarted] = useState(Boolean(draft.started));
  const [installExpanded, setInstallExpanded] = useState(false);
  const [requestKey, setRequestKey] = useState<string>(() => draft.requestKey ?? randomUuid());
  const [nodeId, setNodeId] = useState<string>(draft.nodeId ?? '');
  const [nameTouched, setNameTouched] = useState<boolean>(
    () => Boolean(draft.nameTouched) || (typeof draft.name === 'string' && draft.name !== '小助理' && draft.name !== 'My assistant'),
  );
  const [name, setName] = useState<string>(() =>
    Boolean(draft.nameTouched) || (typeof draft.name === 'string' && draft.name !== '小助理' && draft.name !== 'My assistant')
      ? draft.name
      : text('小助理', 'My assistant'),
  );
  useEffect(() => {
    if (!nameTouched) {
      setName(zh ? '小助理' : 'My assistant');
    }
  }, [zh, nameTouched]);
  const defaultOwnerName = (!user.display_name || user.display_name === '本机用户' || user.display_name === 'Local User') ? '' : user.display_name;
  const [ownerName, setOwnerName] = useState<string>(draft.ownerName ?? defaultOwnerName);
  const [avatar, setAvatar] = useState<number>(draft.avatar ?? avatarVariantFor(user.id));
  const [executionMode, setExecutionMode] = useState<ExecutionMode>(draft.executionMode === "super" ? "super" : "native");
  const [scope, setScope] = useState<'team' | 'owner_only'>(draft.collaborationScope === 'owner_only' ? 'owner_only' : 'team');
  const [viewStep, setViewStep] = useState<number | null>(null);
  const [installMethod, setInstallMethod] = useState<'agent' | 'manual'>('manual');
  const [copied, setCopied] = useState(false), [copyError, setCopyError] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false), [linkCopyError, setLinkCopyError] = useState(false);
  const [setupCard, setSetupCard] = useState<HTMLElement | null>(null);
  const [editingModel, setEditingModel] = useState(false);
  const [step2PrimaryAction, setStep2PrimaryAction] = useState<LiftedModelPrimaryAction | null>(null);
  const [step2Tab, setStep2Tab] = useState<'cli' | 'api' | null>(null);
  const [addingGuardrailApi, setAddingGuardrailApi] = useState(false);
  const [preservedCli, setPreservedCli] = useState<{
    runtime: Exclude<MainAgentRuntime, 'dsh'>;
    model: string;
    effort: string;
  } | null>(null);
  const [cliRuntime, setCliRuntime] = useState<Exclude<MainAgentRuntime, 'dsh'> | null>(
    draft.mainRuntime && isExternalCliMainRuntime(draft.mainRuntime) ? draft.mainRuntime : null,
  );
  const [cliModel, setCliModel] = useState<string>(draft.cliModel ?? '');
  const [cliEffort, setCliEffort] = useState<string>(draft.cliEffort ?? '');
  const cliProxyTrigger = useRef<HTMLButtonElement>(null);
  const [cliProxy, setCliProxy] = useState<
    | { nodeId: string; phase: 'open' | 'checking' }
    | { nodeId: string; phase: 'waiting'; savedAt: number }
    | null
  >(null);
  const [cliFailure, setCliFailure] = useState<{nodeId:string; message:string} | null>(null);
  const [acpModalOpen, setAcpModalOpen] = useState(false);
  const [editingAcp, setEditingAcp] = useState<WorkerRuntimeCatalogItem | null>(null);
  const [acpModalError, setAcpModalError] = useState<string | null>(null);
  const personal = useQuery({queryKey:['personal-agent',user.id],queryFn:getPersonalAgent,retry:false,refetchInterval:3000});
  const state = useQuery({ queryKey: ['onboarding', user.id], queryFn: getOnboarding, refetchInterval: 3000 });
  const nodes = state.data?.nodes ?? [];
  const explicitSelectedId = cliProxy?.nodeId
    ?? reconnectId
    ?? (editingModel && nodeId ? nodeId : null)
    ?? (explicitBindingTarget ? bindingTarget : null)
    ?? personal.data?.binding?.node_id;
  const awaitingNewBinding = bindingTarget === '' && !cliProxy && !reconnectId;
  const node = awaitingNewBinding
    ? undefined
    : explicitSelectedId
      ? nodes.find(n => n.node_id === explicitSelectedId)
      : selectPreferredNode(nodes, bindingTarget || nodeId || null);
  const currentNodeId = node?.node_id;
  const modelNode = useRef(draft.nodeId);
  useEffect(() => {
    if (!currentNodeId || modelNode.current === currentNodeId) return;
    modelNode.current = currentNodeId;
    setStep2Tab(null);
    setCliRuntime(null);
    setCliModel('');
    setCliEffort('');
  }, [currentNodeId]);
  useEffect(() => {
    if (!reconnectId || currentNodeId !== reconnectId) return;
    localStorage.setItem(targetKey, reconnectId);
    setBindingTarget(reconnectId);
    setExplicitBindingTarget(true);
    setSearchParams(params => { params.delete('node'); return params; }, { replace: true });
  }, [reconnectId, currentNodeId, targetKey, setSearchParams]);
  const setup = useQuery({ queryKey: ['node-setup', user.id, currentNodeId], queryFn: () => setupNode(currentNodeId!, { action: 'status' }), enabled: !!currentNodeId && node?.status === 'online', refetchInterval: 2000, retry: false });
  // Opening or dismissing settings must not make an old ready snapshot valid again.
  const cliRefreshError = cliFailure && cliFailure.nodeId === currentNodeId ? cliFailure.message : null;
  const cliWaiting = cliProxy?.phase === 'waiting';
  const refreshCli = useMutation({
    mutationFn: (id: string) => setupNode(id, { action: 'refresh_cli' }),
    onSuccess: (nextStatus, id) => {
      if (id !== currentNodeId) return;
      if (nextStatus.error || !nextStatus.main_runtimes) {
        setCliFailure({nodeId:id, message:nextStatus.error?.code === 'network_unreachable'
          ? text('无法连接到 CLI 服务。请检查网络或配置代理后重试。', 'Cannot reach the CLI service. Check the network or set up a proxy and try again.')
          : text('检测未完成，请重试。', 'Could not finish checking. Try again.')});
        return;
      }
      setCliFailure(null);
      cache.setQueryData(['node-setup', user.id, id], nextStatus);
    },
    onError: (_, id) => {
      if (id === currentNodeId) setCliFailure({nodeId:id, message:text('刷新本机 CLI 检测失败，请确认电脑在线后重试。', 'Could not refresh local CLI detection. Check that your computer is online and retry.')});
    },
    onSettled: () => setCliProxy(null),
  });
  const cliChecking = cliWaiting || refreshCli.isPending || cliProxy?.phase === 'checking';
  const cliStatusCurrent = !cliChecking && !cliRefreshError;
  const checkCli = refreshCli.mutate;
  // The existing status poll also covers reconnects. Only a fresh reply may start the post-save check.
  useEffect(() => {
    if (cliProxy?.phase !== 'waiting' || node?.status !== 'online' || node.node_id !== cliProxy.nodeId) return;
    if (!setup.isSuccess || setup.data.error || setup.dataUpdatedAt < cliProxy.savedAt) return;
    setCliProxy({nodeId: node.node_id, phase:'checking'});
    checkCli(node.node_id);
  }, [cliProxy, node?.node_id, node?.status, setup.isSuccess, setup.data?.error, setup.dataUpdatedAt, checkCli]);
  const pendingEnv = useRef<CustomAcpWorkerUpsertInput['env_updates']>(undefined);
  const saveAcpWorker = useMutation({
    mutationFn: ({ runtimeId, payload }: { runtimeId: CustomAcpWorkerRuntime; payload: CustomAcpWorkerUpsertInput }) =>
      upsertNodeAcpWorker(currentNodeId!, runtimeId, payload.env_updates ? { ...payload, env_updates: pendingEnv.current } : payload),
    onSuccess: async (result, { runtimeId }) => {
      setCliFailure(null);
      setAcpModalError(null);
      setEditingAcp((prev) => (prev?.runtime === runtimeId ? result.catalog_item : prev));
      const refreshed = await setupNode(currentNodeId!, { action: 'status' }).catch(() => null);
      if (refreshed) {
        cache.setQueryData(['node-setup', user.id, currentNodeId], refreshed);
      } else {
        await cache.invalidateQueries({ queryKey: ['node-setup', user.id, currentNodeId] });
      }
      if (result.catalog_item?.ready_for_main === true || result.catalog_item?.available === true) {
        setStep2Tab('cli');
        setCliRuntime(runtimeId);
        setCliModel('');
        setCliEffort('');
      }
    },
    onError: (err) => {
      const detail = getAgentConfigRequestDetail(err);
      setAcpModalError(detail || text('保存自定义 ACP 引擎失败，请检查配置后重试。', 'Failed to save custom ACP engine. Check your settings and retry.'));
    },
  });
  const mainRuntimes: WorkerRuntimeCatalogItem[] = (setup.data?.main_runtimes ?? []).filter(item => item.runtime !== 'dsh');
  const customAcpRuntimes = mainRuntimes.filter(item => isCustomAcpWorkerRuntime(item.runtime));
  const externalRuntimeOrder: Exclude<MainAgentRuntime, 'dsh'>[] = [
    'codex',
    'claude',
    'antigravity',
    ...customAcpRuntimes.map(item => item.runtime as Exclude<MainAgentRuntime, 'dsh'>),
  ];
  const readyCliRuntimes = mainRuntimes.filter(item => item.ready_for_main === true);
  const api = useAssistantModel(currentNodeId, setup.data);
  const hasApiModel = !!api.model;
  const hasReadyCli = readyCliRuntimes.length > 0;
  const cliProbeFailed = mainRuntimes.some(entry => entry.unready_reason === 'auth_probe_failed');
  const cliModelsUnavailable = mainRuntimes.some(entry =>
    entry.available && entry.auth_status === 'authenticated' && entry.model_probe_status === 'unavailable');
  const cliGuide = cliProbeFailed
    ? text('部分工具检测未通过。如果网络需要代理，可在这里设置。', 'Some checks failed. If your network requires a proxy, set it up here.')
    : cliModelsUnavailable
      ? text('未能获取模型列表。请检查网络，或试试代理。', 'Could not load the model list. Check your network or try a proxy.')
      : refreshCli.isSuccess
        ? text('已重新检测本机工具。', 'Local tools checked again.')
        : text('需要代理才能联网？', 'Need a proxy to connect?');
  const cliMissing = mainRuntimes.some(entry => entry.unready_reason === 'not_installed');
  const needsLogin = mainRuntimes.some(entry => entry.unready_reason === 'not_logged_in' || entry.auth_status === 'unauthenticated');
  const activeStep2Tab: 'cli' | 'api' = step2Tab ?? (editingModel || hasApiModel ? 'api' : hasReadyCli ? 'cli' : mainRuntimes.length > 0 ? 'cli' : 'api');
  // Once selected, an engine becoming unavailable must not redirect the draft to another engine.
  const selectedCliEntry = cliRuntime
    ? readyCliRuntimes.find(item => item.runtime === cliRuntime)
    : readyCliRuntimes[0];
  const effectiveMainRuntime: MainAgentRuntime = activeStep2Tab === 'cli'
    ? cliRuntime ?? selectedCliEntry?.runtime ?? 'dsh' : 'dsh';
  const configured = hasApiModel || hasReadyCli;
  const step2CanContinue = activeStep2Tab === 'cli'
    ? Boolean(selectedCliEntry) && cliStatusCurrent
    : hasApiModel;
  useEffect(() => {
    if (!selectedCliEntry || !cliStatusCurrent || cliProxy) return;
    if (cliRuntime !== selectedCliEntry.runtime) {
      setCliRuntime(selectedCliEntry.runtime as Exclude<MainAgentRuntime, 'dsh'>);
      setCliModel('');
      setCliEffort('');
    }
  }, [selectedCliEntry, cliRuntime, cliStatusCurrent, cliProxy]);
  const cliRuntimeName = (runtime: string, entry?: WorkerRuntimeCatalogItem | null) =>
    runtime === 'codex'
      ? 'Codex CLI'
      : runtime === 'claude'
        ? 'Claude Code'
        : runtime === 'antigravity'
          ? 'Antigravity CLI'
          : entry?.display_name?.trim() || (isCustomAcpWorkerRuntime(runtime) ? runtime.slice(4) : runtime);
  const selectedCliModelOption = selectedCliEntry?.models.find(m => m.id === (cliModel || selectedCliEntry.default_model));
  const selectedCliEfforts = selectedCliModelOption?.reasoning_efforts ?? [];
  const existingAgent = personal.data?.binding;
  const retryRuntime = existingAgent?.node_id === currentNodeId && personal.data
    ? pendingMainRuntime(personal.data) : undefined;
  const suggestedStep = soloMode
    ? (existingAgent ? 3 : configured ? 2 : 1)
    : (node?.status !== 'online' ? 0 : existingAgent ? 3 : configured ? 2 : 1);
  useEffect(() => {
    if (!currentNodeId || editingModel) return;
    if (!nodeId || (!explicitBindingTarget && !cliProxy && !reconnectId && !personal.data?.binding?.node_id && nodeId !== currentNodeId)) {
      setNodeId(currentNodeId);
    }
    if (!explicitBindingTarget && bindingTarget && bindingTarget !== currentNodeId) {
      localStorage.setItem(targetKey, currentNodeId);
      setBindingTarget(currentNodeId);
    }
  }, [currentNodeId, editingModel, nodeId, explicitBindingTarget, cliProxy, reconnectId, personal.data?.binding?.node_id, bindingTarget, targetKey]);
  useEffect(() => { if (viewStep === null && setup.data && !configured && !existingAgent && node?.status === 'online') setViewStep(1); }, [viewStep, setup.data, configured, existingAgent, node?.status]);
  const operation = setup.data?.operation;
  const working = operation?.state === 'waiting' || operation?.state === 'testing';
  const [setupReceipt, setSetupReceipt] = useState<{nodeId:string;id:string}>();
  function submit() {
    if (create.isPending || check.busy) return;
    const displayName = existingAgent?.display_name ?? name.trim();
    if (!node || !displayName) return;
    const samePendingDraft = personal.data?.creation?.request_key === requestKey;
    const effectiveScope = isSoloPersonalOnly
      ? 'owner_only'
      : existingAgent
        ? (existingAgent.collaboration_scope ?? personal.data?.creation?.collaboration_scope ?? (samePendingDraft && draft.collaborationScope ? scope : undefined))
        : scope;
    const pending = personal.data?.creation;
    let key = pending?.request_key ?? requestKey;
    if (pending && existingAgent) {
      setName(displayName);
      if (effectiveScope) setScope(effectiveScope);
      if (existingAgent.avatar_variant != null) setAvatar(existingAgent.avatar_variant);
      if (node.node_id !== existingAgent.node_id) {
        // A new key lets the server replace an orphan after reconciling any outstanding receipt.
        key = samePendingDraft ? randomUuid() : requestKey;
        setRequestKey(key);
      }
    }
    const variant = existingAgent?.avatar_variant ?? (!existingAgent || samePendingDraft ? avatar : undefined);
    const useExternalCli = effectiveMainRuntime !== 'dsh';
    const input = {
      request_key: key, node_id: node.node_id, display_name: displayName,
      ...(!existingAgent ? {execution_mode: executionMode} : {}),
      ...(effectiveScope ? { collaboration_scope: effectiveScope } : {}),
      ...(variant === undefined ? {} : {avatar_variant:variant}),
      ...(!existingAgent || useExternalCli ? {main_runtime:effectiveMainRuntime} : {}),
      ...(!existingAgent && !useExternalCli && api.model ? {default_model: api.model} : {}),
      ...(useExternalCli ? {
        ...(cliModel.trim() ? { default_model: cliModel.trim() } : {}),
        ...(cliEffort.trim() ? { reasoning_effort: cliEffort.trim() } : {}),
      } : {}),
    };
    const bindingId = existingAgent?.node_id === node.node_id && pending?.request_key === key ? existingAgent.binding_id : undefined;
    const ready = usage.milestone('assistant_ready');
    if (bindingId) {
      create.mutate({userId: user.id, bindingId, input, ready});
      return;
    }
    create.reset();
    const setup_operation_id = !useExternalCli && setupReceipt?.nodeId === node.node_id ? setupReceipt.id : undefined;
    void check.start({...input, setup_operation_id}, runtime_verification =>
      create.mutate({userId:user.id, ready, input:{...input, runtime_verification}}));
  }
  const create = useMutation({
    onSettled: () => check.cancel(),
    mutationFn: async ({input}: CreationSubmission) => {
      const trimmedOwner = ownerName.trim();
      if (soloMode && trimmedOwner && trimmedOwner !== user.display_name) {
        try {
          const updated = await updateAccount({
            display_name: trimmedOwner,
            default_entry_node_id: user.default_entry_node_id ?? currentNodeId ?? null,
            locale: language,
          });
          const current = useAuthStore.getState().user;
          if (current) {
            useAuthStore.getState().replaceUser({ ...current, display_name: updated.display_name });
          }
          void cache.invalidateQueries({ queryKey: ['settings', 'account'] });
        } catch {
          // Non-fatal: proceed with personal assistant creation even if profile patch is unavailable.
        }
      }
      return createPersonalAgent(input);
    },
    onError: (error, {userId, input}) => {
      if (!input.confirm_binding_id || !isPendingConfirmation(error)) {
        return cache.invalidateQueries({queryKey:['personal-agent', userId]});
      }
    },
    onSuccess: async (_result, {ready}) => {
      ready?.();
      await Promise.all([cache.invalidateQueries({queryKey:['personal-agent']}),cache.invalidateQueries({queryKey:['onboarding',user.id]}),cache.invalidateQueries({queryKey:['chat']}),cache.invalidateQueries({queryKey:['contacts']})]);
    },
  });
  const rawStep = !cliProxy && !editingModel && !soloMode && node?.status !== 'online' && (viewStep !== 1 || bindingTarget !== null || reconnectId) ? 0
    : existingAgent && existingAgent.node_id === currentNodeId && viewStep === 2 ? 3 : viewStep ?? suggestedStep;
  const step = soloMode && rawStep === 0 ? 1 : rawStep;
  const check = useRuntimeVerification(currentNodeId ?? "", JSON.stringify([step,executionMode,existingAgent?.display_name ?? name,existingAgent?.collaboration_scope ?? scope,existingAgent?.avatar_variant ?? avatar,ownerName,effectiveMainRuntime,cliModel,cliEffort,api.model,user.id,setup.data?.revision]));
  useEffect(() => {
    if (step === 2 && !step2Tab && step2CanContinue) setStep2Tab(activeStep2Tab);
  }, [step, step2Tab, step2CanContinue, activeStep2Tab]);
  const [connectingModel, setConnectingModel] = useState(false);
  const usage = useOnboardingUsage(step === 2 && !existingAgent && !personal.data?.creation && !create.isPending,
    step === 1 && !existingAgent && !personal.data?.creation, connectingModel || importingSoloModels);
  function modelConnected(id?:string) {
    setSetupReceipt(id && currentNodeId ? {nodeId:currentNodeId,id} : undefined);
    usage.milestone('model_ready')();
    if (addingGuardrailApi && preservedCli) {
      setStep2Tab('cli');
      setCliRuntime(preservedCli.runtime);
      setCliModel(preservedCli.model);
      setCliEffort(preservedCli.effort);
      setAddingGuardrailApi(false);
      setPreservedCli(null);
      setEditingModel(false);
      void cache.invalidateQueries({ queryKey: ['node-setup', user.id, currentNodeId] });
    }
    setViewStep(2);
  }
  function startAddGuardrailApi() {
    const rt = (cliRuntime ?? selectedCliEntry?.runtime) as Exclude<MainAgentRuntime, 'dsh'> | undefined;
    if (!rt) return;
    setPreservedCli({ runtime: rt, model: cliModel, effort: cliEffort });
    setAddingGuardrailApi(true);
    setStep2Tab('api');
    setViewStep(1);
  }
  function cancelAddGuardrailApi() {
    if (preservedCli) {
      setStep2Tab('cli');
      setCliRuntime(preservedCli.runtime);
      setCliModel(preservedCli.model);
      setCliEffort(preservedCli.effort);
    }
    setAddingGuardrailApi(false);
    setPreservedCli(null);
    setEditingModel(false);
    setViewStep(2);
  }
  const submitted = create.variables;
  const following = !!submitted && submitted.userId === user.id && (step === 2 || step === 3)
    && node?.status === 'online' && currentNodeId === submitted.input.node_id && personal.isSuccess && state.isSuccess;
  const matchesSubmission = (binding: PersonalAgentBinding, key: string | undefined) => !!submitted
    && binding.owner_id === user.owner_id && binding.node_id === submitted.input.node_id && key === submitted.input.request_key
    && (!submitted.bindingId || binding.binding_id === submitted.bindingId);
  const confirming = following && existingAgent?.status === 'pending'
    && matchesSubmission(existingAgent, personal.data?.creation?.request_key) && isPendingConfirmation(create.error);
  const active = create.data?.binding;
  const currentBindingMatches = !existingAgent || (existingAgent.binding_id === active?.binding_id
    && matchesSubmission(existingAgent, personal.data?.creation?.request_key ?? existingAgent.request_key));
  const chat = active?.status === 'active' && matchesSubmission(active, active.request_key) && currentBindingMatches
    ? active.conversation_id : undefined;
  const lastConfirmedRead = useRef<number>(0);
  const {mutate, reset} = create;
  useEffect(() => {
    if (!submitted) return;
    if (!following) {
      reset();
    } else if (chat) {
      navigate(`/chat/${chat}`);
    } else if (confirming && existingAgent && personal.dataUpdatedAt > lastConfirmedRead.current) {
      // Confirm once per fresh status poll. A pending confirmation waits for the next scheduled read.
      lastConfirmedRead.current = personal.dataUpdatedAt;
      mutate({...submitted, bindingId: existingAgent.binding_id, input: {...submitted.input, confirm_binding_id: existingAgent.binding_id}});
    }
  }, [submitted, following, confirming, existingAgent, personal.dataUpdatedAt, chat, mutate, reset, navigate]);
  useDesktopUnsavedForm(cliProxy?.phase === 'open' || editingModel || working || (step === 2 && !existingAgent));
  useEffect(() => { localStorage.setItem(draftKey, JSON.stringify({requestKey,nodeId:currentNodeId??'',name,nameTouched,ownerName,started,avatar,collaborationScope:scope,executionMode,mainRuntime:cliRuntime,cliModel,cliEffort})); }, [draftKey,requestKey,currentNodeId,name,nameTouched,ownerName,started,avatar,scope,executionMode,cliRuntime,cliModel,cliEffort]);
  const install = state.data?.install;
  const dualDesktopAware = hasDesktopInstallAwareness(install);
  const windows = !dualDesktopAware && platform === 'windows' && install?.windows_x64 !== undefined;
  const installAvailable = dualDesktopAware
    ? Boolean(install?.available || install?.windows_x64 || install?.desktop_darwin_arm64 || install?.desktop_win32_x64)
    : windows ? !!install?.windows_x64 : install?.available;
  function awaitWindowsBinding(opened: boolean) {
    setWindowsOpened(opened);
    setViewStep(0);
    localStorage.setItem(targetKey, '');
    setBindingTarget('');
  }
  const installPrompt = install ? text(
      `请帮我安装 Crewden 节点并连接 ${install.origin}。运行这个服务的安装器：\n${install.command}\n保留已有配置、凭据和工作文件；不要部署 IM 服务。安装后打开浏览器让我确认节点绑定，再回到网页完成模型和助手设置。不要向我索取账号密码、模型密钥或登录文件；不要改全局设置。`,
      `Install the Crewden node and connect it to ${install.origin}. Run the service installer:\n${install.command}\nPreserve existing configuration, credentials, and work files. Do not deploy an IM server. Open the browser for me to confirm this node, then return to the webpage for model and assistant setup. Do not request passwords, model keys, or login files, or change global settings.`,
    ) : '';
  async function copy() {
    if (!install?.available) return;
    const ok = await copyText(installMethod === 'manual' ? install.command : installPrompt);
    setCopied(ok);
    setCopyError(!ok);
  }
  const setupLink = `${window.location.origin}/onboarding`;
  const showWelcome = !soloMode && !started && bindingTarget === null && state.data !== undefined && state.data.nodes.length === 0 && personal.data !== undefined && !existingAgent;
  const createErrorCode = (create.error as { code?: string } | null)?.code;
  const modelReady = (step === 1 || step === 2 ? step2CanContinue : configured) && createErrorCode !== 'main_runtime_unavailable';
  const navSteps = soloMode
    ? [
        {
          label: text('连接模型', 'Connect model'),
          hint: text('本机 CLI 免配或接入 API', 'Local CLI or API service'),
          done: Boolean(node?.status === 'online' && setup.data !== undefined && modelReady),
        },
        {
          label: text('创建个人助手', 'Create personal assistant'),
          hint: text('定下称呼，开始对话', 'Set names and begin'),
          done: existingAgent?.status === 'active',
        },
      ]
    : [
        {
          label: text('连接节点', 'Connect node'),
          hint: text('助手工作的地方', 'A place for your assistant to work'),
          done: node?.status === 'online',
        },
        {
          label: text('连接模型', 'Connect model'),
          hint: text('接入你已有的模型服务', 'Use a model service you have'),
          done: Boolean(node?.status === 'online' && setup.data !== undefined && modelReady),
        },
        {
          label: text('创建个人助手', 'Create personal assistant'),
          hint: text('起个名字，开始合作', 'Give it a name and begin'),
          done: existingAgent?.status === 'active',
        },
      ];
  const activeNavIndex = soloMode ? Math.max(0, Math.min(step - 1, 1)) : Math.min(step, 2);
  const error = (message: string) => <p className="onboarding-error" role="alert">{message}</p>;
  const unavailableEngine = text('所选引擎已不可用。请返回上一步，重新连接或选择其他引擎。', 'The selected engine is unavailable. Go back to reconnect or choose another engine.');
  const createErrorMessage = createErrorCode === 'invalid_worker_policy' ? superWorkerRequirement(zh)
    : createErrorCode === 'main_runtime_unavailable' ? unavailableEngine : createErrorCode === 'node_offline'
    ? text(
        '所选节点当前离线，尚未发起创建。请确认节点在线后重试，已填名称与设置已保留。',
        'Your selected node is offline, so creation has not started yet. Reconnect your node and retry; your name and settings are preserved.',
      )
    : createErrorCode === 'node_capabilities_timeout' || createErrorCode === 'node_capabilities_unavailable'
      ? text(
          '读取节点运行环境与模型能力超时或暂不可用，尚未写入助手记录。请稍候重试，已填信息已保留。',
          'Reading your node runtime capabilities timed out or is temporarily unavailable. Wait a moment and retry; your draft is preserved.',
        )
      : text(
          '节点尚未确认创建结果。名称已保留，重试会核对同一助手。',
          'Your node has not confirmed creation. Your name is preserved; retry checks the same assistant.',
        );
  const next = (index: number, disabled = false) => <button type="button" className="onboarding-primary" disabled={disabled} onClick={() => step === 1 ? modelConnected() : setViewStep(index)}>{text('继续', 'Continue')}</button>;
  const step1RightAction = activeStep2Tab === 'api' && editingModel
    ? (step2PrimaryAction ? <button type="submit" form={step2PrimaryAction.formId} className="onboarding-primary" disabled={step2PrimaryAction.disabled}>{step2PrimaryAction.label}</button> : null)
    : (!soloMode || activeStep2Tab === 'cli' || step2CanContinue ? next(2, !step2CanContinue || working || node?.status !== 'online') : null);
  const showStep1Footer = !soloMode || Boolean(step1RightAction);
  return <div className={`onboarding-screen product-entry${soloMode ? ' onboarding-screen--solo' : ''}`}>
    <ProductHeader
      page="setup"
      accountName={soloMode ? undefined : user.display_name}
      headerAction={isDesktopClient() ? (
        <button
          type="button"
          className="desktop-btn compact"
          data-testid={soloMode ? "onboarding-connect-team-btn" : "onboarding-switch-workspace-btn"}
          onClick={() => setSwitchDialogOpen(true)}
        >
          {soloMode ? text('加入团队', 'Join a team') : text('切换团队', 'Switch crew')}
        </button>
      ) : undefined}
    />
    <DesktopWorkspaceSwitchDialog open={switchDialogOpen} onClose={() => setSwitchDialogOpen(false)} />
    {showWelcome ? <OnboardingWelcome name={user.display_name} onStart={() => setStarted(true)} /> : <main className="onboarding-main"><div className="onboarding-layout"><aside><div className="onboarding-intro"><span>{soloMode ? text('✦ 2 步开箱', '✦ 2-step setup') : text('首次设置', 'Getting started')}<span className="onboarding-mobile-step">{text(`步骤 ${activeNavIndex + 1} / ${navSteps.length}`, `Step ${activeNavIndex + 1} of ${navSteps.length}`)}</span></span><h1>{text('一起把助手\n准备好。', 'Get your\nassistant ready.')}</h1><p>{soloMode ? text('连上模型、定好称呼，马上在这台电脑开聊。', 'Connect a model, pick a name, and start chatting right on this computer.') : text('完成这三步，开始和你的长期个人助手对话。', 'Three steps to your first conversation with a long-term personal assistant.')}</p></div>
      <ol className="onboarding-steps">{navSteps.map((item, i) => <li key={item.label} aria-current={i === activeNavIndex ? 'step' : undefined} className={i === activeNavIndex ? 'active' : item.done ? 'done' : ''}><span>{item.done ? '✓' : soloMode ? `0${i + 1}` : i + 1}</span><div><strong>{item.label}</strong><small>{item.hint}</small></div></li>)}</ol>
      {soloMode && (
        <div className="onboarding-companion-sticker" aria-hidden="true">
          <div className="onboarding-companion-avatar">
            <AvatarPreview value={avatar} size={42} />
          </div>
          <div className="onboarding-companion-meta">
            <strong>{name.trim() || text('小助理', 'My assistant')}</strong>
            <span>{modelReady ? text('● 模型已就绪', '● Model ready') : text('○ 等待接通模型', '○ Waiting for model')}</span>
          </div>
        </div>
      )}
      {!soloMode && <p className="onboarding-note">{text('助手在连接的节点上执行任务、保存工作文件。执行时需要保持节点在线。', 'Your assistant runs tasks and saves work files on the connected node. Keep it online while work runs.')}<br /><br />{text('已完成的设置会保留，随时可以回来继续。', 'Completed setup is saved. Come back whenever you are ready.')}</p>}{!soloMode && state.data !== undefined && state.data.nodes.length === 0 && bindingTarget === null && !existingAgent && <button className="onboarding-intro-return" onClick={() => setStarted(false)}>{text('重新查看使用介绍', 'Review the introduction')}</button>}<Link className="onboarding-skip" to="/chat" state={{ skipOnboarding: true }}>{soloMode ? text('先跳过，进入工作台', 'Skip for now, open workspace') : <>{text('稍后继续，返回团队', 'Continue later, open your crew')} <span aria-hidden="true">↗</span></>}</Link></aside>
        <section ref={setSetupCard} className="onboarding-card" aria-live="polite">
          {state.isPending ? <div className="onboarding-card-body"><p>{text('正在准备你的团队…', 'Loading your crew…')}</p></div> : !state.data && state.error ? <div className="onboarding-card-body">{error(text('暂时无法读取设置进度。你的数据仍会保留。', 'Setup progress could not be loaded. Your data is preserved.'))}<button className="onboarding-secondary" onClick={() => void state.refetch()}>{text('重试', 'Retry')}</button></div> : <>
          <div className="onboarding-card-body">
          {state.isError && state.data && <div className="onboarding-error" role="status"><p>{text('暂时无法刷新设置进度，已填写的内容会保留。', 'Could not refresh setup progress. Your input is preserved.')}</p><button type="button" className="onboarding-link" onClick={() => void state.refetch()}>{text('重试', 'Retry')}</button></div>}
          {personal.isError && <div className="onboarding-error" role="alert"><p>{text('暂时无法确认个人助手状态，已填写的内容会保留。', 'We couldn’t check your personal assistant. Your input is preserved.')}</p><button className="onboarding-link" onClick={() => void personal.refetch()}>{text('重新检查助手状态', 'Retry assistant status')}</button></div>}
          {step === 0 && <><span className="onboarding-card-eyebrow">{text('第一步 · 工作环境', 'Your node')}</span><h2>{text('连接你的工作节点', 'Connect your node')}</h2><p className="onboarding-sub">{text('安装并启动 Crewden 节点，让助手可以执行任务、处理文件。', 'Install and start a Crewden node where your assistant will run tasks and work with files.')}</p>

            {phoneHandoff && <div className="onboarding-handoff"><strong>{text('正在用手机？到电脑上继续', 'On your phone? Continue on a computer')}</strong><p>{text('在工作电脑上打开此链接，登录同一账号即可接着设置。', 'Open this link on your work computer and sign in to the same account to continue.')}</p><div><input aria-label={text('电脑端设置链接', 'Computer setup link')} value={setupLink} readOnly /><button className="onboarding-secondary" onClick={async () => { const ok = await copyText(setupLink); setLinkCopied(ok); setLinkCopyError(!ok); }}>{linkCopied ? text('已复制', 'Copied') : text('复制链接', 'Copy link')}</button></div>{linkCopyError && <p role="alert">{text('请选中上方链接手动复制。', 'Select and copy the link above.')}</p>}</div>}
            {phoneHandoff && <button className="onboarding-install-toggle" aria-expanded={installExpanded} onClick={() => setInstallExpanded(!installExpanded)}>{text('查看电脑上的安装步骤', 'View computer installation steps')} <span aria-hidden="true">{installExpanded ? '−' : '+'}</span></button>}
            {(!phoneHandoff || installExpanded) && <div className="onboarding-install-content">
            {isDesktopClient() ? (
              <DesktopNodeOnboardingBanner
                inline
                onConnected={(connectedId) => {
                  localStorage.setItem(targetKey, connectedId);
                  setNodeId(connectedId);
                  setBindingTarget(connectedId);
                  setExplicitBindingTarget(true);
                  void state.refetch();
                }}
              />
            ) : dualDesktopAware && install ? (
              <DesktopDualInstallPicker
                install={install}
                onRecheck={() => void state.refetch()}
                onStartDesktopOrWindows={awaitWindowsBinding}
                onSelectionChange={setPickerSelection}
                renderUnixHeadless={(targetOs: UnixTargetOs = 'any') => {
                  const unixAvailable = isUnixHeadlessAvailableForOs(install, targetOs);
                  const supportedPlatforms = publishedHeadlessPlatformsForOs(install, targetOs);
                  return (
                  <>
                    {unixAvailable && <div className="onboarding-install-tabs" role="group" aria-label={text('安装方式', 'Installation method')}>{(['manual', 'agent'] as const).map(method => <button key={method} onClick={() => { setInstallMethod(method); setCopied(false); setCopyError(false); }} aria-pressed={installMethod === method}>{method === 'manual' ? text('在终端安装', 'Use a terminal') : text('交给本地 Agent', 'Use a local agent')}</button>)}</div>}
                    {unixAvailable ? <>
                      {install.headless_unix && supportedPlatforms.length > 0 && (
                        <p className="onboarding-platforms">
                          {text('当前支持：', 'Supported: ')}
                          {formatHeadlessPlatforms(supportedPlatforms, zh)}
                        </p>
                      )}
                      <ol className="onboarding-install-steps"><li><span>1</span>{installMethod === 'manual' ? text('复制命令，在节点的终端粘贴运行。', 'Copy the command and run it in your node’s terminal.') : text('复制说明，发给节点上的 Codex、Claude Code 等。', 'Copy the instructions into Codex, Claude Code, or another local agent.')}</li><li><span>2</span>{text('安装后，在打开的网页中确认绑定此节点。', 'After installation, confirm the node in the browser that opens.')}</li><li><span>3</span>{text('回到这里，节点连接成功后即可继续。', 'Return here to continue once your node connects.')}</li></ol>
                      <div className="onboarding-instructions"><div className="onboarding-command-header"><span aria-hidden="true"><i /><i /><i /></span>{installMethod === 'manual' ? text('终端命令', 'Terminal command') : text('给本地 Agent 的说明', 'Instructions for your local agent')}</div>{installMethod === 'manual' ? <code>{install.command}</code> : <details open={copyError || undefined}><summary>{text('查看完整安装说明', 'View installation instructions')}</summary><code>{installPrompt}</code></details>}</div>
                      <button className="onboarding-primary onboarding-copy" onClick={() => void copy()}>{copied ? text('已复制，请到节点上继续', 'Copied. Continue on your node.') : installMethod === 'agent' ? text('复制安装说明', 'Copy agent instructions') : text('复制安装命令', 'Copy install command')}{copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}</button>
                      {copyError && error(text('无法自动复制，请选中上方内容手动复制。', 'Clipboard is unavailable. Select and copy the text above.'))}
                    </> : <div className="onboarding-unavailable" role="status"><strong>{text('安装包暂不可用', 'The installer is not available yet')}</strong><p>{describeUnixUnavailableReason(install, targetOs, zh)}</p><button className="onboarding-secondary" onClick={() => void state.refetch()}>{text('重新检查', 'Check again')}</button></div>}
                  </>
                  );
                }}
              />
            ) : (
              <>
            {install?.windows_x64 === undefined && <p className="onboarding-platforms">macOS <span>·</span> Linux <span>·</span> Windows (WSL)</p>}
            {install?.windows_x64 !== undefined && <InstallPlatformPicker value={platform} onChange={value => {
              setPlatform(value);
              if (bindingTarget === '' && value === 'unix') { localStorage.removeItem(targetKey); setBindingTarget(null); }
            }}/>}
            {windows ? node?.status === 'online' ? <p>{t('computers.windows.online')}</p> :
              <WindowsInstallPanel materials={install?.windows_x64} onStart={awaitWindowsBinding} onRecheck={() => void state.refetch()}/>
              : <>
            {install?.available && <div className="onboarding-install-tabs" role="group" aria-label={text('安装方式', 'Installation method')}>{(['manual', 'agent'] as const).map(method => <button key={method} onClick={() => { setInstallMethod(method); setCopied(false); setCopyError(false); }} aria-pressed={installMethod === method}>{method === 'manual' ? text('在终端安装', 'Use a terminal') : text('交给本地 Agent', 'Use a local agent')}</button>)}</div>}
            {install?.available ? <>
              <ol className="onboarding-install-steps"><li><span>1</span>{installMethod === 'manual' ? text('复制命令，在节点的终端粘贴运行。', 'Copy the command and run it in your node’s terminal.') : text('复制说明，发给节点上的 Codex、Claude Code 等。', 'Copy the instructions into Codex, Claude Code, or another local agent.')}</li><li><span>2</span>{text('安装后，在打开的网页中确认绑定此节点。', 'After installation, confirm the node in the browser that opens.')}</li><li><span>3</span>{text('回到这里，节点连接成功后即可继续。', 'Return here to continue once your node connects.')}</li></ol>
              <div className="onboarding-instructions"><div className="onboarding-command-header"><span aria-hidden="true"><i /><i /><i /></span>{installMethod === 'manual' ? text('终端命令', 'Terminal command') : text('给本地 Agent 的说明', 'Instructions for your local agent')}</div>{installMethod === 'manual' ? <code>{install.command}</code> : <details open={copyError || undefined}><summary>{text('查看完整安装说明', 'View installation instructions')}</summary><code>{installPrompt}</code></details>}</div>
              <button className="onboarding-primary onboarding-copy" onClick={() => void copy()}>{copied ? text('已复制，请到节点上继续', 'Copied. Continue on your node.') : installMethod === 'agent' ? text('复制安装说明', 'Copy agent instructions') : text('复制安装命令', 'Copy install command')}{copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}</button>
              {copyError && error(text('无法自动复制，请选中上方内容手动复制。', 'Clipboard is unavailable. Select and copy the text above.'))}
            </> : <div className="onboarding-unavailable" role="status"><strong>{text('安装包暂不可用', 'The installer is not available yet')}</strong><p>{text('当前服务尚未提供节点安装包。你的账号已就绪，可以稍后回来继续。', 'This service has not published a node installer. Your account is ready; you can return and continue later.')}</p><button className="onboarding-secondary" onClick={() => void state.refetch()}>{text('重新检查', 'Check again')}</button></div>}
            </>}
              </>
            )}
            </div>}
            {state.data && state.data.nodes.length > (bindingTarget === '' ? 0 : 1) && <label>
              {bindingTarget === '' ? text('选择你刚刚确认的节点', 'Choose the node you just confirmed') : text('选择节点', 'Choose node')}
              <select value={currentNodeId ?? ''} onChange={e => {
                const selected = e.target.value;
                localStorage.setItem(targetKey, selected);
                setNodeId(selected);
                setBindingTarget(selected);
                setExplicitBindingTarget(true);
              }}>
                {!currentNodeId && <option value="" disabled>{text('选择节点', 'Choose node')}</option>}
                {state.data.nodes.map(n => <option key={n.node_id} value={n.node_id}>{formatNodeOptionLabel(n, state.data!.nodes, t)}</option>)}
              </select>
            </label>}
            {installAvailable || node ? <p className={`onboarding-status ${node?.status === 'online' ? 'ok' : ''}`} role="status"><span />{node ? `${node.alias || node.node_name} · ${node.status === 'online' ? text('已连接', 'Connected') : text('暂时离线', 'Offline')}` : windows && windowsOpened ? t('computers.windows.waiting') : text('等待节点连接，连接后会自动更新', 'Waiting for your node. This updates when it connects.')}</p> : null}
            {(() => {
              const effectiveEntry = pickerSelection.os === 'linux' ? 'headless' : pickerSelection.entry;
              const showingUnixCommand = dualDesktopAware && install
                ? effectiveEntry === 'headless' && pickerSelection.os !== 'windows' && isUnixHeadlessAvailableForOs(install, pickerSelection.os === 'macos' ? 'macos' : 'linux')
                : !windows && Boolean(install?.available);
              const showingDesktopDownload = dualDesktopAware && install
                ? effectiveEntry === 'desktop' && Boolean(pickerSelection.os === 'macos' ? install.desktop_darwin_arm64 : pickerSelection.os === 'windows' ? install.desktop_win32_x64 : null)
                : false;
              if (node?.status === 'online' || !node) return null;
              if (showingUnixCommand) {
                return <p className="onboarding-detail">{text('在该节点重跑上方命令即可恢复。已有身份、配置和文件会保留。', 'Run the command on that node again to reconnect. Your identity, settings, and files are preserved.')}</p>;
              }
              if (showingDesktopDownload) {
                return <p className="onboarding-detail">{text('在该电脑打开 Crewden Desktop 即可恢复连接。已有身份、配置和文件会保留。', 'Open Crewden Desktop on that computer to reconnect. Your identity, settings, and files are preserved.')}</p>;
              }
              return null;
            })()}
          </>}
          {step === 1 && <><span className="onboarding-card-eyebrow">{soloMode ? text('第一步 · 模型连接', 'Model connection') : text('第二步 · 模型连接', 'Model connection')}</span><h2>{addingGuardrailApi ? text('配置轻量模型 API 开启安全把关', 'Add a lightweight model API for safety review') : text('给助手接通一个模型', 'Connect a model')}</h2>{!addingGuardrailApi && <p className="onboarding-sub">{text('本机工具（如 Codex / Claude Code）和模型 API 可以同时配、互不冲突：任选一种就能直接开始，之后也可以随时补充另一种。', 'Local tools (like Codex / Claude Code) and model APIs work together—pick either to start, and add the other anytime.')}</p>}
            {addingGuardrailApi && (
              <div className="desktop-server-callout" style={{ marginBottom: 14, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }} data-testid="onboarding-guardrail-api-banner">
                <span>
                  {text(
                    `完成后会自动回到创建页，继续使用「${cliRuntimeName(preservedCli?.runtime ?? 'codex', mainRuntimes.find(m => m.runtime === preservedCli?.runtime))}」，并开启 AI 隐私与安全把关。`,
                    `Once saved, you’ll return to setup with "${cliRuntimeName(preservedCli?.runtime ?? 'codex', mainRuntimes.find(m => m.runtime === preservedCli?.runtime))}" selected and AI safety review enabled.`,
                  )}
                </span>
                <button type="button" className="onboarding-link" data-testid="onboarding-guardrail-cancel-btn" onClick={cancelAddGuardrailApi}>
                  {text('取消并返回创建页', 'Cancel & return')}
                </button>
              </div>
            )}
            {canReuseSoloModels && (
              <div className="desktop-server-callout" style={{ marginBottom: 16 }} data-testid="onboarding-solo-models-banner">
                <strong>{text('检测到本机团队已配置模型服务（无需重新填写 API Key）', 'Model services found in your local crew (no need to re-enter API keys)')}</strong>
                <p style={{ margin: '4px 0 10px', fontSize: 12.5, color: 'var(--im-text-muted)' }}>
                  {readySoloServices.map(s => s.display_name).join(' · ')}
                </p>
                <button
                  type="button"
                  className="desktop-btn primary compact"
                  data-testid="onboarding-import-solo-models-btn"
                  disabled={importingSoloModels}
                  onClick={() => void handleReuseSoloModels()}
                >
                  {importingSoloModels ? text('正在导入模型服务…', 'Importing models…') : text('一键复用本机团队模型服务', 'Reuse local crew models')}
                </button>
                {soloImportError && <p className="onboarding-error" role="alert" style={{ marginTop: 8 }}>{soloImportError}</p>}
              </div>
            )}
            {!soloMode && node?.status === 'online' ? <p className="onboarding-connected-computer"><span aria-hidden="true">✓</span> {node.alias || node.node_name}</p> : soloMode && node?.status !== 'online' && !cliProxy ? <p className="onboarding-detail" role="status">{text('正在准备本机节点的运行环境…', 'Preparing local node runtime…')}</p> : null}
            {!addingGuardrailApi && <div className="onboarding-runtime-tabs" role="tablist" aria-label={text('模型接入方式', 'Model connection mode')} data-testid="onboarding-step2-tabs">
              <button
                type="button"
                role="tab"
                data-testid="onboarding-tab-cli"
                aria-selected={activeStep2Tab === 'cli'}
                onClick={() => { setStep2Tab('cli'); setEditingModel(false); }}
              >
                {text('使用本机 CLI (免 API)', 'Local CLI (No API)')}
                {hasReadyCli && cliStatusCurrent && <span className="onboarding-tab-badge">{readyCliRuntimes.length}</span>}
              </button>
              <button
                type="button"
                role="tab"
                data-testid="onboarding-tab-api"
                disabled={cliChecking}
                aria-selected={activeStep2Tab === 'api'}
                onClick={() => { setCliProxy(null); setStep2Tab('api'); }}
              >
                {text('配置 LLM API 服务商', 'Configure LLM API')}
              </button>
            </div>}
            {activeStep2Tab === 'cli' ? (
              <div className="onboarding-cli-panel" data-testid="onboarding-cli-panel">
                {node && cliProxy?.phase === 'open' && <ModelProxyDialog
                  node={node}
                  container={isDesktopClient() ? setupCard : null}
                  onClose={() => setCliProxy(null)}
                  restoreFocus={() => cliProxyTrigger.current?.focus()}
                  onSaved={() => {
                    // Desktop network proxy hot-applies without restarting the local node; immediately re-probe local CLIs.
                    setCliProxy({ nodeId: node.node_id, phase: 'checking' });
                    checkCli(node.node_id);
                    void cache.invalidateQueries({ queryKey: ['desktop', 'network-proxy'] });
                    void cache.invalidateQueries({ queryKey: ['desktop', 'local-node', user.id] });
                  }}
                />}
                <div className="onboarding-cli-header">
                  <span>{text('本机工具', 'Local tools')}</span>
                  <div className="onboarding-cli-header-actions">
                    <button
                      type="button"
                      className="onboarding-cli-refresh"
                      data-testid="onboarding-add-acp-btn"
                      disabled={!currentNodeId || node?.status !== 'online' || saveAcpWorker.isPending || cliChecking}
                      onClick={() => {
                        setAcpModalError(null);
                        setEditingAcp(null);
                        setAcpModalOpen(true);
                      }}
                    >
                      <Plus size={13} aria-hidden="true" />
                      {text('添加自定义 ACP 引擎', 'Add custom ACP engine')}
                    </button>
                    <button
                      type="button"
                      className="onboarding-cli-refresh"
                      data-testid="onboarding-cli-refresh"
                      disabled={cliChecking || node?.status !== 'online'}
                      onClick={() => checkCli(currentNodeId!)}
                    >
                      <RefreshCw size={13} className={refreshCli.isPending ? 'animate-spin' : ''} aria-hidden="true" />
                      {refreshCli.isPending ? text('检测中…', 'Checking…') : text('刷新检测', 'Refresh')}
                    </button>
                  </div>
                </div>
                {cliWaiting ? <div role="status" className="onboarding-cli-guide">
                  <span>{text('代理已保存，正在重新连接…', 'Proxy saved. Reconnecting…')}</span>
                  <button type="button" className="onboarding-link" onClick={() => {
                    void state.refetch();
                    if (node?.status === 'online') void setup.refetch();
                  }}>{text('重新检查连接', 'Check connection again')}</button>
                </div> : <div className="onboarding-cli-guide" role={cliRefreshError ? 'alert' : 'status'}>
                  <span>{cliChecking ? text('正在检测本机工具…', 'Checking local tools…')
                    : cliRefreshError || cliGuide}</span>
                  {node && <button type="button" className="onboarding-link" aria-haspopup="dialog"
                    ref={cliProxyTrigger} disabled={cliChecking || saveAcpWorker.isPending}
                    onClick={() => {
                      setViewStep(1);
                      setStep2Tab('cli');
                      setCliProxy({nodeId:node.node_id, phase:'open'});
                    }}>{text('配置网络代理', 'Configure network proxy')}</button>}
                </div>}
                {mainRuntimes.length > 0 ? (
                  <>
                    <div className="onboarding-cli-list" role="radiogroup" aria-label={text('选择本机 CLI 或自定义 ACP 引擎', 'Choose local CLI or custom ACP engine')}>
                      {externalRuntimeOrder.map(rt => {
                        const entry = mainRuntimes.find(item => item.runtime === rt);
                        const ready = entry?.ready_for_main === true;
                        const selected = selectedCliEntry?.runtime === rt;
                        const isCustom = isCustomAcpWorkerRuntime(rt);
                        const quiet = hasReadyCli && !ready && !isCustom && cliRuntime !== rt
                          && (entry?.available === false || entry?.unready_reason === 'not_logged_in' || entry?.auth_status === 'unauthenticated');
                        const statusText = ready && !cliStatusCurrent
                          ? (cliChecking ? text('检测中…', 'Checking…') : text('待重新检测', 'Check again'))
                          : ready
                          ? (isCustom ? text('自定义 ACP · 就绪', 'Custom ACP · Ready') : text('已登录 · 就绪', 'Signed in · Ready'))
                          : entry?.unready_reason === 'acp_handshake_failed' || entry?.unready_reason === 'auth_probe_failed'
                            ? text('检测未通过', 'Check unsuccessful')
                            : entry?.unready_reason === 'not_logged_in' || entry?.auth_status === 'unauthenticated'
                              ? text('已安装 · 未登录', 'Installed · Sign in required')
                              : entry && entry.available === false
                                ? (isCustom ? text('未找到命令', 'Command not found') : text('未安装', 'Not installed'))
                                : text('未就绪', 'Not ready');
                        return (
                          <div key={rt} className="onboarding-cli-card">
                          <button
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            disabled={!ready || !cliStatusCurrent}
                            data-testid={`onboarding-cli-option-${rt}`}
                            className={`onboarding-cli-item${selected ? ' selected' : ''}${ready ? ' ready' : ''}`}
                            onClick={() => {
                              setCliRuntime(rt);
                              setCliModel('');
                              setCliEffort('');
                            }}
                          >
                            <span className={`onboarding-cli-dot ${ready && cliStatusCurrent ? 'ready' : entry?.available ? 'warn' : 'off'}`} aria-hidden="true" />
                            <span className="onboarding-cli-item-main">
                              <strong>
                                <span className="onboarding-cli-name">{cliRuntimeName(rt, entry)}</span>
                                {isCustom && <span className="onboarding-cli-tag">ACP</span>}
                              </strong>
                              <small title={quiet ? statusText : undefined}>{quiet ? text('未就绪', 'Not ready') : statusText}</small>
                            </span>
                            {selected && cliStatusCurrent && <Check size={15} aria-hidden="true" />}
                          </button>
                          {!ready && isCustom && entry?.detail && <p className="onboarding-cli-detail">{entry.detail}</p>}
                          {isCustom && <div className="onboarding-cli-actions">
                            {isCustom && <button type="button" className="onboarding-link"
                              aria-label={text(`编辑 ${cliRuntimeName(rt, entry)}`, `Edit ${cliRuntimeName(rt, entry)}`)}
                              disabled={node?.status !== 'online' || saveAcpWorker.isPending || cliChecking}
                              onClick={() => { setEditingAcp(entry!); setAcpModalError(null); setAcpModalOpen(true); }}>
                              {text('编辑', 'Edit')}
                            </button>}
                            {!ready && <button type="button" className="onboarding-link"
                              aria-label={text(`重新检测 ${cliRuntimeName(rt, entry)}`, `Retry ${cliRuntimeName(rt, entry)}`)}
                              disabled={node?.status !== 'online' || cliChecking || saveAcpWorker.isPending}
                              onClick={() => checkCli(currentNodeId!)}>
                              {refreshCli.isPending ? text('检测中…', 'Checking…') : text('重新检测', 'Retry')}
                            </button>}
                          </div>}
                          </div>
                        );
                      })}
                    </div>
                    {selectedCliEntry && (
                      <div className="onboarding-cli-model-row">
                        <div>
                          <label htmlFor="onboarding-cli-model">{text('模型', 'Model')}</label>
                          <select
                            disabled={cliChecking}
                            id="onboarding-cli-model"
                            value={cliModel}
                            onChange={(e) => { setCliModel(e.target.value); setCliEffort(''); }}
                          >
                            <option value="">
                              {selectedCliEntry.default_model
                                ? text(`跟随引擎默认（${selectedCliEntry.default_model}）`, `Engine default (${selectedCliEntry.default_model})`)
                                : text('跟随引擎默认', 'Engine default')}
                            </option>
                            {selectedCliEntry.models.map(m => (
                              <option key={m.id} value={m.id}>{m.display_name || m.id}</option>
                            ))}
                          </select>
                        </div>
                        {selectedCliEfforts.length > 0 && (
                          <div>
                            <label htmlFor="onboarding-cli-effort">{text('推理强度', 'Reasoning effort')}</label>
                            <select
                              disabled={cliChecking}
                              id="onboarding-cli-effort"
                              value={cliEffort}
                              onChange={(e) => setCliEffort(e.target.value)}
                            >
                              <option value="">{text('跟随默认', 'Default')}</option>
                              {selectedCliEfforts.map(level => (
                                <option key={level} value={level}>{level}</option>
                              ))}
                            </select>
                          </div>
                        )}
                      </div>
                    )}
                    {(!hasReadyCli && (needsLogin || cliMissing)) && <p className="onboarding-detail">
                      {cliMissing
                        ? text('请先安装想用的工具，在终端登录后点击「刷新检测」。', 'Install the tool you want, sign in from the terminal, then refresh.')
                        : text('未登录的工具，请在终端登录后点击「刷新检测」。', 'For tools that require sign-in, sign in from your terminal and refresh.')}
                    </p>}
                  </>
                ) : (
                  <div className="onboarding-dual-empty" data-testid="onboarding-dual-empty">
                    <div className="onboarding-dual-empty-col">
                      <strong>{text('方式一：登录本机 CLI 或接入自定义 ACP', 'Option 1: Local CLI or custom ACP')}</strong>
                      <p>{text('在终端登录 Codex、Claude Code 或 Antigravity 后点击「刷新检测」，或直接添加任意兼容 ACP v1 协议的本地引擎。', 'Sign in to Codex, Claude Code, or Antigravity in your terminal and click Refresh, or add any local ACP v1 compatible engine.')}</p>
                      <div className="onboarding-cli-header-actions">
                        <button
                          type="button"
                          className="onboarding-secondary"
                          disabled={cliChecking || node?.status !== 'online'}
                          onClick={() => checkCli(currentNodeId!)}
                        >
                          {refreshCli.isPending ? text('检测中…', 'Checking…') : text('刷新检测', 'Refresh')}
                        </button>
                        <button
                          type="button"
                          className="onboarding-secondary"
                          disabled={!currentNodeId || node?.status !== 'online' || saveAcpWorker.isPending || cliChecking}
                          onClick={() => {
                            setAcpModalError(null);
                            setEditingAcp(null);
                            setAcpModalOpen(true);
                          }}
                        >
                          {text('添加自定义 ACP 引擎', 'Add custom ACP engine')}
                        </button>
                      </div>
                    </div>
                    <div className="onboarding-dual-empty-col">
                      <strong>{text('方式二：配置 LLM API', 'Option 2: Configure LLM API')}</strong>
                      <p>{text('如果你已有 OpenAI、Anthropic、DeepSeek 等 API Key，可直接切换到 API 服务商页签配置。', 'If you have an OpenAI, Anthropic, DeepSeek, or compatible API key, switch to the LLM API tab.')}</p>
                      <button
                        type="button"
                        className="onboarding-secondary"
                        disabled={cliChecking}
                        onClick={() => { setCliProxy(null); setStep2Tab('api'); }}
                      >
                        {text('前往配置 LLM API →', 'Configure LLM API →')}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              node && <ModelServicesPanel key={node.node_id} node={node} initialAdd proxyContainer={isDesktopClient() ? setupCard : null} formId="onboarding-model-form" onPrimaryActionChange={setStep2PrimaryAction} onEditingChange={setEditingModel} onConnectionBusy={setConnectingModel} onConnected={modelConnected} />
            )}
          </>}
          {step === 2 && <><span className="onboarding-card-eyebrow">{soloMode ? text('第二步 · 认识彼此', 'Meet your assistant') : text('第三步 · 认识你的助手', 'Meet your assistant')}</span><h2>{text('给你的个人助手起个名字', 'Name your personal assistant')}</h2><p className="onboarding-sub">{text('它会成为你的长期协作伙伴。名字随时可以修改，先选一个你喜欢的称呼。','This is the start of a long-term working relationship. Pick a name you like; you can change it later.')}</p>
            <div className="onboarding-identity-preview"><AvatarPreview value={avatar} size={44} /><div><strong>{name.trim() || text('你的个人助手', 'Your personal assistant')}</strong><small>{text('为你服务的长期助手', 'Your long-term personal assistant')}</small></div></div>
            <div className="onboarding-step3-grid">
              <div className="onboarding-name-field">
                <label htmlFor="onboarding-name">{text('给助手起个名字', 'Name your assistant')}</label>
                <input id="onboarding-name" value={name} onChange={e => { setNameTouched(true); setName(e.target.value); }} maxLength={80} />
              </div>
              {soloMode && (
                <div className="onboarding-name-field">
                  <label htmlFor="onboarding-owner-name">{text('怎么称呼你', 'How should it call you?')}</label>
                  <input
                    id="onboarding-owner-name"
                    value={ownerName}
                    placeholder={text('你的名字或昵称', 'Your name or nickname')}
                    onChange={e => setOwnerName(e.target.value)}
                    maxLength={80}
                  />
                </div>
              )}
              {!isSoloPersonalOnly && (
                <div className="onboarding-scope-field">
                  <span className="onboarding-scope-label">{text('协作范围', 'Collaboration scope')}</span>
                  <div className="onboarding-scope-segment" role="group" aria-label={text('协作范围', 'Collaboration scope')}>
                    {(['team', 'owner_only'] as const).map(option => <button key={option} type="button" aria-pressed={scope === option} disabled={create.isPending} onClick={() => setScope(option)}>
                      {option === 'team' ? text('团队公开', 'Team public') : text('私有（仅自己与名下助手）', 'Private (you & your assistants)')}
                    </button>)}
                  </div>
                  <p className="onboarding-scope-help">{scope === 'owner_only'
                    ? text('对团队同事隐藏且不对外发言；仍静默观察你允许查看的聊天。', 'Hidden from teammates and never messages externally; still silently observes allowed chats.')
                    : text('团队同事可见并可发起协作；创建后随时可在设置中调整。', 'Visible to teammates for collaboration; change anytime in settings.')}</p>
                  <PersonalAgentPrivacyNote
                    onboarding
                    runtime={effectiveMainRuntime}
                    privateScope={scope === 'owner_only'}
                    soloMode={isSoloPersonalOnly}
                    guardrail={setup.data?.guardrail}
                    nodeId={currentNodeId}
                    onConfigureGuardrailApi={effectiveMainRuntime !== 'dsh' && !setup.data?.guardrail?.enabled ? startAddGuardrailApi : undefined}
                    onSwitchToPrivate={!create.isPending ? () => setScope('owner_only') : undefined}
                  />
                </div>
              )}
            </div>
            <AvatarPicker personal value={avatar} onChange={setAvatar} disabled={create.isPending} />
            <div className="onboarding-ready-summary">
              {!soloMode && <span>✓ {node?.alias || node?.node_name}</span>}
              <span>
                {modelReady && !setup.isError ? '✓ ' : ''}
                {effectiveMainRuntime !== 'dsh'
                  ? `${cliRuntimeName(effectiveMainRuntime, selectedCliEntry)}${cliModel ? ` · ${cliModel}` : selectedCliEntry?.default_model ? ` · ${selectedCliEntry.default_model}` : ''}`
                  : api.field || text('等待模型确认', 'Waiting for model confirmation')}
              </span>
            </div>
            <ExecutionModeField quickSetup value={executionMode} onChange={mode => {
              if (createErrorCode === 'invalid_worker_policy') create.reset();
              setExecutionMode(mode);
            }} disabled={working}/>
            {!soloMode && <details className="onboarding-privacy"><summary>{text('它可以看到什么？', 'What can your assistant see?')}</summary><p>{text('助手可按需查询你有权查看的已参与聊天，相关资料由你配置的模型处理。你随时可以排除聊天；助手看过不代表你已读。','Your assistant can look up conversations you participated in and can still access. Your configured model processes relevant information. Exclude chats anytime; your assistant does not mark messages read for you.')}</p></details>}
            <p className="onboarding-detail">{text('创建后进入你与助手的私人对话，由你发送第一条消息。', 'Creation opens your private assistant conversation. You choose the first message to send.')}</p>
            {!create.error && modelReady && <RuntimeFeedback check={check} intent="create"
              target={runtimeLabel({main_runtime:effectiveMainRuntime,default_model:effectiveMainRuntime === 'dsh' ? api.model : cliModel},mainRuntimes,setup.data?.default_model)}/>}
            {create.error && error(createErrorMessage)}
            {!create.error && setup.isSuccess && !modelReady && !cliChecking && error(unavailableEngine)}
            {node?.status !== 'online' && error(text('节点暂时离线，重新上线后即可继续。', 'Your node is offline. Continue when it reconnects.'))}
            {personal.isPending && <p role="status" className="onboarding-detail">{text('正在确认个人助手状态…', 'Checking your personal assistant…')}</p>}
            {setup.isError && <div className="onboarding-error" role="alert"><p>{text('暂时无法确认模型连接，请重新检查。', 'We couldn’t confirm the model connection. Please check again.')}</p><button className="onboarding-link" onClick={() => void setup.refetch()}>{text('重新检查模型', 'Check model again')}</button></div>}
          </>}
          {step === 3 && personal.data?.creation && existingAgent?.node_id !== node?.node_id &&
            <RuntimeFeedback check={check} intent="create" target={runtimeLabel({main_runtime:effectiveMainRuntime,default_model:effectiveMainRuntime === 'dsh' ? api.model : cliModel},mainRuntimes,setup.data?.default_model)}/>}
          {step === 3 && <>{create.isError && !confirming && error(createErrorMessage)}<span className="onboarding-chip">{text('我的个人助手','My personal assistant')}</span><h2>{existingAgent?.display_name || name}</h2><p className="onboarding-sub">{existingAgent && !personal.data?.creation ?text('继续交代目标、查看进展，或直接问一件过去的事。','Continue your goals, check progress, or ask about a past conversation.'):text('助手正在准备，创建信息已保存。','Your assistant is getting ready. Its setup is saved.')}</p></>}
          {step === 3 && personal.data?.creation && <PersonalAgentPrivacyNote onboarding
            runtime={retryRuntime ?? (step2CanContinue ? effectiveMainRuntime : undefined)}
            privateScope={isSoloPersonalOnly || (existingAgent?.collaboration_scope ?? personal.data.creation.collaboration_scope ?? scope) === 'owner_only'}
            soloMode={isSoloPersonalOnly}
            guardrail={setup.data?.guardrail}
            nodeId={currentNodeId} />}
          </div>
          {step === 0 && node?.status === 'online' && <div className="onboarding-footer"><span />{next(configured ? 2 : 1)}</div>}
          {step === 1 && (showStep1Footer || usage.choice) && <div className="onboarding-footer onboarding-create-footer">{soloMode ? <span /> : <button type="button" className="onboarding-link" onClick={() => setViewStep(0)}>{text('← 返回', '← Back')}</button>}{usage.choice}{step1RightAction}</div>}
          {step === 2 && <div className="onboarding-footer onboarding-create-footer"><button type="button" className="onboarding-link" onClick={() => setViewStep(1)}>{text('← 返回', '← Back')}</button>{usage.choice}<button type="button" className="onboarding-primary" disabled={check.busy || !name.trim() || !modelReady || setup.isError || !personal.isSuccess || create.isPending || node?.status !== 'online'} onClick={submit}>{create.isPending ? text('正在创建…', 'Creating…') : create.error ? text('核对并重试', 'Check and retry') : text('创建个人助手', 'Create personal assistant')}</button></div>}
          {step === 3 && <div className="onboarding-footer"><Link to="/settings/agents">{text('管理助手','Manage assistants')}</Link>{existingAgent && !personal.data?.creation ? <button type="button" className="onboarding-primary" onClick={()=>navigate(`/chat/${existingAgent.conversation_id}`)}>{text('打开个人助手 →','Open personal assistant →')}</button> : <button type="button" className="onboarding-primary" disabled={check.busy || !personal.data?.creation || create.isPending || confirming || node?.status !== 'online'} onClick={submit}>{create.isPending || confirming ? text('正在准备…','Preparing…') : text('重新准备','Retry setup')}</button>}</div>}

          </>}
        </section>
      </div>
    </main>}
    {currentNodeId && (
      <CustomAcpWorkerModal
        nodeId={currentNodeId}
        open={acpModalOpen}
        editingItem={editingAcp}
        existingIds={customAcpRuntimes.map(item => item.runtime)}
        submitting={saveAcpWorker.isPending}
        errorMessage={acpModalError}
        onClearError={() => setAcpModalError(null)}
        onClose={() => {
          if (!saveAcpWorker.isPending) {
            setAcpModalOpen(false);
            setAcpModalError(null);
          }
        }}
        onProbe={async (payload, signal) => (await probeNodeAcpWorker(currentNodeId, payload, signal)).probe}
        onSubmit={async (runtimeId, payload) => {
          pendingEnv.current = payload.env_updates;
          try {
            const redacted = payload.env_updates
              ? { ...payload, env_updates: payload.env_updates.map(({ key }) => ({ key, value: null })) }
              : payload;
            const res = await saveAcpWorker.mutateAsync({ runtimeId, payload: redacted });
            return res.catalog_item;
          } finally {
            pendingEnv.current = undefined;
          }
        }}
      />
    )}
  </div>;
}
