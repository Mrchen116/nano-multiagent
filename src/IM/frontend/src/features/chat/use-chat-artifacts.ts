import { useMemo, useRef } from "react";
import { isDesktopClient } from "../../desktop/desktop-context";
import { useDesktopLocalAgentMap } from "../../desktop/use-desktop-local-agents";
import type { SidebarWorkCandidate } from "./artifacts/artifact-types";
import { extractConversationArtifacts } from "./artifacts/artifact-inventory";
import { useAuthStore } from "../auth/auth-store";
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
  displayedTimeline: TimelineItem[];
}

export function useChatArtifacts({
  conversationId, viewer, selfUserId, displayConversation, contactsQuery, publicAgents,
  displayedTimeline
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
  const globalAgentIds = useMemo(
    () => publicAgents
      .filter(a => a.work_mode === "global" && (a.role !== "personal" || (a.owner_user_id ?? a.owner_id) === selfUserId))
      .map(a => a.agent_id!),
    [publicAgents, selfUserId],
  );
  const manageableWorkAgentIds = useMemo(
    () => publicAgents
      .filter(a => a.work_mode === "global" && (a.owner_user_id ?? a.owner_id) === selfUserId)
      .map(a => a.agent_id!),
    [publicAgents, selfUserId],
  );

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
      const canManage = Boolean(
        contact &&
          ((contact.owner_user_id && contact.owner_user_id === selfUserId) ||
            viewer?.team_role === "owner" ||
            viewer?.team_role === "admin"),
      );
      out.push({
        agentId,
        agentName: p.display_name || contact?.display_name || agentId,
        canManage,
      });
    }
    return out;
  }, [displayConversation, contactsQuery.data, selfUserId, viewer?.team_role]);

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
