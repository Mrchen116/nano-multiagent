import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronDown, ChevronRight, ListTodo, Plus, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { useTranslation } from "../../i18n";
import { copyText } from "../../clipboard";
import { useAuthStore } from "../auth/auth-store";
import {
  composerStoreFor,
  editComposerDraft,
  EMPTY_COMPOSER_SNAPSHOT,
  threadDraftKey,
} from "../chat/components/composer-draft-store";
import { appendTaskLinkToDraft } from "../chat/components/composer-task-links";
import {
  CONVERSATION_TASK_INITIAL_COLLAPSED,
  groupConversationTasks,
  type ConversationTaskFilter,
} from "./conversation-tasks-prefs";
import { TaskDetailDrawer } from "./task-detail-drawer";
import { TaskEditor, type TaskEditTarget } from "./task-editor";
import {
  taskChatPath,
  taskGraphUrl,
  useTaskActivity,
  useTaskGraph,
  refreshTaskQueries,
  type TaskActivity,
  type TaskNode,
  type TaskStatus,
} from "./task-graphs-api";
import { actorName, plainTaskSnippet } from "./task-progress";
import { useTaskStatusLabel } from "./task-status-badge";
import { useOptionalWorkspaceLayout } from "../chat/use-workspace-layout";
import "./task-graphs.css";

export interface ConversationTasksPanelProps {
  conversationId: string;
  conversationTitle?: string;
  canCreate?: boolean;
  mobile?: boolean;
  filter: ConversationTaskFilter;
  onFilterChange(filter: ConversationTaskFilter): void;
  onClose(): void;
  onOpenThread?(threadRootId: string): void;
  onRevoked?(): void;
}

function goalProgressText(item: TaskActivity): string | null {
  const childCount = item.child_count ?? 0;
  if (childCount <= 0) return null;
  const counts = item.direct_counts;
  const done = counts?.done ?? 0;
  const closed = counts?.closed ?? 0;
  const total = counts?.total ?? childCount;
  const denominator = total - closed > 0 ? total - closed : total;
  return `${done}/${denominator}`;
}

function rowHint(item: TaskActivity): string {
  if (item.status === "waiting" && item.wait?.reason?.trim()) {
    return item.wait.reason.trim();
  }
  if (item.status === "proposed" && item.description?.trim()) {
    return plainTaskSnippet(item.description);
  }
  return "";
}

/** Companion conversation-scoped tasks panel shared by group and direct chats. */
export function ConversationTasksPanel({
  conversationId,
  conversationTitle,
  canCreate,
  mobile = false,
  filter,
  onFilterChange,
  onClose,
  onOpenThread,
  onRevoked,
}: ConversationTasksPanelProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const client = useQueryClient();
  const userId = useAuthStore(state => state.user?.id ?? null);
  const statusLabel = useTaskStatusLabel();
  const workspaceLayout = useOptionalWorkspaceLayout();

  const query = useTaskActivity(conversationId);
  const [collapsed, setCollapsed] = useState<Record<TaskStatus, boolean>>(() => ({
    ...CONVERSATION_TASK_INITIAL_COLLAPSED,
  }));
  const [selectedRef, setSelectedRef] = useState<{ graphId: string; nodeId: string } | null>(null);
  const [editorTarget, setEditorTarget] = useState<TaskEditTarget | null>(null);
  const [detailBusy, setDetailBusy] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [copyStatus, setCopyStatus] = useState<"" | "copied" | "copyFailed">("");

  const onCloseRef = useRef(onClose);
  const onRevokedRef = useRef(onRevoked);
  onCloseRef.current = onClose;
  onRevokedRef.current = onRevoked;
  const revokedNotifiedForRef = useRef<string | null>(null);

  useEffect(() => {
    revokedNotifiedForRef.current = null;
    setSelectedRef(null);
    setEditorTarget(null);
    setDetailError("");
    setCopyStatus("");
    setCollapsed({ ...CONVERSATION_TASK_INITIAL_COLLAPSED });
  }, [conversationId, userId]);

  useEffect(() => {
    if (query.data && revokedNotifiedForRef.current === conversationId) {
      revokedNotifiedForRef.current = null;
      return;
    }
    if (!query.isPending && query.data === null && revokedNotifiedForRef.current !== conversationId) {
      revokedNotifiedForRef.current = conversationId;
      setSelectedRef(null);
      setEditorTarget(null);
      onRevokedRef.current?.();
      if (mobile) onCloseRef.current();
    }
  }, [conversationId, mobile, query.data, query.isPending]);

  useEffect(() => {
    if (!copyStatus) return;
    const timer = window.setTimeout(() => setCopyStatus(""), 2000);
    return () => window.clearTimeout(timer);
  }, [copyStatus]);

  useEffect(() => {
    if (!selectedRef || editorTarget) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      if (document.querySelector('[data-identity-card="true"], .tasks-more-dropdown')) return;
      setSelectedRef(null);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [editorTarget, selectedRef]);

  const detailGraphQuery = useTaskGraph(selectedRef?.graphId);
  const detailGraph = detailGraphQuery.data ?? null;
  const detailNode = useMemo(
    () => (detailGraph && selectedRef ? detailGraph.nodes.find(n => n.id === selectedRef.nodeId) ?? null : null),
    [detailGraph, selectedRef],
  );

  const grouped = useMemo(
    () => groupConversationTasks(query.data?.items ?? [], filter),
    [filter, query.data?.items],
  );

  const actionConversationId = canCreate ? conversationId : undefined;

  async function runDetailAction(fn: () => Promise<unknown>) {
    setDetailBusy(true);
    setDetailError("");
    try {
      await fn();
      await refreshTaskQueries(client, selectedRef?.graphId);
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : t("tasks.writeFailed"));
    } finally {
      setDetailBusy(false);
    }
  }

  function discussInChat(node: TaskNode) {
    if (!detailGraph) return;
    const targetChatId = node.last_chat_id || detailGraph.conversation?.id || conversationId;
    if (!targetChatId) return;
    const threadRoot = targetChatId === detailGraph.conversation?.id ? (detailGraph.thread_root_id ?? null) : null;
    const store = composerStoreFor(useAuthStore.getState().user?.id ?? null);
    const draftKey = threadRoot ? threadDraftKey(targetChatId, threadRoot) : targetChatId;
    const current = store.get(draftKey) ?? EMPTY_COMPOSER_SNAPSHOT;
    const label = node.title.trim() || t("tasks.taskReference");
    const url = taskGraphUrl(detailGraph.graph_id, node.container_id ?? node.id, node.id);
    const next = appendTaskLinkToDraft(
      current.draft,
      current.draftMentions,
      current.draftTaskLinks ?? [],
      { label, url, tagLabel: t("tasks.inlineTagLabel") },
    );
    editComposerDraft(
      store,
      draftKey,
      {
        draft: next.draft,
        draftMentions: next.mentions,
        draftTaskLinks: next.taskLinks,
      },
      targetChatId,
    );
    setSelectedRef(null);
    if (targetChatId === conversationId) {
      if (threadRoot && onOpenThread) {
        onOpenThread(threadRoot);
        if (mobile) onClose();
      } else {
        if (mobile) onClose();
        window.requestAnimationFrame(() => {
          const el = document.querySelector<HTMLTextAreaElement>(".chat-pane-composer textarea");
          if (el) {
            el.focus();
            el.setSelectionRange(next.cursor, next.cursor);
          }
        });
      }
      return;
    }
    navigate(taskChatPath(targetChatId, threadRoot));
  }

  async function copyReference(node: TaskNode) {
    if (!detailGraph) return;
    const escapedTitle = node.title.replace(/([\\[\]])/g, "\\$1");
    const ok = await copyText(
      `[${t("tasks.taskReference")}: ${escapedTitle}](${taskGraphUrl(
        detailGraph.graph_id,
        node.container_id ?? node.id,
        node.id,
      )})`,
    );
    setCopyStatus(ok ? "copied" : "copyFailed");
  }

  function openPanorama(graphId: string, scopeId: string, nodeId: string) {
    setSelectedRef(null);
    navigate(taskGraphUrl(graphId, scopeId, nodeId, conversationId));
  }

  function openCreateDialog() {
    setEditorTarget({
      conversationId,
      defaultMode: "none",
      actionConversationId,
    });
  }

  const showingDetail = Boolean(selectedRef);
  const showBreadcrumb = Boolean(
    !mobile &&
    !showingDetail &&
    workspaceLayout?.isDesktopFourPane &&
    !workspaceLayout.solved.visible.main &&
    conversationTitle,
  );

  return (
    <aside
      className={`conv-tasks-panel${mobile ? " conv-tasks-panel--mobile" : ""}${showingDetail ? " conv-tasks-panel--detail" : ""}`}
      aria-label={t("tasks.conversationPanel.heading")}
      data-testid="conversation-tasks-panel"
      onPointerDownCapture={() => workspaceLayout?.setActiveDiscussion("thread")}
      onFocusCapture={() => workspaceLayout?.setActiveDiscussion("thread")}
    >
      <header className="conv-tasks-header">
        <div className="conv-tasks-header-lead">
          {showingDetail ? (
            <button
              type="button"
              className="conv-tasks-back-btn"
              onClick={() => setSelectedRef(null)}
              data-testid="conversation-tasks-detail-back"
            >
              <ArrowLeft size={16} strokeWidth={1.9} aria-hidden="true" />
              <span>{t("tasks.conversationPanel.heading")}</span>
            </button>
          ) : (
            <>
              {mobile && (
                <button
                  type="button"
                  className="conv-tasks-icon-btn"
                  onClick={onClose}
                  aria-label={t("common.back")}
                  title={t("common.back")}
                >
                  <ArrowLeft size={19} strokeWidth={1.8} aria-hidden="true" />
                </button>
              )}
              {showBreadcrumb && (
                <span className="chat-thread-breadcrumb">
                  <button
                    type="button"
                    className="chat-thread-breadcrumb-parent"
                    data-testid="tasks-breadcrumb-parent"
                    onClick={() => workspaceLayout?.returnFromThreadBreadcrumb()}
                    title={t("chat.workspaceLayout.backToMainChat")}
                  >
                    {conversationTitle}
                  </button>
                  <span className="chat-thread-breadcrumb-sep" aria-hidden="true">›</span>
                </span>
              )}
              <h2>{t("tasks.conversationPanel.heading")}</h2>
            </>
          )}
        </div>
        <div className="conv-tasks-header-actions">
          {!showingDetail && canCreate && (
            <button
              type="button"
              className="conv-tasks-icon-btn conv-tasks-icon-btn--create"
              onClick={openCreateDialog}
              aria-label={t("tasks.createRoot")}
              title={t("tasks.createRoot")}
              data-testid="conversation-tasks-create"
            >
              <Plus size={18} strokeWidth={1.9} aria-hidden="true" />
            </button>
          )}
          {!mobile && (
            <button
              type="button"
              className="conv-tasks-icon-btn"
              onClick={onClose}
              aria-label={t("tasks.close")}
              title={t("tasks.close")}
              data-testid="conversation-tasks-close"
            >
              <X size={18} strokeWidth={1.8} aria-hidden="true" />
            </button>
          )}
        </div>
      </header>

      {copyStatus && (
        <div className="conv-tasks-toast" role="status">
          {t(copyStatus === "copied" ? "tasks.copied" : "tasks.copyFailed")}
        </div>
      )}

      {showingDetail ? (
        detailGraph && detailNode ? (
          <TaskDetailDrawer
            docked
            hideCloseButton
            graph={detailGraph}
            node={detailNode}
            busy={detailBusy}
            error={detailError}
            actionConversationId={actionConversationId}
            allowFallbackDiscuss
            onClose={() => setSelectedRef(null)}
            onSelect={nextNode => setSelectedRef({ graphId: detailGraph.graph_id, nodeId: nextNode.id })}
            onEnter={targetNode =>
              openPanorama(detailGraph.graph_id, targetNode.id, targetNode.id)
            }
            onDiscuss={discussInChat}
            onCopy={node => void copyReference(node)}
            onEdit={target => setEditorTarget({ ...target, actionConversationId })}
            onOpenGoal={id =>
              openPanorama(
                id,
                detailNode.container_id ?? detailGraph.root_node_id,
                detailNode.id,
              )
            }
            onAct={runDetailAction}
            onDeletedRoot={() => {
              setSelectedRef(null);
              void refreshTaskQueries(client, selectedRef?.graphId);
            }}
          />
        ) : (
          <div className="conv-tasks-detail-fallback" role="dialog" aria-modal="false" aria-label={t("tasks.nodeDetails")}>
            {detailGraphQuery.isPending ? (
              <p className="conv-tasks-state" role="status">{t("tasks.loading")}</p>
            ) : detailGraphQuery.isError ? (
              <div role="alert" className="conv-tasks-state conv-tasks-state--error">
                <p>{t("tasks.readFailed")}</p>
                <button
                  type="button"
                  className="tasks-button"
                  onClick={() => void detailGraphQuery.refetch()}
                >
                  {t("tasks.refresh")}
                </button>
              </div>
            ) : (
              <p className="conv-tasks-state">{t("tasks.unavailable")}</p>
            )}
          </div>
        )
      ) : (
        <>
          <div className="conv-tasks-toolbar">
        <div
          className="conv-tasks-segment"
          role="tablist"
          aria-label={t("tasks.conversationPanel.filterAria")}
        >
          <button
            type="button"
            role="tab"
            aria-selected={filter === "all"}
            className={`conv-tasks-segment-btn${filter === "all" ? " is-active" : ""}`}
            onClick={() => onFilterChange("all")}
            data-testid="conversation-tasks-filter-all"
          >
            <span>{t("tasks.conversationPanel.filterAll")}</span>
            {grouped.allActiveCount > 0 && (
              <span className="conv-tasks-segment-count" data-testid="conversation-tasks-count-all">
                {grouped.allActiveCount}
              </span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={filter === "mine"}
            className={`conv-tasks-segment-btn${filter === "mine" ? " is-active" : ""}`}
            onClick={() => onFilterChange("mine")}
            data-testid="conversation-tasks-filter-mine"
          >
            <span>{t("tasks.conversationPanel.filterMine")}</span>
            {grouped.mineActiveCount > 0 && (
              <span className="conv-tasks-segment-count" data-testid="conversation-tasks-count-mine">
                {grouped.mineActiveCount}
              </span>
            )}
          </button>
        </div>
      </div>

      <div className="conv-tasks-body">
        {query.isPending && query.data === undefined ? (
          <p className="conv-tasks-state" role="status">
            {t("tasks.loading")}
          </p>
        ) : query.isError && query.data === undefined ? (
          <div className="conv-tasks-state conv-tasks-state--error" role="alert">
            <p>{t("tasks.readFailed")}</p>
            <button type="button" className="tasks-button" onClick={() => void query.refetch()}>
              {t("tasks.refresh")}
            </button>
          </div>
        ) : query.data === null ? (
          <p className="conv-tasks-state">{t("tasks.unavailable")}</p>
        ) : (
          <>
            {query.isError && (
              <div className="conv-tasks-stale-banner" role="status">
                <span>{t("tasks.readFailed")}</span>
                <button type="button" className="tasks-button" onClick={() => void query.refetch()}>
                  {t("tasks.refresh")}
                </button>
              </div>
            )}
            {grouped.visibleCount === 0 ? (
              <div className="conv-tasks-empty" data-testid="conversation-tasks-empty">
                <ListTodo size={24} strokeWidth={1.6} aria-hidden="true" className="conv-tasks-empty-icon" />
                <p className="conv-tasks-empty-title">
                  {t(
                    filter === "mine"
                      ? "tasks.conversationPanel.emptyMineTitle"
                      : "tasks.conversationPanel.emptyAllTitle",
                  )}
                </p>
                <p className="conv-tasks-empty-desc">
                  {t(
                    filter === "mine"
                      ? "tasks.conversationPanel.emptyMineBody"
                      : "tasks.conversationPanel.emptyAllBody",
                  )}
                </p>
                {filter === "all" && canCreate && (
                  <button type="button" className="tasks-button tasks-button--primary" onClick={openCreateDialog}>
                    {t("tasks.createRoot")}
                  </button>
                )}
              </div>
            ) : (
              <div className="conv-tasks-groups">
                {grouped.groups.map(group => {
                  const isCollapsed = collapsed[group.status];
                  return (
                    <section
                      key={group.status}
                      className="conv-tasks-group"
                      data-status={group.status}
                      data-testid={`conversation-tasks-group-${group.status}`}
                    >
                      <button
                        type="button"
                        className="conv-tasks-group-head"
                        aria-expanded={!isCollapsed}
                        onClick={() =>
                          setCollapsed(prev => ({ ...prev, [group.status]: !prev[group.status] }))
                        }
                      >
                        <span className={`conv-tasks-dot conv-tasks-dot--${group.status}`} aria-hidden="true" />
                        <span className="conv-tasks-group-label">{statusLabel(group.status)}</span>
                        <span className="conv-tasks-group-count">{group.items.length}</span>
                        {isCollapsed ? (
                          <ChevronRight size={14} className="conv-tasks-group-chevron" aria-hidden="true" />
                        ) : (
                          <ChevronDown size={14} className="conv-tasks-group-chevron" aria-hidden="true" />
                        )}
                      </button>
                      {!isCollapsed && (
                        <ul className="conv-tasks-list">
                          {group.items.map(item => {
                            const assigneeLabel = actorName(item.assignee);
                            const isSubtask = Boolean(item.root_node_id && item.node_id !== item.root_node_id);
                            const progress = goalProgressText(item);
                            const hint = rowHint(item);
                            const showCrossChat = Boolean(item.is_cross_chat && item.conversation?.title);
                            return (
                              <li key={`${item.graph_id}:${item.node_id}`}>
                                <button
                                  type="button"
                                  className="conv-tasks-row"
                                  data-testid="conversation-task-row"
                                  data-graph-id={item.graph_id}
                                  data-node-id={item.node_id}
                                  onClick={() => {
                                    setDetailError("");
                                    setSelectedRef({ graphId: item.graph_id, nodeId: item.node_id });
                                  }}
                                >
                                  <div className="conv-tasks-row-main">
                                    <span className="conv-tasks-row-title">{item.title}</span>
                                    <span className="conv-tasks-row-trailing">
                                      {assigneeLabel && (
                                        <span className="conv-tasks-row-assignee">{assigneeLabel}</span>
                                      )}
                                      <ChevronRight
                                        size={14}
                                        className="conv-tasks-row-chevron"
                                        aria-hidden="true"
                                      />
                                    </span>
                                  </div>
                                  {(isSubtask || progress || showCrossChat) && (
                                    <div className="conv-tasks-row-meta">
                                      {isSubtask && (
                                        <span className="conv-tasks-row-goal">
                                          {t("tasks.conversationPanel.goalSubtask", { title: item.root_title })}
                                        </span>
                                      )}
                                      {!isSubtask && progress && (
                                        <span className="conv-tasks-row-progress">
                                          {t("tasks.conversationPanel.goalProgress", { progress })}
                                        </span>
                                      )}
                                      {showCrossChat && (
                                        <span className="conv-tasks-row-origin">
                                          {t("tasks.conversationPanel.fromChat", {
                                            title: item.conversation!.title,
                                          })}
                                        </span>
                                      )}
                                    </div>
                                  )}
                                  {hint && <p className="conv-tasks-row-hint">{hint}</p>}
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </section>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
        </>
      )}

      {editorTarget && (
        <TaskEditor
          target={editorTarget}
          onClose={() => setEditorTarget(null)}
          onSaved={id => {
            setEditorTarget(null);
            void refreshTaskQueries(client, id);
          }}
        />
      )}
    </aside>
  );
}
