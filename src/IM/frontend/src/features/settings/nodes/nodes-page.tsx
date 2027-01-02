import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { isDesktopClient } from "../../../desktop/desktop-context";
import { DesktopNodeOnboardingBanner } from "../../../desktop/desktop-node-onboarding-banner";
import { useSoloWorkspaceState } from "../../../desktop/solo-mode";
import { useDesktopLocalNode } from "../../../desktop/use-desktop-local-node";
import { useIsMobile } from "../../../hooks/use-is-mobile";
import { useTranslation } from "../../../i18n";
import { listNodes } from "../im-settings-api";
import { NodeConnectGuide } from "./node-connect-guide";
import { computerName, computerVersion, formatVersionBadge, isComputerOnline, lastSeenTime, NodeStatus } from "./node-display";
import { NodeConnectDialog, NodeIcon } from "./node-surface";
import { NodeUpdatePanel, nodeUpdateActive, nodeUpdateNeedsRecovery, nodeUpdateSwitching } from "./node-update-panel";
import "./nodes-page.css";

/** Unified commercial Nodes directory (`/settings/nodes`) inside Settings Center. */
export function NodesPage() {
  const { t, i18n } = useTranslation();
  const isMobile = useIsMobile();
  const desktopMode = isDesktopClient();
  const { isSoloOwnerSession } = useSoloWorkspaceState();
  const zh = i18n.language.startsWith("zh");
  const text = (cn: string, en: string) => (zh ? cn : en);
  const { hash, search } = useLocation();
  const navigate = useNavigate();
  const returnFocus = useRef<HTMLElement | null>(null);
  const handledNodeParamRef = useRef<string | null>(null);
  const handledPairParamRef = useRef<string | null>(null);
  const [dialog, setDialog] = useState<{ kind: "connect" | "recovery"; id?: string } | null>(null);

  const query = useQuery({
    queryKey: ["settings", "nodes"],
    queryFn: ({ signal }) => listNodes(signal),
    refetchInterval: (q) => (q.state.data?.some((n) => nodeUpdateActive(n.update)) ? 2000 : 60000),
  });

  const nodes = query.data ?? [];
  const local = useDesktopLocalNode(nodes, { scope: "status" });
  const localNodeId = desktopMode && local.isManagedLocal ? local.inspect?.node_id : undefined;
  const localOwnership = local.inspect?.ownership;
  const remoteNodes = localNodeId ? nodes.filter((n) => n.node_id !== localNodeId) : nodes;

  const searchParams = new URLSearchParams(search);
  const pairBrowserParam = searchParams.get("pair_browser");
  const nodeParam = searchParams.get("node");

  // Backward compatibility: `/settings/nodes?node=<id>` redirects cleanly to `/settings/nodes/<id>#runtime-settings`.
  useEffect(() => {
    if (!nodeParam || pairBrowserParam) {
      handledNodeParamRef.current = null;
      return;
    }
    if (!query.data || (desktopMode && local.inspectQuery.isPending) || handledNodeParamRef.current === nodeParam) return;
    handledNodeParamRef.current = nodeParam;
    const exists = nodeParam === localNodeId || query.data.some((n) => n.node_id === nodeParam);
    if (exists) {
      navigate(`/settings/nodes/${encodeURIComponent(nodeParam)}#runtime-settings`, { replace: true });
    }
  }, [desktopMode, local.inspectQuery.isPending, localNodeId, navigate, nodeParam, pairBrowserParam, query.data]);

  // Backward compatibility: `/settings/nodes?pair_browser=1` (1 online node -> detail; >1 -> stay on list)
  // and `/settings/nodes?pair_browser=<nodeId>` (direct target only when online).
  useEffect(() => {
    if (!pairBrowserParam) {
      handledPairParamRef.current = null;
      return;
    }
    if (!query.data || (desktopMode && local.inspectQuery.isPending) || handledPairParamRef.current === pairBrowserParam) return;
    handledPairParamRef.current = pairBrowserParam;
    const onlineIds = new Set(query.data.filter(isComputerOnline).map((n) => n.node_id));
    if (localNodeId) {
      if (local.online || (localOwnership === "managed_online" && !local.matchedNode && local.inspect?.ready && local.inspect?.connected)) {
        onlineIds.add(localNodeId);
      } else {
        onlineIds.delete(localNodeId);
      }
    }
    const target =
      pairBrowserParam === "1"
        ? onlineIds.size === 1
          ? [...onlineIds][0]
          : undefined
        : onlineIds.has(pairBrowserParam)
          ? pairBrowserParam
          : undefined;
    if (target) {
      navigate(`/settings/nodes/${encodeURIComponent(target)}?pair_browser=1`, { replace: true });
    }
  }, [
    desktopMode,
    local.inspect?.connected,
    local.inspect?.ready,
    local.inspectQuery.isPending,
    local.matchedNode,
    local.online,
    localNodeId,
    localOwnership,
    navigate,
    pairBrowserParam,
    query.data,
  ]);

  useEffect(() => {
    if (hash) {
      document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView?.({ block: "start" });
    }
  }, [hash, nodes.length, localNodeId]);

  function openDialog(kind: "connect" | "recovery", id?: string) {
    returnFocus.current = document.activeElement as HTMLElement;
    setDialog({ kind, id });
  }

  function enterNode(nodeId: string) {
    navigate(`/settings/nodes/${encodeURIComponent(nodeId)}`);
  }

  const hasLocalRow = Boolean(desktopMode && local.isManagedLocal && local.inspect?.node_id);
  const totalCount = hasLocalRow && !local.matchedNode ? nodes.length + 1 : nodes.length;
  const onlineCount = remoteNodes.filter(isComputerOnline).length + (hasLocalRow && local.online ? 1 : 0);
  const hasData = query.data !== undefined;
  const recoveryNode = dialog?.kind === "recovery" && dialog.id ? nodes.find((n) => n.node_id === dialog.id) : undefined;
  const hasAnyRows = hasLocalRow || remoteNodes.length > 0;

  return (
    <div className="nodes-page" data-testid="nodes-directory-page">
      <main className="nodes-frame">
        {isMobile && (
          <Link className="nodes-mobile-back" to="/me" data-testid="nodes-page-back">
            <NodeIcon name="back" />
            <span>{t("me.title")}</span>
          </Link>
        )}

        <header className="nodes-header">
          <div>
            <h1>{t("computers.title")}</h1>
            <p className="nodes-header-sub">
              {hasData || hasLocalRow
                ? t("computers.summary", { count: totalCount, total: totalCount, online: onlineCount })
                : t("computers.subtitle")}
            </p>
          </div>
          <div className="nodes-header-actions">
            {isSoloOwnerSession ? (
              <Link className="nodes-btn hero" to="/settings/remote-access" data-testid="nodes-connect-multidevice">
                <NodeIcon name="plus" />
                {zh ? "连接手机或其他节点" : "Connect phone or node"}
              </Link>
            ) : (
              <button type="button" className="nodes-btn hero" onClick={() => openDialog("connect")}>
                <NodeIcon name="plus" />
                {t("computers.connect")}
              </button>
            )}
          </div>
        </header>

        {/* Unbound / takeover_available / foreign_owner handled cleanly by existing DesktopNodeOnboardingBanner */}
        {desktopMode && <DesktopNodeOnboardingBanner inline />}

        {query.isPending && !hasLocalRow ? (
          <div role="status" aria-label={t("settings.nodes.loading")}>
            <div className="nodes-skeleton" />
            <div className="nodes-skeleton" />
          </div>
        ) : !hasData && query.isError && !hasLocalRow ? (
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
        ) : !hasAnyRows && !desktopMode ? (
          <section className="nodes-empty-card" data-testid="nodes-empty">
            <div className="nodes-icon-badge local">
              <NodeIcon name="computer" />
            </div>
            <h2>{t("computers.emptyTitle")}</h2>
            <p>{t("computers.emptyBody")}</p>
            <button type="button" className="nodes-btn primary" onClick={() => openDialog("connect")}>
              <NodeIcon name="plus" />
              {t("computers.connect")}
            </button>
          </section>
        ) : !hasAnyRows ? null : (
          <>
            {query.isError && (
              <div className="nodes-banner warn" role="alert">
                <div className="nodes-banner-copy">
                  <p style={{ margin: 0 }}>{t("computers.stale")}</p>
                </div>
                <button type="button" className="nodes-btn sm" onClick={() => void query.refetch()}>
                  {t("common.retry")}
                </button>
              </div>
            )}

            <section className="nodes-card" aria-label={t("computers.connected")} data-testid="nodes-directory-card">
              {/* Pinned Desktop Local Node Row */}
              {hasLocalRow && local.inspect?.node_id && (
                <div
                  className="nodes-dir-item is-local"
                  id={`node-${local.inspect.node_id}`}
                  data-testid="nodes-local-row"
                >
                  <div
                    className="nodes-dir-row"
                    role="button"
                    tabIndex={0}
                    aria-label={t("computers.viewDetails", { name: local.displayName })}
                    onClick={() => enterNode(local.inspect!.node_id!)}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        enterNode(local.inspect!.node_id!);
                      }
                    }}
                  >
                    <div className="nodes-icon-badge local">
                      <NodeIcon name="computer" />
                    </div>
                    <div className="nodes-dir-main">
                      <div className="nodes-dir-title-line">
                        <h2 className="nodes-dir-name">{local.displayName}</h2>
                        <span className="nodes-chip local">{text("本机", "This device")}</span>
                      </div>
                      <div className="nodes-dir-meta">
                        <span className={`nodes-status-inline ${local.statusTone}`} data-testid={`node-status-pill-${local.inspect.node_id}`}>
                          <span className={`nodes-dot ${local.statusTone}`} />
                          {local.localStatusLabel}
                        </span>
                        <span>
                          {t("computers.assistantCount", {
                            count: local.inspect.agents?.length ?? local.matchedNode?.agent_count ?? 0,
                          })}
                        </span>
                        {formatVersionBadge(local.versionText, zh) && <span>{formatVersionBadge(local.versionText, zh)}</span>}
                      </div>
                    </div>
                    <div className="nodes-dir-actions" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                      {local.online && local.matchedNode ? (
                        <Link
                          className="nodes-btn sm nodes-quick-agent"
                          data-testid={`nodes-card-new-agent-${local.matchedNode.node_id}`}
                          to={`/settings/nodes/${encodeURIComponent(local.matchedNode.node_id)}/agents/new`}
                        >
                          <NodeIcon name="plus" />
                          {t("computers.createAssistant")}
                        </Link>
                      ) : !local.running && !local.conflictLocked ? (
                        <button
                          type="button"
                          className="nodes-btn primary sm"
                          disabled={local.lifecycleMutation.isPending}
                          onClick={() => local.lifecycleMutation.mutate({ action: "start" })}
                        >
                          {local.lifecycleMutation.isPending ? text("启动中…", "Starting…") : text("启动", "Start")}
                        </button>
                      ) : null}
                      <span className="nodes-chevron" aria-hidden="true">
                        <NodeIcon name="next" />
                      </span>
                    </div>
                  </div>

                  {/* Surface critical conflict/startup error or actionable update concisely without dumping panels */}
                  {local.formattedNodeError && (
                    <div className="nodes-inline-band danger" role="alert" data-testid="desktop-local-node-error">
                      <div className="nodes-inline-band-copy">
                        <strong>{local.formattedNodeError.title}</strong>
                        <span>{local.formattedNodeError.guidance}</span>
                      </div>
                      <div className="nodes-inline-band-actions">
                        {local.isConfigMismatch && (
                          <button
                            type="button"
                            className="nodes-btn sm"
                            disabled={local.inspectQuery.isFetching || local.lifecycleMutation.isPending}
                            onClick={() => void local.recheck()}
                          >
                            {text("重新检查", "Recheck")}
                          </button>
                        )}
                        <button
                          type="button"
                          className="nodes-btn sm"
                          onClick={() => enterNode(local.inspect!.node_id!)}
                        >
                          {t("computers.details")}
                        </button>
                      </div>
                    </div>
                  )}

                  {local.hasIssues && !local.formattedNodeError && (
                    <div className="nodes-inline-band warn">
                      <div className="nodes-inline-band-copy">
                        <strong>{text("本机节点有运行提示", "Local node needs attention")}</strong>
                        <span>{text("进入节点详情查看具体诊断与重新检查。", "Open node details to inspect diagnostics.")}</span>
                      </div>
                      <button
                        type="button"
                        className="nodes-btn sm"
                        onClick={() => enterNode(local.inspect!.node_id!)}
                      >
                        {t("computers.details")}
                      </button>
                    </div>
                  )}

                  {local.matchedNode?.update && (
                    <div className="nodes-inline-update-slot">
                      <NodeUpdatePanel
                        nodeId={local.matchedNode.node_id}
                        update={local.matchedNode.update}
                        variant="inline"
                        onInstructions={() => openDialog("recovery", local.matchedNode!.node_id)}
                      />
                    </div>
                  )}
                </div>
              )}

              {/* Remote Nodes */}
              {remoteNodes.map((node) => {
                const name = computerName(node, t("computers.unnamed"));
                const online = isComputerOnline(node);
                const offline = node.status !== "online" && !nodeUpdateSwitching(node.update);
                const versionText = computerVersion(node);
                const desktopNodePlatform =
                  node.update?.current?.platform === "desktop-darwin-arm64" ||
                  node.update?.current?.platform === "desktop-win32-x64";
                const showReconnectBtn =
                  offline &&
                  !nodeUpdateNeedsRecovery(node.update) &&
                  (node.update?.current?.platform === "win32-x64" || desktopNodePlatform);

                return (
                  <article
                    className={`nodes-dir-item${offline ? " is-offline" : ""}`}
                    key={node.node_id}
                    id={`node-${node.node_id}`}
                    data-testid={`nodes-row-${node.node_id}`}
                  >
                    <div
                      className="nodes-dir-row"
                      role="button"
                      tabIndex={0}
                      aria-label={t("computers.viewDetails", { name })}
                      onClick={() => enterNode(node.node_id)}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return;
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          enterNode(node.node_id);
                        }
                      }}
                    >
                      <div className={`nodes-icon-badge${online ? " online" : ""}`}>
                        <NodeIcon name="computer" />
                      </div>
                      <div className="nodes-dir-main">
                        <div className="nodes-dir-title-line">
                          <h2 className="nodes-dir-name">{name}</h2>
                        </div>
                        <div className="nodes-dir-meta">
                          <NodeStatus node={node} />
                          <span>{t("computers.assistantCount", { count: node.agent_count })}</span>
                          {formatVersionBadge(versionText, zh) && <span>{formatVersionBadge(versionText, zh)}</span>}
                          {offline && !nodeUpdateNeedsRecovery(node.update) && (
                            <span>
                              {node.last_heartbeat_at
                                ? t("computers.lastSeen", { time: lastSeenTime(node.last_heartbeat_at, i18n.language) })
                                : t("computers.noConnection")}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="nodes-dir-actions" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                        {online && (
                          <Link
                            className="nodes-btn sm nodes-quick-agent"
                            data-testid={`nodes-card-new-agent-${node.node_id}`}
                            to={`/settings/nodes/${encodeURIComponent(node.node_id)}/agents/new`}
                          >
                            <NodeIcon name="plus" />
                            {t("computers.createAssistant")}
                          </Link>
                        )}
                        {showReconnectBtn && (
                          <button
                            type="button"
                            className="nodes-btn accent-ghost sm"
                            onClick={() => openDialog("recovery", node.node_id)}
                          >
                            {t("computers.reconnectAction")}
                          </button>
                        )}
                        <span className="nodes-chevron" aria-hidden="true">
                          <NodeIcon name="next" />
                        </span>
                      </div>
                    </div>

                    {node.update && (
                      <div className="nodes-inline-update-slot">
                        <NodeUpdatePanel
                          nodeId={node.node_id}
                          update={node.update}
                          variant="inline"
                          onInstructions={() => openDialog("recovery", node.node_id)}
                        />
                      </div>
                    )}
                  </article>
                );
              })}
            </section>
          </>
        )}

        {dialog && (
          <NodeConnectDialog
            title={t(dialog.kind === "recovery" ? "computers.recoveryTitle" : "computers.connect")}
            returnFocus={returnFocus}
            onClose={() => setDialog(null)}
          >
            <NodeConnectGuide
              node={dialog.kind === "recovery" ? recoveryNode : undefined}
              onRefresh={() => {
                void query.refetch();
                setDialog(null);
              }}
            />
          </NodeConnectDialog>
        )}
      </main>
    </div>
  );
}
