import { useMemo, useRef } from "react";
import { isDesktopClient } from "../../desktop/desktop-context";
import { useDesktopLocalAgentMap } from "../../desktop/use-desktop-local-agents";
import type { SidebarWorkCandidate } from "./artifacts/artifact-types";
import { extractConversationArtifacts } from "./artifacts/artifact-inventory";
import { useAuthStore } from "../auth/auth-store";
import { isOwnedAgentContact } from "../settings/agents/agent-ownership";
import type { AgentRow } from "./chat-api";
import { classifyConversationKind, type Conversation, type TimelineItem } from "./chat-types";
import type { Contact } from "./contacts-api";
import type { UseQueryResult } from "@tanstack/react-query";
import { useChatDirectory } from "./use-chat-directory";

interface ChatArtifactsOptions {
  conversationId: string | undefined;
  viewer: ReturnType<typeof useAuthStore.getState>["user"];
  selfUserId: string | null;
  displayConversation: Conversation | null;
  contactsQuery: UseQueryResult<Contact[]>;
  publicAgents: ReturnType<typeof useChatDirectory>["publicAgents"];
  ownedAgents?: readonly AgentRow[];
  personalAgentId?: string | null;
  displayedTimeline: TimelineItem[];
}

export function useChatArtifacts({
  conversationId: _conversationId, viewer, selfUserId, displayConversation, contactsQuery, publicAgents,
  ownedAgents, personalAgentId = null, displayedTimeline
}: ChatArtifactsOptions) {
  const desktopLocalAgents = useDesktopLocalAgentMap();
  const localAgentIds = useMemo(
    () => new Set(desktopLocalAgents.keys()),
    [desktopLocalAgents],
  );
  const artifactTimelineRef = useRef<TimelineItem[]>([]);
  const artifactExtractionTimeline = useMemo(() => {
    const prev = artifactTimelineRef.current;
    if (prev.length === displayedTimeline.length) {
      let onlyStreamingTextChanged = true;
      for (let i = 0; i < displayedTimeline.length; i += 1) {
        const nextItem = displayedTimeline[i]!;
        const prevItem = prev[i]!;
        if (nextItem === prevItem) continue;
        if (
          nextItem.type === "message" &&
          prevItem.type === "message" &&
          nextItem.message.id === prevItem.message.id &&
          nextItem.message.delivery_status === "running" &&
          prevItem.message.delivery_status === "running" &&
          nextItem.message.attachments === prevItem.message.attachments &&
          nextItem.message.tool_calls === prevItem.message.tool_calls
        ) {
          continue;
        }
        onlyStreamingTextChanged = false;
        break;
      }
      if (onlyStreamingTextChanged) {
        return prev;
      }
    }
    artifactTimelineRef.current = displayedTimeline;
    return displayedTimeline;
  }, [displayedTimeline]);

  const conversationArtifacts = useMemo(() => {
    if (!displayConversation) return [];
    return extractConversationArtifacts(artifactExtractionTimeline, {
      conversationId: displayConversation.id,
      isDesktop: isDesktopClient(),
      localAgentIds,
    });
  }, [displayConversation?.id, artifactExtractionTimeline, localAgentIds]);

  const agentNodeNames = useMemo(
    () => Object.fromEntries(publicAgents.filter(a => a.node_name).map(a => [a.agent_id!, a.node_name!])),
    [publicAgents],
  );

  const agentAccessById = useMemo(() => {
    const map = new Map<string, { workMode?: "single_thread" | "global"; role?: string; isOwned: boolean; displayName?: string }>();
    for (const agent of ownedAgents ?? []) {
      if (!agent.agent_id) continue;
      const isOwned =
        agent.owner_id || agent.owner_user_id
          ? isOwnedAgentContact(agent, viewer)
          : Boolean(viewer?.id || selfUserId);
      map.set(agent.agent_id, {
        workMode: agent.work_mode,
        role: agent.role,
        isOwned,
        displayName: agent.display_name,
      });
    }
    for (const contact of publicAgents) {
      if (!contact.agent_id) continue;
      const prev = map.get(contact.agent_id);
      map.set(contact.agent_id, {
        workMode: contact.work_mode ?? prev?.workMode,
        role: contact.role ?? prev?.role,
        isOwned: isOwnedAgentContact(contact, viewer) || Boolean(prev?.isOwned),
        displayName: contact.display_name || prev?.displayName,
      });
    }
    if (personalAgentId) {
      const prev = map.get(personalAgentId);
      map.set(personalAgentId, {
        workMode: "global",
        role: "personal",
        isOwned: true,
        displayName: prev?.displayName,
      });
    }
    return map;
  }, [ownedAgents, publicAgents, viewer, selfUserId, personalAgentId]);

  const globalAgentIds = useMemo(() => {
    const ids: string[] = [];
    for (const [agentId, info] of agentAccessById) {
      if (info.workMode === "global" && (info.role !== "personal" || info.isOwned)) {
        ids.push(agentId);
      }
    }
    return ids;
  }, [agentAccessById]);

  const manageableWorkAgentIds = useMemo(() => {
    const ids: string[] = [];
    for (const [agentId, info] of agentAccessById) {
      if (info.workMode === "global" && info.isOwned) {
        ids.push(agentId);
      }
    }
    return ids;
  }, [agentAccessById]);

  const conversationWorkCandidates = useMemo<SidebarWorkCandidate[]>(() => {
    if (!displayConversation) return [];
    const contactById = new Map((contactsQuery.data ?? []).map(c => [c.agent_id ?? c.user_id, c]));
    const out: SidebarWorkCandidate[] = [];
    const seen = new Set<string>();
    for (const p of displayConversation.participants ?? []) {
      if (p.type !== "agent" || p.is_deleted) continue;
      const agentId = p.id;
      if (!agentId || seen.has(agentId)) continue;
      seen.add(agentId);
      const contact = contactById.get(agentId);
      const access = agentAccessById.get(agentId);
      const workMode = access?.workMode ?? contact?.work_mode;
      const role = access?.role ?? contact?.role ?? p.role;
      const isOwned = access?.isOwned ?? isOwnedAgentContact(contact, viewer);
      // Exclude single_thread agents and other members' personal assistants (would 404 on Work endpoints).
      if (workMode !== "global") continue;
      if (role === "personal" && !isOwned) continue;
      out.push({
        agentId,
        agentName: p.display_name || access?.displayName || contact?.display_name || agentId,
        canManage: isOwned,
      });
    }
    return out;
  }, [displayConversation, contactsQuery.data, agentAccessById, viewer]);

  const defaultTerminalAgentId = useMemo<string | null>(() => {
    if (!displayConversation || !isDesktopClient()) return null;
    if (classifyConversationKind(displayConversation) !== "direct-agent") return null;
    const agentParticipants = (displayConversation.participants ?? []).filter(
      p => p.type === "agent" && !p.is_deleted,
    );
    if (agentParticipants.length !== 1) return null;
    const targetId = agentParticipants[0]!.id;
    return desktopLocalAgents.has(targetId) ? targetId : null;
  }, [displayConversation, desktopLocalAgents]);

  return {
    conversationArtifacts, agentNodeNames, globalAgentIds, manageableWorkAgentIds,
    conversationWorkCandidates, defaultTerminalAgentId
  };
}
