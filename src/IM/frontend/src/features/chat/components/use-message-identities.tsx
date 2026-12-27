import { AvatarTriggerButton, isExternalUnmappedActor, type IdentityCardAnchor } from "./identity-card-popover";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "../../../i18n";
import { classifyConversationKind, type Actor, type Message } from "../chat-types";
import {
  Avatar,
  ConversationAvatar,
  actorAvatarId,
  actorsEqual,
  agentAvatarDot,
  directAvatarId,
  pairAvatarIds
} from "./avatar";
import { resolveMentionActor } from "./message-inline-content";
import type { MessagePaneProps } from "./message-pane-props";

interface MessageIdentitiesOptions {
  conversation: MessagePaneProps["conversation"];
  contacts: MessagePaneProps["contacts"];
  teamDiscoveryEnabled: boolean;
  nodeStatus: MessagePaneProps["nodeStatus"];
  headerAgentHealth: MessagePaneProps["headerAgentHealth"];
  headerAgentDisplayStatus: MessagePaneProps["headerAgentDisplayStatus"];
  isMobile: boolean;
  selfUserId: string | null;
  messages: Message[];
  openThreadId: string | null;
  composerBusy: boolean;
  insertMention: (target: { userId: string; displayName: string }, rootId?: string) => void;
}

export function useMessageIdentities({
  conversation, contacts, teamDiscoveryEnabled, nodeStatus, headerAgentHealth,
  headerAgentDisplayStatus, isMobile, selfUserId, messages, openThreadId, composerBusy,
  insertMention
}: MessageIdentitiesOptions) {
  const { t } = useTranslation();
  const kind = classifyConversationKind(conversation);
  const isGroup = conversation.type === "group";
  const [identityAnchor, setIdentityAnchor] = useState<IdentityCardAnchor | null>(null);
  const visibleHumansById = useMemo(
    () => new Map((contacts ?? []).filter(c => c.kind === "human" && c.user_id !== selfUserId).map(c => [c.user_id, c])),
    [contacts, selfUserId]
  );
  const closeIdentityCard = useCallback(() => {
    setIdentityAnchor(current => {
      if (current?.element.isConnected) current.element.focus({ preventScroll: true });
      return null;
    });
  }, []);
  useEffect(() => {
    setIdentityAnchor(null);
  }, [conversation.id]);
  useEffect(() => {
    setIdentityAnchor(current => current?.element.isConnected ? current : null);
  }, [openThreadId]);

  const directAgent = conversation.type === "direct"
    && !conversation.is_observer
    && conversation.direct_kind !== "agent-agent"
    ? conversation.participants.find(participant => participant.type === "agent")
    : undefined;

  const peer = kind === "direct-user" && selfUserId && !conversation.external_source
    ? conversation.participants.find(p => p.type === "user" && !p.is_deleted
        && !isExternalUnmappedActor(p) && (p.user_id ?? p.id) !== selfUserId)
    : undefined;
  const directHuman = peer && visibleHumansById.get(peer.user_id ?? peer.id);
  const humanProfile = teamDiscoveryEnabled && directHuman ? `/people/${encodeURIComponent(directHuman.user_id)}` : undefined;

  const openIdentityCard = useCallback(
    (
      actor: Actor,
      element: HTMLElement,
      options?: {
        inDirectWithPeer?: boolean;
        workRecordDeleted?: boolean;
        placement?: "side" | "below" | "below-start";
      },
    ) => {
      setIdentityAnchor(current =>
        current?.element === element
          ? null
          : {
              actor,
              element,
              placement: options?.placement,
              inDirectWithPeer: options?.inDirectWithPeer,
              workRecordDeleted: options?.workRecordDeleted,
            },
      );
    },
    [],
  );

  const isDirectPeerActor = useCallback(
    (actor: Actor, senderUserId?: string): boolean => {
      if (conversation.type !== "direct" || conversation.is_observer) return false;
      if (actor.type === "agent") return Boolean(directAgent && directAgent.id === actor.id);
      if (actor.type === "user") {
        const uid = senderUserId || actor.user_id || actor.id;
        return Boolean(peer && (peer.user_id ?? peer.id) === uid);
      }
      return false;
    },
    [conversation.type, conversation.is_observer, directAgent, peer],
  );

  const handleActorClick = useCallback(
    (actor: Actor, element: HTMLElement) => {
      if (isExternalUnmappedActor(actor)) return;
      openIdentityCard(actor, element, { inDirectWithPeer: isDirectPeerActor(actor) });
    },
    [openIdentityCard, isDirectPeerActor],
  );

  const handleMentionChipClick = useCallback(
    (targetId: string, resolvedDisplayName: string, element: HTMLElement) => {
      const participant = conversation.participants.find(
        p => (p.user_id || p.id) === targetId || p.id === targetId,
      );
      const contact = (contacts ?? []).find(
        c => c.user_id === targetId || (c.kind === "agent" && c.agent_id === targetId),
      );
      const actor: Actor = participant
        ? { ...participant, display_name: participant.display_name ?? resolvedDisplayName }
        : contact
          ? {
              type: contact.kind === "agent" ? "agent" : "user",
              id: contact.agent_id ?? contact.user_id,
              user_id: contact.user_id,
              display_name: contact.display_name,
              ...(contact.role === "personal" ? { role: "personal" as const } : {}),
              ...(contact.avatar_variant !== undefined ? { avatar_variant: contact.avatar_variant } : {}),
              ...(contact.avatar_version !== undefined ? { avatar_version: contact.avatar_version } : {}),
            }
          : resolveMentionActor(targetId, resolvedDisplayName, conversation.participants);
      if (isExternalUnmappedActor(actor)) return;
      openIdentityCard(actor, element, { inDirectWithPeer: isDirectPeerActor(actor) });
    },
    [conversation.participants, contacts, openIdentityCard, isDirectPeerActor],
  );

  const quickMentionTargetFor = useCallback(
    (message: Message, surface: "timeline" | "thread"): { userId: string; displayName: string } | null => {
      if (
        !isGroup ||
        conversation.is_observer ||
        conversation.external_source ||
        conversation.can_write === false ||
        conversation.dissolved_at
      ) {
        return null;
      }
      if (surface === "thread" ? !openThreadId : composerBusy) return null;
      const { sender } = message;
      if (sender.type === "system" || isExternalUnmappedActor(sender)) return null;
      if (
        sender.type === "user" &&
        selfUserId &&
        (sender.id === selfUserId || message.sender_user_id === selfUserId)
      ) {
        return null;
      }
      const participant =
        sender.type === "agent"
          ? conversation.participants.find(p => p.type === "agent" && !p.is_deleted && p.id === sender.id)
          : conversation.participants.find(
              p =>
                p.type === "user" &&
                !p.is_deleted &&
                (p.user_id ?? p.id) === (message.sender_user_id || sender.user_id || sender.id),
            );
      if (!participant) return null;
      return {
        userId: participant.user_id || message.sender_user_id || participant.id,
        displayName: participant.display_name || sender.display_name || participant.id,
      };
    },
    [isGroup, conversation.is_observer, conversation.external_source, conversation.can_write, conversation.dissolved_at, conversation.participants, openThreadId, composerBusy, selfUserId],
  );

  const signatures = useMemo(() => new Map((contacts ?? []).flatMap(contact =>
    contact.kind === "agent" && contact.agent_id && contact.role !== "personal" && contact.signature?.trim()
      ? [[contact.agent_id, contact.signature.trim()] as const] : []
  )), [contacts]);

  const handleQuickMentionTimelineSender = useCallback(
    (message: Message) => {
      const target = quickMentionTargetFor(message, "timeline");
      if (target) insertMention(target);
    },
    [quickMentionTargetFor, insertMention],
  );

  const renderAvatarForSurface = useCallback(
    (message: Message, surface: "timeline" | "thread", expanded: boolean) => {
      const { sender } = message;
      const name = sender.display_name ?? sender.id;
      // The same root message can be visible in both panes at once.
      const anchorKey = `${surface}:${message.id}`;
      const avatar = <span className="chat-bubble-avatar" data-testid={`${surface === "thread" ? "thread-" : ""}message-avatar-${message.id}`}>
        <Avatar id={sender.avatar_id ?? message.sender_user_id} size={32} />
      </span>;

      if (sender.type === "system" || isExternalUnmappedActor(sender)) {
        return avatar;
      }

      const actorWithUserId: Actor = sender.user_id ? sender : { ...sender, user_id: message.sender_user_id };
      const mobileQuickTarget = isMobile ? quickMentionTargetFor(message, surface) : null;

      return (
        <AvatarTriggerButton
          ariaLabel={t("chat.identityCard.trigger", { name })}
          ariaExpanded={expanded}
          dataAnchor={anchorKey}
          onClick={element =>
            openIdentityCard(actorWithUserId, element, {
              inDirectWithPeer: isDirectPeerActor(actorWithUserId, message.sender_user_id),
              workRecordDeleted: Boolean(message.work_record_deleted),
            })
          }
          onLongPress={
            mobileQuickTarget
              ? () => insertMention(mobileQuickTarget, surface === "thread" ? openThreadId ?? undefined : undefined)
              : undefined
          }
        >
          {avatar}
        </AvatarTriggerButton>
      );
    },
    [t, isMobile, quickMentionTargetFor, openIdentityCard, isDirectPeerActor, insertMention, openThreadId],
  );

  const renderTimelineAvatar = useCallback(
    (message: Message, expanded: boolean) => renderAvatarForSurface(message, "timeline", expanded),
    [renderAvatarForSurface],
  );

  function renderMessageAvatar(message: Message, surface: "timeline" | "thread") {
    const anchorKey = `${surface}:${message.id}`;
    return renderAvatarForSurface(
      message,
      surface,
      identityAnchor?.element.dataset.identityAnchor === anchorKey,
    );
  }

  const chatActorsCacheRef = useRef<Map<string, Actor>>(new Map());
  const prevChatActorsRef = useRef<Actor[]>([]);
  const chatActors = useMemo(() => {
    const prevCache = chatActorsCacheRef.current;
    const nextCache = new Map<string, Actor>();
    const deduped = new Map<string, Actor>();
    const putActor = (candidate: Actor) => {
      const key = actorAvatarId(candidate);
      const cached = prevCache.get(key);
      const stabilized = cached && actorsEqual(cached, candidate) ? cached : candidate;
      deduped.set(key, stabilized);
      nextCache.set(key, stabilized);
    };
    for (const message of messages) {
      const sender = message.sender.user_id === message.sender_user_id
        ? message.sender
        : { ...message.sender, user_id: message.sender_user_id };
      putActor(sender);
    }
    for (const participant of conversation.participants) {
      putActor(participant);
    }
    chatActorsCacheRef.current = nextCache;
    const next = Array.from(deduped.values());
    const prev = prevChatActorsRef.current;
    if (prev.length === next.length && prev.every((actor, index) => actor === next[index])) {
      return prev;
    }
    prevChatActorsRef.current = next;
    return next;
  }, [messages, conversation.participants]);
  const hasHeaderAvatar = conversation.type === "group"
    || Boolean(pairAvatarIds(conversation, selfUserId))
    || Boolean(directAvatarId(conversation, selfUserId));
  const headerContact = useMemo(() => {
    if (kind !== "direct-agent") return undefined;
    const peer = conversation.participants.find(p => p.type === "agent");
    if (!peer) return undefined;
    return contacts?.find(c => c.kind === "agent" && c.agent_id === peer.id);
  }, [kind, conversation.participants, contacts]);

  const headerHealth = useMemo(() => {
    if (headerAgentHealth !== undefined) return headerAgentHealth;
    return headerContact?.health ?? null;
  }, [headerAgentHealth, headerContact]);

  const headerDotStatus = useMemo(() => {
    if (kind !== "direct-agent") return null;
    if (headerAgentDisplayStatus) {
      return headerAgentDisplayStatus === "online" || headerAgentDisplayStatus === "degraded" || headerAgentDisplayStatus === "offline"
        ? headerAgentDisplayStatus
        : null;
    }
    const peer = conversation.participants.find(p => p.type === "agent");
    if (peer?.is_deleted) return null;
    return agentAvatarDot({
      node_status: nodeStatus,
      health: headerHealth,
      lifecycle_disabled: headerContact?.lifecycle_disabled,
      lifecycle_stopping: headerContact?.lifecycle_stopping,
      runtime_unavailable: headerContact?.runtime_unavailable,
      is_deleted: peer?.is_deleted,
    });
  }, [kind, headerAgentDisplayStatus, conversation.participants, nodeStatus, headerHealth, headerContact]);

  const headerAvatar = hasHeaderAvatar ? (
    <ConversationAvatar
      chat={conversation}
      selfUserId={selfUserId}
      size={34}
      status={headerDotStatus}
      groupLabel={t("chat.list.filters.group")}
    />
  ) : null;

  const directSignature = directAgent && directAgent.role !== "personal" && !directAgent.id.startsWith("pa_")
    ? signatures.get(directAgent.id)
    : undefined;

  return {
    identityAnchor, closeIdentityCard, directAgent, chatActors,
    handleActorClick, handleMentionChipClick, quickMentionTargetFor, handleQuickMentionTimelineSender,
    renderTimelineAvatar, renderMessageAvatar,
    header: {
      identityAnchor, openIdentityCard, directAgent, directHuman, humanProfile,
      headerDotStatus, headerAvatar, directSignature,
    },
  };
}
