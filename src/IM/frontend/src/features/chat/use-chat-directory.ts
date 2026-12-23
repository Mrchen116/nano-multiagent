import { listNodes as fetchNodes, type NodeUpdateView } from "../settings/im-settings-api";
import { nodeUpdateActive } from "../settings/nodes/node-update-panel";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useMemo } from "react";
import { useTranslation } from "../../i18n";
import { resolveAgentStatus, resolveContactStatus, type AgentDisplayStatus } from "./agent-presence";
import { getConversationCommands, type AgentRow } from "./chat-api";
import { listAgentSummaries } from "../settings/agents/im-agent-config-api";
import { classifyConversationKind, type AgentHealthSummary, type Conversation } from "./chat-types";
import { buildSlashCommands, buildSlashSkills } from "./components/slash-candidates";
import { formatAgentOwnershipSubtitle } from "./components/identity-card-popover";
import { listContacts } from "./contacts-api";
import { useChatList } from "./use-chat-list";

async function fetchAgents(signal: AbortSignal): Promise<AgentRow[]> {
  const agents = await listAgentSummaries(signal);
  return agents.map(agent => ({...agent, node_id:agent.node_id ?? undefined}));
}

interface NodeRow {
  node_id: string;
  node_name: string;
  status: string;
  update?: NodeUpdateView;
}

interface ChatDirectoryOptions {
  conversationId: string | undefined;
  selfUserId: string | null;
  isOnlineAuth: boolean;
  personalBinding: ReturnType<typeof useChatList>["personalBinding"];
  isPersonalConversation: boolean;
  conversationsQuery: UseQueryResult<Conversation[]>;
  localConversations: Conversation[];
  cleanupRevision: number;
  activeConversation: Conversation | null;
  displayConversation: Conversation | null;
}

export function useChatDirectory({
  conversationId, selfUserId, isOnlineAuth, personalBinding, isPersonalConversation,
  conversationsQuery, localConversations, cleanupRevision, activeConversation,
  displayConversation
}: ChatDirectoryOptions) {
  const { t } = useTranslation();
  const agentsQuery = useQuery({
    queryKey: ["chat", "agents"],
    queryFn: ({signal}) => fetchAgents(signal),
    enabled: isOnlineAuth,
  });

  const nodesQuery = useQuery({
    queryKey: ["chat", "nodes"],
    queryFn: ({signal}) => fetchNodes(signal),
    enabled: isOnlineAuth,
    refetchInterval: query => isOnlineAuth ? (query.state.data?.some(n=>nodeUpdateActive(n.update)) ? 2000 : 60000) : false
  });

  const contactsQuery = useQuery({
    queryKey: ["contacts", selfUserId],
    queryFn: ({signal}) => listContacts("", undefined, signal),
    refetchInterval: isOnlineAuth ? 30_000 : false,
    enabled: isOnlineAuth,
  });
  const publicAgents = useMemo(() => (contactsQuery.data ?? []).filter(c => c.kind === "agent"),[contactsQuery.data]);
  const visibleHumansById = useMemo(
    () => new Map((contactsQuery.data ?? []).filter(c => c.kind === "human").map(c => [c.user_id, c])),
    [contactsQuery.data]
  );
  const distillAgentIds = useMemo(() => new Set(publicAgents.filter(a => (a.owner_user_id ?? a.owner_id) === selfUserId && a.work_mode === "single_thread").map(a => a.agent_id)), [publicAgents,selfUserId]);
  const workspaceActors = useMemo(() => (conversationsQuery.data ?? []).flatMap(chat => chat.participants),
    [conversationsQuery.data]);
  const sidebarConversations = useMemo(() => localConversations.map(c =>
    (!c.source_agent_id && !c.source_node_id) || distillAgentIds.has(c.source_agent_id ?? "")
      ? c : {...c,source_agent_id:null,source_node_id:null}),[localConversations,distillAgentIds]);
  const ordinaryConversations = useMemo(() => sidebarConversations.filter(c => c.id !== personalBinding?.conversation_id),
    [sidebarConversations,personalBinding?.conversation_id]);


  const sendersById = useMemo(() => {
    const map: Record<string, string | undefined> = {};
    for (const contact of contactsQuery.data ?? []) map[contact.user_id] = contact.display_name;
    for (const p of activeConversation?.participants ?? []) map[p.user_id ?? p.id] = p.display_name ?? p.id;
    return map;
  }, [contactsQuery.data, activeConversation]);

  const mentionCandidates = useMemo(() => {
    if (!displayConversation) return [];
    const base = displayConversation.participants
      .filter((p) => {
        if (p.is_deleted || p.type === "system" || !(p.user_id || p.type === "user")) return false;
        const uid = p.user_id || p.id;
        return !selfUserId || uid !== selfUserId;
      })
      .map((p) => {
        const uid = p.user_id || p.id;
        const contact =
          p.type === "agent"
            ? publicAgents.find(a => a.agent_id === p.id)
            : visibleHumansById.get(uid);
        const owned =
          p.type === "agent" && !contact
            ? agentsQuery.data?.find(a => a.agent_id === p.id)
            : undefined;
        const username = p.type === "user" ? contact?.username ?? null : null;
        const agentNodeStatus: "online" | "offline" | "degraded" =
          contact?.status
          ?? (owned?.node_status === "online" || owned?.node_status === "degraded" ? owned.node_status : "offline");
        const subtitle =
          p.type === "agent"
            ? contact
              ? formatAgentOwnershipSubtitle(contact, selfUserId, t)
              : owned
                ? formatAgentOwnershipSubtitle(
                    { role: p.role, owner_user_id: selfUserId ?? undefined },
                    selfUserId,
                    t,
                  )
                : t("chat.identityCard.agentRole")
            : username
              ? `@${username}`
              : t("chat.contacts.person");
        return {
          user_id: uid,
          agent_id: p.type === "agent" ? p.id : undefined,
          role: p.role,
          avatar_variant: p.avatar_variant,
          display_name: p.display_name || p.user_id || p.id,
          username,
          subtitle,
          initials: (p.display_name || p.id).slice(0, 2).toUpperCase(),
          status: p.type === "agent" ? agentNodeStatus : ("online" as const),
          ...(p.type === "agent"
            ? {
                displayStatus: contact
                  ? resolveContactStatus(contact, { is_deleted: p.is_deleted })
                  : resolveAgentStatus({
                      node_status: owned?.node_status ?? null,
                      health: owned?.health ?? null,
                      lifecycle_disabled: owned?.lifecycle_disabled,
                      lifecycle_stopping: owned?.lifecycle_stopping,
                      runtime_unavailable: owned?.runtime_unavailable,
                      is_deleted: p.is_deleted,
                    }),
              }
            : {}),
        };
      });
    const counts = new Map<string, number>();
    for (const item of base) {
      const key = `${item.display_name}\0${item.subtitle ?? ""}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return base.map((item) => {
      const key = `${item.display_name}\0${item.subtitle ?? ""}`;
      if ((counts.get(key) ?? 0) > 1) {
        const shortId = (item.agent_id ?? item.user_id).slice(0, 6);
        return { ...item, subtitle: item.subtitle ? `${item.subtitle} · ${shortId}` : `@${shortId}` };
      }
      return item;
    });
  }, [displayConversation, publicAgents, agentsQuery.data, visibleHumansById, selfUserId, t]);

  const slashCandidatesQuery = useQuery({
    enabled: Boolean(isOnlineAuth && activeConversation),
    queryKey: cleanupRevision ? ["chat", "slash-candidates", selfUserId, conversationId, cleanupRevision] : ["chat", "slash-candidates", selfUserId, conversationId],
    queryFn: async ({signal}) => {
      const agents = await getConversationCommands(conversationId!, signal);
      return {
        skills: buildSlashSkills(agents.map(a => ({ agentId: a.agent_id, agentDisplayName: a.display_name, skills: a.skills }))),
        commands: buildSlashCommands(agents.map(a => ({ agentId: a.agent_id, agentDisplayName: a.display_name, commands: a.commands })))
      };
    }
  });
  const slashSkills = slashCandidatesQuery.data?.skills ?? [];
  const slashCommands = slashCandidatesQuery.data?.commands ?? [];

  const headerAgentContext = useMemo<{
    agentId: string | null;
    nodeName: string | null;
    nodeStatus: "online" | "offline" | "degraded";
    health: AgentHealthSummary | null;
    displayStatus: AgentDisplayStatus | null;
    nodeId?: string | null;
    nodeUpdate?: NodeUpdateView;
  }>(() => {
    if (!displayConversation) {
      return { agentId: null, nodeName: null, nodeStatus: "offline", health: null, displayStatus: null };
    }
    const agentParticipant = displayConversation.participants.find((p) => p.type === "agent");
    if (!agentParticipant) {
      return { agentId: null, nodeName: null, nodeStatus: "offline", health: null, displayStatus: null };
    }
    const agent = publicAgents.find(a => a.agent_id === agentParticipant.id);
    const owned=agentsQuery.data?.find(a=>a.agent_id===agentParticipant.id);
    const node=nodesQuery.data?.find(n=>n.node_id===owned?.node_id);
    const isPersonal = Boolean(personalBinding && personalBinding.agent_id === agentParticipant.id);
    const paUnavailable = isPersonal && personalBinding?.status === "unavailable";
    const nodeStatus: "online" | "offline" | "degraded" =
      agent?.status ?? (owned?.node_status === "online" || owned?.node_status === "degraded" ? owned.node_status : "offline");
    const displayStatus = agent
      ? resolveContactStatus(agent, {
          is_deleted: agentParticipant.is_deleted,
          runtime_unavailable: agent.runtime_unavailable || paUnavailable,
        })
      : resolveAgentStatus({
          node_status: owned?.node_status ?? null,
          health: owned?.health ?? null,
          lifecycle_disabled: owned?.lifecycle_disabled,
          lifecycle_stopping: owned?.lifecycle_stopping,
          runtime_unavailable: owned?.runtime_unavailable || paUnavailable,
          is_deleted: agentParticipant.is_deleted,
        });
    return {
      agentId: agentParticipant.id,
      nodeName: agent?.node_name ?? node?.node_name ?? null,
      nodeStatus,
      health: agent?.health ?? owned?.health ?? null,
      displayStatus,
      nodeId: node?.node_id,
      nodeUpdate: node?.update,
    };
  }, [displayConversation, contactsQuery.data, agentsQuery.data, nodesQuery.data, personalBinding]);

  const ownedDirectAgent = displayConversation?.type === "direct"
    && publicAgents.find(agent => agent.agent_id === headerAgentContext.agentId && (agent.owner_user_id ?? agent.owner_id) === selfUserId && agent.work_mode === "global");
  const cooperationAgent = isPersonalConversation && personalBinding ? {
    id: personalBinding.agent_id, name: personalBinding.display_name, personal: true,
    online: headerAgentContext.nodeStatus === "online",
  } : ownedDirectAgent ? {
    id: ownedDirectAgent.agent_id!, name: ownedDirectAgent.display_name, personal: false,
    online: headerAgentContext.nodeStatus === "online",
  } : undefined;

  // feat-438 决策 2: the ⚙ entry dispatches by conversation kind. Group /
  // agent-network open the in-place GroupSettings surface; direct-agent keeps
  // navigating to the single agent's config page.
  const conversationKind = displayConversation
    ? classifyConversationKind(displayConversation)
    : null;

  return {
    agentsQuery, nodesQuery, contactsQuery, publicAgents, visibleHumansById,
    distillAgentIds, workspaceActors, sidebarConversations, ordinaryConversations,
    sendersById, mentionCandidates, slashSkills, slashCommands, headerAgentContext,
    cooperationAgent, conversationKind
  };
}
