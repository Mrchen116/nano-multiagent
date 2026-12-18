import { defineDomain, domainTable, type DomainSpec, type DomainTableSpec } from '@deepseek-ai/dsh-storage-domain';
import { z } from 'zod';
import type { DreamingWorkMetrics, DreamingWorkStage } from '@nano/product-contracts';
import type { StreamProgress, FrozenBatch, CycleTarget } from './memory-sources.js';
import type { DocumentReceipt } from './memory-documents.js';

export interface DreamingPendingTaskContext {
  messageId: string;
  conversationId: string;
  conversationRef?: string;
  timeMs: number;
  text: string;
}

export interface DreamingOwner {
  protocol: 2;
  activationAt: number; streams: Record<string, StreamProgress>; rotation: number;
  integrated: Record<string, string>;
  integratedTaskContextIds?: string[];
  lastAttempt?: number; lastSuccessAutomatic?: number; lastCompletedCycle?: string; lastConsolidatedCycle?: string; retryAt?: number; failures: number;
}
export interface DreamingRun {
  id: string; agentId: string; rootSessionId: string; childSessionId?: string;
  identityRecorded?: boolean;
  stage: DreamingWorkStage; cycleId: string;
  workVersion?: 1;
  workMetrics?: DreamingWorkMetrics;
  mode: 'automatic' | 'manual'; state: 'prepared' | 'running' | 'applying' | 'completed' | 'partial' | 'failed' | 'cancelled';
  at: number; endedAt?: number; generation: number; directory: string; batch: FrozenBatch;
  target: CycleTarget; summaries: TaskSummary[];
  pendingTaskContext?: DreamingPendingTaskContext[];
  readTaskSignals?: {messageId:string;ref?:string;human:boolean}[];
  importLegacy?: boolean;
  receipts: DocumentReceipt[]; summary?: string; error?: string;
}

export const dreamingStageTitles: Record<DreamingRun['stage'], string> = {
  extract: 'Dreaming · 提取任务摘要',
  consolidate: 'Dreaming · 整合长期记忆',
};

export interface TaskSummary {
  agentId: string; sessionId: string; rootSessionId: string; baseline: number; through: number;
  sourceVersion: string; generation: number; path: string; hash: string; noSignal: boolean;
  extractionRunId: string; slug: string;
}
interface DreamingDomain extends DomainSpec { tables: { owners: DomainTableSpec<string, DreamingOwner>; runs: DomainTableSpec<string, DreamingRun>; summaries: DomainTableSpec<string, TaskSummary> } }
/** Only scheduling, provenance and operation metadata live here; Markdown remains authoritative. */
export const dreamingDomain: DreamingDomain = defineDomain({ name: 'nano_dreaming', version: 1, layout: 'per-record', tables: {
  owners: domainTable(z.custom<DreamingOwner>()), runs: domainTable(z.custom<DreamingRun>()), summaries: domainTable(z.custom<TaskSummary>()),
} });
