import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { Link, useInRouterContext, useNavigate } from "react-router-dom";
import { useSoloWorkspaceState } from "../../desktop/solo-mode";
import { useTranslation } from "../../i18n";
import { useAuthStore } from "../auth/auth-store";
import { createConversation } from "../chat/chat-api";
import {
  IdentityCardPopover,
  resolveIdentitySubject,
  type IdentityCardAnchor,
} from "../chat/components/identity-card-popover";
import { contactActor, listContacts, type Contact } from "../chat/contacts-api";
import type { Actor } from "../chat/chat-types";
import {
  Avatar,
  AvatarIdentities,
  actorAvatarId,
} from "../chat/components/avatar";
import { avatarDotForStatus, resolveAgentStatus, resolveContactStatus } from "../chat/agent-presence";
import {
  getTaskRuntime,
  isTaskWaitKind,
  type TaskActor,
  type TaskWait,
  type TaskWaitHealth,
  type TaskWaitKind,
} from "./task-graphs-api";
import { actorName } from "./task-progress";

/** Resolve effective waiting category from explicit kind with legacy fallback inference. */
export function effectiveWaitKind(wait?: TaskWait | null): TaskWaitKind | null {
  if (!wait) return null;
  if (wait.kind && isTaskWaitKind(wait.kind)) return wait.kind;
  if (wait.asked_user_id) return "human_reply";
  if (wait.schedule_id || wait.next_check_at) return "scheduled";
  return null;
}

/** Format an ISO-8601 timestamp compactly as local month/day + hour:minute. */
export function formatShortWaitTime(iso: string | null | undefined, lang: string): string {
  if (!iso) return "";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toLocaleString(lang, {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Compact waiting chips shown alongside the unified Waiting status badge on cards. */
export function TaskWaitSummaryMeta({
  wait,
  waitAskedUser,
}: {
  wait?: TaskWait | null;
  waitAskedUser?: TaskActor | null;
}) {
  const { t, i18n } = useTranslation();
  if (!wait) return null;
  const kind = effectiveWaitKind(wait);
  const askedDisplayName = actorName(waitAskedUser);
  const expiresLabel = formatShortWaitTime(wait.expires_at, i18n.language);
  const nextCheckLabel = wait.next_check_at
    ? new Date(wait.next_check_at).toLocaleString(i18n.language)
    : "";
  const conditionText = wait.condition?.trim() || "";
  const reasonText = wait.reason?.trim() || "";

  let kindTag = "";
  let primaryChip = reasonText;
  if (kind === "human_reply") {
    if (askedDisplayName) kindTag = t("tasks.wait.waitingForUser", { name: askedDisplayName });
  } else if (kind === "event_cue") {
    kindTag = t("tasks.wait.kindEventCue");
    primaryChip = conditionText || reasonText;
  } else if (kind === "external_state") {
    kindTag = t("tasks.wait.kindExternalState");
    primaryChip = conditionText || reasonText;
  }

  return (
    <>
      {kindTag && <span className="tasks-meta-tag">{kindTag}</span>}
      {primaryChip && <span className="tasks-wait-chip">{primaryChip}</span>}
      {nextCheckLabel && (
        <span className="tasks-meta-tag">
          {t("tasks.wait.nextCheck")} · {nextCheckLabel}
        </span>
      )}
      {expiresLabel && (
        <span className="tasks-meta-tag">
          {t("tasks.wait.expiresShort", { time: expiresLabel })}
        </span>
      )}
    </>
  );
}

export function TaskWaitInfo({
  wait,
  waitAskedUser,
  health,
  compact = false,
}: {
  wait?: TaskWait;
  waitAskedUser?: TaskActor | null;
  health?: TaskWaitHealth;
  compact?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const hasSchedule = Boolean(wait?.schedule_id || wait?.next_check_at || health);
  const state = health?.state ?? "unknown";
  const kind = effectiveWaitKind(wait);
  const askedDisplayName = actorName(waitAskedUser);
  const conditionText = wait?.condition?.trim() || "";
  const reasonText = wait?.reason?.trim() || "";
  const expiresLabel = formatShortWaitTime(wait?.expires_at, i18n.language);

  const headingLabel =
    kind === "human_reply"
      ? askedDisplayName
        ? t("tasks.wait.waitingForUser", { name: askedDisplayName })
        : t("tasks.wait.questionLabel")
      : kind === "event_cue"
        ? t("tasks.wait.kindEventCue")
        : kind === "external_state"
          ? t("tasks.wait.kindExternalState")
          : kind === "scheduled"
            ? t("tasks.wait.kindScheduled")
            : t(wait?.asked_user_id ? "tasks.wait.questionLabel" : "tasks.wait.reason");

  return (
    <div className={`tasks-wait${compact ? " tasks-wait--compact" : ""}`}>
      {!compact && <strong>{headingLabel}</strong>}
      {conditionText && (
        <span className="tasks-wait-condition">
          {compact
            ? `${kind === "external_state" ? t("tasks.wait.kindExternalState") : t("tasks.wait.kindEventCue")}: `
            : kind === "event_cue"
              ? ""
              : `${t("tasks.wait.conditionLabel")}: `}
          {conditionText}
        </span>
      )}
      {(!conditionText || reasonText !== conditionText) && (
        <span className="tasks-wait-reason">{reasonText || t("tasks.wait.reasonUnavailable")}</span>
      )}
      {expiresLabel && (
        <span className="tasks-wait-expires">
          {t("tasks.wait.expiresShort", { time: expiresLabel })}
        </span>
      )}
      {hasSchedule && state !== "valid" && (!compact || health) && (
        <span className="tasks-wait-diagnostic">{t(`tasks.wait.${state}`)}</span>
      )}
      {hasSchedule && (
        <span>
          {state === "invalid" ? (
            t("tasks.wait.noSchedule")
          ) : wait?.next_check_at ? (
            <>
              {t(state === "valid" ? "tasks.wait.nextCheck" : "tasks.wait.savedTime")} ·{" "}
              {new Date(wait.next_check_at).toLocaleString(i18n.language)}
            </>
          ) : null}
        </span>
      )}
      {hasSchedule && !compact && <small>{t("tasks.wait.notReceipt")}</small>}
    </div>
  );
}

export function useTaskAgentRuntimeState(
  agentId: string | undefined,
  graphId: string,
  nodeId: string,
): "running" | "idle" | "offline" | "unknown" {
  const userId = useAuthStore(state => state.user?.id);
  const query = useQuery({
    queryKey: ["task-agent-runtime", userId, graphId, nodeId, agentId],
    queryFn: () => getTaskRuntime(graphId, nodeId),
    enabled: Boolean(agentId),
    retry: false,
    refetchInterval: () => (document.visibilityState === "visible" ? 3000 : false),
  });
  if (!agentId || query.isError) return "unknown";
  const state = query.data?.state;
  return state === "running" || state === "idle" || state === "offline" ? state : "unknown";
}

/** Reports the Agent's observed execution state, independently of task progress. */
export function TaskAgentRuntime({
  agentId,
  graphId,
  nodeId,
}: {
  agentId: string;
  graphId: string;
  nodeId: string;
}) {
  const { t } = useTranslation();
  const inRouter = useInRouterContext();
  const known = useTaskAgentRuntimeState(agentId, graphId, nodeId);
  return (
    <p className="tasks-detail-note tasks-runtime-row">
      <span>
        {t("tasks.runtime.label")} · {t(`tasks.runtime.${known}`)}
      </span>
      {inRouter && (
        <Link className="tasks-inline-link" to={`/settings/agents/${encodeURIComponent(agentId)}?view=work`}>
          {t("tasks.runtime.openWork")}
        </Link>
      )}
    </p>
  );
}

function toIdentityActor(assignee: TaskActor, name: string): Actor {
  const isPersonal = assignee.type === "agent" && assignee.id.startsWith("pa_");
  return {
    type: assignee.type,
    id: assignee.id,
    ...(assignee.user_id ? { user_id: assignee.user_id } : {}),
    display_name: name,
    ...(isPersonal ? { role: "personal" as const } : {}),
    ...(assignee.avatar_version !== undefined ? { avatar_version: assignee.avatar_version } : {}),
  };
}

/** Compact inline avatar + display name for task list and spine cards. */
export function TaskAssigneeInline({
  assignee,
  stashedMuted = false,
}: {
  assignee?: TaskActor | null;
  stashedMuted?: boolean;
}) {
  const { t } = useTranslation();
  const name = actorName(assignee);
  if (!assignee || !name) {
    return (
      <span className="tasks-assignee-inline tasks-assignee-inline--empty">
        {stashedMuted
          ? t("tasks.focus.stashedMutedHint", { assignee: t("tasks.unassigned") })
          : t("tasks.unassigned")}
      </span>
    );
  }
  const actor = toIdentityActor(assignee, name);
  return (
    <AvatarIdentities actors={[actor]} source="names">
      <span className="tasks-assignee-inline">
        <Avatar id={actorAvatarId(actor)} size={17} />
        <span>{name}</span>
      </span>
    </AvatarIdentities>
  );
}

function TaskAssigneeRouterCard({
  anchor,
  contacts,
  selfUserId,
  onClose,
}: {
  anchor: IdentityCardAnchor;
  contacts?: Contact[];
  selfUserId?: string | null;
  onClose(): void;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const soloState = useSoloWorkspaceState();
  const handleMessage = useCallback(
    async (contact: Contact) => {
      const chat = await createConversation({
        title: contact.display_name,
        type: "direct",
        participants: [contactActor(contact)],
      });
      await queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
      navigate(`/chat/${chat.id}`);
    },
    [navigate, queryClient],
  );
  const subject = resolveIdentitySubject({
    actor: anchor.actor,
    contacts,
    selfUserId,
    teamDiscoveryEnabled: !soloState.isSoloPersonalOnly,
    canStartDirectChat: true,
  });
  return (
    <IdentityCardPopover
      key={`${subject.kind}:${subject.id}`}
      anchor={anchor}
      subject={subject}
      onMessage={handleMessage}
      onClose={onClose}
    />
  );
}

/**
 * Interactive assignee chip for the task detail header: displays the person's or Agent's
 * avatar and name cleanly, and opens the unified IdentityCardPopover on click.
 */
export function TaskAssigneePill({
  assignee,
  graphId,
  nodeId,
  canEdit = false,
  onAssignClick,
}: {
  assignee?: TaskActor | null;
  graphId: string;
  nodeId: string;
  canEdit?: boolean;
  onAssignClick?(): void;
}) {
  const { t } = useTranslation();
  const inRouter = useInRouterContext();
  const selfUserId = useAuthStore(state => state.user?.id);
  const [anchor, setAnchor] = useState<IdentityCardAnchor | null>(null);
  const isAgent = assignee?.type === "agent";
  const runtimeState = useTaskAgentRuntimeState(isAgent ? assignee.id : undefined, graphId, nodeId);
  // Share the contacts query key with Chat so standalone /tasks views also resolve ownership, DM, and work_mode.
  const contactsQuery = useQuery({
    queryKey: ["contacts", selfUserId ?? null],
    queryFn: ({ signal }) => listContacts("", undefined, signal),
    enabled: Boolean(selfUserId),
    staleTime: 30_000,
  });

  useEffect(() => {
    setAnchor(null);
  }, [graphId, nodeId, assignee?.id]);

  const name = actorName(assignee);
  if (!assignee || !name) {
    return canEdit && onAssignClick ? (
      <button type="button" className="tasks-assignee-pill tasks-assignee-pill--empty" onClick={onAssignClick}>
        {t("tasks.unassigned")}
      </button>
    ) : (
      <span className="tasks-assignee-pill tasks-assignee-pill--empty">{t("tasks.unassigned")}</span>
    );
  }

  const actor = toIdentityActor(assignee, name);
  const agentContact = isAgent
    ? contactsQuery.data?.find(c => c.kind === "agent" && c.agent_id === assignee.id)
    : undefined;
  const agentDisplayStatus = isAgent
    ? agentContact
      ? resolveContactStatus(agentContact)
      : runtimeState === "offline"
        ? resolveAgentStatus({ node_status: "offline", health: null })
        : runtimeState === "running" || runtimeState === "idle"
          ? resolveAgentStatus({ node_status: "online", health: null })
          : null
    : null;
  const avatarStatus = agentDisplayStatus ? avatarDotForStatus(agentDisplayStatus) : null;
  const showRunningTag =
    isAgent &&
    runtimeState === "running" &&
    agentDisplayStatus !== "disabled" &&
    agentDisplayStatus !== "stopping" &&
    agentDisplayStatus !== "deleted";

  const fallbackSubject = !inRouter && anchor
    ? resolveIdentitySubject({
        actor: anchor.actor,
        contacts: contactsQuery.data,
        selfUserId,
        teamDiscoveryEnabled: true,
        canStartDirectChat: false,
      })
    : null;

  return (
    <AvatarIdentities actors={[actor]} source="names">
      <button
        type="button"
        className="tasks-assignee-pill tasks-assignee-pill--agent"
        aria-label={t("chat.identityCard.trigger", { name })}
        aria-haspopup="dialog"
        aria-expanded={Boolean(anchor)}
        title={t("chat.identityCard.trigger", { name })}
        onClick={event => {
          const element = event.currentTarget;
          setAnchor(current =>
            current
              ? null
              : {
                  actor,
                  element,
                  fallbackRuntimeState: isAgent ? runtimeState : undefined,
                },
          );
        }}
      >
        <Avatar id={actorAvatarId(actor)} size={20} status={avatarStatus} />
        <span>{name}</span>
        {agentDisplayStatus === "disabled" && (
          <span className="im-agent-lifecycle-badge">{t("chat.identityCard.disabledBadge")}</span>
        )}
        {showRunningTag && (
          <span className="tasks-assignee-live-tag">{t("tasks.runtime.running")}</span>
        )}
      </button>
      {anchor &&
        (inRouter ? (
          <TaskAssigneeRouterCard
            anchor={anchor}
            contacts={contactsQuery.data}
            selfUserId={selfUserId}
            onClose={() => setAnchor(null)}
          />
        ) : fallbackSubject ? (
          <IdentityCardPopover
            key={`${fallbackSubject.kind}:${fallbackSubject.id}`}
            anchor={anchor}
            subject={fallbackSubject}
            onClose={() => setAnchor(null)}
          />
        ) : null)}
    </AvatarIdentities>
  );
}
