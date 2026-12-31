import { ListChecks } from "lucide-react";
import type { TaskGraphOperation } from '@nano/product-contracts/im-task-http';
import { randomUuid } from "../../random-uuid";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";

import { useIsMobile } from "../../hooks/use-is-mobile";
import { getCurrentLanguage, useTranslation } from "../../i18n";
import { listConversations } from "../chat/chat-api";
import type { Conversation } from "../chat/chat-types";
import { isWritableChatTarget } from "../chat/message-references";
import { ChatDestination } from "../chat/components/chat-destination";
import { AnchoredPortal } from "../chat/components/anchored-portal";
import { isImeComposing } from "../chat/ime-guard";
import { useAuthStore } from "../auth/auth-store";
import { listContacts } from "../chat/contacts-api";
import {
  getTaskFocus,
  isTaskPrereqBlocked,
  taskChatPath,
  taskGraphUrl,
  useTaskFocus,
  refreshTaskQueries,
  applyTaskOperations,
  createTaskGraph,
  type TaskFocusGoalItem,
  type TaskFocusScope,
  type TaskFocusSection,
  type TaskGraphSummary,
} from "./task-graphs-api";
import { actorName, plainTaskSnippet } from "./task-progress";
import { TaskProposalActions } from "./task-proposal-actions";
import { TaskStatusBadge, TaskStatusHelpDialog } from "./task-status-badge";
import { TaskAssigneeInline, TaskWaitSummaryMeta } from "./task-wait";
import type { TaskEditTarget } from "./task-editor";

function isPersonalConversation(chat: Conversation): boolean {
  return (
    chat.type === "direct" &&
    chat.participants.some(actor => actor.type === "agent" && actor.role === "personal")
  );
}

export function TaskFocusDesk({
  selectedKey,
  onSelectCard,
  onOpenEditor,
}: {
  selectedKey?: string | null;
  onSelectCard(item: TaskGraphSummary): void;
  onOpenEditor(target: TaskEditTarget): void;
}) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const navigate = useNavigate();
  const client = useQueryClient();
  const [params, setParams] = useSearchParams();

  const rawScope = params.get("scope") ?? (params.get("collection") === "assignee" ? "assignee" : "mine");
  const scope: TaskFocusScope =
    rawScope === "assignee" || rawScope === "all" ? rawScope : "mine";
  const lens: "actions" | "goals" = params.get("lens") === "goals" ? "goals" : "actions";
  const assigneeType = params.get("assignee_type") ?? "";
  const assigneeId = params.get("assignee_id") ?? "";
  const conversationFilter = params.get("conversation_id") ?? "";
  const queryText = params.get("query") ?? "";

  const [searchInput, setSearchInput] = useState(queryText);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(Boolean(queryText));
  const [inboxTab, setInboxTab] = useState<"needs_you" | "stashed">("needs_you");
  const [completedOpen, setCompletedOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [openMenu, setOpenMenu] = useState<"" | "scope" | "assignee" | "chatFilter" | "createTarget">("");
  const [quickTitle, setQuickTitle] = useState("");
  const [targetChatId, setTargetChatId] = useState<string | null>(conversationFilter || null);
  const [choosing, setChoosing] = useState(false);
  const quickInput = useRef<HTMLInputElement>(null);
  const [busyCardKey, setBusyCardKey] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [appendedPages, setAppendedPages] = useState<Partial<Record<TaskFocusSection, TaskGraphSummary[]>>>({});
  const [sectionCursors, setSectionCursors] = useState<Partial<Record<TaskFocusSection, string | null>>>({});
  const toastTimer = useRef<number | null>(null);
  const menuWrapRef = useRef<HTMLDivElement | null>(null);
  const openMenuPanelRef = useRef<HTMLDivElement | null>(null);
  const scopeBtnRef = useRef<HTMLButtonElement | null>(null);
  const assigneeBtnRef = useRef<HTMLButtonElement | null>(null);
  const chatFilterBtnRef = useRef<HTMLButtonElement | null>(null);
  const createTargetBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    setSearchInput(queryText);
  }, [queryText]);

  const viewerId = useAuthStore(s => s.user?.id);
  const pageGeneration = useRef(0);
  useEffect(() => {
    const reset = () => {
      pageGeneration.current++;
      setAppendedPages({});
      setSectionCursors({});
    };
    reset();
    window.addEventListener("im:task-access-reset", reset);
    window.addEventListener("online", reset);
    return () => {
      window.removeEventListener("im:task-access-reset", reset);
      window.removeEventListener("online", reset);
    };
  }, [viewerId, scope, assigneeType, assigneeId, conversationFilter, queryText]);

  useEffect(() => {
    if (!openMenu) return;
    const activeTrigger =
      openMenu === "scope"
        ? scopeBtnRef.current
        : openMenu === "assignee"
          ? assigneeBtnRef.current
          : openMenu === "chatFilter"
            ? chatFilterBtnRef.current
            : openMenu === "createTarget"
              ? createTargetBtnRef.current
              : null;
    const onDocClick = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (openMenuPanelRef.current?.contains(target)) return;
      if (activeTrigger?.contains(target)) return;
      setOpenMenu("");
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (isImeComposing(event)) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpenMenu("");
      }
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [openMenu]);

  useEffect(
    () => () => {
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    },
    [],
  );

  function showToast(message: string) {
    setToast(message);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2600);
  }

  const conversationsQuery = useQuery({
    queryKey: ["task-write-conversations"],
    queryFn: listConversations,
  });
  const accessibleChats = conversationsQuery.data ?? [];
  const writableChats = useMemo(
    () =>
      accessibleChats
        .filter(isWritableChatTarget)
        .sort((a, b) => Number(isPersonalConversation(b)) - Number(isPersonalConversation(a))),
    [accessibleChats],
  );

  useEffect(() => {
    if (!conversationsQuery.isSuccess) return;
    // Only the first read has a default. Revocation must never redirect an existing draft.
    if (targetChatId === null) setTargetChatId(writableChats[0]?.id ?? "");
    else if (targetChatId && !writableChats.some(chat => chat.id === targetChatId)) setTargetChatId("");
  }, [conversationsQuery.isSuccess, writableChats, targetChatId]);

  const contactsQuery = useQuery({
    queryKey: ["contacts", viewerId],
    queryFn: ({signal}) => listContacts("", undefined, signal),
    enabled: scope === "assignee",
  });

  const focusOptions = useMemo(
    () => ({
      scope,
      ...(scope === "assignee" ? { assignee_type: assigneeType, assignee_id: assigneeId } : {}),
      ...(conversationFilter ? { conversation_id: conversationFilter } : {}),
      ...(queryText ? { query: queryText } : {}),
    }),
    [scope, assigneeType, assigneeId, conversationFilter, queryText],
  );

  const focusQuery = useTaskFocus(focusOptions, completedOpen);
  const { refetch } = focusQuery;
  useEffect(() => {
    if (completedOpen) void refetch();
  }, [completedOpen, refetch]);
  const focus = focusQuery.data;

  function updateParams(mutator: (next: URLSearchParams) => void) {
    const next = new URLSearchParams(params);
    next.delete("collection");
    mutator(next);
    setParams(next);
  }

  const mergeItems = <T extends TaskGraphSummary>(base: T[], section: TaskFocusSection): T[] => {
    const extra = (appendedPages[section] ?? []) as T[];
    const byKey = new Map<string, T>();
    for (const item of [...base, ...extra]) {
      const key = `${item.graph_id}:${item.node_id ?? item.root_node_id}`;
      if (!byKey.has(key)) byKey.set(key, item);
    }
    return [...byKey.values()];
  };

  const needsYou = mergeItems(focus?.needs_you ?? [], "needs_you");
  const stashed = mergeItems(focus?.stashed ?? [], "stashed");
  const active = mergeItems(focus?.active ?? [], "active");
  const goals = mergeItems(focus?.goals ?? [], "goals");
  const completedItems = mergeItems(focus?.completed ?? [], "completed");

  const counts = focus?.counts ?? { needs_you: 0, stashed: 0, active: 0, goals: 0, completed: 0 };
  const actionCount = counts.needs_you + counts.active;
  const showFirstTask = focusQuery.isSuccess && focus && scope === "mine" && lens === "actions" &&
    !conversationFilter && !queryText && Object.values(counts).every(count => count === 0);
  const completedNextCursor =
    sectionCursors.completed !== undefined
      ? sectionCursors.completed
      : focus?.next_cursors.completed ?? null;

  async function loadMoreSection(section: TaskFocusSection) {
    const baseCursor = focus?.next_cursors[section];
    const cursor = sectionCursors[section] !== undefined ? sectionCursors[section] : baseCursor;
    if (!cursor) return;
    const generation = pageGeneration.current;
    const more = await getTaskFocus({ ...focusOptions, section, cursor });
    if (!more || generation !== pageGeneration.current) return;
    setAppendedPages(prev => ({ ...prev, [section]: [...(prev[section] ?? []), ...(more[section] ?? [])] }));
    setSectionCursors(prev => ({ ...prev, [section]: more.next_cursors[section] }));
  }

  async function submitQuickCapture(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = quickTitle.trim();
    if (!trimmed || !selectedTargetChat || choosing || busyCardKey === "quick-capture") return;
    setBusyCardKey("quick-capture");
    try {
      const created = await createTaskGraph({
        title: trimmed,
        conversation_id: selectedTargetChat.id,
        mode: "none",
        status: "todo",
        request_key: randomUuid(),
      });
      setQuickTitle("");
      if (lens !== "actions") {
        updateParams(next => next.delete("lens"));
      }
      await refreshTaskQueries(client, created.graph_id);
      showToast(t("tasks.focus.toastCaptured", { title: trimmed }));
    } catch (err) {
      showToast(err instanceof Error ? err.message : t("tasks.writeFailed"));
    } finally {
      setBusyCardKey(null);
    }
  }

  async function runCardAction(
    item: TaskGraphSummary,
    operations: TaskGraphOperation[],
    toastMsg: string,
    after?: () => void,
  ) {
    const key = `${item.graph_id}:${item.node_id ?? item.root_node_id}`;
    setBusyCardKey(key);
    try {
      await applyTaskOperations(item, operations);
      await refreshTaskQueries(client, item.graph_id);
      showToast(toastMsg);
      after?.();
    } catch (err) {
      showToast(err instanceof Error ? err.message : t("tasks.writeFailed"));
    } finally {
      setBusyCardKey(null);
    }
  }

  function renderCrumb(item: TaskGraphSummary) {
    const nodeId = item.node_id ?? item.root_node_id;
    const isSubNode = nodeId !== item.root_node_id || (item.parent_path?.length ?? 0) > 0;
    if (isSubNode) {
      const goalTitle =
        (item.parent_path?.length ?? 0) > 1
          ? item.parent_path!.map(step => step.title).join(" / ")
          : item.root_title || item.parent_path?.[0]?.title || item.title;
      return (
        <button
          type="button"
          className="tasks-goal-crumb"
          onClick={e => {
            e.stopPropagation();
            navigate(taskGraphUrl(item.graph_id));
          }}
        >
          {t("tasks.focus.crumbGoal", { title: goalTitle })}
        </button>
      );
    }
    const chatTitle = item.conversation?.title ?? "";
    const isGroup = item.conversation?.visibility === "public";
    return (
      <span className={`tasks-goal-crumb ${isGroup ? "tasks-goal-crumb--team" : "tasks-goal-crumb--idea"}`}>
        {chatTitle
          ? t(isGroup ? "tasks.focus.crumbGroupSingle" : "tasks.focus.crumbSingle", { chat: chatTitle })
          : t("tasks.mode.none")}
      </span>
    );
  }

  function handleCardOpen(item: TaskGraphSummary) {
    if (scope === "assignee") {
      const nodeId = item.node_id ?? item.root_node_id;
      navigate(taskGraphUrl(item.graph_id, item.scope_id ?? nodeId, nodeId));
      return;
    }
    onSelectCard(item);
  }

  function renderActionCard(item: TaskGraphSummary) {
    const nodeId = item.node_id ?? item.root_node_id;
    const cardKey = `${item.graph_id}:${nodeId}`;
    const selected = selectedKey === cardKey;
    const isProposal = item.status === "proposed";
    const isStashed = item.status === "backlog" || item.status === "paused";
    const prereqBlocked = isTaskPrereqBlocked(item);
    const canEdit = item.can_edit !== false && item.conversation?.can_write !== false;
    const cardBusy = busyCardKey === cardKey;

    const descSnippet = plainTaskSnippet(
      item.status === "waiting"
        ? ""
        : (item.status === "in_review" || item.status === "done") && item.result?.trim()
          ? item.result
          : item.description,
    );

    return (
      <article
        key={cardKey}
        className={`tasks-focus-card${isProposal ? " tasks-focus-card--proposal" : ""}${
          isStashed ? " tasks-focus-card--stashed" : ""
        }${selected ? " is-selected" : ""}`}
        onClick={() => handleCardOpen(item)}
      >
        <div className="tasks-card-main">
          {renderCrumb(item)}
          <h3 className="tasks-card-title">
            <button
              type="button"
              className="tasks-card-title-btn"
              aria-label={t("tasks.viewNode", { title: item.title })}
              onClick={e => {
                e.stopPropagation();
                handleCardOpen(item);
              }}
            >
              {item.title}
            </button>
          </h3>
          {descSnippet && <p className="tasks-card-desc">{descSnippet}</p>}
          <div className="tasks-card-meta-row">
            <TaskStatusBadge status={item.status} />
            {item.status === "waiting" && (
              <TaskWaitSummaryMeta wait={item.wait} waitAskedUser={item.wait_asked_user} />
            )}
            {item.status === "todo" && prereqBlocked && (
              <span className="tasks-wait-chip">{t("tasks.focus.prereqWaiting")}</span>
            )}
            <TaskAssigneeInline assignee={item.assignee} stashedMuted={isStashed} />
          </div>
        </div>

        <div className="tasks-card-actions" onClick={e => e.stopPropagation()}>
          {isProposal && canEdit && (
            <TaskProposalActions
              nodeId={nodeId}
              disabled={cardBusy}
              prereqBlocked={prereqBlocked}
              t={t}
              onAction={(operation, action) => {
                const toast = {
                  approve: prereqBlocked ? "tasks.focus.toastApprovedQueue" : "tasks.focus.toastApprovedStart",
                  stash: "tasks.focus.toastStashed",
                  close: "tasks.focus.toastClosed",
                }[action];
                void runCardAction(item, [operation], t(toast, { title: item.title }));
              }}
            />
          )}

          {item.status === "in_review" && canEdit && (
            <button
              type="button"
              className="tasks-pill-btn tasks-pill-btn--primary"
              disabled={cardBusy}
              onClick={() =>
                void runCardAction(
                  item,
                  [{ op: "update_task", node_id: nodeId, patch: { status: "done" } }],
                  t("tasks.focus.toastDone", { title: item.title }),
                )
              }
            >
              {t("tasks.focus.confirmDone")}
            </button>
          )}

          {item.status === "waiting" && item.wait?.asked_user_id && item.conversation && (
            <button
              type="button"
              className="tasks-pill-btn tasks-pill-btn--soft"
              onClick={() => navigate(taskChatPath(item.conversation!.id, item.thread_root_id))}
            >
              {t("tasks.focus.replyInChat")}
            </button>
          )}

          {isStashed && canEdit && (
            <>
              <button
                type="button"
                className="tasks-pill-btn tasks-pill-btn--soft"
                disabled={cardBusy}
                onClick={() =>
                  void runCardAction(
                    item,
                    [{ op: "update_task", node_id: nodeId, patch: { status: "todo" } }],
                    t("tasks.focus.toastActivated", { title: item.title }),
                  )
                }
              >
                {t("tasks.focus.activateTodo")}
              </button>
              <button
                type="button"
                className="tasks-pill-btn"
                disabled={cardBusy}
                onClick={() => {
                  if (item.mode !== "none") {
                    navigate(taskGraphUrl(item.graph_id, nodeId === item.root_node_id ? undefined : nodeId));
                    return;
                  }
                  void runCardAction(
                    item,
                    [{ op: "update_task", node_id: nodeId, patch: { mode: "dag" } }],
                    item.title,
                    () =>
                      navigate(
                        taskGraphUrl(item.graph_id, nodeId === item.root_node_id ? undefined : nodeId),
                      ),
                  );
                }}
              >
                {t("tasks.focus.expandGoal")}
              </button>
              <button
                type="button"
                className="tasks-pill-btn tasks-pill-btn--ghost"
                disabled={cardBusy}
                onClick={() =>
                  void runCardAction(
                    item,
                    [{ op: "update_task", node_id: nodeId, patch: { status: "closed" } }],
                    t("tasks.focus.toastClosed", { title: item.title }),
                  )
                }
              >
                {t("tasks.focus.closeAction")}
              </button>
            </>
          )}

          {!isProposal && !isStashed && item.mode !== "none" && (
            <button
              type="button"
              className="tasks-pill-btn"
              aria-label={t("tasks.enterNode", { title: item.title })}
              onClick={() => navigate(taskGraphUrl(item.graph_id, nodeId === item.root_node_id ? undefined : nodeId))}
            >
              {t("tasks.focus.openGoal")}
            </button>
          )}
        </div>
      </article>
    );
  }

  function renderGoalCard(goal: TaskFocusGoalItem) {
    const stages = goal.stage_nodes ?? [];
    const total = Math.max(1, goal.progress?.total ?? (stages.length || 1));
    const doneCount = goal.progress?.done ?? stages.filter(s => s.status === "done").length;
    const activeStageCount = stages.filter(s => ["doing", "waiting", "in_review"].includes(s.status)).length;
    const proposedStageCount = stages.filter(s => s.status === "proposed").length;
    const donePct = Math.min(100, Math.round((doneCount / total) * 100));
    const doingPct = Math.min(100 - donePct, Math.round((activeStageCount / total) * 100));
    const propPct = Math.min(100 - donePct - doingPct, Math.round((proposedStageCount / total) * 100));
    const summaryText = goal.root_goal_summary || goal.description;

    return (
      <article
        key={goal.graph_id}
        className="tasks-goal-card"
        role="button"
        tabIndex={0}
        aria-label={t("tasks.enterNode", { title: goal.title })}
        onClick={() => navigate(taskGraphUrl(goal.graph_id))}
        onKeyDown={e => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            navigate(taskGraphUrl(goal.graph_id));
          }
        }}
      >
        <div className="tasks-goal-card-top">
          <div className="tasks-goal-card-tags">
            <TaskStatusBadge status={goal.status} />
            {goal.conversation && (
              <span className="tasks-meta-tag">
                {t("tasks.focus.crumbGroup", { chat: goal.conversation.title })}
              </span>
            )}
            <span className="tasks-goal-progress-text">
              {t("tasks.focus.stageProgress", { done: doneCount, total: goal.progress?.total ?? stages.length })}
            </span>
          </div>
          <span className="tasks-inline-link">{t("tasks.focus.openPanorama")}</span>
        </div>

        <div>
          <h3 className="tasks-goal-card-title">{goal.title}</h3>
          {summaryText && (
            <p className="tasks-card-desc">
              {t("tasks.focus.northStarPrefix", { summary: summaryText })}
            </p>
          )}
        </div>

        <div className="tasks-goal-bar" aria-hidden>
          <div className="tasks-goal-bar-done" style={{ width: `${donePct}%` }} />
          <div className="tasks-goal-bar-doing" style={{ width: `${doingPct}%` }} />
          <div className="tasks-goal-bar-prop" style={{ width: `${propPct}%` }} />
        </div>

        {stages.length > 0 && (
          <div className="tasks-goal-stage-strip">
            {stages.map((stage, idx) => {
              const activeStep = ["doing", "waiting", "in_review"].includes(stage.status);
              const prefix = stage.status === "done" ? "✓" : activeStep ? "●" : "◌";
              return (
                <span key={stage.id} className="tasks-goal-stage-wrap">
                  {idx > 0 && (
                    <span className="tasks-goal-stage-sep">
                      {stage.status === "proposed" ? "⇢" : "→"}
                    </span>
                  )}
                  <span className={`tasks-goal-stage-step${activeStep ? " is-active" : ""}`}>
                    {prefix} {stage.title}
                  </span>
                </span>
              );
            })}
          </div>
        )}
      </article>
    );
  }

  const selectedTargetChat = conversationsQuery.isSuccess ? writableChats.find(c => c.id === targetChatId) : undefined;
  const targetIsPersonal = selectedTargetChat ? isPersonalConversation(selectedTargetChat) : true;
  const selectedAssigneeContact = contactsQuery.data?.find(
    c => `${c.kind === "human" ? "user" : "agent"}:${c.agent_id ?? c.user_id}` === `${assigneeType}:${assigneeId}`,
  );
  const selectedFilterChat = accessibleChats.find(c => c.id === conversationFilter);

  const scopeLabel =
    scope === "assignee"
      ? t("tasks.focus.scopeAssignee")
      : scope === "all"
        ? t("tasks.focus.scopeAll")
        : t("tasks.focus.scopeMine");

  return (
    <div className="tasks-focus-workspace" ref={menuWrapRef}>
      <div className={showFirstTask ? "tasks-focus-topbar is-first-task" : "tasks-focus-topbar"}>
        <div className="tasks-topbar-title-group">
          <h1 className="tasks-topbar-title">{t("tasks.focus.heading")}</h1>
          <div className="tasks-scope-tabs" role="tablist" aria-label={t("tasks.focus.lensLabel")}>
            <button
              type="button"
              role="tab"
              aria-selected={lens === "actions"}
              className={`tasks-scope-tab${lens === "actions" ? " is-active" : ""}`}
              onClick={() => updateParams(next => next.delete("lens"))}
            >
              <span>{t("tasks.focus.actionsLens")}</span>
              <span className="tasks-scope-tab-count">{actionCount}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={lens === "goals"}
              className={`tasks-scope-tab${lens === "goals" ? " is-active" : ""}`}
              onClick={() => updateParams(next => next.set("lens", "goals"))}
            >
              <span>{t("tasks.focus.goalsLens")}</span>
              <span className="tasks-scope-tab-count">{counts.goals}</span>
            </button>
          </div>
        </div>

        <div className="tasks-topbar-controls">
          {/* Scope pill popover */}
          <div className="tasks-menu-anchor">
            <button
              ref={scopeBtnRef}
              type="button"
              className="tasks-pill-select"
              aria-expanded={openMenu === "scope"}
              onClick={() => setOpenMenu(current => (current === "scope" ? "" : "scope"))}
            >
              <span className="tasks-pill-dot" aria-hidden />
              <span>{scopeLabel}</span>
              <span aria-hidden>▾</span>
            </button>
            {openMenu === "scope" && (
              <AnchoredPortal
                anchorRef={scopeBtnRef}
                panelRef={openMenuPanelRef}
                placement={isMobile ? "below-start" : "below"}
                gap={7}
                viewportPadding={8}
                onAnchorHidden={() => setOpenMenu("")}
                className="tasks-popover-menu tasks-popover-menu--right"
                role="menu"
              >
                {(
                  [
                    ["mine", t("tasks.focus.scopeMine"), t("tasks.focus.scopeMineDesc")],
                    ["assignee", t("tasks.focus.scopeAssignee"), t("tasks.focus.scopeAssigneeDesc")],
                    ["all", t("tasks.focus.scopeAll"), t("tasks.focus.scopeAllDesc")],
                  ] as const
                ).map(([val, label, desc]) => (
                  <button
                    key={val}
                    type="button"
                    role="menuitemradio"
                    aria-checked={scope === val}
                    className={`tasks-popover-option${scope === val ? " is-selected" : ""}`}
                    onClick={() => {
                      setOpenMenu("");
                      updateParams(next => {
                        val === "mine" ? next.delete("scope") : next.set("scope", val);
                        if (val !== "assignee") {
                          next.delete("assignee_type");
                          next.delete("assignee_id");
                        }
                      });
                    }}
                  >
                    <div>
                      {label}
                      <small>{desc}</small>
                    </div>
                    {scope === val && <span aria-hidden>✓</span>}
                  </button>
                ))}
              </AnchoredPortal>
            )}
          </div>

          {/* Assignee pill popover when scope === 'assignee' */}
          {scope === "assignee" && (
            <div className="tasks-menu-anchor">
              <button
                ref={assigneeBtnRef}
                type="button"
                className="tasks-pill-select"
                aria-label={t("tasks.assignee")}
                aria-expanded={openMenu === "assignee"}
                onClick={() => setOpenMenu(current => (current === "assignee" ? "" : "assignee"))}
              >
                <span>{selectedAssigneeContact?.display_name || assigneeId || t("tasks.chooseAssignee")}</span>
                <span aria-hidden>▾</span>
              </button>
              {openMenu === "assignee" && (
                <AnchoredPortal
                  anchorRef={assigneeBtnRef}
                  panelRef={openMenuPanelRef}
                  placement={isMobile ? "below-start" : "below"}
                  gap={7}
                  viewportPadding={8}
                  onAnchorHidden={() => setOpenMenu("")}
                  className="tasks-popover-menu tasks-popover-menu--right"
                  role="menu"
                >
                  {(contactsQuery.data ?? []).map(contact => {
                    const cType = contact.kind === "human" ? "user" : "agent";
                    const cId = contact.agent_id ?? contact.user_id;
                    const activeAssignee = assigneeType === cType && assigneeId === cId;
                    return (
                      <button
                        key={contact.user_id}
                        type="button"
                        role="menuitemradio"
                        aria-checked={activeAssignee}
                        className={`tasks-popover-option${activeAssignee ? " is-selected" : ""}`}
                        onClick={() => {
                          setOpenMenu("");
                          updateParams(next => {
                            next.set("scope", "assignee");
                            next.set("assignee_type", cType);
                            next.set("assignee_id", cId);
                          });
                        }}
                      >
                        <div>{contact.display_name}</div>
                        {activeAssignee && <span aria-hidden>✓</span>}
                      </button>
                    );
                  })}
                </AnchoredPortal>
              )}
            </div>
          )}

          {/* Conversation filter pill popover */}
          {accessibleChats.length > 0 && (
            <div className="tasks-menu-anchor">
              <button
                ref={chatFilterBtnRef}
                type="button"
                className="tasks-pill-select"
                aria-label={t("tasks.focus.conversationFilter")}
                aria-expanded={openMenu === "chatFilter"}
                onClick={() => setOpenMenu(current => (current === "chatFilter" ? "" : "chatFilter"))}
              >
                <span>{selectedFilterChat?.title ?? t("tasks.focus.allConversations")}</span>
                <span aria-hidden>▾</span>
              </button>
              {openMenu === "chatFilter" && (
                <AnchoredPortal
                  anchorRef={chatFilterBtnRef}
                  panelRef={openMenuPanelRef}
                  placement={isMobile ? "below-start" : "below"}
                  gap={7}
                  viewportPadding={8}
                  onAnchorHidden={() => setOpenMenu("")}
                  className="tasks-popover-menu tasks-popover-menu--right"
                  role="menu"
                >
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={!conversationFilter}
                    className={`tasks-popover-option${!conversationFilter ? " is-selected" : ""}`}
                    onClick={() => {
                      setOpenMenu("");
                      updateParams(next => next.delete("conversation_id"));
                    }}
                  >
                    <div>{t("tasks.focus.allConversations")}</div>
                    {!conversationFilter && <span aria-hidden>✓</span>}
                  </button>
                  {accessibleChats.map(chat => (
                    <button
                      key={chat.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={conversationFilter === chat.id}
                      className={`tasks-popover-option${conversationFilter === chat.id ? " is-selected" : ""}`}
                      onClick={() => {
                        setOpenMenu("");
                        updateParams(next => next.set("conversation_id", chat.id));
                      }}
                    >
                      <div>{chat.title}</div>
                      {conversationFilter === chat.id && <span aria-hidden>✓</span>}
                    </button>
                  ))}
                </AnchoredPortal>
              )}
            </div>
          )}

          {/* Search */}
          {isMobile && !mobileSearchOpen ? (
            <button
              type="button"
              className="tasks-pill-btn tasks-pill-btn--ghost"
              aria-label={t("tasks.search")}
              onClick={() => setMobileSearchOpen(true)}
            >
              🔍 {t("tasks.focus.searchMobile")}
            </button>
          ) : (
            <form
              className="tasks-search-shell"
              onSubmit={e => {
                e.preventDefault();
                updateParams(next => {
                  const q = searchInput.trim();
                  q ? next.set("query", q) : next.delete("query");
                });
              }}
            >
              <span className="tasks-search-icon" aria-hidden>
                🔍
              </span>
              <input
                className="tasks-search-input"
                aria-label={t("tasks.search")}
                value={searchInput}
                placeholder={t("tasks.focus.searchPlaceholder")}
                onChange={e => setSearchInput(e.target.value)}
              />
            </form>
          )}

          {isMobile && !showFirstTask && (
            <button
              type="button"
              className="tasks-pill-btn tasks-pill-btn--soft"
              onClick={() =>
                onOpenEditor({
                  conversationId: selectedTargetChat?.id,
                  initialTitle: quickTitle.trim() || undefined,
                  defaultMode: "dag",
                })
              }
            >
              {t("tasks.focus.splitGoalMobile")}
            </button>
          )}

          <button
            type="button"
            className="tasks-help-btn"
            aria-label={t("tasks.focus.helpAria")}
            onClick={() => setHelpOpen(true)}
          >
            <span className="tasks-help-qmark" aria-hidden>
              ?
            </span>
            <span>{t("tasks.focus.helpButton")}</span>
          </button>
        </div>
      </div>

      <div className={showFirstTask ? "tasks-focus-body tasks-focus-body--empty" : "tasks-focus-body"}>
        {showFirstTask && (
          <div className="task-invitation">
            <ListChecks aria-hidden size={28} />
            <h2>{getCurrentLanguage() === "zh" ? "今天想完成什么？" : "What would you like to get done?"}</h2>
          </div>
        )}
        {/* Quick-capture rounded bar */}
        <form className="tasks-quick-create" onSubmit={e => void submitQuickCapture(e)}>
          <div className="tasks-menu-anchor">
            <button
              ref={createTargetBtnRef}
              type="button"
              className={`tasks-pill-select ${
                targetIsPersonal ? "tasks-pill-select--butter" : "tasks-pill-select--mint"
              }`}
              disabled={conversationsQuery.isPending || busyCardKey === "quick-capture"}
              aria-expanded={openMenu === "createTarget" || choosing}
              onClick={() => {
                if (conversationsQuery.isError) void conversationsQuery.refetch();
                else if (!writableChats.length) setChoosing(true);
                else setOpenMenu(current => current === "createTarget" ? "" : "createTarget");
              }}
            >
              <span aria-hidden>{targetIsPersonal ? "✦" : "◎"}</span>
              <span>{conversationsQuery.isError ? t("agents.redesign.sessionsFailed") + " " + t("common.retry") : conversationsQuery.isPending ? t("common.loading")
                : selectedTargetChat?.title ?? t(writableChats.length ? "tasks.chooseConversation" : "firstUse.newChat")}</span>
              <span aria-hidden>▾</span>
            </button>
            {openMenu === "createTarget" && writableChats.length > 0 && (
              <AnchoredPortal
                anchorRef={createTargetBtnRef}
                panelRef={openMenuPanelRef}
                placement="below-start"
                gap={7}
                viewportPadding={8}
                onAnchorHidden={() => setOpenMenu("")}
                className="tasks-popover-menu"
                role="menu"
              >
                <button type="button" role="menuitem" className="tasks-popover-option"
                  onClick={() => { setOpenMenu(""); setChoosing(true); }}>{t("firstUse.newChat")}</button>
                {writableChats.map(chat => {
                  const personal = isPersonalConversation(chat);
                  const selected = chat.id === targetChatId;
                  return (
                    <button
                      key={chat.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected}
                      className={`tasks-popover-option${selected ? " is-selected" : ""}`}
                      onClick={() => {
                        setTargetChatId(chat.id);
                        setOpenMenu("");
                      }}
                    >
                      <div>
                        {chat.title}
                        <small>
                          {t(personal ? "tasks.focus.targetPersonalHint" : "tasks.focus.targetGroupHint")}
                        </small>
                      </div>
                      {selected && <span aria-hidden>✓</span>}
                    </button>
                  );
                })}
              </AnchoredPortal>
            )}
          </div>

          <input
            ref={quickInput}
            value={quickTitle}
            onChange={e => setQuickTitle(e.target.value)}
            placeholder={t(isMobile ? "tasks.focus.quickCaptureMobile" : "tasks.focus.quickCapturePlaceholder")}
            aria-label={t("tasks.focus.quickCaptureAria")}
          />

          {(!isMobile || showFirstTask) && (
            <button
              type="button"
              className="tasks-pill-btn tasks-pill-btn--soft"
              onClick={() =>
                onOpenEditor({
                  conversationId: selectedTargetChat?.id,
                  initialTitle: quickTitle.trim() || undefined,
                  defaultMode: "dag",
                })
              }
            >
              {t(isMobile ? "tasks.focus.splitGoalMobile" : "tasks.focus.splitGoal")}
            </button>
          )}

          <button
            type="submit"
            className="tasks-pill-btn tasks-pill-btn--primary"
            disabled={!quickTitle.trim() || !selectedTargetChat || busyCardKey === "quick-capture"}
          >
            {t("tasks.focus.quickCaptureAdd")}
          </button>
        </form>

        {choosing && <ChatDestination purpose="task" conversations={writableChats}
          onClose={() => { setChoosing(false); createTargetBtnRef.current?.focus(); }}
          onChoose={id => {
            setTargetChatId(id);
            setChoosing(false);
            quickInput.current?.focus();
          }}
        />}
        {scope === "assignee" && (!assigneeType || !assigneeId) ? (
          <div className="tasks-calm-zero">{t("tasks.chooseAssignee")}</div>
        ) : focusQuery.isPending ? (
          <div className="tasks-calm-zero" role="status">
            {t("tasks.loading")}
          </div>
        ) : focusQuery.isError && focus === undefined ? (
          <div className="tasks-notice" role="alert">
            <span>{t("tasks.readFailed")}</span>
            <button type="button" className="tasks-pill-btn" onClick={() => void focusQuery.refetch()}>
              {t("tasks.refresh")}
            </button>
          </div>
        ) : focus === null ? (
          <div className="tasks-calm-zero" role="alert">
            {t("tasks.unavailable")}
          </div>
        ) : showFirstTask ? null : (
          <>
            {focusQuery.isError && (
              <div className="tasks-notice" role="status">
                <span>{t("tasks.readFailed")}</span>
                <button type="button" className="tasks-pill-btn" onClick={() => void focusQuery.refetch()}>
                  {t("tasks.refresh")}
                </button>
              </div>
            )}
            {lens === "goals" ? (
          <section aria-label={t("tasks.focus.goalsTitle")}>
            <div className="tasks-section-head">
              <h2 className="tasks-section-title">
                {t("tasks.focus.goalsTitle")} <span className="tasks-count-pill">{counts.goals}</span>
              </h2>
            </div>
            {goals.length === 0 ? (
              <div className="tasks-calm-zero">{t("tasks.focus.goalsEmpty")}</div>
            ) : (
              <div className="tasks-goal-stack">{goals.map(renderGoalCard)}</div>
            )}
            {(sectionCursors.goals !== undefined ? sectionCursors.goals : focus?.next_cursors.goals) && (
              <button
                type="button"
                className="tasks-pill-btn"
                onClick={() => void loadMoreSection("goals")}
              >
                {t("tasks.next")}
              </button>
            )}
          </section>
        ) : (
          <>
            {/* Candidate switcher: Needs your call ⇄ Stashed */}
            <section aria-label={t("tasks.focus.candidateRegion")}>
              {counts.needs_you === 0 && counts.stashed === 0 ? (
                <div className="tasks-calm-zero">{t("tasks.focus.calmBothZero")}</div>
              ) : (
                <>
                  <div className="tasks-section-head">
                    <div
                      className="tasks-scope-tabs"
                      role="tablist"
                      aria-label={t("tasks.focus.candidateTabs")}
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={inboxTab === "needs_you"}
                        className={`tasks-scope-tab${inboxTab === "needs_you" ? " is-active" : ""}`}
                        onClick={() => setInboxTab("needs_you")}
                      >
                        <span>{t("tasks.focus.needsYouTab")}</span>
                        <span
                          className={`tasks-scope-tab-count${
                            counts.needs_you > 0 ? " tasks-scope-tab-count--butter" : ""
                          }`}
                        >
                          {counts.needs_you}
                        </span>
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={inboxTab === "stashed"}
                        className={`tasks-scope-tab${inboxTab === "stashed" ? " is-active" : ""}`}
                        onClick={() => setInboxTab("stashed")}
                      >
                        <span>{t("tasks.focus.stashedTab")}</span>
                        <span className="tasks-scope-tab-count">{counts.stashed}</span>
                      </button>
                    </div>
                  </div>

                  {inboxTab === "needs_you" ? (
                    needsYou.length === 0 ? (
                      <div className="tasks-calm-zero">
                        {t("tasks.focus.calmNeedsYouZero", { count: counts.stashed })}
                      </div>
                    ) : (
                      <div className="tasks-stack-list">{needsYou.map(renderActionCard)}</div>
                    )
                  ) : stashed.length === 0 ? (
                    <div className="tasks-calm-zero">{t("tasks.focus.calmStashedZero")}</div>
                  ) : (
                    <div className="tasks-stack-list">{stashed.map(renderActionCard)}</div>
                  )}

                  {inboxTab === "needs_you" &&
                    (sectionCursors.needs_you !== undefined
                      ? sectionCursors.needs_you
                      : focus?.next_cursors.needs_you) && (
                      <button
                        type="button"
                        className="tasks-pill-btn"
                        onClick={() => void loadMoreSection("needs_you")}
                      >
                        {t("tasks.next")}
                      </button>
                    )}
                  {inboxTab === "stashed" &&
                    (sectionCursors.stashed !== undefined
                      ? sectionCursors.stashed
                      : focus?.next_cursors.stashed) && (
                      <button
                        type="button"
                        className="tasks-pill-btn"
                        onClick={() => void loadMoreSection("stashed")}
                      >
                        {t("tasks.next")}
                      </button>
                    )}
                </>
              )}
            </section>

            {/* Active In-progress stream */}
            <section aria-label={t("tasks.focus.activeSection")}>
              <div className="tasks-section-head">
                <h2 className="tasks-section-title">
                  {t("tasks.focus.activeSection")}{" "}
                  <span className="tasks-count-pill">{counts.active}</span>
                </h2>
              </div>
              {active.length === 0 ? (
                <div className="tasks-calm-zero">{t("tasks.focus.activeEmpty")}</div>
              ) : (
                <div className="tasks-stack-list">{active.map(renderActionCard)}</div>
              )}
              {(sectionCursors.active !== undefined ? sectionCursors.active : focus?.next_cursors.active) && (
                <button
                  type="button"
                  className="tasks-pill-btn"
                  onClick={() => void loadMoreSection("active")}
                >
                  {t("tasks.next")}
                </button>
              )}
            </section>

            {/* Folded Completed drawer */}
            {!completedOpen ? (
              <section aria-label={t("tasks.focus.completedRegion")}>
                <button
                  type="button"
                  className="tasks-pill-btn tasks-pill-btn--ghost"
                  onClick={() => setCompletedOpen(true)}
                >
                  {t("tasks.focus.completedFolded", { count: counts.completed })}
                </button>
              </section>
            ) : (
              <section className="tasks-stash-drawer" aria-label={t("tasks.focus.completedRegion")}>
                <div className="tasks-stash-drawer-head">
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <strong>
                      {t("tasks.focus.completedTitle", {
                        count: completedItems.length || counts.completed,
                      })}
                    </strong>
                  </div>
                  <button
                    type="button"
                    className="tasks-pill-btn tasks-pill-btn--ghost"
                    onClick={() => setCompletedOpen(false)}
                  >
                    {t("tasks.focus.collapse")}
                  </button>
                </div>
                {focusQuery.isFetching && !completedItems.length && counts.completed > 0 ? (
                  <div className="tasks-calm-zero" role="status">
                    {t("tasks.loading")}
                  </div>
                ) : completedItems.length === 0 ? (
                  <div className="tasks-calm-zero">{t("tasks.noTasks")}</div>
                ) : (
                  <div className="tasks-stack-list">{completedItems.map(renderActionCard)}</div>
                )}
                {completedNextCursor && (
                  <button
                    type="button"
                    className="tasks-pill-btn"
                    onClick={() => void loadMoreSection("completed")}
                  >
                    {t("tasks.next")}
                  </button>
                )}
              </section>
            )}
          </>
        )}
          </>
        )}
      </div>

      <TaskStatusHelpDialog open={helpOpen} onClose={() => setHelpOpen(false)} />
      {toast && (
        <div className="tasks-floating-toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}
