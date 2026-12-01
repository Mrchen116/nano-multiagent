import { randomUuid } from "../../../random-uuid";
import { AvatarPicker, avatarVariantFor } from "../../chat/components/avatar-picker";
import { createConversation } from "../../chat/chat-api";
import {
  changeCapability,
  effectiveCapabilityFeatures,
  effectiveSelectedTools,
  sanitizeStaticToolAllowlist,
  type CapabilityCatalog,
} from "@nano/product-contracts/capabilities";
import { capabilityCatalog, useCapabilityEditor } from "./capability-editor";
import { ApprovalModeField, type ApprovalMode } from "./approval-mode-field";
import "./agent-settings.css";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Label from "@radix-ui/react-label";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useBlocker, useNavigate, useParams } from "react-router-dom";

import { useDesktopUnsavedForm } from "../../../desktop/use-desktop-unsaved-form";
import { useIsMobile } from "../../../hooks/use-is-mobile";
import { useTranslation } from "../../../i18n";
import { createNodesQuery, creationStateQuery, defaultCreationNode } from "./agent-create-queries";
import { AgentsRailDesktop } from "./agents-rail-desktop";
import {
  effectiveReasoningModel,
  isStaleReasoningEffort,
  ModelReasoningField,
  normalizeReasoningEffort,
  reasoningEffortAfterModelChange,
} from "./model-reasoning-field";
import { fallbacksAfterPrimaryChange, ModelFallbackField } from "./model-fallback-field";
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
  getNodeApprovalRules,
  getAgentConfigRequestDetail,
  getAgentConfigRequestStatus,
  isConfigApplyPendingError,
  ModelOption,
  NodeAgentCreateRequest,
  nodePromptPreview,
  refreshNodeWorkers,
} from "./im-agent-config-api";

type CreateAgentFormState = NodeAgentCreateRequest;
type WorkspaceMode = "default" | "custom";

function normalizeAllowlist(values: string[]) {
  return Array.from(new Set(values.map((value) => value.trim()).filter(Boolean)));
}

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

function normalizeText(value: string) {
  return value.trim();
}

function normalizeDraft(draft: CreateAgentFormState, modelOptions: ModelOption[], capabilities?: CapabilitySnapshot): CreateAgentFormState {
  const defaultModel = normalizeText(draft.default_model ?? "") || null;
  const workspaceNames = (capabilities?.tools ?? [])
    .filter((tool) => tool.source_group === "workspace")
    .map((tool) => tool.name);
  return {
    ...draft,
    agent_id: normalizeText(draft.agent_id),
    display_name: normalizeText(draft.display_name),
    description: normalizeText(draft.description),
    initial_role: draft.initial_role?.trim() ? draft.initial_role : undefined,
    features: draft.features ?? {},
    skills: normalizeAllowlist(draft.skills),
    tool_allowlist: sanitizeStaticToolAllowlist(draft.tool_allowlist, draft.work_mode, "root", workspaceNames),
    default_model: defaultModel,
    model_fallbacks: fallbacksAfterPrimaryChange(draft.model_fallbacks ?? [], defaultModel),
    reasoning_effort: normalizeReasoningEffort(modelOptions, defaultModel, draft.reasoning_effort),
    worker_policy: draft.work_mode === "single_thread" ? null : (draft.worker_policy ?? null),
    workspace_root: normalizeText(draft.workspace_root ?? "") || null,
    confirm_existing_workspace: draft.confirm_existing_workspace ?? false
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

function resolveEffectiveFeatures(
  draft: CreateAgentFormState,
  capabilityFeatures: AgentFeature[],
  catalog?: CapabilityCatalog,
): Record<string, boolean> {
  return effectiveCapabilityFeatures(draft, capabilityFeatures, catalog);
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
  collaboration_scope: "team",
  default_model: null,
  model_fallbacks: [],
  reasoning_effort: null,
  approval_mode: null,
  worker_policy: null,
  workspace_root: null,
  confirm_existing_workspace: false
};

// Creation keeps the initial role separate from stable prompt preview.
interface CreateBehaviorCardProps {
  draft: CreateAgentFormState;
  catalog: CapabilityCatalog;
  inheritedRules?: "nano" | "codex" | "dsh" | null;
  capabilityFeatures: AgentFeature[];
  selectedNodeId: string;
  workspaceMode: WorkspaceMode;
  workspaceRoot: string | null;
  onApprovalModeChange: (value: ApprovalMode) => void;
  onInitialRoleChange: (value: string) => void;
  onFeatureToggle: (key: string, value: boolean) => void;
  onScopeChange: (value: "team" | "project" | "owner_only") => void;
}

function CreateBehaviorCard({
  draft,
  catalog,
  capabilityFeatures,
  inheritedRules,
  selectedNodeId,
  workspaceMode,
  workspaceRoot,
  onApprovalModeChange,
  onInitialRoleChange,
  onFeatureToggle,
  onScopeChange
}: CreateBehaviorCardProps) {
  const { t } = useTranslation();
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const previewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const effectiveFeatures = useMemo(
    () => resolveEffectiveFeatures(draft, capabilityFeatures, catalog),
    [draft, capabilityFeatures, catalog]
  );

  const fetchPreview = useCallback(async () => {
    if (!selectedNodeId) return;
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const text = await nodePromptPreview(selectedNodeId, {
        features: effectiveFeatures,
        tool_ids: effectiveSelectedTools(draft, catalog),
        ...(draft.work_mode ? { work_mode: draft.work_mode } : {}),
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
  }, [
    selectedNodeId,
    effectiveFeatures,
    catalog,
    draft,
    workspaceMode,
    workspaceRoot
  ]);

  useEffect(() => {
    if (!previewOpen) return;
    if (previewTimer.current) clearTimeout(previewTimer.current);
    previewTimer.current = setTimeout(() => { void fetchPreview(); }, 600);
    return () => { if (previewTimer.current) clearTimeout(previewTimer.current); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    previewOpen,
    draft.features,
    draft.tool_allowlist,
    draft.work_mode,
    draft.skills,
    draft.agent_id,
    workspaceMode,
    workspaceRoot
  ]);

  function handlePreviewToggle() {
    if (!previewOpen) {
      setPreviewOpen(true);
      void fetchPreview();
    } else {
      setPreviewOpen(false);
    }
  }

  return (
    <section className="im-agent-card">
      <div>
        <h3 className="im-agent-card-title">{t("agents.form.behavior.title")}</h3>
      </div>

      {/* Initial role is saved only by the creation request. */}
      <ApprovalModeField inheritedRules={inheritedRules} value={draft.approval_mode} onChange={onApprovalModeChange} />

      <div className="im-agent-field">
        <Label.Root htmlFor="initial-role">{t("agents.form.behavior.initialRole")}</Label.Root>
        <textarea
          id="initial-role"
          aria-invalid={(draft.initial_role ?? "").length > 2000}
          aria-describedby="initial-role-help"
          className="im-agent-textarea"
          value={draft.initial_role ?? ""}
          placeholder={t("agents.form.behavior.initialRolePlaceholder")}
          rows={4}
          onChange={(e) => onInitialRoleChange(e.target.value)}
        />
        <p id="initial-role-help" className="im-agent-field-help" role={(draft.initial_role ?? "").length > 2000 ? "alert" : undefined}>{t((draft.initial_role ?? "").length > 2000 ? "agents.form.behavior.initialRoleTooLong" : "agents.form.behavior.initialRoleHelp")}</p>
      </div>

      {/* Features section — rendered only when capabilities list is non-empty */}
      {capabilityFeatures.length > 0 && (
        <div data-testid="features-section" className="im-agent-field">
          <span className="text-[13px] font-semibold text-slate-900">{t("agents.form.behavior.features")}</span>
          <div className="im-settings-features">
            {capabilityFeatures.map((feat) => {
              const checked = effectiveFeatures[feat.key] ?? feat.default_on;
              return (
                <label
                  key={feat.key}
                  className="im-settings-feature"
                >
                  <input
                    type="checkbox"
                    data-feature-key={feat.key}
                    aria-labelledby={`feature-${feat.key}-label`}
                    aria-describedby={`feature-${feat.key}-help`}
                    checked={checked}
                    className="im-feature-checkbox mt-[2px] shrink-0"
                    onChange={(e) => onFeatureToggle(feat.key, e.target.checked)}
                  />
                  <div className="min-w-0">
                    <p id={`feature-${feat.key}-label`} className="im-settings-feature-name">{t(feat.label_i18n, feat.key)}</p>
                    <p id={`feature-${feat.key}-help`} className="im-settings-feature-help">{t(feat.key === "proactive_planning" ? "feature.proactive_planning.globalHelp" : feat.help_i18n, "")}</p>
                    {feat.key === "dreaming" && feat.missing_tools?.length ? <p className="im-settings-feature-help">{t("feature.dreaming.unavailable", {tools: feat.missing_tools.join(", ")})}</p> : null}
                  </div>
                </label>
              );
            })}
          </div>
        </div>
      )}

      {/* Collaboration scope */}
      <div className="im-agent-field">
        <Label.Root htmlFor="collaboration-scope">{t("agents.form.behavior.scope")}</Label.Root>
        <select
          id="collaboration-scope"
          className="im-input"
          value={draft.collaboration_scope}
          onChange={(e) =>
            onScopeChange(
              e.target.value === "owner_only"
                ? "owner_only"
                : e.target.value === "project"
                  ? "project"
                  : "team",
            )
          }
        >
          <option value="team">{t("agents.form.behavior.team")}</option>
          <option value="project">{t("agents.form.behavior.project")}</option>
          <option value="owner_only">{t("agents.form.behavior.ownerOnly")}</option>
        </select>
        <p className="im-settings-feature-help">
          {t(
            draft.collaboration_scope === "owner_only"
              ? "agents.form.behavior.ownerOnlyHelp"
              : draft.collaboration_scope === "project"
                ? "agents.form.behavior.projectHelp"
                : "agents.form.behavior.teamHelp",
          )}
        </p>
      </div>

      {/* Collapsible preview — mirrors tool-calls-panel aria-expanded + ▸/▾ pattern */}
      <div>
        <button
          type="button"
          className={`im-behavior-preview-toggle ${previewOpen ? "im-behavior-preview-toggle--open" : ""}`}
          onClick={handlePreviewToggle}
          aria-expanded={previewOpen}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            background: "none",
            border: "none",
            padding: "6px 0",
            cursor: "pointer",
            fontSize: "0.8rem",
            fontWeight: 600,
            color: "var(--im-accent, oklch(0.55 0.18 180))"
          }}
        >
          <span aria-hidden="true">{previewOpen ? "▾" : "▸"}</span>
          <span>{t("agents.form.behavior.previewToggle")}</span>
        </button>

        {previewOpen && (
          <div className="im-behavior-preview-panel im-behavior-preview-panel--open" style={{ marginTop: 8 }}>
            {previewLoading && (
              <p className="text-[11px] text-slate-500">{t("agents.form.behavior.previewLoading")}</p>
            )}
            {previewError && (
              <p className="text-[11px] text-rose-600">{t("agents.form.behavior.previewError")}</p>
            )}
            {!previewLoading && !previewError && previewText !== null && (
              <pre
                style={{
                  fontSize: "0.72rem",
                  lineHeight: 1.5,
                  color: "var(--im-muted, oklch(0.50 0.01 240))",
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                  background: "oklch(0.96 0.004 240)",
                  border: "1px solid var(--im-border)",
                  borderRadius: 8,
                  padding: "10px 12px",
                  maxHeight: 360,
                  overflowY: "auto",
                  margin: 0
                }}
              >
                {previewText}
              </pre>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

export function AgentCreatePage() {
  const { nodeId = "" } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const isMobile = useIsMobile();
  const [refreshWorkersError, setRefreshWorkersError] = useState<string | null>(null);
  const [draft, setDraft] = useState<CreateAgentFormState>(() => ({...EMPTY_DRAFT,avatar_variant:avatarVariantFor(randomUuid())}));
  const [selectedNodeId, setSelectedNodeId] = useState(nodeId);
  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>("default");
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [existingConfirmationRequired, setExistingConfirmationRequired] = useState(false);
  const [existingConfirmed, setExistingConfirmed] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [applyPending, setApplyPending] = useState(false);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [isDirty, setIsDirty] = useState(false);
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

  useEffect(() => {
    capabilitiesEditedRef.current = false;
    autoDefaultToolsRef.current = [];
    setDraft((current) => ({
      ...current,
      skills: [],
      tool_allowlist: [],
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
  const normalizedDraft = useMemo(() => {
    const normalized = normalizeDraft(draft, modelOptions, capabilities);
    return {
      ...normalized,
      workspace_root: workspaceMode === "custom" ? normalized.workspace_root : null,
      confirm_existing_workspace:
        workspaceMode === "custom" && existingConfirmationRequired && existingConfirmed
    };
  }, [draft, existingConfirmationRequired, existingConfirmed, modelOptions, capabilities, workspaceMode]);
  const validationErrors = useMemo(() => validateDraft(normalizedDraft, t), [normalizedDraft, t]);
  const hasValidationErrors = Object.keys(validationErrors).length > 0;
  const hasStaleReasoning = isStaleReasoningEffort(
    modelOptions,
    effectiveReasoningModel(draft.default_model, platformDefaultModel),
    draft.reasoning_effort,
  );
  const workerPolicyError = useMemo(
    () =>
      validateWorkerPolicyDraft(
        draft.worker_policy,
        capabilities?.worker_runtimes ?? [],
        draft.work_mode,
        zh,
        undefined,
        draft.default_model ?? platformDefaultModel,
      ),
    [draft.worker_policy, capabilities?.worker_runtimes, draft.work_mode, zh, draft.default_model, platformDefaultModel],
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
  const configurationError = nodesQuery.isError || createStateQuery.isError;
  const canCreate = !!capabilities && isNodeOnline && !configurationError && !createStateQuery.isFetching;
  const resolvedDefaultWorkspacePath = capabilities?.default_workspace_template
    ? capabilities.default_workspace_template.replace(
        "{agent_id}",
        draft.agent_id.trim() || t("agents.form.workspaceCreate.agentIdPlaceholder"),
      )
    : null;
  const approvalWorkspace = workspaceMode === "custom" ? (draft.workspace_root ?? "").trim()
    : draft.agent_id.trim() ? resolvedDefaultWorkspacePath ?? "" : "";
  const [settledApprovalWorkspace, setSettledApprovalWorkspace] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSettledApprovalWorkspace(approvalWorkspace), 300);
    return () => clearTimeout(timer);
  }, [approvalWorkspace]);
  const approvalQuery = useQuery({
    queryKey: ["settings", "nodes", selectedNodeId, "approval", approvalWorkspace],
    queryFn: () => getNodeApprovalRules(selectedNodeId, approvalWorkspace),
    enabled: isNodeOnline && !!approvalWorkspace && approvalWorkspace === settledApprovalWorkspace,
    retry: false,
  });
  const inheritedApprovalRules = workspaceMode === "default" && !draft.agent_id.trim()
    ? capabilities?.inherited_approval_rules : approvalQuery.data?.inherited_approval_rules;
  const defaultWorkspacePath =
    resolvedDefaultWorkspacePath ?? t("agents.form.workspaceCreate.defaultPathUnavailable");
  const queryErrorDetail =
    createStateQuery.error instanceof Error
      ? createStateQuery.error.message.split(" failed: ").at(-1) ?? createStateQuery.error.message
      : "Unable to load this node.";

  const proactiveDisabledInGlobalRef = useRef(false);

  useEffect(() => {
    if (!capabilities) return;

    if (!capabilitiesEditedRef.current) {
      setDraft((current) => {
        const workspaceNames = capabilities.tools.filter((tool) => tool.source_group === "workspace").map((tool) => tool.name);
        const toolDefaults = defaultNames(capabilities.tools, current.work_mode);
        if (
          current.tool_allowlist.length > 0 &&
          !sameStringList(current.tool_allowlist, autoDefaultToolsRef.current)
        ) {
          return current;
        }
        const modeFeatures = capabilityCatalog(capabilities, current.work_mode, false, current).features ?? [];
        let next = { ...current, features: Object.fromEntries(modeFeatures.map(f => [f.key, f.default_on])), tool_allowlist: toolDefaults };
        for (const feature of modeFeatures) {
          if (feature.default_on) next = changeCapability(next, { kind: "feature", name: feature.key, enabled: true }, capabilityCatalog(capabilities, next.work_mode, false, next)).draft;
        }
        const cleaned = sanitizeStaticToolAllowlist(next.tool_allowlist, next.work_mode, "root", workspaceNames);
        next = { ...next, tool_allowlist: cleaned };
        autoDefaultToolsRef.current = cleaned;
        if (sameStringList(current.tool_allowlist, cleaned) && JSON.stringify(current.features) === JSON.stringify(next.features)) return current;
        return next;
      });
    }
  }, [capabilities]);

  const mutation = useMutation({
    mutationFn: (next: CreateAgentFormState) => createNodeAgent(selectedNodeId, next),
    onSuccess: async (created) => {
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
      setApplyPending(false);
      if (capabilityEditor.reject(error)) { setErrorMessage(null); return; }
      const detail = getAgentConfigRequestDetail(error);
      const status = getAgentConfigRequestStatus(error);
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
    if (!applyPending || mutation.isPending) return;
    const retryTimer = window.setTimeout(() => mutation.mutate(normalizedDraft), 1_000);
    return () => window.clearTimeout(retryTimer);
  }, [applyPending, mutation.isPending, mutation.mutate, normalizedDraft]);

  function markTouched(field: "agent_id" | "display_name") {
    setTouched((current) => ({ ...current, [field]: true }));
  }

  function shouldShowError(field: "agent_id" | "display_name") {
    return (hasSubmitted || touched[field]) && validationErrors[field];
  }

  function confirmExit() {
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

  if (noDevices) {
    return (
      <div className="flex h-full min-w-0 flex-1 overflow-hidden">
        {!isMobile && <AgentsRailDesktop isCreatePage />}
        <div className="im-agent-panel im-agent-settings im-create-state">
          <section className="grid w-full max-w-lg gap-4">
            <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="var(--im-accent)"
              strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="4" width="18" height="13" rx="2" /><path d="M8 21h8m-4-4v4" />
            </svg>
            <h1 className="im-agent-card-title">{t("agents.create.noDevicesTitle")}</h1>
            <p className="im-agent-card-sub">{t("agents.create.noDevicesBody")}</p>
            <div className="flex flex-wrap gap-2">
              <Link className="im-btn im-btn-primary" to="/settings/nodes">{t("agents.create.manageDevices")}</Link>
              <Link className="im-btn im-btn-muted" to="/settings/agents">{t("agents.create.backToAgents")}</Link>
            </div>
          </section>
        </div>
      </div>
    );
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
  } else if (mutation.isPending) {
    footerStatusText = t("agents.detail.saving");
  }


  const createPanel = (
    <form
      data-testid="agent-create"
      className="im-agent-panel im-agent-settings im-agent-create"
      onSubmit={(event) => {
        event.preventDefault();
        setHasSubmitted(true);
        setErrorMessage(null);
        if (hasValidationErrors || hasStaleReasoning || Boolean(workerPolicyError) || applyPending || !canCreate || !selectedNodeId) return;
        if (workspaceMode === "custom") {
          const workspaceRoot = normalizedDraft.workspace_root;
          if (!workspaceRoot) {
            setWorkspaceError(t("agents.form.workspaceCreate.pathRequired"));
            return;
          }
          if (existingConfirmationRequired && !existingConfirmed) {
            setWorkspaceError(t("agents.form.workspaceCreate.confirmRequired"));
            return;
          }
        }
        setWorkspaceError(null);
        mutation.mutate(normalizedDraft);
      }}
    >
      <header className="im-agent-panel-header">
        <div className="im-agent-panel-header-row">
          {isMobile && <Link className="im-settings-back" aria-label={t("agents.create.backToAgents")} to="/settings/agents">‹</Link>}
          <h2 className="im-agent-panel-title">{t("agents.create.title")}</h2>
        </div>
      </header>
      <div className="im-agent-panel-body im-agent-detail-body im-settings-config">
        <section className="im-agent-card">
          <div>
            <h3 className="im-agent-card-title">{t("agents.form.identity.title")}</h3>
          </div>
          <div className="im-agent-card-grid-2">
            <div className="im-agent-field">
              <Label.Root htmlFor="agent-id">{t("agents.form.identity.agentIdRequired")}</Label.Root>
              <input
                id="agent-id"
                className="im-input im-agent-input-mono"
                value={draft.agent_id}
                aria-invalid={Boolean(shouldShowError("agent_id"))}
                aria-describedby="agent-id-help"
                placeholder={t("agents.form.identity.agentIdPlaceholder")}
                onBlur={() => markTouched("agent_id")}
                onChange={(event) => {
                  setErrorMessage(null);
                  setIsDirty(true);
                  setDraft({ ...draft, agent_id: event.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, "") });
                }}
              />
              <p id="agent-id-help" className="im-agent-field-help">
                {t("agents.redesign.createIdHelp")}
              </p>
              {shouldShowError("agent_id") ? (
                <p className="im-agent-field-error">{validationErrors.agent_id}</p>
              ) : null}
            </div>
            <div className="im-agent-field">
              <Label.Root htmlFor="display-name">{t("agents.form.identity.displayNameRequired")}</Label.Root>
              <input
                id="display-name"
                className="im-input"
                value={draft.display_name}
                aria-invalid={Boolean(shouldShowError("display_name"))}
                placeholder={t("agents.form.identity.displayNamePlaceholder")}
                onBlur={() => markTouched("display_name")}
                onChange={(event) => {
                  setErrorMessage(null);
                  setIsDirty(true);
                  setDraft({ ...draft, display_name: event.target.value });
                }}
              />
              {shouldShowError("display_name") ? (
                <p className="im-agent-field-error">{validationErrors.display_name}</p>
              ) : null}
            </div>
          </div>
          <AvatarPicker value={draft.avatar_variant ?? avatarVariantFor(draft.agent_id)}
            onChange={value => { setDraft({...draft,avatar_variant:value}); setIsDirty(true); }} disabled={applyPending} />
          <div className="im-agent-field">
            <Label.Root htmlFor="description">{t("agents.form.identity.description")}</Label.Root>
            <input
              id="description"
              className="im-input"
              value={draft.description}
              placeholder={t("agents.form.identity.descriptionPlaceholder")}
              onChange={(event) => {
                setErrorMessage(null);
                setIsDirty(true);
                setDraft({ ...draft, description: event.target.value });
              }}
            />
          </div>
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
        </section>

        {capabilities && !configurationError ? <>
        <section className="im-agent-card">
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
                    let next = {
                      ...current,
                      work_mode: mode,
                      ...(mode === "single_thread" ? { worker_policy: null } : {}),
                    };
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
        </section>

        <section className="im-agent-card">
          <h3 className="im-agent-card-title">{t("agents.redesign.model")}</h3>
          <div className="im-settings-model-fields">
            <ModelFallbackField
              label={t("agents.form.access.model")}
              labelHtmlFor="default-model"
              models={availableModels}
              primary={effectiveReasoningModel(draft.default_model, platformDefaultModel)}
              value={draft.model_fallbacks ?? []}
              onChange={(modelFallbacks) => {
                setErrorMessage(null);
                setIsDirty(true);
                setDraft({ ...draft, model_fallbacks: modelFallbacks });
              }}
            >
              <select
                id="default-model"
                className="im-input"
                value={draft.default_model ?? ""}
                onChange={(event) => {
                  setErrorMessage(null);
                  setIsDirty(true);
                  const defaultModel = event.target.value || null;
                  const effectiveModel = effectiveReasoningModel(defaultModel, platformDefaultModel);
                  setDraft({
                    ...draft,
                    default_model: defaultModel,
                    model_fallbacks: fallbacksAfterPrimaryChange(draft.model_fallbacks ?? [], effectiveModel),
                    reasoning_effort: reasoningEffortAfterModelChange(
                      modelOptions,
                      effectiveModel,
                      draft.reasoning_effort,
                    ),
                  });
                }}
              >
                <option value="">
                  {capabilities.platform_default_model
                    ? t("agents.form.access.modelPlatformDefault", { model: capabilities.platform_default_model })
                    : t("agents.form.access.modelPlatformDefaultPlain")}
                </option>
                {availableModels.map((model) => {
                  const providerName = model.provider_display_name || model.provider;
                  const providerSuffix = providerName ? ` · ${providerName}` : "";
                  const baseLabel = `${model.display_name || model.name}${providerSuffix}`;
                  return (
                    <option key={model.name} value={model.name}>
                      {model.name === capabilities.platform_default_model
                        ? `${baseLabel} ${t("agents.form.access.modelDefaultSuffix")}`
                        : baseLabel}
                    </option>
                  );
                })}
              </select>
            </ModelFallbackField>
            <ModelReasoningField
              idPrefix="create-agent"
              modelOptions={modelOptions}
              selectedModel={effectiveReasoningModel(draft.default_model, platformDefaultModel)}
              value={draft.reasoning_effort}
              applyPending={applyPending}
              onChange={(reasoningEffort) => {
                setErrorMessage(null);
                setIsDirty(true);
                setDraft({ ...draft, reasoning_effort: reasoningEffort });
              }}
            />
            <WorkerPolicyField
              workMode={draft.work_mode ?? "global"}
              value={draft.worker_policy ?? null}
              nodeCatalog={capabilities.worker_runtimes ?? []}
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
            />
          </div>
        </section>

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
            <button
              className="im-workspace-path-summary"
              type="button"
              onClick={() => {
                setDraft((current) => ({
                  ...current,
                  workspace_root: resolvedDefaultWorkspacePath ?? "",
                }));
                setWorkspaceMode("custom");
                resetWorkspaceFeedback();
                setIsDirty(true);
              }}
            >
              <span className="im-workspace-path-copy">
                <span>{t("agents.form.workspaceCreate.defaultPathLabel")}</span>
                <code>{defaultWorkspacePath}</code>
              </span>
              <span className="im-workspace-path-action">
                {t("agents.form.workspaceCreate.changePath")}
              </span>
            </button>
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
                    resetWorkspaceFeedback();
                    setIsDirty(true);
                  }}
                >
                  {t("agents.form.workspaceCreate.useDefault")}
                </button>
              </div>
              <input
                id="workspace-create-root"
                className="im-input im-agent-input-mono"
                autoFocus
                value={draft.workspace_root ?? ""}
                placeholder={t("agents.form.workspaceCreate.pathPlaceholder")}
                aria-describedby="workspace-create-help workspace-create-error"
                aria-invalid={Boolean(workspaceError)}
                onChange={(event) => {
                  setDraft({ ...draft, workspace_root: event.target.value });
                  resetWorkspaceFeedback();
                  setIsDirty(true);
                }}
              />
              <p id="workspace-create-help" className="im-agent-field-help">
                {t("agents.form.workspaceCreate.pathHelp")}
              </p>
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

        {/* Initial role, features and stable prompt preview. */}
        {capabilityEditor.toast}
        <CreateBehaviorCard
          draft={draft}
          catalog={catalog}
          inheritedRules={inheritedApprovalRules}
          capabilityFeatures={(catalog.features ?? []) as AgentFeature[]}
          selectedNodeId={selectedNodeId}
          workspaceMode={workspaceMode}
          workspaceRoot={normalizedDraft.workspace_root}
          onApprovalModeChange={(value) => {
            setIsDirty(true);
            setErrorMessage(null);
            setDraft({ ...draft, approval_mode: value });
          }}
          onInitialRoleChange={(value) => {
            setErrorMessage(null);
            setIsDirty(true);
            setDraft({ ...draft, initial_role: value });
          }}
          onFeatureToggle={(key, value) => {
            capabilitiesEditedRef.current = true;
            setErrorMessage(null);
            setIsDirty(true);
            if ((draft.work_mode ?? "global") === "global" && key === "proactive_planning") {
              proactiveDisabledInGlobalRef.current = !value;
            }
            void capabilityEditor.apply([{ kind: "feature", name: key, enabled: value }]);
          }}
          onScopeChange={(value) => {
            setErrorMessage(null);
            setIsDirty(true);
            setDraft({ ...draft, collaboration_scope: value });
          }}
        />

        <section className="im-agent-card">
          <div>
            <h3 className="im-agent-card-title">{t("agents.form.access.title")}</h3>
          </div>
          <div className="grid gap-4">
            <SkillSourceSelector
              testId="pill-selector-skills"
              label={t("agents.form.access.skills")}
              selected={draft.skills}
              selectionMode={draft.skills_selection_mode ?? "explicit_denylist"}
              options={capabilities.skills.filter(
                (skill) => skill.name !== "nano-proactive-care" || (draft.work_mode ?? "global") === "global"
              )}
              isLoading={createStateQuery.isLoading}
              errorMessage={createStateQuery.isError ? queryErrorDetail : null}
              onRetry={() => void createStateQuery.refetch()}
              onChange={(skills) => {
                capabilitiesEditedRef.current = true;
                setIsDirty(true);
                capabilityEditor.skills(skills);
              }}
            />
            <PillSelector
              testId="pill-selector-tools"
              collapsible
              defaultExpanded={false}
              countSummary={(enabled, total) => t("agents.form.access.toolsCount", { enabled, total })}
              label={t("agents.form.access.tools")}
              selected={[...new Set([...effectiveSelectedTools(normalizedDraft, catalog), ...catalog.fixed_tools])].filter(name => name !== 'memory')}
              fixed={catalog.fixed_tools}
              options={[
                ...capabilities.tools.map((tool) =>
                  tool.source_group === "workspace"
                    ? { ...tool, enabled: catalog.fixed_tools.includes(tool.name) || (effectiveSelectedTools(normalizedDraft, catalog).includes("plugin_manager") && tool.enabled !== false) }
                    : tool,
                ),
                ...catalog.fixed_tools.filter(name => !capabilities.tools.some(t => t.name === name)).map(name => ({ name })),
              ]}
              isLoading={createStateQuery.isLoading}
              errorMessage={createStateQuery.isError ? queryErrorDetail : null}
              onRetry={() => void createStateQuery.refetch()}
              onToggleOption={(option, nextEnabled) => {
                capabilitiesEditedRef.current = true;
                setIsDirty(true);
                capabilityEditor.toggleTool(option.name, nextEnabled);
              }}
              onChange={(toolAllowlist) => {
                capabilitiesEditedRef.current = true;
                setIsDirty(true);
                capabilityEditor.tools(toolAllowlist);
              }}
            />
            {effectiveSelectedTools(normalizedDraft, catalog).includes("computer_use") && selectedNodeId && (
              <BrowserPairingSection
                variant="agent-callout"
                nodeId={selectedNodeId}
                computerName={nodeLabel || undefined}
                online={isNodeOnline}
              />
            )}
          </div>

        </section>
        </> : configurationNotice}
      </div>
      <footer className="im-agent-detail-footer im-create-footer">
        {footerStatusText && <p className={footerStatusClass} role={footerStatusClass.includes("error") ? "alert" : "status"}>{footerStatusText}</p>}
        <div className="im-create-actions">
          <Link className="im-settings-action" to="/settings/agents">{t("agents.create.cancel")}</Link>
          <button className="im-settings-action im-settings-action-primary" type="submit" disabled={mutation.isPending || applyPending || hasStaleReasoning || Boolean(workerPolicyError) || !canCreate}>
            {mutation.isPending ? t("agents.redesign.creating") : t("agents.create.submit")}
          </button>
        </div>
      </footer>
      {blocker.state === "blocked" && (
        <div className={isMobile ? "chat-modal-bottom-sheet" : "chat-modal-backdrop"} role="presentation">
          <section className="chat-modal" role="dialog" aria-modal="true" aria-labelledby="agent-create-unsaved-title">
            <header className="chat-modal-header bg-white">
              {isMobile ? <div className="chat-modal-sheet-handle" aria-hidden="true"><div className="chat-modal-sheet-handle-bar" /></div> : null}
              <h2 id="agent-create-unsaved-title">{t("agents.create.unsavedExitTitle")}</h2>
            </header>
            <div className="chat-modal-body"><p className="m-0 text-sm text-slate-600">{t("agents.create.unsavedExitBody")}</p></div>
            <footer className="chat-modal-footer bg-white">
              <button className="chat-modal-btn-ghost" type="button" onClick={() => blocker.reset()}>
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

  return (
    <div className="flex h-full overflow-hidden">
      {!isMobile && <AgentsRailDesktop isCreatePage />}
      <div className="flex min-w-0 flex-1 overflow-hidden">{createPanel}</div>
    </div>
  );
}
