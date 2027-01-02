import { singleThreadCreationEnabled } from "@nano/product-contracts/capabilities";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { getCurrentLanguage } from "../i18n";
import {
  cloneDesktopSoloAgent,
  connectDesktopLocalNode,
  getDesktopSoloBridgeAssets,
  getDesktopWorkspaces,
  importDesktopSoloModels,
  type DesktopSoloBridgeAgentSummary,
} from "./desktop-api";
import {
  getDesktopImOrigin,
  isDesktopClient,
  isDesktopSoloMode,
} from "./desktop-context";
import {desktopDigest, type DesktopSubmit} from "./pa-desktop-handoff";
import "./desktop.css";

export type SoloBridgeDialogMode = "models" | "agents";

/** Query desensitized Solo assets when running inside a Desktop Remote (Team) workspace. */
export function useDesktopSoloBridgeAssets() {
  const enabled = isDesktopClient() && !isDesktopSoloMode();
  const origin = getDesktopImOrigin() ?? "";
  return useQuery({
    queryKey: ["desktop", "solo-bridge-assets", origin],
    queryFn: getDesktopSoloBridgeAssets,
    enabled,
    retry: false,
    staleTime: 10_000,
  });
}

export interface SoloToTeamBridgeDialogProps {
  open: boolean;
  mode: SoloBridgeDialogMode;
  onClose: () => void;
  onImported?: () => void;
  handoff?: {submit: DesktopSubmit; target: string; source?:string};
}

/** Modal dialog for 1-click importing Solo model services or cloning ordinary digital employees into the active Team node. */
export function SoloToTeamBridgeDialog({
  open,
  mode,
  onClose,
  onImported,
  handoff,
}: SoloToTeamBridgeDialogProps) {
  const zh = getCurrentLanguage() === "zh";
  const text = (cn: string, en: string) => (zh ? cn : en);
  const queryClient = useQueryClient();
  const assetsQuery = useDesktopSoloBridgeAssets();
  const assets = useMemo(() => {
    const current = assetsQuery.data;
    if (!current || singleThreadCreationEnabled) return current;
    return { ...current, agents: current.agents.filter(agent => agent.work_mode === "global") };
  }, [assetsQuery.data]);
  const workspaces = useQuery({queryKey:["desktop","workspaces"], queryFn:getDesktopWorkspaces, enabled:open, retry:false});
  const sourceTeamName = workspaces.data?.items.find(item => item.mode === "solo")?.team_name || text("本机团队", "Local crew");

  const [activeTab, setActiveTab] = useState<SoloBridgeDialogMode>(mode);
  const [selectedProviders, setSelectedProviders] = useState<string[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState<string>("");
  const [targetDisplayName, setTargetDisplayName] = useState<string>("");
  const [scope, setScope] = useState<"team" | "project" | "owner_only">("team");
  const [workspaceStrategy, setWorkspaceStrategy] = useState<
    "new_isolated" | "reuse_source"
  >("new_isolated");
  const [memoryStrategy, setMemoryStrategy] = useState<
    "empty" | "copy_snapshot"
  >("empty");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successBanner, setSuccessBanner] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setActiveTab(mode);
    setError(null);
    setSuccessBanner(null);
    setAdvancedOpen(false);
    void assetsQuery.refetch();
  }, [open, mode]);

  useEffect(() => {
    if (!assets) return;
    const readyServices = assets.model_services.filter(
      (svc) => svc.credential_ready,
    );
    const fresh = readyServices
      .filter((svc) => !svc.already_on_team_node)
      .map((svc) => svc.provider_name);
    setSelectedProviders(
      fresh.length > 0
        ? fresh
        : readyServices.map((svc) => svc.provider_name),
    );
    if (assets.agents.length > 0) {
      const current =
        assets.agents.find((a) => a.agent_id === selectedAgentId) ??
        assets.agents[0];
      if (current && current.agent_id !== selectedAgentId) {
        applyAgentDefaults(current);
      }
    }
  }, [assets]);

  function applyAgentDefaults(agent: DesktopSoloBridgeAgentSummary) {
    setSelectedAgentId(agent.agent_id);
    setTargetDisplayName(agent.display_name);
    setWorkspaceStrategy(agent.default_workspace_strategy);
    setMemoryStrategy("empty");
    setError(null);
    setSuccessBanner(null);
  }

  const selectedAgent = useMemo(
    () =>
      assets?.agents.find((a) => a.agent_id === selectedAgentId) ??
      assets?.agents[0] ??
      null,
    [assets?.agents, selectedAgentId],
  );

  const modelDisplayMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const svc of assets?.model_services ?? []) {
      for (const m of svc.models) {
        const human = m.display_name || m.id || m.name;
        map.set(m.name, human);
        map.set(`${svc.provider_name}/${m.id}`, human);
      }
    }
    return map;
  }, [assets?.model_services]);

  function formatAgentModelLabel(rawModel: string): string {
    const mapped = modelDisplayMap.get(rawModel);
    if (mapped) return mapped;
    return rawModel.replace(/^nano-[0-9a-f-]{36}\//i, "");
  }

  if (
    !open ||
    !isDesktopClient() ||
    isDesktopSoloMode() ||
    !assets?.solo_initialized ||
    assets.team_node_status.ownership === "foreign_owner"
  ) {
    return null;
  }

  const nodeStatus = assets.team_node_status;
  const needsNodeConnect =
    nodeStatus.ownership === "unbound" ||
    nodeStatus.ownership === "takeover_available";

  async function handleConnectNodeOnly() {
    setBusy(true);
    setError(null);
    try {
      await connectDesktopLocalNode();
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: ["desktop", "solo-bridge-assets"],
        }),
        queryClient.invalidateQueries({ queryKey: ["nodes"] }),
        queryClient.invalidateQueries({ queryKey: ["onboarding"] }),
        queryClient.invalidateQueries({ queryKey: ["node-setup"] }),
      ]);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : text("连接本机节点失败", "Failed to connect local node"),
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleImportModels() {
    if (selectedProviders.length === 0) {
      setError(
        text(
          "请至少勾选一个要导入的模型服务",
          "Select at least one model service to import",
        ),
      );
      return;
    }
    setBusy(true);
    setError(null);
    setSuccessBanner(null);
    try {
      if (needsNodeConnect && !handoff) {
        await connectDesktopLocalNode();
      }
      const run = () => importDesktopSoloModels({providers: selectedProviders});
      const res = handoff ? await handoff.submit(run, result => {
        const providers = selectedProviders.map(name => result.provider_name_map[name]);
        if (providers.some(name => !name)) return {kind:"unconfirmed"};
        return {kind:"imported",providers:providers.map(desktopDigest)};
      }) : await run();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["nodes"] }),
        queryClient.invalidateQueries({ queryKey: ["node-setup"] }),
        queryClient.invalidateQueries({ queryKey: ["models"] }),
        queryClient.invalidateQueries({ queryKey: ["agents"] }),
        queryClient.invalidateQueries({ queryKey: ["onboarding"] }),
        queryClient.invalidateQueries({
          queryKey: ["desktop", "solo-bridge-assets"],
        }),
      ]);
      setSuccessBanner(
        text(
          `已将 ${res.imported_providers.length} 个模型服务（${res.imported_models.length} 个模型）导入当前团队节点。`,
          `Imported ${res.imported_providers.length} model service(s) (${res.imported_models.length} models) to your team node.`,
        ),
      );
      onImported?.();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : text("导入模型服务失败", "Failed to import model services"),
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleCloneAgent() {
    if (!selectedAgent) return;
    const trimmedName = targetDisplayName.trim();
    if (!trimmedName) {
      setError(text("请填写助手名称", "Enter an assistant name"));
      return;
    }
    if (!selectedAgent.role_within_limit) {
      return;
    }
    setBusy(true);
    setError(null);
    setSuccessBanner(null);
    try {
      if (needsNodeConnect && !handoff) {
        await connectDesktopLocalNode();
      }
      const run = () => cloneDesktopSoloAgent({
        source_agent_id: selectedAgent.agent_id,
        display_name: trimmedName,
        collaboration_scope: scope,
        workspace_strategy: workspaceStrategy,
        memory_strategy: memoryStrategy,
        auto_import_required_models: true,
      });
      const res = handoff ? await handoff.submit(run, result => ({kind:"cloned",agent_id:result.agent_id})) : await run();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["agents"] }),
        queryClient.invalidateQueries({ queryKey: ["public-agents"] }),
        queryClient.invalidateQueries({ queryKey: ["contacts"] }),
        queryClient.invalidateQueries({ queryKey: ["conversations"] }),
        queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] }),
        queryClient.invalidateQueries({ queryKey: ["owned-agent-summaries"] }),
        queryClient.invalidateQueries({
          queryKey: ["desktop", "solo-bridge-assets"],
        }),
      ]);
      setSuccessBanner(
        text(
          `已导入助手「${res.display_name}」到当前团队节点。`,
          `Imported assistant "${res.display_name}" to your team node.`,
        ),
      );
      onImported?.();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : text("导入助手失败", "Failed to import assistant"),
      );
    } finally {
      setBusy(false);
    }
  }

  function toggleProvider(providerName: string) {
    setSelectedProviders((prev) =>
      prev.includes(providerName)
        ? prev.filter((p) => p !== providerName)
        : [...prev, providerName],
    );
  }

  return createPortal(
    <div
      className="desktop-bind-overlay"
      style={{ zIndex: 1000 }}
      data-testid="solo-to-team-bridge-dialog"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) {
          onClose();
        }
      }}
    >
      <div
        className="desktop-bind-card desktop-bridge-modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="solo-bridge-dialog-title"
      >
        <p>{text("来源团队：", "From crew: ")}{handoff?.source || sourceTeamName}</p>
        {handoff && <p>{text("目标团队", "Destination team")} · {handoff.target}</p>}
        <div className="desktop-bridge-header">
          <h2 id="solo-bridge-dialog-title" style={{ margin: 0 }}>
            {activeTab === "models"
              ? text("从其他团队导入模型服务", "Import models from another crew")
              : text("从其他团队导入助手", "Import assistant from another crew")}
          </h2>
          {!handoff && <div className="desktop-os-segmented" style={{ marginBottom: 0 }}>
            <button
              type="button"
              aria-pressed={activeTab === "models"}
              disabled={busy}
              onClick={() => {
                setActiveTab("models");
                setError(null);
                setSuccessBanner(null);
              }}
            >
              {text("模型服务", "Models")}
            </button>
            <button
              type="button"
              aria-pressed={activeTab === "agents"}
              disabled={busy}
              onClick={() => {
                setActiveTab("agents");
                setError(null);
                setSuccessBanner(null);
              }}
            >
              {text("助手", "Assistants")}
            </button>
          </div>}
        </div>

        {needsNodeConnect && (
          <div
            className="desktop-server-callout"
            style={{ marginTop: 12, marginBottom: 12 }}
            data-testid="solo-bridge-connect-node-callout"
          >
            <strong>
              {text(
                "尚未将本机节点接入当前团队",
                "Local node is not connected to this team yet",
              )}
            </strong>
            <p
              style={{
                margin: "0 0 10px",
                fontSize: 12.5,
                color: "var(--im-text-muted)",
              }}
            >
              {text(
                "模型凭据与助手工作文件保存在你的本机节点上，不会上传给团队服务器。点击下方按钮一键连接本机节点，或直接点击导入自动完成连接。",
                "Model credentials and work files stay on your local node. Connect your local node first, or click Import below to connect automatically.",
              )}
            </p>
            <button
              type="button"
              className="desktop-btn compact"
              data-testid="solo-bridge-connect-node-btn"
              disabled={busy}
              onClick={() => void handleConnectNodeOnly()}
            >
              {busy
                ? text("正在连接节点…", "Connecting node…")
                : text("一键连接本机节点", "Connect local node")}
            </button>
          </div>
        )}

        {activeTab === "models" ? (
          <div style={{ marginTop: 12 }}>
            <p
              style={{
                fontSize: 13,
                color: "var(--im-text-muted)",
                margin: "0 0 12px",
                lineHeight: 1.55,
              }}
            >
              {text(
                "在本机团队配好的模型连接可一键复用到当前团队节点，全程在本机节点内部完成，无需重新粘贴密钥。",
                "Reuse model services configured in your local crew directly on your local team node without re-entering API keys.",
              )}
            </p>

            {assets.model_services.length === 0 ? (
              <p className="desktop-bridge-empty">
                {text(
                  "本机团队尚未配置可复用的模型服务。",
                  "No model services configured in local crew yet.",
                )}
              </p>
            ) : (
              <div
                className="desktop-bridge-list"
                data-testid="solo-bridge-models-list"
              >
                {assets.model_services.map((svc) => {
                  const checked = selectedProviders.includes(svc.provider_name);
                  return (
                    <label
                      key={svc.provider_name}
                      className={`desktop-bridge-row${checked ? " is-selected" : ""}`}
                      data-testid={`solo-bridge-model-${svc.provider_name}`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!svc.credential_ready || busy}
                        onChange={() => toggleProvider(svc.provider_name)}
                      />
                      <div className="desktop-bridge-row-body">
                        <div className="desktop-workspace-title-row">
                          <strong>{svc.display_name}</strong>
                          <span className="desktop-chip muted">
                            {svc.protocol}
                          </span>
                          {svc.already_on_team_node && (
                            <span className="desktop-chip online">
                              {text("已接入", "Connected")}
                            </span>
                          )}
                          {!svc.credential_ready && (
                            <span className="desktop-chip warn">
                              {text("凭据未就绪", "Credential missing")}
                            </span>
                          )}
                        </div>
                        <div className="desktop-workspace-sub">
                          {svc.models.map((m) => m.display_name || m.name).join(" · ")}
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          <div style={{ marginTop: 12 }}>
            <div
              className="desktop-bridge-privacy-note"
              data-testid="solo-bridge-pa-privacy-note"
            >
              {text(
                "个人专属助手与个人聊天记录仅保存在本机团队，不会导入团队。",
                "Your personal assistant and private chat history stay in your local crew and are never imported into a team.",
              )}
            </div>

            {assets.agents.length === 0 ? (
              <p className="desktop-bridge-empty">
                {text(
                  "本机团队暂无可导入的数字员工助手（可在本机团队「助手」页新建后随时导入）。",
                  "No standalone assistants in your local crew yet.",
                )}
              </p>
            ) : (
              <>
                <div
                  className="desktop-bridge-list"
                  data-testid="solo-bridge-agents-list"
                >
                  {assets.agents.map((agent) => {
                    const active = selectedAgent?.agent_id === agent.agent_id;
                    return (
                      <button
                        key={agent.agent_id}
                        type="button"
                        className={`desktop-bridge-agent-card${active ? " is-selected" : ""}`}
                        data-testid={`solo-bridge-agent-${agent.agent_id}`}
                        disabled={busy}
                        onClick={() => applyAgentDefaults(agent)}
                      >
                        <div className="desktop-workspace-title-row">
                          <strong>{agent.display_name}</strong>
                          {agent.default_model && (
                            <span className="desktop-chip muted">
                              {formatAgentModelLabel(agent.default_model)}
                            </span>
                          )}
                          {!agent.role_within_limit && (
                            <span className="desktop-chip warn">
                              {text("设定超长", "Role too long")}
                            </span>
                          )}
                        </div>
                        {agent.description && (
                          <div className="desktop-workspace-sub">
                            {agent.description}
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>

                {selectedAgent && (
                  <div className="desktop-bridge-form">
                    <div className="local-field">
                      <label htmlFor="solo-bridge-agent-name">
                        {text("导入后的助手名称", "Assistant name in team")}
                      </label>
                      <input
                        id="solo-bridge-agent-name"
                        data-testid="solo-bridge-agent-name-input"
                        className="desktop-text-input"
                        value={targetDisplayName}
                        maxLength={80}
                        disabled={busy}
                        onChange={(e) => setTargetDisplayName(e.target.value)}
                      />
                    </div>

                    <div className="local-field">
                      <span>{text("协作可见范围", "Collaboration visibility")}</span>
                      <div
                        className="desktop-os-segmented"
                        role="group"
                        aria-label={text("协作可见范围", "Collaboration visibility")}
                        style={{ marginBottom: 4, width: "100%" }}
                      >
                        {(
                          [
                            ["team", text("团队共享", "Team")],
                            ["project", text("项目级", "Project")],
                            ["owner_only", text("仅自己可见", "Only me")],
                          ] as const
                        ).map(([val, label]) => (
                          <button
                            key={val}
                            type="button"
                            style={{ flex: 1 }}
                            aria-pressed={scope === val}
                            data-testid={`solo-bridge-scope-${val}`}
                            disabled={busy}
                            onClick={() => setScope(val)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      {scope === "project" && (
                        <p
                          className="desktop-bridge-inline-tip"
                          data-testid="solo-bridge-project-scope-tip"
                        >
                          {text(
                            "导入后将该助手拉入目标私密群，群内成员即可看到并与之协作。",
                            "After importing, invite this assistant into a private group so members in that group can see and collaborate with it.",
                          )}
                        </p>
                      )}
                    </div>

                    <div>
                      <button
                        type="button"
                        className="desktop-btn subtle compact"
                        data-testid="solo-bridge-advanced-toggle"
                        aria-expanded={advancedOpen}
                        onClick={() => setAdvancedOpen((prev) => !prev)}
                      >
                        {text("高级选项", "Advanced options")}{" "}
                        <span aria-hidden="true">
                          {advancedOpen ? "▾" : "▸"}
                        </span>
                      </button>

                      {advancedOpen && (
                        <div
                          className="desktop-bridge-advanced-panel"
                          data-testid="solo-bridge-advanced-panel"
                        >
                          <div className="local-field">
                            <span className="desktop-bridge-section-label">
                              {text("工作目录", "Workspace directory")}
                            </span>
                            <label className="desktop-bridge-radio">
                              <input
                                type="radio"
                                name="solo-bridge-workspace"
                                checked={workspaceStrategy === "new_isolated"}
                                disabled={busy}
                                onChange={() =>
                                  setWorkspaceStrategy("new_isolated")
                                }
                              />
                              <span>
                                {text(
                                  "默认新建独立工作目录",
                                  "Create a new isolated directory",
                                )}
                                {selectedAgent.default_workspace_strategy ===
                                "new_isolated"
                                  ? text("（推荐）", " (Recommended)")
                                  : ""}
                              </span>
                            </label>
                            <label className="desktop-bridge-radio">
                              <input
                                type="radio"
                                name="solo-bridge-workspace"
                                checked={workspaceStrategy === "reuse_source"}
                                disabled={busy}
                                onChange={() =>
                                  setWorkspaceStrategy("reuse_source")
                                }
                              />
                              <span>
                                {text(
                                  `复用原工作目录 (${selectedAgent.workspace_root})`,
                                  `Reuse existing directory (${selectedAgent.workspace_root})`,
                                )}
                                {selectedAgent.default_workspace_strategy ===
                                "reuse_source"
                                  ? text("（推荐）", " (Recommended)")
                                  : ""}
                              </span>
                            </label>
                          </div>

                          <div className="local-field" style={{ marginTop: 10 }}>
                            <span className="desktop-bridge-section-label">
                              {text("知识记忆", "Knowledge memory")}
                            </span>
                            <label className="desktop-bridge-radio">
                              <input
                                type="radio"
                                name="solo-bridge-memory"
                                checked={memoryStrategy === "empty"}
                                disabled={busy}
                                onChange={() => setMemoryStrategy("empty")}
                              />
                              <span>
                                {text(
                                  "空白起步（推荐）",
                                  "Start with clean memory (Recommended)",
                                )}
                              </span>
                            </label>
                            <label className="desktop-bridge-radio">
                              <input
                                type="radio"
                                name="solo-bridge-memory"
                                checked={memoryStrategy === "copy_snapshot"}
                                disabled={!selectedAgent.has_memory_files || busy}
                                onChange={() =>
                                  setMemoryStrategy("copy_snapshot")
                                }
                              />
                              <span>
                                {text(
                                  "复制本机团队当前记忆快照",
                                  "Copy current memory snapshot from local crew",
                                )}
                                {!selectedAgent.has_memory_files
                                  ? text(
                                      "（当前无记忆文件）",
                                      " (no memory files)",
                                    )
                                  : ""}
                              </span>
                            </label>
                          </div>
                        </div>
                      )}
                    </div>

                    {!selectedAgent.role_within_limit && (
                      <p
                        className="node-form-error"
                        role="alert"
                        data-testid="solo-bridge-role-limit-warning"
                      >
                        {text(
                          `该助手的角色设定共 ${selectedAgent.role_chars} 字，超出团队上限，请先回到本机团队精简后再导入。`,
                          `This assistant's role description (${selectedAgent.role_chars} chars) exceeds the team limit. Shorten it in local crew before importing.`,
                        )}
                      </p>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {successBanner && (
          <div
            className="desktop-bridge-success"
            role="status"
            data-testid="solo-bridge-success-banner"
          >
            {successBanner}
          </div>
        )}

        {error && (
          <p className="node-form-error" role="alert" style={{ marginTop: 10 }}>
            {error}
          </p>
        )}

        <div
          className="desktop-action-row desktop-modal-sticky-footer"
          style={{ justifyContent: "flex-end" }}
        >
          <button
            type="button"
            className="desktop-btn"
            disabled={busy}
            onClick={onClose}
          >
            {text("关闭", "Close")}
          </button>
          {activeTab === "models" ? (
            <button
              type="button"
              className="desktop-btn primary"
              data-testid="solo-bridge-import-models-btn"
              disabled={
                busy ||
                assets.model_services.length === 0 ||
                selectedProviders.length === 0
              }
              onClick={() => void handleImportModels()}
            >
              {busy
                ? text("正在导入…", "Importing…")
                : text("一键导入到当前团队节点", "Import to team node")}
            </button>
          ) : (
            <button
              type="button"
              className="desktop-btn primary"
              data-testid="solo-bridge-clone-agent-btn"
              disabled={
                busy ||
                !selectedAgent ||
                !selectedAgent.role_within_limit ||
                !targetDisplayName.trim()
              }
              onClick={() => void handleCloneAgent()}
            >
              {busy
                ? text("正在导入…", "Importing…")
                : text("导入到当前团队节点", "Import assistant")}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
