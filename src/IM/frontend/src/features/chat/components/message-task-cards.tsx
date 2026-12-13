import type { TaskGraphOperation } from '@nano/product-contracts/im-task-http';
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";

import { useTranslation } from "../../../i18n";
import {
  isTaskPrereqBlocked,
  taskGraphUrl,
  useTaskCardNodes,
  refreshTaskQueries,
  applyTaskOperations,
  type TaskCardRef,
  type TaskGraphSummary,
} from "../../tasks/task-graphs-api";
import { actorName, plainTaskSnippet } from "../../tasks/task-progress";
import { TaskProposalActions } from "../../tasks/task-proposal-actions";
import { TaskStatusBadge } from "../../tasks/task-status-badge";
import { effectiveWaitKind, formatShortWaitTime } from "../../tasks/task-wait";
import "../../tasks/task-graphs.css";

/** Live-synced task cards embedded inside a chat message bubble via `message.task_cards`. */
export function MessageTaskCards({
  refs,
  conversationId,
  messageId,
  canWrite,
}: {
  refs: TaskCardRef[];
  conversationId: string;
  messageId?: string;
  canWrite: boolean;
}) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const uniqueRefs = refs.filter(
    (ref, index, list) =>
      Boolean(ref.graph_id && ref.node_id) &&
      list.findIndex(item => item.graph_id === ref.graph_id && item.node_id === ref.node_id) === index,
  );
  const list = useRef<HTMLDivElement>(null);
  const [nearby, setNearby] = useState(true);
  useEffect(() => {
    if (!list.current || typeof IntersectionObserver !== "function") return;
    const observer = new IntersectionObserver(([entry]) => setNearby(entry!.isIntersecting), { rootMargin: "600px" });
    observer.observe(list.current);
    return () => observer.disconnect();
  }, [uniqueRefs.length]);
  const queries = useTaskCardNodes(uniqueRefs, nearby);
  if (!uniqueRefs.length) return null;

  async function applyCardOperation(card: TaskGraphSummary, operation: TaskGraphOperation, key: string) {
    setPendingKey(key);
    setErrorMessage(null);
    try {
      await applyTaskOperations(card, [operation]);
      await refreshTaskQueries(queryClient, card.graph_id);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : t("tasks.writeFailed"));
    } finally {
      setPendingKey(null);
    }
  }

  return (
    <div ref={list} className="chat-embed-task-list" data-testid="message-task-cards">
      {uniqueRefs.map((ref, index) => {
        const query = queries[index]!;
        const refKey = `${ref.graph_id}:${ref.node_id}`;
        if (query.isPending) {
          return (
            <div key={refKey} className="chat-embed-task chat-embed-task--unavailable">
              {t("common.loading")}
            </div>
          );
        }
        if (query.isError && query.data === undefined) {
          return (
            <div key={refKey} className="chat-embed-task chat-embed-task--unavailable" role="status">
              {t("tasks.readFailed")}
            </div>
          );
        }
        const card = query.data;
        if (!card) {
          if (query.isError) {
            return (
              <div key={refKey} className="chat-embed-task chat-embed-task--unavailable" role="status">
                {t("tasks.readFailed")}
              </div>
            );
          }
          return (
            <div
              key={refKey}
              className="chat-embed-task chat-embed-task--unavailable"
              data-testid="chat-task-card-unavailable"
            >
              {t("tasks.cards.unavailable")}
            </div>
          );
        }

        const nodeId = card.node_id ?? card.root_node_id;
        const isChildNode = Boolean(card.node_id && card.node_id !== card.root_node_id);
        const isChild = Boolean(isChildNode && card.root_title);
        const isSingleCard = !isChildNode && card.mode === "none";
        const prereqBlocked = isTaskPrereqBlocked(card);
        const editable = canWrite && card.can_edit !== false && (card.conversation?.can_write ?? true);
        const targetUrl = isSingleCard
          ? (() => {
              const search = new URLSearchParams({ graph: card.graph_id, node: nodeId });
              if (conversationId) search.set("return_chat", conversationId);
              if (messageId) search.set("return_message", messageId);
              return `/tasks?${search.toString()}`;
            })()
          : taskGraphUrl(
              card.graph_id,
              card.scope_id ?? card.root_node_id,
              nodeId,
              conversationId,
              messageId,
            );
        const snippet = plainTaskSnippet(
          card.status === "waiting"
            ? card.wait?.condition || card.wait?.reason || card.description
            : (card.status === "in_review" || card.status === "done") && card.result?.trim()
              ? card.result
              : card.description || card.result,
        );
        const waitKind = card.status === "waiting" ? effectiveWaitKind(card.wait) : null;
        const waitParts: string[] = [];
        if (card.status === "waiting" && card.wait) {
          if (waitKind === "human_reply") {
            waitParts.push(
              t("tasks.wait.waitingForUser", {
                name: actorName(card.wait_asked_user) || t("tasks.wait.otherPerson"),
              }),
            );
          } else if (waitKind === "event_cue") {
            waitParts.push(t("tasks.wait.kindEventCue"));
          } else if (waitKind === "external_state") {
            waitParts.push(t("tasks.wait.kindExternalState"));
          }
          const nextCheck = formatShortWaitTime(card.wait.next_check_at, i18n.language);
          if (nextCheck) waitParts.push(`${t("tasks.wait.nextCheck")} · ${nextCheck}`);
          const expires = formatShortWaitTime(card.wait.expires_at, i18n.language);
          if (expires) waitParts.push(t("tasks.wait.expiresShort", { time: expires }));
        }
        const statusNote =
          card.status === "waiting" && waitParts.length > 0
            ? waitParts.join(" · ")
            : card.status === "doing"
              ? t("tasks.cards.approvedDoing")
              : card.status === "todo"
                ? t("tasks.cards.approvedTodo")
                : card.status === "backlog"
                  ? t("tasks.cards.stashedNote")
                  : card.assignee
                    ? t("tasks.focus.assigneeLabel", { assignee: card.assignee.display_name || card.assignee.id })
                    : "";

        return (
          <div
            key={refKey}
            role="link"
            tabIndex={0}
            data-testid={`chat-task-card-${card.graph_id}-${nodeId}`}
            className={`chat-embed-task${card.status === "proposed" ? " chat-embed-task--proposed" : ""}`}
            onClick={() => navigate(targetUrl)}
            onKeyDown={event => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                navigate(targetUrl);
              }
            }}
          >
            <div className="chat-embed-task-top">
              <span className={`tasks-card-crumb${isChild ? "" : " tasks-card-crumb--single"}`}>
                {isChild
                  ? t("tasks.focus.crumbGoal", { title: card.root_title })
                  : card.conversation?.title
                    ? t("tasks.focus.crumbSingle", { chat: card.conversation.title })
                    : t("tasks.taskReference")}
              </span>
              <TaskStatusBadge status={card.status} />
            </div>
            <div className="chat-embed-task-title">{card.title}</div>
            {snippet ? <p className="chat-embed-task-desc">{snippet}</p> : null}
            <div className="chat-embed-task-actions">
              {card.status === "proposed" && editable ? (
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <TaskProposalActions
                    nodeId={nodeId}
                    disabled={pendingKey !== null}
                    prereqBlocked={prereqBlocked}
                    t={t}
                    appearance="chat"
                    onAction={(operation, action, event) => {
                      event.stopPropagation();
                      void applyCardOperation(card, operation, `${refKey}:${action}`);
                    }}
                  />
                </div>
              ) : (
                <span style={{ fontSize: 11.5, color: "var(--im-text-muted)" }}>{statusNote}</span>
              )}
              <span style={{ fontSize: 11.5, fontWeight: 700, color: "var(--im-accent)" }}>
                {t("tasks.cards.openTask")}
              </span>
            </div>
          </div>
        );
      })}
      {errorMessage ? (
        <p role="alert" style={{ margin: 0, fontSize: 11.5, color: "var(--im-danger)" }}>
          {errorMessage}
        </p>
      ) : null}
    </div>
  );
}
