import { Link } from "react-router-dom";
import { useTranslation } from "../../i18n";
import { taskGraphUrl, useTaskActivity } from "./task-graphs-api";
import { useTaskStatusLabel } from "./task-status-badge";
import "./task-graphs.css";

export function GroupTaskPanel({
  conversationId,
  canCreate,
  onClose,
}: {
  conversationId: string;
  canCreate?: boolean;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const statusLabel = useTaskStatusLabel();
  const query = useTaskActivity(conversationId);
  return (
    <aside className="group-task-panel" aria-label={t("shell.tabs.tasks")}>
      <header>
        <h2>{t("shell.tabs.tasks")}</h2>
        <button aria-label={t("tasks.close")} onClick={onClose}>
          ×
        </button>
      </header>
      {canCreate && (
        <Link
          className="tasks-button"
          to={`/tasks?create=root&conversation_id=${encodeURIComponent(conversationId)}`}
        >
          {t("tasks.createRoot")}
        </Link>
      )}
      {query.isPending ? (
        <p role="status">{t("tasks.loading")}</p>
      ) : query.isError && query.data === undefined ? (
        <div role="alert">
          {t("tasks.readFailed")}
          <button onClick={() => void query.refetch()}>{t("tasks.refresh")}</button>
        </div>
      ) : !query.data ? (
        <p>{t("tasks.unavailable")}</p>
      ) : (
        <>
          {query.isError && (
            <div role="status">
              {t("tasks.readFailed")}
              <button onClick={() => void query.refetch()}>{t("tasks.refresh")}</button>
            </div>
          )}
          {query.data.items.length === 0 ? (
            <p>{t("tasks.noGraphsHint")}</p>
          ) : (
            <ul>
              {query.data.items.map(item => (
                <li key={`${item.graph_id}:${item.node_id}`}>
                  <Link
                    to={taskGraphUrl(
                      item.graph_id,
                      item.scope_id ?? item.node_id,
                      item.node_id,
                      conversationId,
                    )}
                  >
                    <strong>{item.title}</strong>
                    <span>{item.root_title}</span>
                    <small>
                      {statusLabel(item.status)} · {new Date(item.updated_at).toLocaleString()}
                    </small>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </aside>
  );
}
