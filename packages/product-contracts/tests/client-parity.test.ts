import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  computeConversationUnreadSegments,
  selectUnreadThreadJumpTarget,
  type UnreadBadgeConversationInput,
} from '../src/client-parity.js';

interface ParityFixture {
  unread_segments_cases: Array<{
    id: string;
    input: UnreadBadgeConversationInput;
    expected: { main: number; threads: number };
  }>;
  jump_target_cases: Array<{
    id: string;
    unread_thread_ids: string[];
    loaded_root_ids: string[];
    visible_root_ids: string[];
    expected: {
      direction: 'above' | 'below';
      target_root_id: string;
      total_unread_threads: number;
    } | null;
  }>;
}

const fixture = JSON.parse(
  readFileSync(resolve(import.meta.dirname, '../../../src/IM/shared/thread-unread-parity-cases.json'), 'utf8'),
) as ParityFixture;

describe('thread unread client parity', () => {
  it('computes conversation unread segments across all shared vectors', () => {
    for (const testCase of fixture.unread_segments_cases) {
      expect(computeConversationUnreadSegments(testCase.input), testCase.id).toEqual(testCase.expected);
    }
  });

  it('selects off-screen unread thread jump targets across all shared vectors', () => {
    for (const testCase of fixture.jump_target_cases) {
      const actual = selectUnreadThreadJumpTarget({
        unreadThreads: testCase.unread_thread_ids.map((root_message_id) => ({ root_message_id })),
        loadedRootIds: testCase.loaded_root_ids,
        visibleRootIds: new Set(testCase.visible_root_ids),
      });
      if (testCase.expected === null) {
        expect(actual, testCase.id).toBeNull();
      } else {
        expect(actual, testCase.id).toEqual({
          direction: testCase.expected.direction,
          targetRootId: testCase.expected.target_root_id,
          totalUnreadThreads: testCase.expected.total_unread_threads,
        });
      }
    }
  });
});
