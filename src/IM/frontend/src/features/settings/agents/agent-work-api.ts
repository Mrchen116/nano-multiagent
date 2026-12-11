import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { isCustomAcpWorkerRuntime, type WorkerRuntime } from "@nano/product-contracts/worker-runtimes";
import { tr } from "./agent-work-text";
import { authFetch } from "../../auth/auth-fetch";
import { readHttpError } from "../../auth/http-error";
import type { WorkRead } from '@nano/product-contracts/im-work-http';
export { workReads, type WorkRead, type WorkItemTarget } from '@nano/product-contracts/im-work-http';
export type { WorkActivity, WorkActivitySession, WorkCatalogPage, WorkDelegationNode, WorkDelegationPage,
  WorkExecutionLink, WorkFocus, WorkItem, WorkItemsPage, WorkSession, WorkTurn, WorkTurnPage, WorkView,
} from '@nano/product-contracts/im-work-http';

interface WorkerSessionFields {scope?:string; runtime?:WorkerRuntime; runtime_display_name?:string | null; has_work_records?:boolean}

export const workerRuntimeNames: Record<string, string> = {
  codex: "Codex",
  claude: "Claude Code",
  antigravity: "Antigravity",
  dsh: "DSH",
};

/** Resolve a human-readable runtime label from snapshot display name, built-in names, or acp:<slug>. */
export function formatWorkerRuntimeName(runtime?: string | null, displayName?: string | null): string {
  const custom = displayName?.trim();
  if (custom) return custom;
  if (!runtime) return "";
  if (workerRuntimeNames[runtime]) return workerRuntimeNames[runtime];
  if (isCustomAcpWorkerRuntime(runtime)) return runtime.slice(4);
  return runtime;
}

export function isExternalCliWorker(runtime?: string): boolean {
  return Boolean(runtime && runtime !== "dsh");
}

export function hasSessionRecords(session: WorkerSessionFields) {
  return session.scope !== "worker" || session.has_work_records === true;
}

export class WorkRequestError extends Error {
  constructor(readonly status: number, message = `${tr("工作记录读取失败")} (${status})`) {
    super(message);
  }
}

export class AgentExecutionDeletedError extends WorkRequestError {
  constructor() { super(410, tr("执行记录已删除")); }
}

export const workAccessLost = (error: unknown) =>
  error instanceof WorkRequestError && [401, 403, 404, 409, 410].includes(error.status);

/** Re-read an open view even when its first, pre-confirmation response is still in flight. */
export async function refreshReadyWork(client: QueryClient, queryKey: QueryKey) {
  const filter = {queryKey, type: "active" as const};
  await client.cancelQueries(filter);
  await client.refetchQueries(filter);
}

export async function workRequest<T>(request: WorkRead<T>, signal?: AbortSignal): Promise<T> {
  const response = await authFetch(request.path, {...request.init,signal});
  if (response.status === 410) {
    const error = await readHttpError(response);
    if (error.code === "agent_execution_deleted" || error.detail === "agent_execution_deleted") throw new AgentExecutionDeletedError();
  }
  if (!response.ok) throw new WorkRequestError(response.status);
  return request.decode(await response.json());
}
