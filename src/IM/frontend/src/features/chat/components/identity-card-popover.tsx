import { retryReason, useProgressConfirmed, useWaitDuration, waitWorkLink } from "../../agent-wait";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, ChevronDown, LoaderCircle, MessageSquare, PanelRightOpen, Settings, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link, useInRouterContext } from "react-router-dom";

import { useTranslation } from "../../../i18n";
import { subscribeUserStream } from "../../../realtime/user-stream";
import {
  formatWorkerRuntimeName,
  hasSessionRecords,
  refreshReadyWork,
  workReads,
  workRequest,
} from "../../settings/agents/agent-work-api";
import type { WorkerRuntime } from "@nano/product-contracts/worker-runtimes";
import { useOptionalArtifactWorkspace } from "../artifacts/artifact-context";
import type { Actor } from "../chat-types";
import type { Contact } from "../contacts-api";
import { Avatar, AvatarIdentities, actorAvatarId, type AvatarStatus } from "./avatar";
import { agentStatusLabel, avatarDotForStatus, resolveAgentStatus, resolveContactStatus } from "../agent-presence";
import { bindAnchoredPopover } from "./bind-anchored-popover";
import "./identity-card-popover.css";

export interface IdentityCardAnchor {
  actor: Actor;
  element: HTMLElement;
  placement?: "side" | "below" | "below-start";
  inDirectWithPeer?: boolean;
  workRecordDeleted?: boolean;
  nodeName?: string | null;
  fallbackRuntimeState?: "running" | "idle" | "offline" | "unknown";
}

export interface ResolvedIdentitySubject {
  kind: "human" | "agent";
  id: string;
  userId?: string | null;
  agentId?: string | null;
  displayName: string;
  username?: string | null;
  role?: "personal";
  isSelf: boolean;
  isOwnerSelf: boolean;
  isDeleted: boolean;
  lifecycleDisabled: boolean;
  ownerDisplayName?: string | null;
  ownerHref?: string | null;
  profileHref?: string | null;
  signature?: string;
  nodeName?: string | null;
  avatarActor: Actor;
  presenceStatus: AvatarStatus | null;
  contact?: Contact;
  showWork: boolean;
  canMessage: boolean;
  canConfigure: boolean;
}

/** Check whether an actor is an unmapped external-channel sender. */
export function isExternalUnmappedActor(actor: Pick<Actor, "avatar_id">): boolean {
  return Boolean(actor.avatar_id?.startsWith("external:"));
}

/** Format a readable ownership/role subtitle for an Agent contact across cards, member lists, and @ pickers. */
export function formatAgentOwnershipSubtitle(
  contact: Pick<Contact, "role" | "owner_id" | "owner_user_id" | "owner_display_name">,
  selfUserId: string | null | undefined,
  t: (key: string, params?: Record<string, unknown>) => string,
): string {
  const isOwnerSelf = Boolean(selfUserId && (contact.owner_user_id ?? contact.owner_id) === selfUserId);
  const ownerName = contact.owner_display_name?.trim();
  if (contact.role === "personal") {
    if (isOwnerSelf) return t("chat.identityCard.myPersonalAssistant");
    if (ownerName) return t("chat.identityCard.ownerPersonalAssistant", { owner: ownerName });
    return t("pa.label");
  }
  if (isOwnerSelf) return t("chat.identityCard.managedByMe");
  if (ownerName) return t("chat.identityCard.managedByOwner", { owner: ownerName });
  return t("chat.identityCard.agentRole");
}

/** Resolve any Actor + directory snapshot into the single unified identity card model. */
export function resolveIdentitySubject(params: {
  actor: Actor;
  contacts?: Contact[];
  selfUserId?: string | null;
  teamDiscoveryEnabled?: boolean;
  inDirectWithPeer?: boolean;
  workRecordDeleted?: boolean;
  canStartDirectChat?: boolean;
  nodeNameOverride?: string | null;
  signatureOverride?: string | null;
  globalAgentIds?: string[];
  manageableWorkAgentIds?: string[];
}): ResolvedIdentitySubject {
  const {
    actor,
    contacts = [],
    selfUserId,
    teamDiscoveryEnabled = true,
    inDirectWithPeer = false,
    workRecordDeleted = false,
    canStartDirectChat = false,
    nodeNameOverride,
    signatureOverride,
    globalAgentIds,
    manageableWorkAgentIds,
  } = params;

  const isAgent = actor.type === "agent";
  const contact = isAgent
    ? contacts.find(
        (c) =>
          c.kind === "agent" &&
          (c.agent_id === actor.id || (actor.user_id ? c.user_id === actor.user_id : false)),
      )
    : contacts.find(
        (c) => c.kind === "human" && (c.user_id === (actor.user_id ?? actor.id) || c.user_id === actor.id),
      );

  const isSelf = Boolean(
    !isAgent &&
      selfUserId &&
      (actor.id === selfUserId || actor.user_id === selfUserId || contact?.user_id === selfUserId),
  );
  const isDeleted = Boolean(actor.is_deleted);
  const lifecycleDisabled = Boolean(isAgent && contact?.lifecycle_disabled);
  const isPersonal = Boolean(
    isAgent && (contact?.role === "personal" || actor.role === "personal" || actor.id.startsWith("pa_")),
  );
  const agentId = isAgent ? contact?.agent_id ?? actor.id : null;
  const userId = contact?.user_id ?? actor.user_id ?? (isAgent ? null : actor.id);
  const ownerId = isAgent ? contact?.owner_user_id ?? contact?.owner_id ?? null : null;
  const isOwnerSelf = Boolean(
    isAgent &&
      ((selfUserId && ownerId === selfUserId) ||
        (agentId && manageableWorkAgentIds?.includes(agentId))),
  );
  const ownerContact =
    isAgent && ownerId && !isOwnerSelf
      ? contacts.find((c) => c.kind === "human" && c.user_id === ownerId)
      : undefined;
  const ownerDisplayName = isAgent
    ? ownerContact?.display_name ?? contact?.owner_display_name ?? null
    : null;
  const ownerHref =
    teamDiscoveryEnabled && ownerContact && !isOwnerSelf
      ? `/people/${encodeURIComponent(ownerContact.user_id)}`
      : null;

  let profileHref: string | null = null;
  if (!isDeleted) {
    if (!isAgent) {
      if (isSelf) profileHref = "/settings/account";
      else if (teamDiscoveryEnabled && contact) profileHref = `/people/${encodeURIComponent(contact.user_id)}`;
    } else if (agentId && (contact || globalAgentIds?.includes(agentId))) {
      // Other colleagues' public PA has no public agent config/profile page; interact via owner link or direct chat.
      if (!isPersonal || isOwnerSelf) {
        profileHref = `/settings/agents/${encodeURIComponent(agentId)}`;
      }
    }
  }

  const signature =
    isAgent && isPersonal
      ? undefined
      : (contact?.signature ?? signatureOverride ?? undefined)?.trim() || undefined;

  const isGlobalWithWork = Boolean(
    isAgent &&
      agentId &&
      !isDeleted &&
      !lifecycleDisabled &&
      !workRecordDeleted &&
      (contact
        ? contact.work_mode === "global" && (!isPersonal || isOwnerSelf)
        : globalAgentIds?.includes(agentId)),
  );

  const canMessage = Boolean(
    canStartDirectChat &&
      !isSelf &&
      !inDirectWithPeer &&
      !isDeleted &&
      !lifecycleDisabled &&
      contact,
  );

  const canConfigure = Boolean(
    isAgent && agentId && isOwnerSelf && !isDeleted && (contact || manageableWorkAgentIds?.includes(agentId)),
  );

  const displayName = contact?.display_name ?? actor.display_name ?? actor.id;
  const avatarActor: Actor = {
    type: isAgent ? "agent" : "user",
    id: agentId ?? userId ?? actor.id,
    ...(userId ? { user_id: userId } : {}),
    display_name: displayName,
    ...(isPersonal ? { role: "personal" as const } : {}),
    ...(contact?.avatar_variant !== undefined
      ? { avatar_variant: contact.avatar_variant }
      : actor.avatar_variant !== undefined
        ? { avatar_variant: actor.avatar_variant }
        : {}),
    ...(contact?.avatar_version !== undefined
      ? { avatar_version: contact.avatar_version }
      : actor.avatar_version !== undefined
        ? { avatar_version: actor.avatar_version }
        : {}),
  };

  const displayStatus = isAgent && contact ? resolveContactStatus(contact, { is_deleted: isDeleted }) : null;
  const presenceStatus: AvatarStatus | null = displayStatus ? avatarDotForStatus(displayStatus) : null;

  return {
    kind: isAgent ? "agent" : "human",
    id: agentId ?? userId ?? actor.id,
    userId,
    agentId,
    displayName,
    username: !isAgent ? contact?.username ?? null : null,
    role: isPersonal ? "personal" : undefined,
    isSelf,
    isOwnerSelf,
    isDeleted,
    lifecycleDisabled,
    ownerDisplayName,
    ownerHref,
    profileHref,
    signature,
    nodeName: nodeNameOverride ?? contact?.node_name ?? null,
    avatarActor,
    presenceStatus,
    contact,
    showWork: isGlobalWithWork,
    canMessage,
    canConfigure,
  };
}

function swallowBackdropClick(target: EventTarget | null) {
  // Swallow a backdrop/scrim click that only meant to dismiss this popover
  // so GroupSettings drawer stays open underneath.
  if (
    target instanceof HTMLElement &&
    (target.classList.contains("group-settings-scrim") ||
      target.classList.contains("chat-modal-backdrop") ||
      target.classList.contains("chat-identity-card-scrim"))
  ) {
    const swallowClick = (clickEvent: MouseEvent) => {
      clickEvent.stopPropagation();
      clickEvent.preventDefault();
      document.removeEventListener("click", swallowClick, true);
    };
    document.addEventListener("click", swallowClick, true);
    window.setTimeout(() => document.removeEventListener("click", swallowClick, true), 250);
  }
}

export interface AvatarTriggerButtonProps {
  className?: string;
  ariaLabel: string;
  ariaExpanded: boolean;
  dataAnchor: string;
  onClick(element: HTMLButtonElement): void;
  onLongPress?(): void;
  children: ReactNode;
}

/** Avatar trigger that opens the identity card on click/keyboard and supports 450ms mobile long-press to @mention. */
export function AvatarTriggerButton({
  className = "chat-identity-trigger",
  ariaLabel,
  ariaExpanded,
  dataAnchor,
  onClick,
  onLongPress,
  children,
}: AvatarTriggerButtonProps) {
  const [pressing, setPressing] = useState(false);
  const timerRef = useRef<number | null>(null);
  const firedRef = useRef(false);
  const movedRef = useRef(false);
  const startPosRef = useRef<{ x: number; y: number } | null>(null);

  const clearTimer = (resetGestureFlags = false) => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setPressing(false);
    if (resetGestureFlags) {
      movedRef.current = false;
      firedRef.current = false;
    }
  };

  useEffect(() => () => clearTimer(true), []);

  function handlePointerDown(event: ReactPointerEvent<HTMLButtonElement>) {
    if (!onLongPress) return;
    if (event.button && event.button !== 0) return;
    firedRef.current = false;
    movedRef.current = false;
    startPosRef.current = { x: event.clientX, y: event.clientY };
    setPressing(true);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      firedRef.current = true;
      setPressing(false);
      onLongPress();
    }, 450);
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLButtonElement>) {
    if (timerRef.current === null || !startPosRef.current) return;
    if (Math.hypot(event.clientX - startPosRef.current.x, event.clientY - startPosRef.current.y) > 6) {
      movedRef.current = true;
      clearTimer();
    }
  }

  function handlePointerUp() {
    clearTimer();
    // Touch long-press or cancelled drag may not always emit a trailing click;
    // clear gesture flags on the next macrotask so later keyboard activations are never swallowed.
    window.setTimeout(() => {
      movedRef.current = false;
      firedRef.current = false;
    }, 0);
  }

  function handleClick(event: ReactMouseEvent<HTMLButtonElement>) {
    // Keyboard activation (Enter/Space) fires click with detail === 0 without pointer events.
    if (event.detail === 0) {
      movedRef.current = false;
      firedRef.current = false;
      onClick(event.currentTarget);
      return;
    }
    if (firedRef.current) {
      event.preventDefault();
      firedRef.current = false;
      return;
    }
    if (movedRef.current) {
      movedRef.current = false;
      return;
    }
    onClick(event.currentTarget);
  }

  return (
    <button
      type="button"
      className={`${className}${pressing ? " is-pressing" : ""}`}
      aria-label={ariaLabel}
      aria-haspopup="dialog"
      aria-expanded={ariaExpanded}
      data-identity-anchor={dataAnchor}
      onPointerDown={onLongPress ? handlePointerDown : undefined}
      onPointerMove={onLongPress ? handlePointerMove : undefined}
      onPointerUp={onLongPress ? handlePointerUp : undefined}
      onPointerCancel={onLongPress ? () => clearTimer(true) : undefined}
      onContextMenu={onLongPress ? (event) => event.preventDefault() : undefined}
      onClick={handleClick}
    >
      {children}
    </button>
  );
}

function IdentityCardWorkSection({
  agentId,
  nodeName,
  fallbackRuntimeState,
  onReadyState,
  onOpenWorkSession,
}: {
  agentId: string;
  nodeName?: string | null;
  fallbackRuntimeState?: "running" | "idle" | "offline" | "unknown";
  onReadyState?(link: string | undefined): void;
  onOpenWorkSession?(
    sessionId: string,
    fullHref: string,
    meta?: {
      sessionTitle?: string | null;
      sessionRuntime?: WorkerRuntime;
      sessionRuntimeDisplayName?: string | null;
    },
  ): void;
}) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const inRouter = useInRouterContext();
  const [expanded, setExpanded] = useState(true);
  const activity = useQuery({
    queryKey: ["chat-work-activity", agentId],
    queryFn: ({ signal }) => workRequest(workReads.activity(agentId), signal),
    refetchOnMount: "always",
    refetchInterval: 15_000,
    retry: false,
  });
  const extra = useInfiniteQuery({
    queryKey: ["chat-work-activity-list", agentId, activity.data?.revision],
    enabled: false,
    initialPageParam: activity.data?.next_cursor ?? "",
    queryFn: ({ signal, pageParam }) => workRequest(workReads.activity(agentId, { after_session: pageParam }), signal),
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    retry: false,
  });
  const client = useQueryClient();
  const refresh = activity.refetch;

  useEffect(() => {
    let timer: number | undefined;
    const schedule = () => {
      if (document.hidden || timer !== undefined) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        void refresh({ cancelRefetch: false });
      }, 300);
    };
    const unsubscribe = subscribeUserStream({
      onEvent: (event) => {
        if (
          event.eventType === "agent.work.updated" &&
          event.payload.agent_id === agentId &&
          event.payload.readiness_changed === true
        ) {
          if (!document.hidden) {
            window.clearTimeout(timer);
            timer = undefined;
            void refreshReadyWork(client, ["chat-work-activity", agentId]);
          }
          return;
        }
        if (
          (event.eventType === "agent.work.updated" || event.eventType === "agent.status_changed") &&
          event.payload.agent_id === agentId
        ) {
          schedule();
        }
      },
      onRecovery: schedule,
    });
    document.addEventListener("visibilitychange", schedule);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
      unsubscribe();
    };
  }, [agentId, client, refresh]);

  const data = activity.data;
  const online = data?.node_connection_state === "online";
  const activityDisplayStatus = data
    ? resolveAgentStatus({
        node_status: data.node_connection_state,
        health: data.health ?? null,
        lifecycle_disabled: data.lifecycle_disabled,
        lifecycle_stopping: data.lifecycle_stopping,
      })
    : null;
  const syncing = activity.isPending || (online && data?.record_sync_state === "catching_up");
  const confirmed = online && data?.record_sync_state === "current";
  const countsKnown = confirmed && data.running_count !== null;
  const mainStatus = !online ? "offline" : data.main_execution;
  const label = (key: string) => t(`chat.agentActivity.${key}`);
  const mainSyncing =
    activityDisplayStatus !== "disabled" &&
    activityDisplayStatus !== "stopping" &&
    activityDisplayStatus !== "degraded" &&
    syncing &&
    (!online || mainStatus === "unknown");
  const mainHeadline =
    activityDisplayStatus === "disabled" || activityDisplayStatus === "stopping"
      ? agentStatusLabel(activityDisplayStatus, zh)
      : activityDisplayStatus === "degraded"
        ? (zh ? "运行异常" : "Degraded")
        : label(mainStatus);
  const progressConfirmed = useProgressConfirmed(activity);
  const progress = progressConfirmed && online && mainStatus === "running" && (activityDisplayStatus === "online" || activityDisplayStatus === "degraded") && !activity.isError
    ? data.progress : undefined;
  const retry = progress?.phase === "retrying" ? progress.retry : undefined;
  const waiting = retry || (activityDisplayStatus === "online" && progress?.quiet);
  const duration = useWaitDuration(retry ? retry.started_ms : progress?.quiet ? progress.since_ms : undefined, progress?.server_ms);
  const reason = retryReason(retry?.reason);
  const link = data ? waitWorkLink(agentId, waiting ? progress : undefined) : undefined;
  useEffect(() => { onReadyState?.(link); }, [link, onReadyState]);
  const active = countsKnown && data.running_count! > 0;
  const rows = expanded
    ? [
        ...new Map(
          [...(data?.sessions ?? []), ...(extra.data?.pages.flatMap((page) => page.sessions) ?? [])].map((session) => [
            session.session_id,
            session,
          ]),
        ).values(),
      ]
    : [];
  const profile = `/settings/agents/${encodeURIComponent(agentId)}`;
  const spinner = (
    <LoaderCircle className="chat-identity-card-spinner" size={15} role="status" aria-label={label("loading")} />
  );

  return (
    <>
      {nodeName && (
        <dl className="chat-identity-card-computer">
          <dt>{label("computer")}</dt>
          <dd>{nodeName}</dd>
        </dl>
      )}
      {activity.isError && !data ? (
        fallbackRuntimeState ? (
          <div className="chat-identity-card-work-section">
            <div className="chat-identity-card-work-row">
              <span>{label("main")}</span>
              <strong>{t(`tasks.runtime.${fallbackRuntimeState}`)}</strong>
            </div>
          </div>
        ) : (
          <div className="chat-identity-card-work-error" role="alert">
            <span>{label("unavailable")}</span>
            <button type="button" onClick={() => void refresh()}>
              {label("retry")}
            </button>
          </div>
        )
      ) : (
        <>
          {activity.isError && (
            <div className="chat-identity-card-work-error" role="status">
              <span>{label("unavailable")}</span>
              <button type="button" onClick={() => void refresh()}>
                {label("retry")}
              </button>
            </div>
          )}
          <div className="chat-identity-card-work-section">
            <div className="chat-identity-card-work-row">
              <span>{label("main")}</span>
              {mainSyncing ? spinner : retry ? <strong className="chat-identity-retry">{zh ? "正在重试" : "Retrying"}</strong> : <strong>{mainHeadline}</strong>}
            </div>
            {waiting && <p className={retry ? "chat-identity-retry" : "chat-identity-quiet"}>
              {retry ? (reason ? reason + (zh ? "，" : ". ") : "") + (zh ? `已等待 ${duration}` : `Waiting for ${duration}`)
                : zh ? `${duration}未收到新进展` : `No new progress for ${duration}`}
            </p>}
            {activityDisplayStatus === "online" && online && ["running", "waiting_permission"].includes(mainStatus) && data?.latest_tool && (
              <p className="chat-identity-card-tool">
                <span>{label("latestTool")}</span> <code>{data.latest_tool.name}</code> {data.latest_tool.label}
                <small>{label(data.latest_tool.status || "unknown")}</small>
              </p>
            )}
          </div>
          {data && data.execution_mode !== "native" && (
          <div className="chat-identity-card-children">
            {active ? (
              <button type="button" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
                <span>{label("children")}</span>
                <strong>{t("chat.agentActivity.runningCount", { count: data!.running_count! })}</strong>
                <ChevronDown size={15} aria-hidden="true" />
              </button>
            ) : (
              <div className="chat-identity-card-work-row">
                <span>{label("children")}</span>
                {syncing ? (
                  spinner
                ) : countsKnown ? (
                  <strong>{t("chat.agentActivity.runningCount", { count: 0 })}</strong>
                ) : (
                  <span>{label("unknown")}</span>
                )}
              </div>
            )}
            {expanded && active && (
              <ul>
                {rows.map((session) => (
                  <li key={session.session_id}>
                    <div>
                      {onOpenWorkSession && hasSessionRecords(session) ? (
                        <button
                          type="button"
                          className="chat-identity-card-session-btn"
                          onClick={() =>
                            onOpenWorkSession(
                              session.session_id,
                              `${profile}?view=work&work_session=${encodeURIComponent(session.session_id)}`,
                              {
                                sessionTitle: session.title ?? null,
                                sessionRuntime: session.runtime,
                                sessionRuntimeDisplayName: session.runtime_display_name ?? null,
                              },
                            )
                          }
                        >
                          {session.title || session.session_id}
                        </button>
                      ) : inRouter ? (
                        <Link
                          to={
                            hasSessionRecords(session)
                              ? `${profile}?view=work&work_session=${encodeURIComponent(session.session_id)}`
                              : `${profile}?view=work&work_view=delegation`
                          }
                        >
                          {session.title || session.session_id}
                        </Link>
                      ) : (
                        <span>{session.title || session.session_id}</span>
                      )}
                      {session.latest_tool && (
                        <small className="chat-identity-card-last-tool">
                          {label("latestTool")} · {session.latest_tool.name} {session.latest_tool.label}
                          {session.latest_tool.status && ` · ${label(session.latest_tool.status)}`}
                        </small>
                      )}
                    </div>
                    <small>
                      {session.runtime && `${formatWorkerRuntimeName(session.runtime, session.runtime_display_name)} · `}
                      {label(session.status)}
                    </small>
                  </li>
                ))}
              </ul>
            )}
            {expanded && active && (extra.data ? extra.hasNextPage : data?.next_cursor) && (
              <button
                type="button"
                className="chat-identity-card-more"
                disabled={extra.isFetching}
                onClick={() => (extra.data ? void extra.fetchNextPage() : void extra.refetch())}
              >
                {label("more")}
              </button>
            )}
          </div>
          )}
        </>
      )}
    </>
  );
}

export interface IdentityCardPopoverProps {
  anchor: IdentityCardAnchor;
  subject: ResolvedIdentitySubject;
  onMessage?(contact: Contact): Promise<void> | void;
  onClose(): void;
}

/** Unified lightweight identity card for humans, personal assistants, ordinary Agents, and global Agents. */
export function IdentityCardPopover({ anchor, subject, onMessage, onClose }: IdentityCardPopoverProps) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const inRouter = useInRouterContext();
  const artifactWorkspace = useOptionalArtifactWorkspace();
  const cardRef = useRef<HTMLDivElement>(null);
  const [dmBusy, setDmBusy] = useState(false);
  const [dmError, setDmError] = useState(false);
  const [workLink, setWorkLink] = useState<string>();

  useLayoutEffect(
    () =>
      bindAnchoredPopover(
        cardRef,
        anchor.element,
        (event) => {
          if (event.type === "pointerdown") swallowBackdropClick(event.target);
          onClose();
          if (event.type === "keydown" && anchor.element.isConnected) {
            anchor.element.focus({ preventScroll: true });
          }
        },
        () => {
          if (!anchor.element.isConnected) return undefined;
          const rect = anchor.element.getBoundingClientRect();
          // Inside GroupSettings drawer, anchor horizontally against the drawer's left edge so the card never overlaps drawer rows.
          const drawer = anchor.element.closest(".group-settings-drawer");
          if (drawer && (!anchor.placement || anchor.placement === "side")) {
            const drawerRect = drawer.getBoundingClientRect();
            return new DOMRect(drawerRect.left, rect.top, drawerRect.width, rect.height);
          }
          // Inside the chat header bar, clear the full header height (including subtitle/signature) vertically.
          const header = anchor.element.closest(".chat-pane-header");
          if (header && anchor.placement === "below-start") {
            const headerRect = header.getBoundingClientRect();
            return new DOMRect(rect.left, headerRect.top, rect.width, headerRect.height);
          }
          return rect;
        },
        undefined,
        anchor.placement ?? "side",
      ),
    [anchor, onClose],
  );

  async function handleMessage() {
    if (!onMessage || !subject.contact || dmBusy) return;
    setDmBusy(true);
    setDmError(false);
    try {
      await onMessage(subject.contact);
      onClose();
    } catch {
      setDmError(true);
    } finally {
      setDmBusy(false);
    }
  }

  function renderSubtitle() {
    if (subject.kind === "human") {
      return subject.username ? `@${subject.username}` : t("chat.personPopover.colleague");
    }
    const ownerNode =
      subject.ownerDisplayName && subject.ownerHref && inRouter ? (
        <Link className="chat-identity-card-owner-link" to={subject.ownerHref} onClick={onClose}>
          {subject.ownerDisplayName}
        </Link>
      ) : (
        subject.ownerDisplayName
      );

    if (subject.role === "personal") {
      if (subject.isOwnerSelf) return t("chat.identityCard.myPersonalAssistant");
      if (ownerNode) {
        return (
          <>
            {ownerNode}
            {t("chat.identityCard.ownerPersonalAssistantSuffix")}
          </>
        );
      }
      return t("pa.label");
    }

    if (subject.isOwnerSelf) {
      return `${t("chat.identityCard.agentRole")} · ${t("chat.identityCard.managedByMe")}`;
    }
    if (ownerNode) {
      const prefix = t("chat.identityCard.managedByPrefix");
      const suffix = t("chat.identityCard.managedBySuffix");
      return (
        <>
          {t("chat.identityCard.agentRole")} · {prefix} {ownerNode}
          {suffix ? ` ${suffix}` : ""}
        </>
      );
    }
    return t("chat.identityCard.agentRole");
  }

  const showWorkLink = Boolean(subject.showWork && subject.agentId && workLink && (inRouter || artifactWorkspace));
  const showAccountLink = Boolean(inRouter && subject.isSelf);
  const showDmButton = Boolean(subject.canMessage && onMessage && subject.contact);
  const hasFooter = showDmButton || showWorkLink || showAccountLink;
  const isUnavailableReadOnly = !subject.isSelf && !subject.contact && !subject.showWork && !subject.lifecycleDisabled;

  const openWorkInSidebar = (
    sessionId?: string,
    fullHref?: string,
    sessionMeta?: {
      sessionTitle?: string | null;
      sessionRuntime?: WorkerRuntime;
      sessionRuntimeDisplayName?: string | null;
    },
  ) => {
    if (!artifactWorkspace || !subject.agentId) return;
    artifactWorkspace.openAgentWork({
      agentId: subject.agentId,
      agentName: subject.displayName,
      ...(sessionId ? { sessionId } : {}),
      ...(sessionId && sessionMeta?.sessionTitle !== undefined ? { sessionTitle: sessionMeta.sessionTitle } : {}),
      ...(sessionId && sessionMeta?.sessionRuntime !== undefined ? { sessionRuntime: sessionMeta.sessionRuntime } : {}),
      ...(sessionId && sessionMeta?.sessionRuntimeDisplayName !== undefined
        ? { sessionRuntimeDisplayName: sessionMeta.sessionRuntimeDisplayName }
        : {}),
      workHref: fullHref ?? workLink ?? `/settings/agents/${encodeURIComponent(subject.agentId)}?view=work`,
      canManage: subject.canConfigure,
    });
    onClose();
  };

  return createPortal(
    <AvatarIdentities actors={[subject.avatarActor]} source="names">
      <div className="chat-identity-card-scrim" data-identity-card-scrim="true" aria-hidden="true" />
      <div
        ref={cardRef}
        className="chat-identity-card"
        data-identity-card="true"
        role="dialog"
        aria-labelledby="chat-identity-card-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="chat-identity-card-grab" aria-hidden="true" />
        <header className="chat-identity-card-header">
          <Avatar id={actorAvatarId(subject.avatarActor)} size={40} status={subject.presenceStatus} />
          <div className="chat-identity-card-main">
            <div className="chat-identity-card-title-row">
              {inRouter && subject.profileHref ? (
                <Link className="chat-identity-card-name-link" to={subject.profileHref} onClick={onClose}>
                  <h3 id="chat-identity-card-title">{subject.displayName}</h3>
                  <ArrowUpRight size={15} aria-hidden="true" />
                </Link>
              ) : (
                <h3 id="chat-identity-card-title">{subject.displayName}</h3>
              )}
              {subject.isSelf && (
                <em className="chat-identity-card-badge chat-identity-card-badge--self">
                  {t("chat.groupSettings.self")}
                </em>
              )}
              {subject.lifecycleDisabled && (
                <em className="chat-identity-card-badge chat-identity-card-badge--muted">
                  {t("chat.identityCard.disabledBadge")}
                </em>
              )}
              {subject.isDeleted && (
                <em className="chat-identity-card-badge chat-identity-card-badge--muted">
                  {t("chat.identityCard.deletedBadge")}
                </em>
              )}
            </div>
            <div className="chat-identity-card-sub">{renderSubtitle()}</div>
          </div>
          <div className="chat-identity-card-icons">
            {inRouter && subject.canConfigure && subject.agentId && (
              <Link
                to={`/settings/agents/${encodeURIComponent(subject.agentId)}?view=config`}
                className="chat-identity-card-icon"
                aria-label={t("chat.agentActivity.config")}
                title={t("chat.agentActivity.config")}
                onClick={onClose}
              >
                <Settings size={16} />
              </Link>
            )}
            <button
              type="button"
              className="chat-identity-card-icon"
              onClick={() => {
                onClose();
                if (anchor.element.isConnected) anchor.element.focus({ preventScroll: true });
              }}
              aria-label={t("chat.personPopover.close")}
            >
              <X size={16} />
            </button>
          </div>
        </header>

        {subject.signature && <p className="chat-identity-card-signature">{subject.signature}</p>}
        {subject.lifecycleDisabled && (
          <p className="chat-identity-card-notice">{t("chat.identityCard.disabledNotice")}</p>
        )}
        {isUnavailableReadOnly && (
          <p className="chat-identity-card-notice">{t("chat.identityCard.unavailableNotice")}</p>
        )}

        {subject.showWork && subject.agentId && (
          <IdentityCardWorkSection
            agentId={subject.agentId}
            nodeName={subject.nodeName}
            fallbackRuntimeState={anchor.fallbackRuntimeState}
            onReadyState={setWorkLink}
            onOpenWorkSession={
              artifactWorkspace ? (sessionId, href, meta) => openWorkInSidebar(sessionId, href, meta) : undefined
            }
          />
        )}

        {dmError && (
          <p className="chat-identity-card-error" role="alert">
            {t("chat.personPopover.failed")}
          </p>
        )}

        {hasFooter && (
          <footer className="chat-identity-card-actions">
            {showDmButton && (
              <button
                type="button"
                className="chat-identity-card-btn chat-identity-card-btn--primary"
                disabled={dmBusy}
                onClick={() => void handleMessage()}
              >
                <MessageSquare size={14} aria-hidden="true" />
                {dmBusy ? t("chat.identityCard.openingChat") : t("chat.personPopover.message")}
              </button>
            )}
            {showWorkLink &&
              (artifactWorkspace ? (
                <button
                  type="button"
                  className="chat-identity-card-btn"
                  data-testid="identity-card-open-work-sidebar"
                  onClick={() => openWorkInSidebar()}
                >
                  {t("chat.identityCard.workRecords")}
                  <PanelRightOpen size={15} aria-hidden="true" />
                </button>
              ) : (
                <Link
                  className="chat-identity-card-btn"
                  to={workLink!}
                  onClick={onClose}
                >
                  {t("chat.identityCard.workRecords")}
                  <ArrowUpRight size={15} aria-hidden="true" />
                </Link>
              ))}
            {showAccountLink && (
              <Link className="chat-identity-card-btn" to="/settings/account" onClick={onClose}>
                {t("chat.actorCard.openAccount")}
                <ArrowUpRight size={15} aria-hidden="true" />
              </Link>
            )}
          </footer>
        )}
      </div>
    </AvatarIdentities>,
    document.body,
  );
}
