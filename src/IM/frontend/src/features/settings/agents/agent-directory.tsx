import { useState, type ReactNode } from "react";
import { useSoloWorkspaceState } from "../../../desktop/solo-mode";
import { useTranslation } from "../../../i18n";
import { useAuthStore } from "../../auth/auth-store";
import { isOwnedAgentContact } from "./agent-ownership";
import { AgentGroups, configuredPersonalAgent, matchesAgent, PersonalAgentEntry, usePersonalAgentEntry } from "./personal-agent-entry";
import type { publicAgentsFromContacts } from "./public-agents";

type DirectoryAgent = ReturnType<typeof publicAgentsFromContacts>[number];

export function AgentDirectory({ agents, activeId, rail = false, isMobile, onSelect, ready, toolbarActions }: {
  agents: DirectoryAgent[];
  activeId?: string;
  rail?: boolean;
  isMobile: boolean;
  onSelect(id: string): void;
  ready: boolean;
  toolbarActions?: ReactNode;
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
  const bound = agents.find(agent => agent.agent_id === binding?.agent_id);
  // Compute device disambiguation BEFORE search filtering across all owned agents (including PA)
  // so single-device directories stay clean and filtering never causes device labels to flicker.
  const ownedNodeKeys = new Set<string>();
  const ownedNameCounts = new Map<string, number>();
  const seenOwnedIds = new Set<string>();
  const recordOwned = (id: string, displayName: string, nodeKey?: string | null) => {
    if (seenOwnedIds.has(id)) return;
    seenOwnedIds.add(id);
    if (nodeKey) ownedNodeKeys.add(nodeKey);
    const normalized = displayName.trim().toLowerCase();
    if (normalized) ownedNameCounts.set(normalized, (ownedNameCounts.get(normalized) ?? 0) + 1);
  };
  if (binding) {
    recordOwned(binding.agent_id, binding.display_name, bound?.node_name ?? null);
  }
  for (const agent of agents) {
    if (mine(agent) || agent.role === "personal") {
      recordOwned(agent.agent_id, agent.display_name, agent.node_name ?? null);
    }
  }
  const hasDuplicateOwnedName = Array.from(ownedNameCounts.values()).some(count => count > 1);
  const showDevice = ownedNodeKeys.size > 1 || hasDuplicateOwnedName;
  const rows = agents.filter(agent => {
    if (agent.agent_id === personal.data?.binding?.agent_id) return false;
    if (query) return matchesAgent(agent, query);
    return team ? !mine(agent) && agent.role !== "personal" : mine(agent);
  });
  const showPersonal = !!query || !team;
  const matchesPersonal = showPersonal && binding &&
    `${binding.display_name} ${binding.agent_id} ${t("pa.label")} ${bound?.description ?? ""}`.toLowerCase().includes(query);
  const label = zh ? "搜索名字、签名或管理人" : "Search name, signature or manager";
  const scopeSwitch = !isSoloPersonalOnly && !query && (
    <div className="agent-directory-switch" role="group" aria-label={t("agents.title")}>
      <button type="button" aria-pressed={!team} onClick={() => setSelection("mine")}>{zh ? "我的" : "Mine"}</button>
      <button type="button" aria-pressed={team} onClick={() => setSelection("team")}>{zh ? "团队" : "Team"}</button>
    </div>
  );
  return <>
    {rail ? (
      <>
        <input type="search" className="chat-sidebar-search"
          aria-label={t("agents.search")} placeholder={label} value={search} onChange={e => setSearch(e.target.value)} />
        {scopeSwitch}
      </>
    ) : (
      <div className="agent-directory-toolbar" data-testid="agent-directory-toolbar">
        <div className="agent-directory-toolbar-filters">
          <input type="search" className="im-input im-settings-search"
            aria-label={t("agents.search")} placeholder={label} value={search} onChange={e => setSearch(e.target.value)} />
          {scopeSwitch}
        </div>
        {toolbarActions && <div className="agent-directory-toolbar-actions">{toolbarActions}</div>}
      </div>
    )}
    <nav className={rail ? "flex-1 overflow-y-auto px-2 py-[6px]" : "im-directory-content"} aria-label={t("agents.title")}>
      {showPersonal && <PersonalAgentEntry state={personal.data} failed={personal.isError} search={search}
        agent={bound} isMobile={isMobile} isActive={activeId === binding?.agent_id} showDevice={showDevice}
        onRetry={() => void personal.refetch()} onSelect={onSelect} />}
      <AgentGroups agents={rows} activeId={activeId} isMobile={isMobile} showDevice={showDevice} onSelect={onSelect} />
      {ready && !rows.length && !matchesPersonal && !personal.data?.creation && (query || team || agents.length > 0) &&
        <p className="im-settings-empty">{query ? t("agents.redesign.noAgents") : team
          ? zh ? "还没有可用的团队助手" : "No team agents available"
          : zh ? "你还没有助手" : "You have no agents yet"}</p>}
    </nav>
  </>;
}
