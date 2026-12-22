import type { WorkSessionFields, WorkUsage } from '@nano/product-contracts';

/** Fixed SQLite rows keep JSON columns separate from decoded public values. */
export interface WorkSessionRecord {
  session_id: string; root_agent_id: string; node_id: string; scope: string;
  parent_session_id: string | null; payload: string;
}
export interface WorkEventRecord {
  revision: number; node_id: string; journal_id: string; seq: number; event_id: string;
  root_agent_id: string; session_id: string; turn_id: string | null; type: string;
  observed_at: string; payload: string; canonical_seq?: number | null; identity_sha256?: string | null;
}
export interface WorkTurnRecord {session_id: string; turn_id: string; seq: number; payload: string}
export interface WorkItemRecord {
  session_id: string; turn_id: string; item_id: string; seq: number; kind: string;
  observed_at: string | null; payload: string; revision: number;
}
export type WorkSessionView = Omit<WorkSessionRecord, 'payload'> & Omit<Partial<WorkSessionFields>, 'scope'> & {
  has_work_records?: boolean; runtime?: import('@nano/product-contracts').MainAgentRuntime;
};
export interface WorkTurnData {
  session_id: string; turn_id: string; status: string; usage: WorkUsage | null;
  source_refs: unknown[]; model_id?: string | null; run_id?: string | null;
  origin?: string; trigger?: Record<string, unknown> | null; job_id?: string;
  started_at?: string | null; finished_at?: string | null; elapsed_ms?: number | null; error?: unknown;
  tool_count?: number; model_request_state?: 'none' | 'requested';
  maintenance_stage?: string; maintenance_title?: string;
  node_epoch?: number; last_progress_at?: string;
}
/** Item payloads retain arbitrary original extension fields and tool content. */
export interface WorkItemData {
  seq?: number; text?: string; input?: unknown; output?: unknown; name?: string;
  work_facts?: Array<Record<string, unknown>>;
  [field: string]: unknown;
}
export interface WorkExecutionLink {kind: "child" | "related"; session_id: string; title?: string; turn_id?: string}
export type WorkDetailSource = 'node' | 'im_skeleton';
export interface WorkItemView {
  execution_links?: WorkExecutionLink[];
  execution_links_pending?: true;
  item_id: string;
  seq: number;
  kind: string;
  observed_at: string | null;
  revision: number;
  has_exact_child?: boolean;
  detail_deferred?: true;
  offline_detail_omitted?: true;
  detail_source?: WorkDetailSource;
  payload: WorkItemData;
}
export interface WorkItemsPage {items: WorkItemView[]; next_cursor: string | null; revision?: number; detail_source?: WorkDetailSource}
export interface WorkCatalogFilter {parent?: string; call?: string; agent?: string; historical?: boolean}
export interface WorkCatalogPage {sessions: WorkSessionView[]; next_cursor: string | null; match_mode?: "exact" | "weak"}
export interface WorkTurnView extends WorkTurnData {seq: number; scope: string; items: WorkItemView[]; next_items_cursor: string | null; items_deferred?: boolean; tool_count?: number; has_background_returns?: boolean; background_task_type?: string | null}
export interface WorkFocus {turn: WorkTurnView; newer_turn_id: string | null; older_turn_id: string | null; detail_source?: WorkDetailSource}
export interface WorkTurnsPage {turns: WorkTurnView[]; control_items: WorkItemView[]; next_cursor: string | null; next_turn_id: string | null; detail_source?: WorkDetailSource}
export interface WorkRecordView {
  catalog?: 'separate'; timeline?: 'combined'; worker_records_revision: number; execution_links_revision: number; root_agent_id: string; main_session_id: string | null;
  main_runtime?: import('@nano/product-contracts').MainAgentRuntime;
  main_runtime_display_name?: string;
  native_trajectory_supported?: boolean;
  revision: number;
  detail_source?: WorkDetailSource;
  focus?: {session_id: string; turn_id: string} | null;
  latest_main_usage: (WorkUsage & {session_id: string; turn_id: string; model_id?: string | null}) | null;
  main_execution: string; node_id: string; control_items: WorkItemView[];
  other_executions: WorkSessionView[]; turns: WorkTurnView[]; next_cursor: string | null; next_turn_id: string | null; next_turn_seq?: number | null;
}

export interface WorkView extends Omit<WorkRecordView, 'node_id'> {
  progress?: import('@nano/product-contracts').WorkProgress;
  node_connection_state: 'online' | 'offline';
  record_sync_state: 'current' | 'catching_up' | 'unknown';
  lifecycle_disabled?: boolean;
  lifecycle_stopping?: boolean;
  health?: import('@nano/product-contracts').AgentHealthSummary | null;
}
