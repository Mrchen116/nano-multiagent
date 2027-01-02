import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import { isDesktopClient } from "../../../desktop/desktop-context";
import { DesktopLocalNodeDetailSections } from "../../../desktop/desktop-local-node-detail-sections";
import { useDesktopLocalNode } from "../../../desktop/use-desktop-local-node";
import { useTranslation } from "../../../i18n";
import { useAuthStore } from "../../auth/auth-store";
import { getOnboarding } from "../../onboarding/onboarding-api";
import { listNodes, updateNode, type NodeSettingsProfile } from "../im-settings-api";
import { NodeConnectGuide } from "./node-connect-guide";
import { NodeDetails } from "./node-details";
import { lastSeenTime } from "./node-display";
import { NodeConnectDialog, NodeIcon } from "./node-surface";
import { NodeUpdatePanel, nodeUpdateActive } from "./node-update-panel";
import "./nodes-page.css";

/** Unified full-width Node Detail subpage (`/settings/nodes/:nodeId`) inside Settings Center. */
export function NodeDetailPage() {
  const { nodeId = "" } = useParams<{ nodeId: string }>();
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const text = (cn: string, en: string) => (zh ? cn : en);
  const userId = useAuthStore((s) => s.user?.id);
  const desktopMode = isDesktopClient();
  const client = useQueryClient();
  const { search, hash } = useLocation();
  const returnFocus = useRef<HTMLElement | null>(null);
  const [recoveryNodeId, setRecoveryNodeId] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ["settings", "nodes"],
    queryFn: ({ signal }) => listNodes(signal),
    refetchInterval: (q) => (q.state.data?.some((n) => nodeUpdateActive(n.update)) ? 2000 : 60000),
  });
  const onboardingQuery = useQuery({
    queryKey: ["onboarding", userId],
    queryFn: getOnboarding,
    enabled: Boolean(userId),
  });

  const nodes = query.data ?? [];
  const local = useDesktopLocalNode(nodes, { scope: "detail" });
  const decodedId = (() => {
    try {
      return decodeURIComponent(nodeId);
    } catch {
      return nodeId;
    }
  })();

  const isLocalNode = Boolean(desktopMode && local.isManagedLocal && local.inspect?.node_id === decodedId);
  const remoteNode = nodes.find((n) => n.node_id === decodedId);

  const mutation = useMutation({
    mutationFn: ({ node, alias }: { node: NodeSettingsProfile; alias: string }) =>
      updateNode(node.node_id, {
        alias,
        relay_enabled: node.relay_enabled,
        reporting_enabled: node.reporting_enabled,
      }),
    onSuccess: async (saved) => {
      client.setQueryData<NodeSettingsProfile[]>(["settings", "nodes"], (rows) =>
        rows?.map((n) => (n.node_id === saved.node_id ? { ...n, alias: saved.alias } : n)),
      );
      await Promise.all([
        client.invalidateQueries({ queryKey: ["settings", "nodes"] }),
        client.invalidateQueries({ queryKey: ["chat", "nodes"] }),
        client.invalidateQueries({ queryKey: ["contacts"] }),
      ]);
    },
  });

  const [localRenaming, setLocalRenaming] = useState(false);
  const [localRenameDraft, setLocalRenameDraft] = useState("");
  const [localRenameEmpty, setLocalRenameEmpty] = useState(false);
  const [localRenameSaved, setLocalRenameSaved] = useState(false);

  const pairBrowserParam = new URLSearchParams(search).get("pair_browser") === "1";

  useEffect(() => {
    if (hash !== "#runtime-settings") return;
    const target = document.getElementById("runtime-settings");
    target?.scrollIntoView?.({ block: "start", behavior: "smooth" });
  }, [hash, isLocalNode, remoteNode?.node_id]);

  function openRecovery(id: string) {
    returnFocus.current = document.activeElement as HTMLElement;
    setRecoveryNodeId(id);
  }

  useEffect(() => {
    if (local.conflictLocked && localRenaming) {
      setLocalRenaming(false);
      local.setRenamingActive(false);
    }
  }, [local.conflictLocked, localRenaming, local]);

  const recoveryNode = recoveryNodeId ? nodes.find((n) => n.node_id === recoveryNodeId) : undefined;
  const stillLoading = !isLocalNode && (query.isPending || (desktopMode && local.inspectQuery.isPending));

  const remoteAgentsForLocal = (onboardingQuery.data?.agents ?? [])
    .filter((a) => a.node_id === decodedId)
    .map((a) => ({ agent_id: a.agent_id, display_name: a.display_name }));

  const localLastSeen = local.matchedNode?.last_heartbeat_at
    ? lastSeenTime(local.matchedNode.last_heartbeat_at, i18n.language)
    : local.online
      ? text("刚刚", "Just now")
      : t("computers.noConnection");

  return (
    <div className="nodes-page" data-testid="node-detail-page">
      <main className="nodes-frame">
        <Link className="nodes-breadcrumb" to="/settings/nodes" data-testid="node-detail-back">
          <NodeIcon name="back" />
          <span>{t("computers.title")}</span>
        </Link>

        {stillLoading ? (
          <div role="status" aria-label={t("settings.nodes.loading")}>
            <div className="nodes-skeleton" />
            <div className="nodes-skeleton" />
          </div>
        ) : !isLocalNode && !remoteNode && query.isError && query.data === undefined ? (
          <section className="nodes-empty-card">
            <div className="nodes-icon-badge">
              <NodeIcon name="info" />
            </div>
            <h2>{t("settings.nodes.loadFailed")}</h2>
            <p>{t("computers.loadHelp")}</p>
            <button type="button" className="nodes-btn primary" onClick={() => void query.refetch()}>
              {t("common.retry")}
            </button>
          </section>
        ) : isLocalNode && local.inspect ? (
          <div data-testid="desktop-local-node-detail">
            <header className="nodes-detail-hero">
              <div className="nodes-detail-hero-left">
                <div className={`nodes-detail-hero-icon${local.online ? " online" : ""}`}>
                  <NodeIcon name="computer" />
                </div>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="nodes-detail-hero-title-row">
                    <h1>{local.displayName}</h1>
                    <span className="nodes-chip local">{text("本机", "This device")}</span>
                    <span className={`nodes-chip ${local.statusTone}`} data-testid={`node-status-pill-${decodedId}`}>
                      <span className={`nodes-dot ${local.statusTone}`} />
                      {local.localStatusLabel}
                    </span>
                    {!localRenaming && local.canManageRemote && local.matchedNode && !local.conflictLocked && (
                      <button
                        type="button"
                        className="nodes-rename-trigger"
                        onClick={() => {
                          setLocalRenameDraft(local.displayName);
                          setLocalRenameEmpty(false);
                          setLocalRenameSaved(false);
                          mutation.reset();
                          setLocalRenaming(true);
                          local.setRenamingActive(true);
                        }}
                      >
                        {t("computers.rename")}
                      </button>
                    )}
                    {!localRenaming && localRenameSaved && (
                      <span className="nodes-inline-saved" role="status">
                        ✓ {t("computers.saved")}
                      </span>
                    )}
                  </div>
                  {localRenaming && local.matchedNode && !local.conflictLocked && (
                    <form
                      className="nodes-rename-form"
                      style={{ marginTop: 10 }}
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!local.canManageRemote || mutation.isPending) return;
                        if (!localRenameDraft.trim()) {
                          setLocalRenameEmpty(true);
                          return;
                        }
                        void mutation
                          .mutateAsync({ node: local.matchedNode!, alias: localRenameDraft.trim() })
                          .then(() => {
                            setLocalRenaming(false);
                            local.setRenamingActive(false);
                            setLocalRenameSaved(true);
                          })
                          .catch(() => {});
                      }}
                    >
                      <input
                        className="nodes-input"
                        value={localRenameDraft}
                        autoFocus
                        disabled={mutation.isPending}
                        aria-label={t("computers.name")}
                        onChange={(e) => {
                          setLocalRenameDraft(e.target.value);
                          setLocalRenameEmpty(false);
                          mutation.reset();
                        }}
                      />
                      <button type="submit" className="nodes-btn primary sm" disabled={mutation.isPending || !local.canManageRemote}>
                        {mutation.isPending ? t("settings.nodes.saving") : t("computers.saveName")}
                      </button>
                      <button
                        type="button"
                        className="nodes-btn sm"
                        disabled={mutation.isPending}
                        onClick={() => {
                          setLocalRenaming(false);
                          local.setRenamingActive(false);
                          mutation.reset();
                        }}
                      >
                        {t("common.cancel")}
                      </button>
                      {(localRenameEmpty || mutation.isError) && (
                        <p className="nodes-field-error" role="alert">
                          {t(localRenameEmpty ? "computers.nameRequired" : "computers.saveFailed")}
                        </p>
                      )}
                    </form>
                  )}
                  <div className="nodes-detail-hero-meta">
                    <span>{t("settings.nodes.version")} {local.versionText}</span>
                    <span>{t("computers.lastOnline")} {localLastSeen}</span>
                  </div>
                </div>
              </div>
              <div className="nodes-detail-hero-actions">
                {local.running ? (
                  <>
                    <button
                      type="button"
                      className="nodes-btn sm"
                      disabled={local.lifecycleMutation.isPending}
                      onClick={() => local.lifecycleMutation.mutate({ action: "restart" })}
                    >
                      {local.lifecycleMutation.isPending ? text("处理中…", "Working…") : text("重启", "Restart")}
                    </button>
                    <button
                      type="button"
                      className="nodes-btn sm"
                      disabled={local.lifecycleMutation.isPending}
                      onClick={() => local.lifecycleMutation.mutate({ action: "stop" })}
                    >
                      {text("停止", "Stop")}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="nodes-btn primary sm"
                    disabled={local.lifecycleMutation.isPending || local.conflictLocked}
                    onClick={() => local.lifecycleMutation.mutate({ action: "start" })}
                  >
                    {local.lifecycleMutation.isPending ? text("启动中…", "Starting…") : text("启动", "Start")}
                  </button>
                )}
                {local.online && local.matchedNode ? (
                  <Link
                    className="nodes-btn hero sm"
                    to={`/settings/nodes/${encodeURIComponent(local.matchedNode.node_id)}/agents/new`}
                  >
                    <NodeIcon name="plus" />
                    {t("computers.createAssistant")}
                  </Link>
                ) : (
                  <button type="button" className="nodes-btn sm" disabled>
                    <NodeIcon name="plus" />
                    {t("computers.createAssistant")}
                  </button>
                )}
              </div>
            </header>

            {local.matchedNode?.update && (
              <div className="nodes-detail-update-wrap">
                <NodeUpdatePanel
                  nodeId={local.matchedNode.node_id}
                  update={local.matchedNode.update}
                  variant="detail"
                  onInstructions={() => openRecovery(local.matchedNode!.node_id)}
                />
              </div>
            )}

            <DesktopLocalNodeDetailSections
              local={local}
              onOpenRecovery={openRecovery}
              defaultPairBrowserOpen={pairBrowserParam}
              remoteAgents={remoteAgentsForLocal}
              returnTo={`/settings/nodes/${encodeURIComponent(decodedId)}`}
            />
          </div>
        ) : remoteNode ? (
          <NodeDetails
            key={remoteNode.node_id}
            node={remoteNode}
            pending={mutation.isPending}
            error={mutation.isError}
            save={(alias) => mutation.mutateAsync({ node: remoteNode, alias })}
            resetError={mutation.reset}
            defaultPairBrowserOpen={pairBrowserParam}
            onOpenRecovery={openRecovery}
          />
        ) : (
          <section className="nodes-empty-card" data-testid="node-not-found">
            <div className="nodes-icon-badge">
              <NodeIcon name="computer" />
            </div>
            <h2>{t("computers.notFound")}</h2>
            <p>{text("该节点可能已移除或归属其他账号。", "This node may have been removed or belongs to another account.")}</p>
            <Link className="nodes-btn primary" to="/settings/nodes">
              {t("computers.backToList")}
            </Link>
          </section>
        )}

        {recoveryNodeId && (
          <NodeConnectDialog
            title={t("computers.recoveryTitle")}
            returnFocus={returnFocus}
            onClose={() => setRecoveryNodeId(null)}
          >
            <NodeConnectGuide
              node={recoveryNode}
              onRefresh={() => {
                void query.refetch();
                setRecoveryNodeId(null);
              }}
            />
          </NodeConnectDialog>
        )}
      </main>
    </div>
  );
}
