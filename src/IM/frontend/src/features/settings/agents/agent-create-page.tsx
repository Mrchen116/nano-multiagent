import { SetupSheet, type SetupPurpose } from "./setup-sheet";
import { ExecutionModeField } from "./execution-mode-field";
import { selectMainRuntime } from "@nano/product-contracts/worker-runtimes";
import { isAbsoluteWorkspacePath, type WorkspacePathPlatform } from "@nano/product-contracts/workspace-path";
import { useAuthStore } from "../../auth/auth-store";
import { randomUuid } from "../../../random-uuid";
import { AgentCover } from "./agent-cover";
import { AvatarPicker, AvatarPreview, avatarVariantFor } from "../../chat/components/avatar-picker";
import { createConversation } from "../../chat/chat-api";
import {
  singleThreadCreationEnabled,
  changeCapability,
  effectiveCapabilityFeatures,
  effectiveSelectedTools,
  sanitizeStaticToolAllowlist,
  type CapabilityCatalog,
} from "@nano/product-contracts/capabilities";
import { agentToolChoices, capabilityCatalog, useCapabilityEditor } from "./capability-editor";
import { AgentFeatureField, CollaborationScopeField } from "./agent-behavior-fields";
import { PreviewDisclosure, PreviewText, schedulePromptPreview } from "./agent-preview";
import "./agent-settings.css";
import "./agent-details.css";
import "./agent-create.css";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Label from "@radix-ui/react-label";
import * as Dialog from "@radix-ui/react-dialog";
import { FolderOpen, LoaderCircle } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useBlocker, useNavigate, useParams } from "react-router-dom";

import { DesktopApiError, pickDesktopDirectory } from "../../../desktop/desktop-api";
import { getDesktopCapability, isDesktopClient } from "../../../desktop/desktop-context";
import { useSoloWorkspaceState } from "../../../desktop/solo-mode";
import { useDesktopLocalNodeId } from "../../../desktop/use-desktop-local-agents";
import { useDesktopUnsavedForm } from "../../../desktop/use-desktop-unsaved-form";
import { useIsMobile } from "../../../hooks/use-is-mobile";
import { useTranslation } from "../../../i18n";
import { createNodesQuery, creationStateQuery, defaultCreationNode } from "./agent-create-queries";
import { AgentsRailDesktop } from "./agents-rail-desktop";
import {
  effectiveReasoningModel,
  isStaleReasoningEffort,
  normalizeReasoningEffort,
} from "./model-reasoning-field";
import { AgentSignatureField, supportsSignatureGeneration, invalidSignature } from "./agent-signature-field";
import { normalizedAgentFields, patchForMainRuntimeChange } from "./agent-draft-fields";
import { useRuntimeVerification, RuntimeFeedback, runtimeLabel } from "./runtime-verification";
import { AgentModelField } from "./agent-model-field";
import { PillSelector } from "./pill-selector";
import { SkillSourceSelector } from "./skill-source-selector";
import { BrowserPairingSection } from "../nodes/browser-pairing-section";
import { validateWorkerPolicyDraft, WorkerPolicyField } from "./worker-policy-field";
import {
  AgentFeature,
  AgentSummary,
  type CapabilitySnapshot,
  type NodeCreateState,
  createNodeAgent,
  getAgentConfigRequestDetail,
  getAgentConfigRequestStatus,
  isConfigApplyPendingError,
  ModelOption,
  NodeAgentCreateRequest,
  nodePromptPreview,
  refreshNodeWorkers,
} from "./im-agent-config-api";

function basenameOfWorkspacePath(path: string | null | undefined): string {
  const trimmed = path?.trim().replace(/[\\/]+$/, "") ?? "";
  if (!trimmed) return "";
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? trimmed;
}

type CreateAgentFormState = NodeAgentCreateRequest;
type WorkspaceMode = "default" | "custom";

function sameStringList(left: string[], right: string[]) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function defaultNames(options: { name: string; default_on?: boolean; source_group?: string | null }[], workMode?: string) {
  const workspaceNames = options.filter((option) => option.source_group === "workspace").map((option) => option.name);
  return sanitizeStaticToolAllowlist(
    options
      .filter((option) => option.default_on === true && option.source_group !== "workspace")
      .map((option) => option.name),
    workMode,
    "root",
    workspaceNames,
  );
}

function normalizeDraft(
  draft: CreateAgentFormState,
  modelOptions: ModelOption[],
  capabilities?: CapabilitySnapshot,
  soloPersonalOnly = false,
): CreateAgentFormState {
  const fields = normalizedAgentFields(draft, capabilities);
  const isExternalCli = (fields.main_runtime ?? "dsh") !== "dsh";
  return {
    ...draft,
    agent_id: draft.agent_id.trim(),
    initial_role: draft.initial_role?.trim() ? draft.initial_role : undefined,
    ...fields,
    collaboration_scope: soloPersonalOnly ? "owner_only" : draft.collaboration_scope,
    reasoning_effort: isExternalCli
      ? (draft.reasoning_effort?.trim() || null)
      : normalizeReasoningEffort(modelOptions, fields.default_model, draft.reasoning_effort),
    workspace_root: draft.workspace_root?.trim() || null,
    confirm_existing_workspace: draft.confirm_existing_workspace ?? false,
  };
}

function validateDraft(draft: CreateAgentFormState, t: (key: string) => string) {
  const errors: Partial<Record<"agent_id" | "display_name" | "initial_role", string>> = {};
  if (!draft.agent_id) {
    errors.agent_id = t("agents.form.errors.agentIdRequired");
  } else if (!/^[a-z0-9_-]+$/.test(draft.agent_id)) {
    errors.agent_id = t("agents.form.errors.agentIdInvalid");
  }
  if (!draft.display_name) errors.display_name = t("agents.form.errors.displayNameRequired");
  if ((draft.initial_role ?? "").length > 2000) errors.initial_role = t("agents.form.behavior.initialRoleTooLong");
  return errors;
}

const EMPTY_DRAFT: CreateAgentFormState = {
  agent_id: "",
  owner_id: "",
  display_name: "",
  description: "",
  initial_role: "",
  features: {},
  skills: [],
  skills_selection_mode: "explicit_denylist",
  tool_allowlist: [],
  work_mode: "global",
  execution_mode: "native",
  collaboration_scope: "team",
  default_model: null,
  model_fallbacks: [],
  reasoning_effort: null,
  worker_policy: null,
  workspace_root: null,
  confirm_existing_workspace: false
};

function CreatePromptPreview({ draft, catalog, effectiveFeatures, selectedNodeId, workspaceMode, workspaceRoot }: {
  draft: CreateAgentFormState;
  catalog: CapabilityCatalog;
  effectiveFeatures: Record<string, boolean>;
  selectedNodeId: string;
  workspaceMode: WorkspaceMode;
  workspaceRoot: string | null;
}) {
  const { t } = useTranslation();
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  async function fetchPreview() {
    if (!selectedNodeId) return;
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const text = await nodePromptPreview(selectedNodeId, {
        features: effectiveFeatures,
        tool_ids: effectiveSelectedTools(draft, catalog),
        ...(draft.work_mode === "global" ? {execution_mode: draft.execution_mode} : {}),
        ...(draft.work_mode ? { work_mode: draft.work_mode } : {}),
        ...(draft.main_runtime && draft.main_runtime !== "dsh" ? { main_runtime: draft.main_runtime } : {}),
        skill_ids: draft.skills ?? [],
        skills_selection_mode: draft.skills_selection_mode,
        agent_id_hint: draft.agent_id || undefined,
        workspace_mode: workspaceMode,
        workspace_root: workspaceMode === "custom" ? workspaceRoot : null
      });
      setPreviewText(text);
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : "Preview failed");
    } finally {
      setPreviewLoading(false);
    }
  }

  useEffect(() => {
    if (previewOpen) return schedulePromptPreview(fetchPreview);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    previewOpen,
    draft.features,
    draft.tool_allowlist,
    draft.work_mode,
    draft.execution_mode,
    draft.main_runtime,
    draft.skills,
    draft.agent_id,
    workspaceMode,
    workspaceRoot
  ]);

  return (
    <PreviewDisclosure
      title={t("agents.form.behavior.previewToggle")}
      open={previewOpen}
      setOpen={setPreviewOpen}
      onOpen={fetchPreview}
      loadingText={previewLoading ? t("agents.form.behavior.previewLoading") : undefined}
    >
      {previewError && <p className="text-[11px] text-rose-600">{t("agents.form.behavior.previewError")}</p>}
      {!previewLoading && !previewError && previewText !== null && <PreviewText>{previewText}</PreviewText>}
    </PreviewDisclosure>
  );
}

export function AgentCreatePage({ fromChat }: {
  fromChat?: {
    initialName: string;
    onCancel(): void;
    onCreated(agent: Pick<AgentSummary, "agent_id" | "display_name">): void;
  };
}) {
  const [cancelPending, setCancelPending] = useState(false);
  const [initialName] = useState(fromChat?.initialName ?? "");
  const [creator] = useState(() => useAuthStore.getState().user?.id);
  const { nodeId = "" } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const isMobile = useIsMobile();
  const { isSoloPersonalOnly } = useSoloWorkspaceState();
  const [refreshWorkersError, setRefreshWorkersError] = useState<string | null>(null);
  const [draft, setDraft] = useState<CreateAgentFormState>(() => ({
    ...EMPTY_DRAFT,
    display_name: initialName,
    avatar_variant: avatarVariantFor(randomUuid()),
  }));
  // Each name edit owns one suggestion. Manual input permanently releases it.
  const automaticId = useRef<{base: string} | null>({base: ""});
  const takenIds = useRef(new Set(["new"]));
  useEffect(() => {
    if (initialName) suggestId(initialName);
  }, [initialName]);
  const [selectedNodeId, setSelectedNodeId] = useState(nodeId);
  const localNodeId = useDesktopLocalNodeId();
  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>("default");
  const [nativePickedWorkspacePath, setNativePickedWorkspacePath] = useState<string | null>(null);
  const [pickingDirectory, setPickingDirectory] = useState(false);
  const [pickerUnsupported, setPickerUnsupported] = useState(false);
  const [pickerFallbackNotice, setPickerFallbackNotice] = useState<string | null>(null);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [existingConfirmationRequired, setExistingConfirmationRequired] = useState(false);
  const [existingConfirmed, setExistingConfirmed] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [applyPending, setApplyPending] = useState(false);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [repair, setRepair] = useState<SetupPurpose>();
  const [isDirty, setIsDirty] = useState(false);
  const pickerRequestIdRef = useRef(0);
  const previousNodeIdRef = useRef(selectedNodeId);
  const nodesQuery = useQuery({
    ...createNodesQuery,
    refetchOnMount: query => {
      const target = nodeId ? query.state.data?.find(node => node.node_id === nodeId) : defaultCreationNode(query.state.data);
      return target?.status === "online" ? true : "always";
    },
  });
  const noDevices = nodesQuery.isSuccess && !nodesQuery.isFetching && nodesQuery.data.length === 0 && !selectedNodeId;
  useDesktopUnsavedForm(isDirty && !noDevices);
  const allowExitRef = useRef(false);
  const autoDefaultToolsRef = useRef<string[]>([]);
  const capabilitiesEditedRef = useRef(false);
  const blocker = useBlocker(() => isDirty && !noDevices && !allowExitRef.current);

  useEffect(() => {
    if (selectedNodeId || !nodesQuery.data || nodesQuery.data.length === 0) return;
    const defaultNode = defaultCreationNode(nodesQuery.data);
    if (defaultNode?.status === "offline" && nodesQuery.isFetching) return;
    setSelectedNodeId(defaultNode?.node_id ?? "");
  }, [nodesQuery.data, nodesQuery.isFetching, selectedNodeId]);

  useEffect(() => () => {
    pickerRequestIdRef.current += 1;
  }, []);

  useEffect(() => {
    const prevNodeId = previousNodeIdRef.current;
    previousNodeIdRef.current = selectedNodeId;
    const switchedBetweenNodes = Boolean(prevNodeId && prevNodeId !== selectedNodeId);
    pickerRequestIdRef.current += 1;
    setPickingDirectory(false);
    setNativePickedWorkspacePath(null);
    setPickerFallbackNotice(null);
    if (switchedBetweenNodes) {
      setWorkspaceMode("default");
    }
    capabilitiesEditedRef.current = false;
    autoDefaultToolsRef.current = [];
    setDraft((current) => ({
      ...current,
      ...(switchedBetweenNodes ? { workspace_root: null } : {}),
      skills: [],
      tool_allowlist: [],
      main_runtime: undefined,
      default_model: null,
      model_fallbacks: [],
      reasoning_effort: null,
      worker_policy: null,
    }));
    setRefreshWorkersError(null);
    setWorkspaceError(null);
    setExistingConfirmationRequired(false);
    setExistingConfirmed(false);
  }, [selectedNodeId]);

  const createStateQuery = useQuery({
    ...creationStateQuery(selectedNodeId),
    enabled: selectedNodeId.length > 0,
  });

  const capabilities = createStateQuery.data?.capabilities;
  const capabilityEditor = useCapabilityEditor(draft, setDraft, capabilities);
  const catalog = useMemo(
    () => capabilityCatalog(capabilities, draft.work_mode, false, draft),
    [capabilities, draft],
  );
  const modelOptions = capabilities?.model_options ?? [];
  const platformDefaultModel = capabilities?.platform_default_model ?? null;
  const mainRuntimes = capabilities?.main_runtimes ?? capabilities?.worker_runtimes ?? [];
  const workspacePathPlatform: WorkspacePathPlatform =
    capabilities?.desktop_permissions?.platform === "win32"
      ? "win32"
      : capabilities?.desktop_permissions?.platform === "darwin" ||
        capabilities?.desktop_permissions?.platform === "linux"
      ? "posix"
      : "any";
  const isExternalCli = (draft.main_runtime ?? "dsh") !== "dsh";
  const isLocalDesktopNode = isDesktopClient() && Boolean(selectedNodeId) && selectedNodeId === localNodeId;
  const canUseLocalFolderPicker =
    isLocalDesktopNode && getDesktopCapability("directoryPicker") === true && !pickerUnsupported;
  const normalizedDraft = useMemo(() => {
    const normalized = normalizeDraft(draft, modelOptions, capabilities, isSoloPersonalOnly);
    const isNativePicked =
      canUseLocalFolderPicker &&
      workspaceMode === "custom" &&
      Boolean(nativePickedWorkspacePath) &&
      normalized.workspace_root === nativePickedWorkspacePath;
    return {
      ...normalized,
      workspace_root: workspaceMode === "custom" ? normalized.workspace_root : null,
      confirm_existing_workspace:
        isNativePicked || (workspaceMode === "custom" && existingConfirmationRequired && existingConfirmed),
    };
  }, [
    canUseLocalFolderPicker,
    draft,
    existingConfirmationRequired,
    existingConfirmed,
    isSoloPersonalOnly,
    modelOptions,
    capabilities,
    nativePickedWorkspacePath,
    workspaceMode,
  ]);
  const isNativePickedPath =
    canUseLocalFolderPicker &&
    workspaceMode === "custom" &&
    Boolean(nativePickedWorkspacePath) &&
    normalizedDraft.workspace_root === nativePickedWorkspacePath;
  const check = useRuntimeVerification(selectedNodeId, JSON.stringify(normalizedDraft));
  const validationErrors = useMemo(() => validateDraft(normalizedDraft, t), [normalizedDraft, t]);
  const hasValidationErrors = Object.keys(validationErrors).length > 0;
  const hasStaleReasoning = !isExternalCli && isStaleReasoningEffort(
    modelOptions,
    effectiveReasoningModel(draft.default_model, platformDefaultModel),
    draft.reasoning_effort,
  );
  const workerPolicyError = useMemo(
    () =>
      draft.execution_mode === "native" ? null : validateWorkerPolicyDraft(
        draft.worker_policy,
        capabilities?.worker_runtimes,
        draft.work_mode,
        zh,
        undefined,
        draft.default_model ?? platformDefaultModel,
        draft.main_runtime ?? "dsh",
      ),
    [draft.execution_mode, draft.worker_policy, capabilities?.worker_runtimes, draft.work_mode, zh, draft.default_model, platformDefaultModel, draft.main_runtime],
  );
  const refreshWorkersMutation = useMutation({
    mutationFn: () => refreshNodeWorkers(selectedNodeId),
    onSuccess: (res) => {
      setRefreshWorkersError(null);
      queryClient.setQueryData(
        ["settings", "nodes", selectedNodeId, "create-state"],
        (prev: NodeCreateState | undefined) =>
          prev ? { ...prev, capabilities: { ...prev.capabilities, worker_runtimes: res.worker_runtimes } } : prev,
      );
    },
    onError: (err) => {
      setRefreshWorkersError(err instanceof Error ? err.message : "Failed to refresh worker models");
    },
  });
  const availableModels = capabilities?.model_options ?? [];
  const nodes = nodesQuery.data ?? [];
  const selectedNode = nodes.find((item) => item.node_id === selectedNodeId);
  const nodeLabel = selectedNode?.alias ?? selectedNode?.node_name ?? capabilities?.node_name ?? selectedNodeId;
  const nodeStatus = (selectedNode?.status ?? "unknown").toLowerCase();
  const isNodeOnline = nodeStatus === "online";
  const setupComputer = selectedNodeId && isNodeOnline ? { nodeId:selectedNodeId, name:nodeLabel, refresh:() => createStateQuery.refetch({throwOnError:true}) } : undefined;
  const configurationError = nodesQuery.isError || createStateQuery.isError;
  const selectedEngine = selectMainRuntime(modelOptions.map(model => model.name), platformDefaultModel,
    mainRuntimes, draft.main_runtime ?? "dsh", draft.default_model);
  const canCreate = !!selectedEngine && !!capabilities && isNodeOnline && !configurationError && !createStateQuery.isFetching;
  const resolvedDefaultWorkspacePath = draft.agent_id.trim() && capabilities?.default_workspace_template
    ? capabilities.default_workspace_template.replace("{agent_id}", draft.agent_id.trim())
    : null;
  const defaultWorkspaceParentPath = capabilities?.default_workspace_template
    ? capabilities.default_workspace_template.replace(/[\\/]?\{agent_id\}$/, "") || null
    : null;
  const queryErrorDetail =
    createStateQuery.error instanceof Error
      ? createStateQuery.error.message.split(" failed: ").at(-1) ?? createStateQuery.error.message
      : "Unable to load this node.";

  const proactiveDisabledInGlobalRef = useRef(false);

  useEffect(() => {
    if (!capabilities) return;

    if (!capabilitiesEditedRef.current) {
      setDraft((current) => {
        const automatic = selectMainRuntime(
          capabilities.model_options.map(model => model.name), capabilities.platform_default_model,
          capabilities.main_runtimes ?? capabilities.worker_runtimes,
        );
        const baseCurrent = automatic && !current.main_runtime
          ? { ...current, ...patchForMainRuntimeChange(current, automatic.main_runtime), ...automatic }
          : current;
        const workspaceNames = capabilities.tools.filter((tool) => tool.source_group === "workspace").map((tool) => tool.name);
        const toolDefaults = defaultNames(capabilities.tools, baseCurrent.work_mode);
        if (
          baseCurrent.tool_allowlist.length > 0 &&
          !sameStringList(baseCurrent.tool_allowlist, autoDefaultToolsRef.current)
        ) {
          return baseCurrent;
        }
        const modeFeatures = capabilityCatalog(capabilities, baseCurrent.work_mode, false, baseCurrent).features ?? [];
        let next = { ...baseCurrent, features: Object.fromEntries(modeFeatures.map(f => [f.key, f.default_on])), tool_allowlist: toolDefaults };
        for (const feature of modeFeatures) {
          if (feature.default_on) next = changeCapability(next, { kind: "feature", name: feature.key, enabled: true }, capabilityCatalog(capabilities, next.work_mode, false, next)).draft;
        }
        const cleaned = sanitizeStaticToolAllowlist(next.tool_allowlist, next.work_mode, "root", workspaceNames);
        next = { ...next, tool_allowlist: cleaned };
        autoDefaultToolsRef.current = cleaned;
        if (
          current.main_runtime === next.main_runtime &&
          sameStringList(current.tool_allowlist, cleaned) &&
          JSON.stringify(current.features) === JSON.stringify(next.features)
        ) return current;
        return next;
      });
    }
  }, [capabilities, selectedNodeId]);

  const optionsRef = useRef<HTMLDetailsElement>(null);
  const mutation = useMutation({
    onSettled: () => check.cancel(),
    mutationFn: ({node, input}: {node: string; input: CreateAgentFormState}) => createNodeAgent(node, input),
    onSuccess: async (created) => {
      if (creator !== useAuthStore.getState().user?.id) return;
      setApplyPending(false);
      setErrorMessage(null);
      setWorkspaceError(null);
      queryClient.setQueryData(["settings", "agents", created.agent_id], created);
      queryClient.setQueryData(["settings", "agents"], (current: AgentSummary[] | undefined) => {
        if (!current) return [created];
        const next = current.filter((agent) => agent.agent_id !== created.agent_id);
        return [created, ...next];
      });
      await queryClient.invalidateQueries({ queryKey: ["settings", "agents"] });
      await queryClient.invalidateQueries({ queryKey: ["settings", "nodes"] });
      allowExitRef.current = true;
      if (fromChat) {
        fromChat.onCreated(created);
        return;
      }
      if (draft.work_mode === "global") {
        try {
          const chat = await createConversation({ type: "direct", title: created.display_name, participants: [{ type: "agent", id: created.agent_id }] });
          await queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
          navigate(`/chat/${chat.id}`);
        } catch {
          navigate(`/settings/agents/${created.agent_id}`, { state: { chatOpenFailed: true } });
        }
      } else navigate(`/settings/agents/${created.agent_id}`);
    },
    onError: (error) => {
      if (isConfigApplyPendingError(error)) {
        setApplyPending(true);
        setErrorMessage(null);
        return;
      }
      // A failed connection cannot settle an already accepted creation.
      const status = getAgentConfigRequestStatus(error);
      if (applyPending && (status === null || status >= 500 || status === 408 || status === 429)) {
        setErrorMessage(zh ? "创建结果暂时无法确认，请稍后重试。" : "Couldn’t confirm creation. Try again shortly.");
        return;
      }
      setApplyPending(false);
      if (capabilityEditor.reject(error)) {
        if (optionsRef.current) optionsRef.current.open = true;
        setErrorMessage(null);
        return;
      }
      const detail = getAgentConfigRequestDetail(error);
      if (!applyPending && status === 409 && detail === "agent_id already exists") {
        if (automaticId.current) {
          takenIds.current.add(draft.agent_id);
          const next = availableId(automaticId.current.base);
          setDraft(current => ({...current, agent_id: next}));
          setErrorMessage(zh ? "原 ID 已被使用，请确认新 ID 后再创建。" : "That ID is taken. Check the suggested ID before creating.");
        } else {
          setErrorMessage(zh ? "这个 ID 已被使用，请换一个。" : "This ID is taken. Choose another.");
        }
        requestAnimationFrame(() => document.getElementById("agent-id")?.focus());
        return;
      }
      const code =
        error instanceof Error && "code" in error && typeof error.code === "string"
          ? error.code
          : null;
      const agentId =
        error instanceof Error && "agentId" in error && typeof error.agentId === "string"
          ? error.agentId
          : null;
      if (code === "workspace_confirmation_required") {
        setWorkspaceError(null);
        setErrorMessage(null);
        setExistingConfirmationRequired(true);
        setExistingConfirmed(false);
        return;
      }
      const workspaceMessages: Record<string, string> = {
        workspace_path_invalid: t("agents.form.workspaceCreate.pathAbsolute"),
        workspace_parent_missing: t("agents.form.workspaceCreate.parentMissing", { node: nodeLabel }),
        workspace_parent_unusable: t("agents.form.workspaceCreate.parentUnusable", { node: nodeLabel }),
        workspace_target_not_directory: t("agents.form.workspaceCreate.targetNotDirectory"),
        workspace_initialization_failed: t("agents.form.workspaceCreate.initializationFailed"),
        workspace_already_assigned: t("agents.form.workspaceCreate.alreadyAssigned", {
          agent: agentId ?? t("agents.form.workspaceCreate.unknownAgent")
        })
      };
      if (code && workspaceMessages[code]) {
        setWorkspaceError(workspaceMessages[code]);
        setExistingConfirmationRequired(false);
        return;
      }
      setErrorMessage(
        code === "role_conflict"
          ? t("agents.form.behavior.initialRoleConflict")
          : status === 409
          ? t("agents.form.access.reasoning.saveConflict", { detail: `${status}: ${detail}` })
          : detail,
      );
    }
  });

  useEffect(() => {
    const submitted = mutation.variables;
    if (!applyPending || mutation.isPending || !submitted || !isConfigApplyPendingError(mutation.error)) return;
    const retryTimer = window.setTimeout(() => mutation.mutate(submitted), 1_000);
    return () => window.clearTimeout(retryTimer);
  }, [applyPending, mutation.isPending, mutation.mutate, mutation.variables, mutation.error]);

  function markTouched(field: "agent_id" | "display_name") {
    setTouched((current) => ({ ...current, [field]: true }));
  }

  function shouldShowError(field: "agent_id" | "display_name") {
    return (hasSubmitted || touched[field]) && validationErrors[field];
  }

  function cancelFromChat() {
    if (mutation.isPending) return;
    if (isDirty) setCancelPending(true);
    else fromChat?.onCancel();
  }

  function confirmExit() {
    if (cancelPending) {
      fromChat?.onCancel();
      return;
    }
    if (blocker.state === "blocked") {
      allowExitRef.current = true;
      blocker.proceed();
    }
  }

  function resetWorkspaceFeedback() {
    setWorkspaceError(null);
    setErrorMessage(null);
    setExistingConfirmationRequired(false);
    setExistingConfirmed(false);
  }

  function enterManualCustomWorkspace(withFallbackNotice = false) {
    setDraft((current) => ({ ...current, workspace_root: resolvedDefaultWorkspacePath ?? "" }));
    setWorkspaceMode("custom");
    setNativePickedWorkspacePath(null);
    setPickerFallbackNotice(withFallbackNotice ? t("agents.form.workspaceCreate.pickerFallbackNotice") : null);
    resetWorkspaceFeedback();
    setIsDirty(true);
  }

  async function handlePickLocalDirectory(source: "default" | "custom") {
    if (pickingDirectory || !canUseLocalFolderPicker) return;
    const requestId = ++pickerRequestIdRef.current;
    setPickingDirectory(true);
    setPickerFallbackNotice(null);
    const initialPath =
      source === "custom"
        ? draft.workspace_root?.trim() || resolvedDefaultWorkspacePath || defaultWorkspaceParentPath || undefined
        : resolvedDefaultWorkspacePath || defaultWorkspaceParentPath || undefined;
    try {
      const reply = await pickDesktopDirectory({
        initial_path: initialPath,
        title: t("agents.form.workspaceCreate.pickerTitle"),
      });
      if (pickerRequestIdRef.current !== requestId) return;
      if (!reply.cancelled && reply.path) {
        setDraft((current) => ({ ...current, workspace_root: reply.path }));
        setWorkspaceMode("custom");
        setNativePickedWorkspacePath(reply.path);
        setPickerFallbackNotice(null);
        resetWorkspaceFeedback();
        setIsDirty(true);
      }
    } catch (error) {
      if (pickerRequestIdRef.current !== requestId) return;
      if (error instanceof DesktopApiError) {
        if (error.status === 404 || error.status === 405) {
          setPickerUnsupported(true);
          if (source === "default") {
            enterManualCustomWorkspace(false);
          }
          return;
        }
        if (error.status === 409 && error.code === "directory_picker_busy") {
          return;
        }
        if (
          (error.status === 409 && error.code === "desktop_session_changed") ||
          error.status === 401 ||
          error.status === 403
        ) {
          return;
        }
      }
      if (source === "default") {
        enterManualCustomWorkspace(true);
      } else {
        setPickerFallbackNotice(t("agents.form.workspaceCreate.pickerFallbackNotice"));
      }
    } finally {
      if (pickerRequestIdRef.current === requestId) {
        setPickingDirectory(false);
      }
    }
  }

  function chatSheet(panel: React.ReactNode) {
    return <Dialog.Root open onOpenChange={open => { if (!open) cancelFromChat(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[110] bg-[var(--im-overlay)]" />
        <Dialog.Content className="chat-create-assistant fixed inset-y-0 right-0 z-[111] flex w-full max-w-[940px] bg-[var(--im-surface)] shadow-xl"
          aria-describedby={undefined} onInteractOutside={event => event.preventDefault()}
          onOpenAutoFocus={event => {
            const name = document.getElementById("display-name");
            if (name) { event.preventDefault(); name.focus(); }
          }}
          onEscapeKeyDown={event => {
            if (cancelPending) { event.preventDefault(); setCancelPending(false); }
          }}>
          <Dialog.Title className="sr-only">{t("agents.create.title")}</Dialog.Title>
          {panel}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>;
  }

  if (noDevices) {
    const empty = (
      <div className="flex h-full min-w-0 flex-1 overflow-hidden">
        {!isMobile && !fromChat && <AgentsRailDesktop isCreatePage />}
        <div className="im-agent-panel im-agent-settings im-create-state">
          <section className="grid w-full max-w-lg gap-4">
            <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="var(--im-action)"
              strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="4" width="18" height="13" rx="2" /><path d="M8 21h8m-4-4v4" />
            </svg>
            <h1 className="im-agent-card-title">{t("agents.create.noDevicesTitle")}</h1>
            <p className="im-agent-card-sub">{t("agents.create.noDevicesBody")}</p>
            <div className="flex flex-wrap gap-2">
              {fromChat ? <button type="button" className="im-btn im-btn-muted" onClick={fromChat.onCancel}>{t("agents.create.cancel")}</button> : <>
                <Link className="im-btn im-btn-primary" to="/settings/nodes">{t("agents.create.manageDevices")}</Link>
                <Link className="im-btn im-btn-muted" to="/settings/agents">{t("agents.create.backToAgents")}</Link>
              </>}
            </div>
          </section>
        </div>
      </div>
    );
    return fromChat ? chatSheet(empty) : empty;
  }

  const configurationNotice = configurationError ? (
      <section className="im-agent-card" role="alert">
        <div className="space-y-1">
          <p className="text-sm font-semibold">{t("agents.loadError")}</p>
          <p className="text-sm text-slate-500">
            {nodesQuery.error instanceof Error ? nodesQuery.error.message : queryErrorDetail}
          </p>
        </div>
        <button className="im-btn im-btn-muted w-fit" type="button" onClick={() => {
          void nodesQuery.refetch();
          if (selectedNodeId) void createStateQuery.refetch();
        }}>
          {t("agents.retry")}
        </button>
      </section>
  ) : <p className="im-agent-field-help" role="status">{t("common.loading")}</p>;

  let footerStatusClass = "im-agent-footer-status";
  let footerStatusText = "";
  if (errorMessage) {
    footerStatusClass = "im-agent-footer-status error";
    footerStatusText = errorMessage;
  } else if (hasSubmitted && hasValidationErrors) {
    footerStatusClass = "im-agent-footer-status error";
    footerStatusText = validationErrors.initial_role ?? t("agents.form.errors.required");
  } else if (hasSubmitted && !isNodeOnline) {
    footerStatusClass = "im-agent-footer-status error";
    footerStatusText = `${nodeLabel}: ${nodeStatus}`;
  } else if (capabilities && isNodeOnline && !createStateQuery.isFetching && !selectedEngine) {
    footerStatusClass = "im-agent-footer-status error";
    footerStatusText = zh ? "这台电脑的主引擎不可用。请连接模型、登录本机引擎或换一台电脑。" : "Main engine unavailable. Connect an API model, sign in to a local engine, or switch computers.";
  } else if (mutation.isPending) {
    footerStatusText = t("agents.detail.saving");
  }


  const features = (catalog.features ?? []) as AgentFeature[];
  const effectiveFeatures = effectiveCapabilityFeatures(draft, features, catalog);
  const effectiveTools = effectiveSelectedTools(normalizedDraft, catalog);
  const initialRole = draft.initial_role ?? "";
  const roleTooLong = initialRole.length > 2000;

  function editDraft(patch: Partial<CreateAgentFormState>) {
    setErrorMessage(null);
    setIsDirty(true);
    setDraft({ ...draft, ...patch });
  }

  function availableId(base: string) {
    const self = useAuthStore.getState().user?.id;
    // The narrow layout has no desktop rail. Use only already visible directory data.
    const taken = new Set(takenIds.current);
    for (const key of [["contacts", self], ["contacts", self, "agents"], ["public-agents", self]]) {
      const cached = queryClient.getQueryData<{agent_id?: string | null}[]>(key);
      for (const item of cached ?? []) if (item.agent_id) taken.add(item.agent_id);
    }
    let id = base;
    for (let n = 2; taken.has(id); n++) id = base + "-" + n;
    return id;
  }

  function editName(display_name: string) {
    if (!automaticId.current) {
      editDraft({display_name});
      return;
    }
    editDraft({display_name, agent_id: ""});
    suggestId(display_name);
  }

  function suggestId(display_name: string) {
    const suggestion = {base: ""};
    automaticId.current = suggestion;
    function apply(text: string) {
      if (automaticId.current !== suggestion) return;
      // ID is also a directory name. Leave room for suffixes after transliteration.
      suggestion.base = text.toLowerCase().replace(/[^a-z0-9]+/g, "-")
        .replace(/^-/, "").slice(0, 64).replace(/-$/, "");
      if (!suggestion.base) return;
      const agent_id = availableId(suggestion.base);
      setDraft(current => ({...current, agent_id}));
    }
    if (/\p{Script=Han}/u.test(display_name)) {
      void import("tiny-pinyin").then(({default: pinyin}) => {
        if (pinyin.isSupported()) apply(pinyin.convertToPinyin(display_name, "", true));
      }).catch(() => { /* Keep ID editable if the local chunk cannot load. */ });
    } else {
      apply(display_name);
    }
  }

  const portrait = draft.avatar_variant ?? avatarVariantFor(draft.agent_id);
  const createPanel = (
    <form
      data-testid="agent-create"
      className="im-agent-panel im-agent-settings im-agent-create agent-home"
      onSubmit={(event) => {
        event.preventDefault();
        setHasSubmitted(true);
        setErrorMessage(null);
        if (hasValidationErrors) {
          const field = validationErrors.display_name ? "display-name" : validationErrors.agent_id ? "agent-id" : "initial-role";
          event.currentTarget.querySelector<HTMLElement>("#" + field)?.focus();
          return;
        }
        if (invalidSignature(draft.description) || mutation.isPending || hasStaleReasoning || Boolean(workerPolicyError) || applyPending || !canCreate || !selectedNodeId) return;
        if (workspaceMode === "custom") {
          const workspaceRoot = normalizedDraft.workspace_root;
          if (!workspaceRoot) {
            setWorkspaceError(t("agents.form.workspaceCreate.pathRequired"));
            event.currentTarget.querySelector<HTMLElement>("#workspace-create-root")?.focus();
            return;
          }
          if (!isAbsoluteWorkspacePath(workspaceRoot, workspacePathPlatform)) {
            setWorkspaceError(t("agents.form.workspaceCreate.pathAbsolute"));
            event.currentTarget.querySelector<HTMLElement>("#workspace-create-root")?.focus();
            return;
          }
          if (existingConfirmationRequired && !existingConfirmed) {
            setWorkspaceError(t("agents.form.workspaceCreate.confirmRequired"));
            return;
          }
        }
        setWorkspaceError(null);
        if (check.busy) return;
        const input = !supportsSignatureGeneration(normalizedDraft) && normalizedDraft.signature_mode === "auto"
          ? {...normalizedDraft, signature_mode: undefined} : normalizedDraft;
        // A workspace acknowledgement continues the same creation before ticket consumption.
        const previous = mutation.variables;
        if (input.confirm_existing_workspace && previous?.node === selectedNodeId &&
            previous.input.runtime_verification && !previous.input.confirm_existing_workspace &&
            JSON.stringify({...previous.input, runtime_verification:undefined, confirm_existing_workspace:true}) === JSON.stringify(input)) {
          mutation.mutate({node:selectedNodeId, input:{...input, runtime_verification:previous.input.runtime_verification}});
        } else if (input.work_mode === "global") {
          void check.start(input, runtime_verification => mutation.mutate({node: selectedNodeId, input:{...input, runtime_verification}}));
        } else mutation.mutate({node: selectedNodeId, input});
      }}
    >
      <header className="im-agent-panel-header">
        <div className="im-agent-panel-header-row">
          {isMobile && fromChat && <button className="im-settings-back" type="button" aria-label={t("chat.contacts.title")} onClick={cancelFromChat}>‹</button>}
          {isMobile && !fromChat && <Link className="im-settings-back" aria-label={t("agents.create.backToAgents")} to="/settings/agents">‹</Link>}
          <h2 className="im-agent-panel-title">{t("agents.create.title")}</h2>
        </div>
      </header>
      <div className="im-agent-panel-body im-agent-detail-body im-settings-config">
        <fieldset className="agent-settings-fields create-fields" disabled={applyPending || mutation.isPending}>
          <AgentCover portrait={<AvatarPreview personal={false} value={portrait} size={92} />}>
            <p>{draft.display_name.trim() || (zh ? "新助手" : "New assistant")}</p>
            <AvatarPicker value={portrait} onChange={avatar_variant => editDraft({avatar_variant})} />
          </AgentCover>
          <section className="im-agent-card">
            <div className="im-agent-field">
              <Label.Root htmlFor="display-name">{t("agents.form.identity.displayNameRequired")}</Label.Root>
              <input
                id="display-name"
                className="im-input"
                value={draft.display_name}
                aria-invalid={Boolean(shouldShowError("display_name"))}
                placeholder={t("agents.form.identity.displayNamePlaceholder")}
                onBlur={() => markTouched("display_name")}
                onChange={event => editName(event.target.value)}
              />
              {shouldShowError("display_name") ? (
                <p className="im-agent-field-error">{validationErrors.display_name}</p>
              ) : null}
              <div className="create-id">
                <Label.Root htmlFor="agent-id">Agent ID</Label.Root>
                <input
                  id="agent-id"
                  value={draft.agent_id}
                  spellCheck={false}
                  autoCapitalize="none"
                  aria-required="true"
                  aria-invalid={Boolean(shouldShowError("agent_id"))}
                  aria-describedby="agent-id-help"
                  placeholder={automaticId.current && !draft.display_name.trim()
                    ? (zh ? "根据名字自动生成" : "Generated from the name")
                    : (zh ? "请输入 ID" : "Enter an ID")}
                  onBlur={() => markTouched("agent_id")}
                  onChange={event => {
                    automaticId.current = null;
                    editDraft({agent_id: event.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, "")});
                  }}
                />
              </div>
              <p id="agent-id-help" className="im-agent-field-help">{t("agents.redesign.createIdHelp")}</p>
              {shouldShowError("agent_id") && <p className="im-agent-field-error">{validationErrors.agent_id}</p>}
            </div>
            <div className="im-agent-field">
              <Label.Root htmlFor="initial-role">{t("agents.form.behavior.initialRole")}</Label.Root>
              <textarea
                id="initial-role"
                aria-invalid={roleTooLong}
                aria-describedby="initial-role-help"
                className="im-agent-textarea"
                value={initialRole}
                placeholder={t("agents.form.behavior.initialRolePlaceholder")}
                rows={3}
                onChange={(e) => editDraft({ initial_role: e.target.value })}
              />
              <p id="initial-role-help" className="im-agent-field-help" role={roleTooLong ? "alert" : undefined}>{t(roleTooLong ? "agents.form.behavior.initialRoleTooLong" : "agents.form.behavior.initialRoleHelp")} <span className="float-right">{initialRole.length} / 2000</span></p>
            </div>
            <AgentSignatureField canGenerate={supportsSignatureGeneration(draft)} disabled={applyPending || mutation.isPending}
              intent={draft.signature_mode === "manual" ? {mode: "manual", text: draft.description} : draft.signature_mode && {mode: "auto"}}
              onChange={intent => editDraft({signature_mode: intent.mode, description: intent.mode === "manual" ? intent.text : ""})} />
            <CollaborationScopeField workMode={draft.work_mode} value={draft.collaboration_scope} onChange={collaboration_scope => editDraft({ collaboration_scope })} />
          </section>
          <section className="im-agent-card">
            <h3 className="im-agent-card-title">{zh ? "工作环境" : "Work environment"}</h3>
            <div className="im-agent-field">
              <Label.Root htmlFor="owning-node">{t("agents.form.identity.owningNodeRequired")}</Label.Root>
              <select
                disabled={!nodes.length}
                id="owning-node"
                className="im-input"
                value={selectedNodeId}
                onChange={(event) => {
                  setSelectedNodeId(event.target.value);
                  resetWorkspaceFeedback();
                  setIsDirty(true);
                }}
              >
                <option value="">{t("settings.account.defaults.selectNode")}</option>
                {nodes.filter((item) => item.status !== "offline").map((item) => (
                  <option key={item.node_id} value={item.node_id}>
                    {item.alias || item.node_name} ({item.status})
                  </option>
                ))}
              </select>
            </div>
            {capabilities ? <>
              {configurationError && (
                <section className="im-agent-card" role="status">
                  <div className="space-y-1">
                    <p className="text-sm font-semibold">{t("agents.loadError")}</p>
                    <p className="text-sm text-slate-500">
                      {nodesQuery.error instanceof Error ? nodesQuery.error.message : queryErrorDetail}
                    </p>
                  </div>
                  <button className="im-btn im-btn-muted w-fit" type="button" onClick={() => {
                    void nodesQuery.refetch();
                    if (selectedNodeId) void createStateQuery.refetch();
                  }}>
                    {t("agents.retry")}
                  </button>
                </section>
              )}
              {singleThreadCreationEnabled && <section className="im-agent-card">
                <h3 className="im-agent-card-title">{t("agents.redesign.workMode")}</h3>
                <div className="im-create-modes">
                  {(["global", "single_thread"] as const).map(mode => <label key={mode} className="im-create-mode">
                    <input
                      type="radio"
                      name="work_mode"
                      value={mode}
                      checked={(draft.work_mode ?? "global") === mode}
                      onChange={() => {
                        setDraft((current) => {
                          let next: CreateAgentFormState = {
                            ...current,
                            work_mode: mode,
                            signature_mode: current.signature_mode === "manual" ? "manual" : undefined,
                            ...(mode === "single_thread" ? { worker_policy: null } : {execution_mode: "native"}),
                          };
                          if (mode === "single_thread") delete next.execution_mode;
                          if (mode === "single_thread" && next.features && "proactive_planning" in next.features) {
                            const { proactive_planning: _ignored, ...restFeatures } = next.features;
                            next = { ...next, features: restFeatures };
                          } else if (mode === "global" && proactiveDisabledInGlobalRef.current) {
                            next = { ...next, features: { ...(next.features ?? {}), proactive_planning: false } };
                          }
                          if (capabilities) {
                            const workspaceNames = capabilities.tools.filter((tool) => tool.source_group === "workspace").map((tool) => tool.name);
                            const modeCatalog = capabilityCatalog(capabilities, mode, false, next);
                            const modeFeatures = modeCatalog.features ?? [];
                            const activeFeatures = effectiveCapabilityFeatures(next, modeFeatures, modeCatalog);
                            for (const feat of modeFeatures) {
                              if (activeFeatures[feat.key]) {
                                next = changeCapability(next, { kind: "feature", name: feat.key, enabled: true }, capabilityCatalog(capabilities, mode, false, next)).draft;
                              }
                            }
                            if (
                              mode === "global" &&
                              !proactiveDisabledInGlobalRef.current &&
                              modeFeatures.some(f => f.key === "proactive_planning") &&
                              effectiveCapabilityFeatures(next, modeFeatures, modeCatalog).task_graph !== false
                            ) {
                              next = changeCapability(next, { kind: "feature", name: "proactive_planning", enabled: true }, capabilityCatalog(capabilities, mode, false, next)).draft;
                            }
                            next = { ...next, tool_allowlist: sanitizeStaticToolAllowlist(next.tool_allowlist, mode, "root", workspaceNames) };
                          }
                          return next;
                        });
                        setIsDirty(true);
                      }}
                    />
                    <span><strong>{t(`agents.redesign.mode.${mode}`)}</strong><small>{t(`agents.redesign.modeHelp.${mode}`)}</small></span>
                  </label>)}
                </div>
                <p className="im-agent-field-help">{t("agents.redesign.modeFixed")}</p>
              </section>}


              {repair && setupComputer && <SetupSheet key={setupComputer.nodeId} computer={setupComputer} purpose={repair} onClose={() => setRepair(undefined)}/>}
              <AgentModelField
                setupNode={setupComputer}
                draft={draft}
                models={availableModels}
                platformDefaultModel={availableModels.some(model => model.name === platformDefaultModel) ? platformDefaultModel : null}
                mainRuntimes={mainRuntimes}
                onMainRuntimeChange={(nextRuntime) => {
                  setErrorMessage(null);
                  setIsDirty(true);
                  setDraft((current) => {
                    const next = { ...current, ...patchForMainRuntimeChange(current, nextRuntime, false, capabilities) };
                    if (next.signature_mode === "auto" && !supportsSignatureGeneration(next)) delete next.signature_mode;
                    return next;
                  });
                }}
                reasoning={{idPrefix: "create-agent", applyPending}}
                onChange={editDraft}
              >
                {draft.work_mode === "global" && <ExecutionModeField
                  value={draft.execution_mode ?? "native"}
                  onChange={execution_mode => editDraft({execution_mode})}
                />}
                {draft.work_mode === "global" && draft.execution_mode !== "native" && <WorkerPolicyField setupNode={setupComputer} compact
                  workMode={draft.work_mode ?? "global"}
                  mainRuntime={draft.main_runtime ?? "dsh"}
                  value={draft.worker_policy ?? null}
                  nodeCatalog={capabilities.worker_runtimes}
                  dshModelOptions={availableModels}
                  platformDefaultModel={platformDefaultModel}
                  agentDefaultModel={draft.default_model ?? null}
                  disabled={!isNodeOnline}
                  offlineNotice={!isNodeOnline}
                  onChange={(workerPolicy) => {
                    setErrorMessage(null);
                    setIsDirty(true);
                    setDraft((current) => ({ ...current, worker_policy: workerPolicy }));
                  }}
                  onRefreshWorkers={selectedNodeId ? () => refreshWorkersMutation.mutateAsync() : undefined}
                  refreshing={refreshWorkersMutation.isPending}
                  refreshError={refreshWorkersError}
                />}
              </AgentModelField>
            </> : configurationNotice}
          </section>
          {capabilities && <>

            <section
              className="im-agent-card"
              data-testid="workspace-create-card"
              aria-labelledby="workspace-create-title"
            >
              <div>
                <h3 id="workspace-create-title" className="im-agent-card-title">
                  {t("agents.form.workspaceCreate.title")}
                </h3>
                <p className="im-agent-card-sub">
                  {t("agents.form.workspaceCreate.sub")}
                </p>
              </div>
              {workspaceMode === "default" ? (
                <div className="create-workspace-choice">
                  <strong>{zh ? "自动创建工作区" : "Create automatically"}</strong>
                  {canUseLocalFolderPicker ? (
                    <button
                      type="button"
                      className="create-workspace-picker-btn"
                      disabled={pickingDirectory}
                      onClick={() => void handlePickLocalDirectory("default")}
                    >
                      {pickingDirectory ? (
                        <LoaderCircle size={14} className="animate-spin" aria-hidden="true" />
                      ) : (
                        <FolderOpen size={14} aria-hidden="true" />
                      )}
                      <span>
                        {pickingDirectory
                          ? t("agents.form.workspaceCreate.choosingFolder")
                          : t("agents.form.workspaceCreate.chooseFolder")}
                      </span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => enterManualCustomWorkspace(false)}
                    >
                      {zh ? "自定义路径" : "Change path"}
                    </button>
                  )}
                  {resolvedDefaultWorkspacePath && <code>{resolvedDefaultWorkspacePath}</code>}
                </div>
              ) : (
                <div className="im-agent-field">
                  <div className="im-workspace-custom-header">
                    <Label.Root htmlFor="workspace-create-root">
                      {t("agents.form.workspaceCreate.customPathLabel")}
                    </Label.Root>
                    <button
                      type="button"
                      onClick={() => {
                        setWorkspaceMode("default");
                        setNativePickedWorkspacePath(null);
                        setPickerFallbackNotice(null);
                        resetWorkspaceFeedback();
                        setIsDirty(true);
                      }}
                    >
                      {t("agents.form.workspaceCreate.useDefault")}
                    </button>
                  </div>
                  <div className="im-workspace-path-row">
                    <input
                      id="workspace-create-root"
                      className="im-input im-agent-input-mono"
                      autoFocus={!canUseLocalFolderPicker}
                      value={draft.workspace_root ?? ""}
                      title={draft.workspace_root ?? undefined}
                      placeholder={t("agents.form.workspaceCreate.pathPlaceholder")}
                      aria-describedby={
                        isNativePickedPath
                          ? "workspace-create-error"
                          : "workspace-create-help workspace-create-error"
                      }
                      aria-invalid={Boolean(workspaceError)}
                      onChange={(event) => {
                        setDraft({ ...draft, workspace_root: event.target.value });
                        setNativePickedWorkspacePath(null);
                        setPickerFallbackNotice(null);
                        resetWorkspaceFeedback();
                        setIsDirty(true);
                      }}
                    />
                    {canUseLocalFolderPicker ? (
                      <button
                        type="button"
                        className="im-btn im-btn-muted im-workspace-browse-btn"
                        disabled={pickingDirectory}
                        onClick={() => void handlePickLocalDirectory("custom")}
                      >
                        {pickingDirectory ? (
                          <LoaderCircle size={14} className="animate-spin" aria-hidden="true" />
                        ) : (
                          <FolderOpen size={14} aria-hidden="true" />
                        )}
                        <span>
                          {pickingDirectory
                            ? t("agents.form.workspaceCreate.choosingFolder")
                            : t("agents.form.workspaceCreate.reselectFolder")}
                        </span>
                      </button>
                    ) : null}
                  </div>
                  {pickerFallbackNotice ? (
                    <p className="im-workspace-picker-fallback" role="status">
                      {pickerFallbackNotice}
                    </p>
                  ) : null}
                  {isNativePickedPath ? (
                    <div
                      className="im-workspace-picked-notice"
                      role="status"
                      data-testid="workspace-native-picked-notice"
                    >
                      <p>
                        {t("agents.form.workspaceCreate.nativePickedNotice", {
                          name: basenameOfWorkspacePath(nativePickedWorkspacePath),
                        })}
                      </p>
                    </div>
                  ) : (
                    <p id="workspace-create-help" className="im-agent-field-help">
                      {t("agents.form.workspaceCreate.pathHelp")}
                    </p>
                  )}
                  {workspaceError ? (
                    <p id="workspace-create-error" className="im-agent-field-error">
                      {workspaceError}
                    </p>
                  ) : null}
                </div>
              )}

              {existingConfirmationRequired ? (
                <div className="im-workspace-existing-notice" role="alert">
                  <div>
                    <p className="im-workspace-existing-title">
                      {t("agents.form.workspaceCreate.existingTitle")}
                    </p>
                    <p>{t("agents.form.workspaceCreate.existingBody")}</p>
                  </div>
                  <label>
                    <input
                      type="checkbox"
                      checked={existingConfirmed}
                      onChange={(event) => {
                        setExistingConfirmed(event.target.checked);
                        setWorkspaceError(null);
                      }}
                    />
                    <span>{t("agents.form.workspaceCreate.existingConfirm")}</span>
                  </label>
                </div>
              ) : null}
            </section>

            {capabilityEditor.toast}
            <section className="im-agent-card">
              <details className="create-options" ref={optionsRef}>
                <summary>{zh ? "能力、技能与工具" : "Capabilities, skills and tools"}</summary>
                <div className="grid gap-4 pt-4">
                  <AgentFeatureField features={features} enabled={effectiveFeatures} onToggle={(key, value) => {
                    capabilitiesEditedRef.current = true;
                    setErrorMessage(null);
                    setIsDirty(true);
                    if ((draft.work_mode ?? "global") === "global" && key === "proactive_planning") {
                      proactiveDisabledInGlobalRef.current = !value;
                    }
                    void capabilityEditor.apply([{ kind: "feature", name: key, enabled: value }]);
                  }} />
                  {selectedNodeId &&
                    (features.some(f => f.key === "computer_use")
                      ? effectiveFeatures.computer_use === true
                      : effectiveTools.includes("computer_use")) && (
                      <BrowserPairingSection
                        variant="agent-callout"
                        nodeId={selectedNodeId}
                        computerName={nodeLabel || undefined}
                        online={isNodeOnline}
                      />
                    )}
                  <div className="grid gap-4">
                    <SkillSourceSelector
                      testId="pill-selector-skills"
                      label={t("agents.form.access.skills")}
                      selected={draft.skills}
                      selectionMode={draft.skills_selection_mode ?? "explicit_denylist"}
                      options={capabilities.skills.filter(
                        (skill) =>
                          ((skill.name !== "nano-proactive-care" && skill.name !== "nano-event-source-development") ||
                            (draft.work_mode ?? "global") === "global") &&
                          (skill.name !== "nano-computer-use" || effectiveFeatures.computer_use === true)
                      )}
                      isLoading={createStateQuery.isLoading}
                      errorMessage={null}
                      onRetry={() => void createStateQuery.refetch()}
                      onChange={(skills) => {
                        capabilitiesEditedRef.current = true;
                        setIsDirty(true);
                        capabilityEditor.skills(skills);
                      }}
                    />
                    <div className="h-px bg-[var(--im-border)]" aria-hidden="true" />
                    <PillSelector
                      testId="pill-selector-tools"
                      label={t("agents.form.access.tools")}
                      {...agentToolChoices(capabilities.tools, effectiveTools, catalog.fixed_tools, [], features, effectiveFeatures)}
                      isLoading={createStateQuery.isLoading}
                      errorMessage={null}
                      onRetry={() => void createStateQuery.refetch()}
                      onToggleOption={(option, nextEnabled) => {
                        capabilitiesEditedRef.current = true;
                        setIsDirty(true);
                        capabilityEditor.toggleTool(option.name, nextEnabled);
                      }}
                    />
                  </div>
                </div>
              </details>
              <CreatePromptPreview
                draft={draft}
                catalog={catalog}
                effectiveFeatures={effectiveFeatures}
                selectedNodeId={selectedNodeId}
                workspaceMode={workspaceMode}
                workspaceRoot={normalizedDraft.workspace_root}
              />
            </section>

          </>}
        </fieldset>
      </div>
      <footer className="im-agent-detail-footer im-create-footer">
        {normalizedDraft.work_mode === "global" && canCreate && !applyPending && (!footerStatusText || check.busy)
          ? <RuntimeFeedback check={check} onRepair={setupComputer ? () => setRepair(isExternalCli ? "engines" : "models") : undefined} target={runtimeLabel(normalizedDraft, mainRuntimes, platformDefaultModel)} intent="create"/>
          : footerStatusText && <p className={footerStatusClass} role={footerStatusClass.includes("error") ? "alert" : "status"}>{footerStatusText}</p>}
        <div className="im-create-actions">
          {fromChat
            ? <button className="im-settings-action" type="button" disabled={mutation.isPending} onClick={cancelFromChat}>{t("agents.create.cancel")}</button>
            : <Link className="im-settings-action" to="/settings/agents">{t("agents.create.cancel")}</Link>}
          {applyPending && errorMessage && mutation.variables ? (
            <button type="button" className="im-settings-action im-settings-action-primary"
              disabled={mutation.isPending} onClick={() => {
                setErrorMessage(null);
                mutation.mutate(mutation.variables!);
              }}>
              {zh ? "重新确认" : "Retry confirmation"}
            </button>
          ) : <button className="im-settings-action im-settings-action-primary" type="submit" disabled={check.busy || invalidSignature(draft.description) || mutation.isPending || applyPending || hasStaleReasoning || Boolean(workerPolicyError) || !canCreate}>
            {mutation.isPending ? t("agents.redesign.creating") : t("agents.create.submit")}
          </button>}
        </div>
      </footer>
      {(cancelPending || blocker.state === "blocked") && (
        <div className={isMobile ? "chat-modal-bottom-sheet" : "chat-modal-backdrop"} role="presentation">
          <section className="chat-modal" role="dialog" aria-modal="true" aria-labelledby="agent-create-unsaved-title">
            <header className="chat-modal-header bg-white">
              {isMobile ? <div className="chat-modal-sheet-handle" aria-hidden="true"><div className="chat-modal-sheet-handle-bar" /></div> : null}
              <h2 id="agent-create-unsaved-title">{t("agents.create.unsavedExitTitle")}</h2>
            </header>
            <div className="chat-modal-body"><p className="m-0 text-sm text-slate-600">{t("agents.create.unsavedExitBody")}</p></div>
            <footer className="chat-modal-footer bg-white">
              <button className="chat-modal-btn-ghost" type="button" onClick={() => cancelPending ? setCancelPending(false) : blocker.reset?.()}>
                {t("agents.create.keepEditing")}
              </button>
              <button className="chat-modal-btn-primary" type="button" onClick={confirmExit}>
                {t("agents.create.leaveWithoutSaving")}
              </button>
            </footer>
          </section>
        </div>
      )}
    </form>
  );

  if (fromChat) return chatSheet(createPanel);

  return (
    <div className="flex h-full overflow-hidden">
      {!isMobile && <AgentsRailDesktop isCreatePage />}
      <div className="flex min-w-0 flex-1 overflow-hidden">{createPanel}</div>
    </div>
  );
}
