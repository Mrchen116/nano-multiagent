import type { TaskGraphOperation } from '@nano/product-contracts/im-task-http';
import { randomUuid } from "../../random-uuid";
import * as Dialog from "@radix-ui/react-dialog";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useDesktopUnsavedForm } from "../../desktop/use-desktop-unsaved-form";
import { useTranslation } from "../../i18n";
import { getConversation, listConversations } from "../chat/chat-api";
import { isWritableChatTarget } from "../chat/message-references";
import { ChatDestination } from "../chat/components/chat-destination";
import { AnchoredPortal } from "../chat/components/anchored-portal";
import {
  getTaskGraph,
  TaskGraphReadError,
  createTaskGraph, applyTaskGraph,
  type TaskGraph,
  type TaskMode,
  type TaskNode,
  type TaskStatus,
  type TaskWait,
} from "./task-graphs-api";
import { actorName, editableTaskStatuses } from "./task-progress";
import { useTaskStatusLabel } from "./task-status-badge";

function toDateTimeLocalValue(iso?: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export type TaskEditTarget = {
  graph?: TaskGraph;
  node?: TaskNode;
  parent?: TaskNode;
  conversationId?: string;
  /** Writable conversation context forwarded on `applyTaskGraph` so in-chat edits preserve `last_chat_id`. */
  actionConversationId?: string;
  initialTitle?: string;
  defaultMode?: TaskMode;
  claim?: boolean;
};

export function TaskEditor({
  target,
  onClose,
  onSaved,
}: {
  target: TaskEditTarget;
  onClose(): void;
  onSaved(graphId: string): void;
}) {
  const { t } = useTranslation();
  const statusLabel = useTaskStatusLabel();
  const { graph, node, parent } = target;
  const [title, setTitle] = useState(node?.title ?? target.initialTitle ?? "");
  const [description, setDescription] = useState(node?.description ?? "");
  const [result, setResult] = useState(node?.result ?? "");
  const [addingResult, setAddingResult] = useState(() => Boolean(node?.result?.trim()));
  const [status, setStatus] = useState<TaskStatus>(target.claim ? "doing" : node?.status ?? "todo");
  const [waitReason, setWaitReason] = useState(node?.wait?.reason ?? "");
  const [waitCondition, setWaitCondition] = useState(node?.wait?.condition ?? "");
  const [waitExpiresLocal, setWaitExpiresLocal] = useState(() => toDateTimeLocalValue(node?.wait?.expires_at));
  const [expiresDirty, setExpiresDirty] = useState(false);
  const [expiresCleared, setExpiresCleared] = useState(false);
  const [mode, setMode] = useState<TaskMode>(node?.mode ?? target.defaultMode ?? (parent ? "none" : "dag"));
  const [assignee, setAssignee] = useState(node?.assignee ? `${node.assignee.type}:${node.assignee.id}` : "");
  const [conversationId, setConversationId] = useState(graph?.conversation?.id ?? target.conversationId ?? "");
  const [chatStep, setChatStep] = useState<"initial" | "choosing" | "returned">("initial");
  const [note, setNote] = useState("");
  const [hoveredAssigneeHelp, setHoveredAssigneeHelp] = useState(false);
  const [pinnedAssigneeHelp, setPinnedAssigneeHelp] = useState(false);
  const assigneeHelpBtnRef = useRef<HTMLButtonElement | null>(null);
  const showAssigneeHelp = hoveredAssigneeHelp || pinnedAssigneeHelp;
  const [revision, setRevision] = useState(graph?.revision);
  const [requestKey, setRequestKey] = useState(() => randomUuid());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [latest, setLatest] = useState<TaskNode | null>(null);
  const resultRef = useRef<HTMLTextAreaElement | null>(null);

  const initialTitle = node?.title ?? target.initialTitle ?? "";
  const initialDescription = node?.description ?? "";
  const initialResult = node?.result ?? "";
  const initialStatus: TaskStatus = target.claim ? "doing" : node?.status ?? "todo";
  const initialWaitReason = node?.wait?.reason ?? "";
  const initialWaitCondition = node?.wait?.condition ?? "";
  const initialMode: TaskMode = node?.mode ?? target.defaultMode ?? (parent ? "none" : "dag");
  const initialAssignee = node?.assignee ? `${node.assignee.type}:${node.assignee.id}` : "";
  const initialConversationId = graph?.conversation?.id ?? target.conversationId ?? "";
  const isDirty =
    title !== initialTitle ||
    description !== initialDescription ||
    result !== initialResult ||
    status !== initialStatus ||
    waitReason !== initialWaitReason ||
    waitCondition !== initialWaitCondition ||
    expiresDirty ||
    mode !== initialMode ||
    assignee !== initialAssignee ||
    conversationId !== initialConversationId ||
    note.trim().length > 0;
  useDesktopUnsavedForm(isDirty || busy);

  const conversations = useQuery({
    queryKey: ["task-write-conversations"],
    queryFn: listConversations,
    enabled: !graph,
  });
  const members = useQuery({
    queryKey: ["task-conversation", conversationId],
    queryFn: () => getConversation(conversationId),
    enabled: Boolean(conversationId),
  });
  const candidates = members.data?.participants.filter(actor => actor.type !== "system" && !actor.is_stale) ?? [];
  const writable = conversations.isSuccess ? conversations.data.filter(isWritableChatTarget) : [];
  const hasTarget = graph ? Boolean(conversationId) : writable.some(chat => chat.id === conversationId);
  function chooseChat(id: string) {
    if (id !== conversationId) setAssignee("");
    setConversationId(id);
  }
  useEffect(() => {
    if (!graph && conversations.isSuccess && conversationId && !hasTarget) chooseChat("");
  }, [graph, conversations.isSuccess, conversationId, hasTarget]);
  const heading = t(node ? "tasks.edit" : parent ? "tasks.createChild" : "tasks.createRoot");

  const isGoalRoot = !parent && (node ? node.container_id === null && node.mode !== "none" : mode !== "none");
  const descriptionLabel = t(isGoalRoot ? "tasks.panorama.northStarLabel" : "tasks.description");
  const baselineStatus = (latest ?? node)?.status;
  const showWaitingFields = Boolean(node && baselineStatus === "waiting" && status === "waiting");
  const needsReworkReason = Boolean(graph && baselineStatus === "done" && status === "doing");
  const showResultField =
    addingResult ||
    Boolean(result.trim()) ||
    Boolean(latest?.result?.trim()) ||
    status === "in_review" ||
    status === "done" ||
    status === "closed";

  async function readLatest() {
    setBusy(true);
    try {
      const fresh = await getTaskGraph(graph!.graph_id);
      const current = fresh?.nodes.find(item => item.id === (node ?? parent)?.id);
      if (!fresh || !current) {
        setError(t("tasks.unavailable"));
        return;
      }
      if (!current.can_edit) {
        setError(t("tasks.readOnly"));
        return;
      }
      setLatest(current);
      setRevision(fresh.revision);
      setConflict(false);
      setRequestKey(randomUuid());
    } catch (err) {
      setError(err instanceof Error ? err.message : t("tasks.readFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!title.trim() || !hasTarget || busy || conflict) return;
    if (needsReworkReason && !note.trim()) {
      setError(t("tasks.reworkRequired"));
      return;
    }
    if (showWaitingFields && !waitReason.trim()) {
      setError(t("tasks.wait.reasonRequired"));
      return;
    }
    setBusy(true);
    setError("");
    const [type, id] = assignee.split(":");
    const owner = type === "agent" || type === "user" ? { type, id } as const : null;
    try {
      let saved;
      if (!graph) {
        saved = await createTaskGraph({
          title: title.trim(),
          description,
          result,
          status,
          mode,
          conversation_id: conversationId,
          assignee: owner,
          request_key: requestKey,
        });
      } else {
        const operations: TaskGraphOperation[] = [];
        if (node) {
          const prior = latest ?? node;
          let waitPatch: TaskWait | undefined;
          const waitChanged =
            showWaitingFields &&
            (waitReason.trim() !== (prior.wait?.reason ?? "").trim() ||
              waitCondition.trim() !== (prior.wait?.condition ?? "").trim() ||
              expiresDirty);
          if (waitChanged) {
            const baseWait = prior.wait;
            const nextWait: TaskWait = {
              reason: waitReason.trim(),
              ...(baseWait?.kind ? { kind: baseWait.kind } : {}),
              ...(baseWait?.asked_user_id ? { asked_user_id: baseWait.asked_user_id } : {}),
              ...(baseWait?.source_message_ids?.length
                ? { source_message_ids: baseWait.source_message_ids }
                : {}),
              ...(baseWait?.schedule_id ? { schedule_id: baseWait.schedule_id } : {}),
              ...(baseWait?.owner_agent_id ? { owner_agent_id: baseWait.owner_agent_id } : {}),
              ...(baseWait?.session_id ? { session_id: baseWait.session_id } : {}),
              ...(baseWait?.next_check_at ? { next_check_at: baseWait.next_check_at } : {}),
              condition: waitCondition.trim() || null,
            };
            if (!expiresDirty) {
              if (baseWait?.expires_at) nextWait.expires_at = baseWait.expires_at;
            } else if (expiresCleared || !waitExpiresLocal.trim()) {
              nextWait.expires_at = null;
            } else {
              const parsed = new Date(waitExpiresLocal);
              nextWait.expires_at = Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
            }
            waitPatch = nextWait;
          }
          operations.push({
            op: "update_task",
            node_id: node.id,
            patch: {
              title: title.trim(),
              description,
              result,
              status,
              ...(waitPatch ? { wait: waitPatch } : {}),
            },
          });
          if (target.claim) operations.push({ op: "claim_task", node_id: node.id });
          else if (assignee !== (prior.assignee ? `${prior.assignee.type}:${prior.assignee.id}` : "")) {
            operations.push({ op: "set_assignee", node_id: node.id, assignee: owner });
          }
        } else {
          if ((latest ?? parent)!.mode === "none") {
            operations.push({ op: "update_task", node_id: parent!.id, patch: { mode: "dag" } });
          }
          operations.push({
            op: "add_task",
            client_ref: "new_task",
            container_id: parent!.id,
            title: title.trim(),
            description,
            result,
            status,
            mode,
            assignee: owner,
          });
        }
        saved = await applyTaskGraph(graph.graph_id, {
          base_revision: revision ?? graph.revision,
          request_key: requestKey,
          ...(target.actionConversationId ? { conversation_id: target.actionConversationId } : {}),
          operations,
          change_note: needsReworkReason ? note.trim() : "",
        });
      }
      onSaved(saved.graph_id ?? graph!.graph_id);
    } catch (err) {
      if (err instanceof TaskGraphReadError && err.status === 409) {
        setConflict(true);
        setError(t("tasks.conflict"));
      } else {
        setError(err instanceof Error ? err.message : t("tasks.writeFailed"));
      }
    } finally {
      setBusy(false);
    }
  }

  if (chatStep === "choosing") return <ChatDestination purpose="task" conversations={writable}
    onClose={() => setChatStep("returned")}
    onChoose={id => { chooseChat(id); setChatStep("returned"); }}
  />;

  return (
    <Dialog.Root
      open
      onOpenChange={open => {
        if (!open && !busy) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="tasks-dialog-overlay tasks-edit-overlay" />
        <Dialog.Content className="tasks-edit-dialog" aria-describedby={undefined}>
          <div className="tasks-dialog-heading">
            <div className="tasks-edit-heading-main">
              <Dialog.Title>{heading}</Dialog.Title>
              {graph?.conversation?.title && (
                <p className="tasks-edit-sub">
                  {t("tasks.conversation")} · {graph.conversation.title}
                </p>
              )}
            </div>
            <Dialog.Close className="tasks-button" disabled={busy}>
              {t("tasks.close")}
            </Dialog.Close>
          </div>
          <form className="tasks-edit-form" onSubmit={save}>
            {!graph && (
              <div className="tasks-edit-field">
                <div className="tasks-edit-label-row justify-between">
                  <label htmlFor="task-edit-conversation">{t("tasks.conversation")}</label>
                  <button type="button" className="text-xs font-semibold text-[var(--im-action)]" disabled={busy}
                    onClick={() => setChatStep("choosing")}>{t("firstUse.newChat")}</button>
                </div>
                {conversations.isError && <p role="alert">{t("agents.redesign.sessionsFailed")}
                  <button type="button" className="tasks-button" onClick={() => void conversations.refetch()}>{t("common.retry")}</button>
                </p>}
                <select
                  id="task-edit-conversation"
                  autoFocus={chatStep === "returned"}
                  required
                  value={hasTarget ? conversationId : ""}
                  onChange={e => chooseChat(e.target.value)}
                >
                  <option value="">{t("tasks.chooseConversation")}</option>
                  {writable.map(chat => (
                    <option value={chat.id} key={chat.id}>
                      {chat.title}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <label>
              {t("tasks.title")}
              <input autoFocus={chatStep === "initial"} required value={title} onChange={e => setTitle(e.target.value)} />
            </label>

            <div className={target.claim ? "tasks-edit-field" : "tasks-edit-row"}>
              <label>
                {t("tasks.statusLabel")}
                <select value={status} onChange={e => setStatus(e.target.value as TaskStatus)}>
                  {editableTaskStatuses((latest ?? node)?.status).map(value => (
                    <option value={value} key={value}>
                      {statusLabel(value)}
                    </option>
                  ))}
                </select>
              </label>

              {!target.claim && (
                <div className="tasks-edit-field">
                  <div className="tasks-edit-label-row">
                    <label htmlFor="task-edit-assignee">{t("tasks.assignee")}</label>
                    <span
                      className="tasks-field-help"
                      onMouseEnter={() => setHoveredAssigneeHelp(true)}
                      onMouseLeave={() => setHoveredAssigneeHelp(false)}
                    >
                      <button
                        ref={assigneeHelpBtnRef}
                        type="button"
                        className="tasks-field-help-btn"
                        aria-label={t("tasks.assigneeHelpAria")}
                        aria-expanded={showAssigneeHelp}
                        onClick={() => setPinnedAssigneeHelp(prev => !prev)}
                        onBlur={() => setPinnedAssigneeHelp(false)}
                        onKeyDown={e => {
                          if (e.key === "Escape" && showAssigneeHelp) {
                            e.stopPropagation();
                            setHoveredAssigneeHelp(false);
                            setPinnedAssigneeHelp(false);
                          }
                        }}
                      >
                        ?
                      </button>
                      {showAssigneeHelp && (
                        <AnchoredPortal
                          anchorRef={assigneeHelpBtnRef}
                          placement="below"
                          gap={6}
                          viewportPadding={8}
                          role="tooltip"
                          className="tasks-field-help-tip"
                        >
                          {t("tasks.membersOnly")}
                        </AnchoredPortal>
                      )}
                    </span>
                  </div>
                  <select
                    id="task-edit-assignee"
                    value={assignee}
                    onChange={e => setAssignee(e.target.value)}
                  >
                    <option value="">{t("tasks.unassigned")}</option>
                    {node?.assignee &&
                      assignee === `${node.assignee.type}:${node.assignee.id}` &&
                      !candidates.some(actor => `${actor.type}:${actor.id}` === assignee) && (
                        <option value={assignee}>{actorName(node.assignee)}</option>
                      )}
                    {candidates.map(actor => (
                      <option key={`${actor.type}:${actor.id}`} value={`${actor.type}:${actor.id}`}>
                        {actor.display_name ?? actor.id}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            {!node && (
              <label>
                {t("tasks.structure")}
                <select value={mode} onChange={e => setMode(e.target.value as TaskMode)}>
                  {(["none", "dag", "explore"] as TaskMode[]).map(value => (
                    <option value={value} key={value}>
                      {t(`tasks.mode.${value}`)}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {showWaitingFields && (
              <fieldset className="tasks-edit-wait-box">
                <legend>{t("tasks.wait.sectionTitle")}</legend>
                <label>
                  {t("tasks.wait.reasonLabel")}
                  <input
                    required
                    value={waitReason}
                    placeholder={t("tasks.wait.reasonPlaceholder")}
                    onChange={e => setWaitReason(e.target.value)}
                  />
                </label>
                <label>
                  {t("tasks.wait.conditionLabel")}
                  <input
                    maxLength={300}
                    value={waitCondition}
                    placeholder={t("tasks.wait.conditionPlaceholder")}
                    onChange={e => setWaitCondition(e.target.value)}
                  />
                </label>
                <div className="tasks-edit-field">
                  <label htmlFor="task-edit-wait-expires">{t("tasks.wait.expiresAtLabel")}</label>
                  <div className="tasks-edit-expires-row">
                    <input
                      id="task-edit-wait-expires"
                      type="datetime-local"
                      value={waitExpiresLocal}
                      onChange={e => {
                        setWaitExpiresLocal(e.target.value);
                        setExpiresDirty(true);
                        setExpiresCleared(!e.target.value);
                      }}
                    />
                    {(waitExpiresLocal || (!expiresDirty && Boolean((latest ?? node)?.wait?.expires_at))) && (
                      <button
                        type="button"
                        className="tasks-pill-btn tasks-pill-btn--ghost"
                        onClick={() => {
                          setWaitExpiresLocal("");
                          setExpiresDirty(true);
                          setExpiresCleared(true);
                        }}
                      >
                        {t("tasks.wait.clearExpires")}
                      </button>
                    )}
                  </div>
                </div>
              </fieldset>
            )}

            <label>
              {descriptionLabel}
              <textarea
                rows={3}
                required={status === "proposed"}
                placeholder={t(
                  status === "proposed" ? "tasks.descriptionProposedPlaceholder" : "tasks.descriptionPlaceholder",
                )}
                value={description}
                onChange={e => setDescription(e.target.value)}
              />
            </label>

            {showResultField ? (
              <label>
                {t("tasks.result")}
                <textarea
                  ref={resultRef}
                  rows={3}
                  placeholder={t("tasks.resultPlaceholder")}
                  value={result}
                  onChange={e => setResult(e.target.value)}
                />
              </label>
            ) : (
              <button
                type="button"
                className="tasks-edit-add-btn"
                onClick={() => {
                  setAddingResult(true);
                  requestAnimationFrame(() => resultRef.current?.focus());
                }}
              >
                {t("tasks.addResult")}
              </button>
            )}

            {needsReworkReason && (
              <label>
                {t("tasks.reworkReasonLabel")}
                <input
                  value={note}
                  onChange={e => setNote(e.target.value)}
                  placeholder={t("tasks.reworkPlaceholder")}
                />
              </label>
            )}

            {members.isError && <p role="alert">{t("tasks.readFailed")}</p>}
            {error && (
              <p className="tasks-notice" role="alert">
                {error}
              </p>
            )}
            {conflict && (
              <button className="tasks-button" type="button" disabled={busy} onClick={() => void readLatest()}>
                {t("tasks.readLatest")}
              </button>
            )}
            {latest && (
              <section className="tasks-conflict">
                <h3>{t("tasks.latestRecord")}</h3>
                <p>
                  {latest.title} · {statusLabel(latest.status)} · {actorName(latest.assignee) || t("tasks.unassigned")}
                </p>
                <p>{latest.description}</p>
                <p>{latest.result}</p>
                <small>{t("tasks.draftKept")}</small>
              </section>
            )}
            <button
              className="tasks-button tasks-button--primary tasks-edit-submit"
              disabled={busy || conflict || !hasTarget || !title.trim()}
            >
              {t(latest ? "tasks.retrySave" : "tasks.save")}
            </button>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
