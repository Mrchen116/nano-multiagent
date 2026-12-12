import { useEffect, useState } from "react";
import "./agent-settings.css";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router-dom";

import { SoloToTeamBridgeDialog, useDesktopSoloBridgeAssets } from "../../../desktop/solo-to-team-bridge-dialog";
import { useIsMobile } from "../../../hooks/use-is-mobile";
import { getCurrentLanguage, useTranslation } from "../../../i18n";
import { AgentLifecycleRow as AgentRow, useDirectoryLifecycleRefresh } from "./agent-lifecycle";
import { PersonalAgentEntry, configuredPersonalAgent, usePersonalAgentEntry } from "./personal-agent-entry";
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
  const [search, setSearch] = useState("");
  const [soloBridgeOpen, setSoloBridgeOpen] = useState(false);
  const soloAssets = useDesktopSoloBridgeAssets();
  const canImportFromSolo = Boolean(
    soloAssets.data?.solo_initialized &&
      soloAssets.data.team_node_status.ownership !== "foreign_owner",
  );
  const zh = getCurrentLanguage() === "zh";
  const agents = agentsQuery.data ?? [];
  const personal = usePersonalAgentEntry();
  const personalBinding = configuredPersonalAgent(personal.data);
  const nodes: [] = [];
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

  const queryText = search.trim().toLowerCase();
  const otherAgents = agents.filter(agent => agent.agent_id !== personal.data?.binding?.agent_id);
  const visibleAgents = otherAgents.filter(agent => `${agent.display_name} ${agent.agent_id} ${agent.description}`.toLowerCase().includes(queryText));
  const personalMatches = personalBinding && `${personalBinding.display_name} ${personalBinding.agent_id} ${t("pa.label")} ${agents.find(agent => agent.agent_id === personalBinding.agent_id)?.description ?? ""}`.toLowerCase().includes(queryText);

  return (
    <section className="im-agent-panel im-agent-settings im-agent-directory" data-testid="agents-list">
      <header className="im-settings-list-header">
        <h1>{t("agents.title")}{agentsQuery.data !== undefined && <span className="im-settings-count">{otherAgents.length + Number(Boolean(personalBinding))}</span>}</h1>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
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
          <Link className="im-settings-action" to={newAgentPath}>{t("agents.newButton")}</Link>
        </div>
      </header>
      <SoloToTeamBridgeDialog open={soloBridgeOpen} mode="agents" onClose={() => setSoloBridgeOpen(false)} />
      <input type="search" className="im-input im-settings-search" aria-label={t("agents.search")} placeholder={t("agents.search")} value={search} onChange={e => setSearch(e.target.value)} />
      <div className="im-directory-content">
        <PersonalAgentEntry state={personal.data} failed={personal.isError} search={search} agent={agents.find(agent => agent.agent_id === personalBinding?.agent_id)} isMobile={isMobile} isActive={activeAgentId === personalBinding?.agent_id} onRetry={() => void personal.refetch()} onSelect={id => navigate(`/settings/agents/${encodeURIComponent(id)}`)} />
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
            : <>
              {queryText && !visibleAgents.length && !personalMatches && <p className="im-settings-empty">{t("agents.redesign.noAgents")}</p>}
              <nav className="im-directory-agents" aria-label={t("agents.title")}>
                {visibleAgents.map(agent => <AgentRow key={agent.agent_id} agent={agent} nodes={nodes} nodesPending={false}
                  isActive={agent.agent_id === activeAgentId} isMobile={isMobile} onSelect={id => navigate(`/settings/agents/${id}`)} />)}
              </nav>
            </>}
          </>}
      </div>
    </section>
  );
}
