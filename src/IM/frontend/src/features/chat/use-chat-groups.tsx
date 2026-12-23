import { renamePersonalAgent } from "../personal-agent/personal-agent-api";
import { useMutation, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState, type Dispatch, type SetStateAction } from "react";
import { useNavigate } from "react-router-dom";
import { useSoloWorkspaceState } from "../../desktop/solo-mode";
import { useTranslation } from "../../i18n";
import { agentStatusLabel, resolveAgentStatus, resolveContactStatus, type AgentDisplayStatus } from "./agent-presence";
import {
  addParticipants,
  createConversation,
  deleteConversation,
  removeParticipant,
  updateConversation
} from "./chat-api";
import type { Actor, Conversation } from "./chat-types";
import { GroupSettings, type GroupSettingsAgentOption, type GroupSettingsMember } from "./components/group-settings";
import {
  IdentityCardPopover,
  formatAgentOwnershipSubtitle,
  resolveIdentitySubject,
  type IdentityCardAnchor
} from "./components/identity-card-popover";
import { contactActor, type Contact } from "./contacts-api";
import { NewGroupModal } from "./components/new-group-modal";
import { useChatDirectory } from "./use-chat-directory";

interface ChatGroupsOptions {
  conversationId: string | undefined;
  isMobile: boolean;
  showGroupSettings: boolean;
  setShowGroupSettings: Dispatch<SetStateAction<boolean>>;
  selfUserId: string | null;
  isPersonalConversation: boolean;
  activeConversation: Conversation | null;
  contactsQuery: UseQueryResult<Contact[]>;
  publicAgents: ReturnType<typeof useChatDirectory>["publicAgents"];
  visibleHumansById: ReturnType<typeof useChatDirectory>["visibleHumansById"];
  isGroupKind: boolean;
  globalAgentIds: string[];
  manageableWorkAgentIds: string[];
  soloState: ReturnType<typeof useSoloWorkspaceState>;
  setShowNewChat: Dispatch<SetStateAction<boolean>>;
  getConversationTargetUrl?: (conversationId: string) => string;
}

export function useChatGroups({
  conversationId, isMobile, showGroupSettings, setShowGroupSettings, selfUserId,
  isPersonalConversation, activeConversation, contactsQuery, publicAgents, visibleHumansById,
  isGroupKind, globalAgentIds, manageableWorkAgentIds, soloState, setShowNewChat,
  getConversationTargetUrl,
}: ChatGroupsOptions) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { t, i18n } = useTranslation();
  const [showNewGroup, setShowNewGroup] = useState(false);
  const [groupIdentityAnchor, setGroupIdentityAnchor] = useState<IdentityCardAnchor | null>(null);
  // Pre-resolve members + addable agents for GroupSettings so the component stays
  // presentational. Status comes from the nodes cache (same derivation the header
  // and sidebar use); `userId` carries the UUID the remove endpoint keys on.
  const groupMembers = useMemo<GroupSettingsMember[]>(() => {
    if (!activeConversation) return [];
    const zh = i18n.language.startsWith("zh");
    return activeConversation.participants.map((p) => {
      const userId = p.user_id ?? (p.type === "user" ? p.id : null);
      let status: AgentDisplayStatus | null = null;
      let subtitle: string | null = null;
      if (p.type === "agent") {
        const agentContact = publicAgents.find(a => a.agent_id === p.id);
        status = agentContact
          ? resolveContactStatus(agentContact, { is_deleted: p.is_deleted })
          : resolveAgentStatus({ node_status: null, health: null, is_deleted: p.is_deleted });
        const stateLabel = agentStatusLabel(status, zh);
        const ownerLabel = agentContact
          ? formatAgentOwnershipSubtitle(agentContact, selfUserId, t)
          : t("chat.groupSettings.agentRole");
        subtitle = `${stateLabel} · ${ownerLabel}`;
      }
      return {
        id: p.id,
        userId,
        type: p.type,
        displayName: p.display_name ?? p.id,
        username: p.type === "user" && userId ? visibleHumansById.get(userId)?.username ?? null : null,
        subtitle,
        actor: p,
        isSelf: p.type === "user" && userId === selfUserId,
        isCreator: userId != null && userId === activeConversation.creator_id,
        status,
        isStale: p.is_deleted || p.is_stale || null
      };
    });
  }, [activeConversation, publicAgents, visibleHumansById, selfUserId, t, i18n.language]);

  const groupHasOwnedPrivateAgent = useMemo(() => {
    if (!activeConversation || activeConversation.type !== "group") return false;
    return activeConversation.participants.some(p =>
      p.type === "agent" && (contactsQuery.data ?? []).some(c => c.agent_id === p.id && c.collaboration_scope === "owner_only")
    );
  }, [activeConversation, contactsQuery.data]);

  const groupHasProjectAgent = useMemo(() => {
    if (!activeConversation || activeConversation.type !== "group") return false;
    return activeConversation.participants.some(p =>
      p.type === "agent" && (contactsQuery.data ?? []).some(c => c.agent_id === p.id && c.collaboration_scope === "project")
    );
  }, [activeConversation, contactsQuery.data]);

  const groupHasForeignProjectAgent = useMemo(() => {
    if (!activeConversation || activeConversation.type !== "group") return false;
    return activeConversation.participants.some(p =>
      p.type === "agent" && (contactsQuery.data ?? []).some(
        c => c.agent_id === p.id && c.collaboration_scope === "project" && (c.owner_user_id ?? c.owner_id) !== selfUserId
      )
    );
  }, [activeConversation, contactsQuery.data, selfUserId]);

  const addableAgents = useMemo<GroupSettingsAgentOption[]>(() => {
    if (!activeConversation) return [];
    const members = new Set(activeConversation.participants.map(p => p.user_id ?? p.id));
    const groupHasExternalOrPublic = activeConversation.visibility === "public" || activeConversation.participants.some(p => {
      if (p.type === "system") return false;
      if (p.type === "user") return (p.user_id ?? p.id) !== selfUserId;
      return !(contactsQuery.data ?? []).some(c => c.agent_id === p.id && (c.owner_user_id ?? c.owner_id) === selfUserId);
    });
    return (contactsQuery.data ?? []).filter(c => {
      if (members.has(c.user_id)) return false;
      if (c.kind === "human") return !groupHasOwnedPrivateAgent && !groupHasForeignProjectAgent;
      if ((c.owner_user_id ?? c.owner_id) !== selfUserId) return false;
      if (c.collaboration_scope === "owner_only" && groupHasExternalOrPublic) return false;
      if (c.collaboration_scope === "project" && activeConversation.visibility === "public") return false;
      return true;
    }).map(c => ({
      agentId: c.agent_id ?? c.user_id,
      type: c.kind === "human" ? "user" : "agent",
      displayName: c.display_name,
      username: c.username ?? null,
      status: c.kind === "agent" ? resolveContactStatus(c) : null,
    }));
  }, [activeConversation, contactsQuery.data, selfUserId, groupHasOwnedPrivateAgent, groupHasForeignProjectAgent]);

  // Switching conversations closes any open settings surface.
  useEffect(() => {
    setShowGroupSettings(false);
    setGroupIdentityAnchor(null);
  }, [conversationId]);

  const [pendingProjectContextShare, setPendingProjectContextShare] = useState<
    | { kind: "create"; payload: { agentIds: string[]; userIds: string[]; name?: string; visibility: "public" | "private" } }
    | { kind: "add"; conversationId: string; actors: Actor[] }
    | null
  >(null);

  const createGroupMutation = useMutation({
    mutationFn: (payload: { agentIds: string[]; userIds: string[]; name?: string; visibility: "public" | "private"; confirmProjectContextShare?: boolean }) =>
      createConversation({
        ...(payload.name ? { title: payload.name } : {}),
        type: "group",
        visibility: payload.visibility,
        confirm_project_context_share: payload.confirmProjectContextShare,
        participants: [
          ...payload.userIds.map(id => ({ type: "user" as const, id })),
          ...payload.agentIds.map(id => ({ type: "agent" as const, id })),
        ],
      }),
    onSuccess: (conv) => {
      setPendingProjectContextShare(null);
      setShowNewGroup(false);
      void queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
      navigate(`/chat/${conv.id}`);
    },
    onError: (err, payload) => {
      if ((err as { code?: string })?.code === "project_agent_cross_group_confirmation_required") {
        const { confirmProjectContextShare: _, ...basePayload } = payload;
        setPendingProjectContextShare({ kind: "create", payload: basePayload });
      }
    }
  });

  // feat-445-M1: fork from one completed agent reply → new branch chat with history
  // copied to that point. Refresh the canonical conversation cache, jump into the
  // branch, and surface a brief success toast.
  // feat-438 决策 4: write operations refresh via react-query invalidation
  // (the backend emits no conversation-metadata WS events). Dissolve additionally
  // leaves the now-deleted conversation for the list empty state.
  const invalidateConversations = () =>
    void queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });

  // These four feed GroupSettings via mutateAsync so a rejection propagates to the
  // panel, which renders the error inline (the global workspace error toast sits below
  // the panel's z-index and would be hidden by the scrim / mobile full-screen).
  const syncConversationDetailCache = useCallback(
    (updated: Conversation | undefined) => {
      if (!updated) return;
      queryClient.setQueriesData<Conversation>(
        { queryKey: ["chat", "conversation-detail", updated.id] },
        (previous) => (previous ? { ...previous, ...updated } : previous),
      );
    },
    [queryClient],
  );

  const renameMutation = useMutation({
    mutationFn: (title: string) => updateConversation(conversationId!, { title }),
    onSuccess: (updated) => {
      syncConversationDetailCache(updated);
      invalidateConversations();
      void queryClient.invalidateQueries({ queryKey: ["work-conversation-names"] });
    }
  });

  const addParticipantsMutation = useMutation({
    mutationFn: ({ actors, confirmProjectContextShare }: { actors: Actor[]; confirmProjectContextShare?: boolean }) =>
      addParticipants(conversationId!, actors, { confirmProjectContextShare }),
    onSuccess: () => {
      setPendingProjectContextShare(null);
      invalidateConversations();
    }
  });

  const removeParticipantMutation = useMutation({
    mutationFn: (userId: string) => removeParticipant(conversationId!, userId),
    onSuccess: invalidateConversations
  });

  const dissolveMutation = useMutation({
    mutationFn: () => deleteConversation(conversationId!),
    onSuccess: () => {
      setShowGroupSettings(false);
      invalidateConversations();
      navigate("/chat");
    }
  });

  const groupSettingsBusy =
    renameMutation.isPending
    || addParticipantsMutation.isPending
    || removeParticipantMutation.isPending
    || dissolveMutation.isPending;

  const openDirectChatWithContact = useCallback(async (contact: Contact) => {
    const chat = await createConversation({
      title: contact.display_name,
      type: "direct",
      participants: [contactActor(contact)]
    });
    await queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
    setShowNewChat(false);
    setShowGroupSettings(false);
    setGroupIdentityAnchor(null);
    navigate(getConversationTargetUrl ? getConversationTargetUrl(chat.id) : `/chat/${chat.id}`);
  }, [navigate, queryClient, getConversationTargetUrl]);


  const newGroupDialog = (
    <>
      {showNewGroup && (
        <NewGroupModal
          isBusy={createGroupMutation.isPending}
          error={createGroupMutation.isError && !pendingProjectContextShare}
          agents={(contactsQuery.data ?? []).filter(c => c.user_id !== selfUserId && (c.kind === "human" || (c.owner_user_id ?? c.owner_id) === selfUserId)).map(c => ({
            agent_id: c.agent_id ?? c.user_id, display_name: c.display_name, username: c.username,
            node_name: c.node_name, owner_id: c.owner_id, collaboration_scope: c.collaboration_scope,
            ...(c.kind === "agent" ? { kind: c.kind, status: resolveContactStatus(c) } : { kind: c.kind, status: c.status }),
          }))}
          onClose={() => { setPendingProjectContextShare(null); setShowNewGroup(false); }}
          onCreate={(payload) => createGroupMutation.mutate(payload)}
        />
      )}
    </>
  );

  const groupSettings = (
    <>
      {showGroupSettings && activeConversation && isGroupKind && (
        <GroupSettings
          title={activeConversation.title}
          readOnly={activeConversation.can_write === false || Boolean(activeConversation.dissolved_at)}
          privateAgentLocked={groupHasOwnedPrivateAgent}
          projectAgentLocked={groupHasProjectAgent && !groupHasOwnedPrivateAgent}
          foreignProjectAgentMemberLocked={groupHasForeignProjectAgent}
          visibility={activeConversation.visibility}
          canChangeVisibility={activeConversation.can_change_visibility}
          onVisibilityChange={visibility => updateConversation(activeConversation.id, { visibility }).then(() => queryClient.invalidateQueries({ queryKey: ["chat"] }))}
          isPinned={activeConversation.is_pinned}
          isMuted={activeConversation.is_muted}
          onPreferenceChange={patch => updateConversation(activeConversation.id, patch).then((updated) => { syncConversationDetailCache(updated); return queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] }); })}
          members={groupMembers}
          addableAgents={addableAgents}
          isMobile={isMobile}
          isBusy={groupSettingsBusy}
          onClose={() => { setGroupIdentityAnchor(null); setShowGroupSettings(false); }}
          onRename={isPersonalConversation ? async title=>{await renamePersonalAgent(title);await Promise.all([queryClient.invalidateQueries({queryKey:['personal-agent']}),queryClient.invalidateQueries({queryKey:['chat']})]);} : title=>renameMutation.mutateAsync(title)}
          onAddParticipants={async (agentIds) => {
            const actors = agentIds.map(id => ({ type: addableAgents.find(a => a.agentId === id)?.type ?? "agent", id } as Actor));
            try {
              await addParticipantsMutation.mutateAsync({ actors });
            } catch (err) {
              if ((err as { code?: string })?.code === "project_agent_cross_group_confirmation_required") {
                setPendingProjectContextShare({ kind: "add", conversationId: activeConversation.id, actors });
                return;
              }
              throw err;
            }
          }}
          onRemoveParticipant={(userId) => removeParticipantMutation.mutateAsync(userId)}
          onLeave={async () => { await removeParticipant(activeConversation.id, selfUserId!); await queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] }); navigate("/chat"); }}
          onDissolve={() => dissolveMutation.mutateAsync()}
          onSelectMember={(member, element) => {
            const actor: Actor = member.actor ?? {
              type: member.type === "agent" ? "agent" : "user",
              id: member.id,
              ...(member.userId ? { user_id: member.userId } : {}),
              display_name: member.displayName,
            };
            setGroupIdentityAnchor(cur => cur?.element === element ? null : { actor, element });
          }}
        />
      )}
      {pendingProjectContextShare && (
        <div className="chat-modal-backdrop" style={{ zIndex: 1200 }} role="dialog" aria-modal="true" aria-labelledby="project-context-share-title">
          <div className="chat-modal">
            <header className="chat-modal-header">
              <h2 id="project-context-share-title">{t("chat.newGroup.crossGroupShareTitle")}</h2>
            </header>
            <div className="chat-modal-body">
              <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.55, color: "var(--im-text)" }}>
                {t("chat.newGroup.crossGroupShareBody")}
              </p>
            </div>
            <footer className="chat-modal-footer">
              <button
                type="button"
                className="chat-modal-btn-ghost"
                disabled={createGroupMutation.isPending || addParticipantsMutation.isPending}
                onClick={() => setPendingProjectContextShare(null)}
              >
                {t("chat.newGroup.cancel")}
              </button>
              <button
                type="button"
                className="chat-modal-btn-primary"
                disabled={createGroupMutation.isPending || addParticipantsMutation.isPending}
                onClick={() => {
                  if (pendingProjectContextShare.kind === "create") {
                    createGroupMutation.mutate({ ...pendingProjectContextShare.payload, confirmProjectContextShare: true });
                  } else {
                    void addParticipantsMutation.mutateAsync({ actors: pendingProjectContextShare.actors, confirmProjectContextShare: true }).then(() => {
                      void queryClient.invalidateQueries({ queryKey: ["chat", "conversation-detail", pendingProjectContextShare.conversationId] });
                    });
                  }
                }}
              >
                {t("chat.newGroup.crossGroupShareConfirm")}
              </button>
            </footer>
          </div>
        </div>
      )}
      {showGroupSettings && activeConversation && groupIdentityAnchor && (() => {
        const subject = resolveIdentitySubject({
          actor: groupIdentityAnchor.actor,
          contacts: contactsQuery.data,
          selfUserId,
          teamDiscoveryEnabled: !soloState.isSoloPersonalOnly,
          canStartDirectChat: true,
          globalAgentIds,
          manageableWorkAgentIds,
        });
        return (
          <IdentityCardPopover
            key={`group:${subject.kind}:${subject.id}`}
            anchor={groupIdentityAnchor}
            subject={subject}
            onMessage={openDirectChatWithContact}
            onClose={() => {
              setGroupIdentityAnchor(cur => {
                if (cur?.element.isConnected) cur.element.focus({ preventScroll: true });
                return null;
              });
            }}
          />
        );
      })()}
    </>
  );

  return {
    syncConversationDetailCache, renameMutation, setShowNewGroup,
    setGroupIdentityAnchor, openDirectChatWithContact, newGroupDialog, groupSettings
  };
}
