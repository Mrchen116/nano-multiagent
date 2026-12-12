import { overviewPath } from "./agent-detail-navigation";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";

import { SoloToTeamBridgeDialog, useDesktopSoloBridgeAssets } from "../../../desktop/solo-to-team-bridge-dialog";
import { getCurrentLanguage, useTranslation } from "../../../i18n";
import { AgentLifecycleRow as AgentRow, useDirectoryLifecycleRefresh } from "./agent-lifecycle";
import { PersonalAgentEntry, configuredPersonalAgent, usePersonalAgentEntry } from "./personal-agent-entry";
import { publicAgentsFromContacts } from "./public-agents";
import {listContacts} from '../../chat/contacts-api';
import { useAuthStore } from "../../auth/auth-store";

interface AgentsRailDesktopProps {
  activeId?: string;
  isCreatePage?: boolean;
  onCreate?: () => void;
  onSelectAgent?: (agentId: string) => void;
}

// Shared by agent detail and create pages so their wide-screen navigation stays identical.
export function AgentsRailDesktop({ activeId, isCreatePage = false, onSelectAgent, onCreate }: AgentsRailDesktopProps) {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const self = useAuthStore(s => s.user?.id);
  const query = useQuery({ queryKey: ["contacts", self, "agents"], queryFn: () => listContacts('', 'agent'),
    select: publicAgentsFromContacts,
    refetchInterval: 3000, staleTime: 30_000 });
  useDirectoryLifecycleRefresh(query.refetch);
  const [search, setSearch] = useState("");
  const [soloBridgeOpen, setSoloBridgeOpen] = useState(false);
  const soloAssets = useDesktopSoloBridgeAssets();
  const canImportFromSolo = Boolean(
    soloAssets.data?.solo_initialized &&
      soloAssets.data.team_node_status.ownership !== "foreign_owner",
  );
  const zh = getCurrentLanguage() === "zh";
  const agents = query.data ?? [];
  const personal = usePersonalAgentEntry();
  const personalBinding = configuredPersonalAgent(personal.data);
  const nodes: [] = [];

  function selectAgent(agentId: string) {
    if (onSelectAgent) {
      onSelectAgent(agentId);
      return;
    }
    navigate(overviewPath(agentId));
  }

  return (
    <aside
      data-testid="agents-rail-desktop"
      className="im-agent-settings-rail hidden bg-[var(--im-sidebar)] lg:flex lg:flex-col lg:border-r lg:border-im-border"
      aria-label={t("agents.title")}
    >
      <header>
        <span className="agent-rail-title">
          {zh ? "智能体" : t("agents.title")}
        </span>
        {isCreatePage ? (
          <span
            className="im-settings-create"
            aria-current="page"
          >
            {t("agents.newButton")}
          </span>
        ) : (
          <Link
            to="/settings/agents/new"
            className="im-settings-create"
            onClick={event=>{
              if(!onCreate || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)return;
              event.preventDefault();
              onCreate();
            }}
          >
            {t("agents.newButton")}
          </Link>
        )}
      </header>
      {canImportFromSolo && (
        <div style={{ padding: "0 12px 6px" }}>
          <button
            type="button"
            className="desktop-btn compact"
            style={{ width: "100%" }}
            data-testid="agents-rail-open-solo-bridge-btn"
            onClick={() => setSoloBridgeOpen(true)}
          >
            {zh ? "从其他团队导入助手" : "Import from another crew"}
          </button>
        </div>
      )}
      <SoloToTeamBridgeDialog open={soloBridgeOpen} mode="agents" onClose={() => setSoloBridgeOpen(false)} />
      <input type="search" className="chat-sidebar-search" aria-label={t("agents.search")} placeholder={t("agents.search")} value={search} onChange={e => setSearch(e.target.value)} />
      <nav className="flex-1 overflow-y-auto px-2 py-[6px]" aria-label={t("agents.title")}>
        <PersonalAgentEntry state={personal.data} failed={personal.isError} search={search} agent={agents.find(agent => agent.agent_id === personalBinding?.agent_id)} isMobile={false} isActive={activeId === personalBinding?.agent_id} onRetry={() => void personal.refetch()} onSelect={selectAgent} />
        {agents.filter(agent => agent.agent_id !== personal.data?.binding?.agent_id).filter(agent => `${agent.display_name} ${agent.agent_id} ${agent.description}`.toLowerCase().includes(search.toLowerCase())).map((agent) => (
          <AgentRow
            key={agent.agent_id}
            agent={agent}
            nodes={nodes}
            nodesPending={false}
            isActive={agent.agent_id === activeId}
            isMobile={false}
            onSelect={selectAgent}
          />
        ))}
      </nav>
    </aside>
  );
}
