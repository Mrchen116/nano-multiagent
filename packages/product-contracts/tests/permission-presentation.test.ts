import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  isLegacyPermissionFallbackContent,
  isMachinePlaceholderReason,
  normalizePermissionDecision,
  presentPermissionRequest,
  type PermissionPresentation,
  type PermissionPresentationInput,
} from '../src/index.js';

interface VectorCase {
  name: string;
  input: PermissionPresentationInput;
  expected: {
    zh: PermissionPresentation;
    en: PermissionPresentation;
  };
}

const vectorsPath = resolve(import.meta.dirname, '../../../src/IM/shared/permission-presentation-vectors.json');
const vectors = JSON.parse(readFileSync(vectorsPath, 'utf8')) as { version: number; cases: VectorCase[] };

describe('permission-presentation shared vectors', () => {
  for (const item of vectors.cases) {
    it(`matches zh & en vector: ${item.name}`, () => {
      expect(presentPermissionRequest(item.input, 'zh')).toEqual(item.expected.zh);
      expect(presentPermissionRequest(item.input, 'en')).toEqual(item.expected.en);
    });
  }

  it('recognizes legacy fallback content without hiding ordinary single-thread prose', () => {
    const legacyPerm: PermissionPresentationInput = {
      tool_name: 'write_file',
      question: 'write_file {"kind":"edit","input":{"Path":"/tmp/a.md"}}',
      tool_input: { kind: 'edit', input: { Path: '/tmp/a.md' } },
      status: 'resolved',
      decision: 'timed_out',
    };
    expect(isLegacyPermissionFallbackContent(`${legacyPerm.question}\n\n已超时`, [legacyPerm])).toBe(true);
    expect(isLegacyPermissionFallbackContent('[权限审批 · 已超时] 申请写入文件：/tmp/a.md（未执行）', [legacyPerm])).toBe(true);
    expect(isLegacyPermissionFallbackContent('我来帮你更新配置文件，请先确认以下操作。', [legacyPerm])).toBe(false);
  });

  it('normalizes decision aliases and filters machine placeholders', () => {
    expect(normalizePermissionDecision('allowed-once')).toBe('allow_once');
    expect(normalizePermissionDecision('rejected')).toBe('deny');
    expect(normalizePermissionDecision('timed-out')).toBe('timed_out');
    expect(normalizePermissionDecision('canceled')).toBe('cancelled');
    expect(normalizePermissionDecision('invalidated')).toBe('unavailable');
    expect(isMachinePlaceholderReason('Worker requested permission.')).toBe(true);
    expect(isMachinePlaceholderReason('Permission required for bash')).toBe(true);
    expect(isMachinePlaceholderReason('需要修改发布脚本')).toBe(false);
  });
});
