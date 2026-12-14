import { useState } from "react";
import { useSoloWorkspaceState } from "../../../desktop/solo-mode";
import { useTranslation } from "../../../i18n";
import { useAuthStore } from "../../auth/auth-store";
import { isOwnedAgentContact } from "./agent-ownership";
import { AgentGroups, configuredPersonalAgent, matchesAgent, PersonalAgentEntry, usePersonalAgentEntry } from "./personal-agent-entry";
import type { publicAgentsFromContacts } from "./public-agents";

type DirectoryAgent = ReturnType<typeof publicAgentsFromContacts>[number];

export function AgentDirectory({ agents, activeId, rail = false, isMobile, onSelect, ready }: {
  agents: DirectoryAgent[];
  activeId?: string;
  rail?: boolean;
  isMobile: boolean;
  onSelect(id: string): void;
  ready: boolean;
}) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const user = useAuthStore(s => s.user);
  const self = user?.id;
  const { isSoloPersonalOnly } = useSoloWorkspaceState();
  const personal = usePersonalAgentEntry();
  const binding = configuredPersonalAgent(personal.data);
  const [search, setSearch] = useState("");
  const [selection, setSelection] = useState<"mine" | "team">();
  const mine = (agent: DirectoryAgent) => isOwnedAgentContact(agent, user);
  const active = agents.find(agent => agent.agent_id === activeId);
  const query = search.trim().toLowerCase();
  const team = !isSoloPersonalOnly && (selection ? selection === "team" : !!self && !!active && !mine(active) && active.role !== "personal");
  const rows = agents.filter(agent => {
    if (agent.agent_id === personal.data?.binding?.agent_id) return false;
    if (query) return matchesAgent(agent, query);
    return team ? !mine(agent) && agent.role !== "personal" : mine(agent);
  });
  const bound = agents.find(agent => agent.agent_id === binding?.agent_id);
  const showPersonal = !!query || !team;
  const matchesPersonal = showPersonal && binding &&
    `${binding.display_name} ${binding.agent_id} ${t("pa.label")} ${bound?.description ?? ""}`.toLowerCase().includes(query);
  const label = zh ? "搜索名字、签名或管理人" : "Search name, signature or manager";
  return <>
    <input type="search" className={rail ? "chat-sidebar-search" : "im-input im-settings-search"}
      aria-label={t("agents.search")} placeholder={label} value={search} onChange={e => setSearch(e.target.value)} />
    {!isSoloPersonalOnly && !query && <div className="agent-directory-switch" role="group" aria-label={t("agents.title")}>
      <button type="button" aria-pressed={!team} onClick={() => setSelection("mine")}>{zh ? "我的" : "Mine"}</button>
      <button type="button" aria-pressed={team} onClick={() => setSelection("team")}>{zh ? "团队" : "Team"}</button>
    </div>}
    <nav className={rail ? "flex-1 overflow-y-auto px-2 py-[6px]" : "im-directory-content"} aria-label={t("agents.title")}>
      {showPersonal && <PersonalAgentEntry state={personal.data} failed={personal.isError} search={search}
        agent={bound} isMobile={isMobile} isActive={activeId === binding?.agent_id}
        onRetry={() => void personal.refetch()} onSelect={onSelect} />}
      <AgentGroups agents={rows} activeId={activeId} isMobile={isMobile} onSelect={onSelect} />
      {ready && !rows.length && !matchesPersonal && !personal.data?.creation && (query || team || agents.length > 0) &&
        <p className="im-settings-empty">{query ? t("agents.redesign.noAgents") : team
          ? zh ? "还没有可用的团队智能体" : "No team agents available"
          : zh ? "你还没有智能体" : "You have no agents yet"}</p>}
    </nav>
  </>;
}
