import { expect, test } from 'vitest';
import { WORK_SYNC_ERRORS } from '@nano/product-contracts';
import { classifyWorkSyncError } from '../src/work-sync.js';

test('only declared status/detail pairs enable event recovery', () => {
  const groups = [
    [400, 'quarantine', ['invalid_event', 'invalid_scope']],
    [400, 'shrink', ['invalid_sequence', 'invalid_arguments']],
    [400, 'pause', ['invalid_work_redactions', 'invalid_journal', 'invalid_work_progress',
      'invalid_part', 'part_hash_mismatch', 'event_hash_mismatch']],
    [401, 'retry', ['invalid_runtime_token']],
    [403, 'retry', ['node_not_registered']],
    [403, 'forbidden', ['scope_not_allowed']],
    [404, 'retry', ['scope_not_allowed']],
    [409, 'pause', ['event_identity_conflict', 'part_identity_conflict', 'invalid_worker_parent',
      'session_identity_conflict', 'retired_main_session', 'main_session_conflict', 'work_redaction_required']],
    [413, 'pause', ['event_too_large']],
    [429, 'retry', ['work_sync_busy', 'work_sync_quota']],
  ] as const;
  const declared = Object.entries(WORK_SYNC_ERRORS).flatMap(([status, codes]) => codes.map(code => [Number(status), code]));
  const expected = groups.flatMap(([status, , codes]) => codes.map(code => [status, code]));
  expect(declared.sort()).toEqual(expected.sort());
  for (const [status, action, codes] of groups) {
    for (const code of codes) {
      expect(classifyWorkSyncError(status, code)).toBe(action);
    }
  }
});

test('mismatches and unknown details retain status-based pause or retry without quarantine', () => {
  for (const status of [400, 401, 403, 409, 413, 429, 503]) {
    for (const detail of ['future_error', '__proto__', 'constructor', 'scope_not_allowed', 'invalid_scope']) {
      if ((status === 403 && detail === 'scope_not_allowed') || (status === 400 && detail === 'invalid_scope')) continue;
      expect(classifyWorkSyncError(status, detail)).toBe([400, 409, 413].includes(status) ? 'pause' : 'retry');
    }
  }
});
