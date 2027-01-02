import { overviewPath } from "./agent-detail-navigation";
import { useEffect, useState } from "react";
import "./agent-settings.css";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router-dom";

import { SoloToTeamBridgeDialog, useDesktopSoloBridgeAssets } from "../../../desktop/solo-to-team-bridge-dialog";
import { useIsMobile } from "../../../hooks/use-is-mobile";
import { getCurrentLanguage, useTranslation } from "../../../i18n";
import { useDirectoryLifecycleRefresh } from "./agent-lifecycle";
import { AgentDirectory } from "./agent-directory";
import { useAgentStatusBroadcastConsumer } from "./agent-status-ws-consumer";
import { publicAgentsFromContacts } from "./public-agents";
import { listContacts } from "../../chat/contacts-api";
import { useAuthStore } from "../../auth/auth-store";

import { createNodesQuery, creationStateQuery, defaultCreationNode } from "./agent-create-queries";

export function AgentsListPage() {
  const isMobile = useIsMobile();
  const { t } = useTranslation();
  const self = useAuthStore(s => s.user?.id);
  const navigate = useNavigate();
  useAgentStatusBroadcastConsumer();
  const agentsQuery = useQuery({ queryKey: ["contacts", self, "agents"], queryFn: ({signal}) => listContacts("", "agent", signal), select: publicAgentsFromContacts });

  const { agentId: activeAgentId } = useParams<{ agentId?: string }>();
  useDirectoryLifecycleRefresh(agentsQuery.refetch);
  const [soloBridgeOpen, setSoloBridgeOpen] = useState(false);
  const soloAssets = useDesktopSoloBridgeAssets();
  const canImportFromSolo = Boolean(
    soloAssets.data?.solo_initialized &&
      soloAssets.data.team_node_status.ownership !== "foreign_owner",
  );
  const zh = getCurrentLanguage() === "zh";
  const agents = agentsQuery.data ?? [];
  const client = useQueryClient();
  const directory = useQuery(createNodesQuery);
  const defaultNode = defaultCreationNode(directory.data);
  const onlineDefaultId = defaultNode?.status === "online" ? defaultNode.node_id : undefined;
  useEffect(() => {
    if (onlineDefaultId) void client.prefetchQuery(creationStateQuery(onlineDefaultId));
  }, [client, onlineDefaultId]);
  const newAgentPath = "/settings/agents/new";
  const errorDetail =
    agentsQuery.error instanceof Error
      ? agentsQuery.error.message.split(" failed: ").at(-1) ?? agentsQuery.error.message
      : null;


  const toolbarActions = (
    <>
      {canImportFromSolo && (
        <button
          type="button"
          className="im-settings-action"
          data-testid="agents-open-solo-bridge-btn"
          onClick={() => setSoloBridgeOpen(true)}
        >
          {zh ? "从其他团队导入助手" : "Import from another crew"}
        </button>
      )}
      <Link className="im-settings-action im-settings-action-primary" to={newAgentPath}>{t("agents.newButton")}</Link>
    </>
  );

  return (
    <section className="im-agent-panel im-agent-settings im-agent-directory" data-testid="agents-list">
      <div className="im-agent-directory-inner">
        <header className="im-settings-list-header">
          <h1>{t("agents.title")}</h1>
        </header>
        <SoloToTeamBridgeDialog open={soloBridgeOpen} mode="agents" onClose={() => setSoloBridgeOpen(false)} />
        <AgentDirectory agents={agents} ready={agentsQuery.isSuccess} activeId={activeAgentId}
          isMobile={isMobile} toolbarActions={toolbarActions} onSelect={id => navigate(overviewPath(id))} />
        {agentsQuery.isLoading ? <p className="im-settings-empty">{t("common.loading")}</p>
          : agentsQuery.isError && agentsQuery.data === undefined ? <div className="im-settings-empty" role="alert">
            <p>{t("agents.loadError")}</p>
            {errorDetail && <p className="im-agent-field-help">{errorDetail}</p>}
            <button type="button" className="im-settings-action" onClick={() => void agentsQuery.refetch()}>{t("agents.retry")}</button>
          </div>
          : <>
            {agentsQuery.isError && <div className="im-settings-feedback" role="status">
              <p>{t("computers.stale")}</p>
              <button type="button" className="im-settings-action" onClick={() => void agentsQuery.refetch()}>{t("agents.retry")}</button>
            </div>}
            {agents.length === 0 ? <div className="im-settings-empty">
              <p>{t("agents.empty.title")}</p>
              <Link className="im-settings-action" to="/settings/nodes">{t("agents.openNodes")}</Link>
            </div>
            : null}
          </>}
      </div>
    </section>
  );
}
