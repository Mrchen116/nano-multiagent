import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { hasSessionRecords, workCatalogPath, workRequest, workSessionPath, type WorkCatalogPage, type WorkSession, type WorkTurnPage } from "./agent-work-api";
import { tr } from "./agent-work-text";

export function BackgroundWorkLink({agentId, parent, childId, target, sessions, lookup, revision, onChild}: {
  agentId: string; parent: string; childId: string; target: string; sessions: WorkSession[];
  lookup: boolean; revision: number; onChild(id: string): void;
}) {
  const matches = sessions.filter(s => hasSessionRecords(s) && (childId ? s.session_id === childId
    : target && s.parent_session_id === parent && s.child_agent_id === target));
  const [checkedAt, setCheckedAt] = useState(revision);
  const result = useQuery({
    queryKey: ["work-background-source", agentId, parent, childId, target, checkedAt],
    enabled: lookup && !matches.length && Boolean(childId || target),
    queryFn: async ({signal}) => {
      let source: Pick<WorkSession, "session_id" | "description" | "title"> = {session_id: childId};
      if (!childId) {
        const page = await workRequest<WorkCatalogPage>(workCatalogPath(agentId, {parent_session_id: parent, child_agent_id: target}), signal);
        if (page.sessions.length !== 1 || page.next_cursor) return null;
        source = page.sessions[0];
      }
      const path = workSessionPath(agentId, source.session_id);
      const page = await workRequest<WorkTurnPage>(`${path}/turns?view=summary&catalog=separate&limit=1`, signal);
      return page.turns.length ? source : null;
    },
  });
  useEffect(() => {
    if (lookup && (childId || target) && !matches.length && !result.data && checkedAt !== revision) setCheckedAt(revision);
  }, [lookup, childId, target, matches.length, result.data, checkedAt, revision]);
  const source = matches.length === 1 ? matches[0] : result.data;
  return source ? <WorkLink id={source.session_id} description={source.description || source.title}
    label="查看关联执行" onChild={onChild} /> : null;
}

export function WorkLink({id, turnId, description, label, onChild, origin}: {
  id: string; turnId?: string; description?: string; label: string; onChild(id: string, turnId?: string): void; origin?: string;
}) {
  return <button id={`work-child-${JSON.stringify([origin, id, turnId])}`} type="button" className="im-work-child-link" onClick={() => onChild(id, turnId)}>
    {tr(label)}{description && ` · ${description}`}
  </button>;
}
