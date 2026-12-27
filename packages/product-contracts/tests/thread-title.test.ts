import { describe, expect, it } from 'vitest';
import {
  THREAD_TITLE_AUTO_MAX_GRAPHEMES,
  THREAD_TITLE_FALLBACK_MAX_GRAPHEMES,
  THREAD_TITLE_MANUAL_MAX_GRAPHEMES,
  deriveRootFallbackTitle,
  limitThreadTitleExcerpt,
  parseGeneratedThreadTitleResponse,
  sanitizeGeneratedThreadTitle,
  validateManualThreadTitle,
} from '../src/thread-title.js';

describe('thread-title contract helpers', () => {
  describe('validateManualThreadTitle', () => {
    it('trims and normalizes internal spaces for valid single-line titles', () => {
      expect(validateManualThreadTitle('  周五上线前   必查项  ')).toBe('周五上线前 必查项');
      expect(validateManualThreadTitle('a'.repeat(THREAD_TITLE_MANUAL_MAX_GRAPHEMES))).toBe(
        'a'.repeat(THREAD_TITLE_MANUAL_MAX_GRAPHEMES),
      );
    });

    it('rejects blank, multiline, control characters, and overly long inputs', () => {
      expect(validateManualThreadTitle('')).toBeNull();
      expect(validateManualThreadTitle('   \t  ')).toBeNull();
      expect(validateManualThreadTitle('line1\nline2')).toBeNull();
      expect(validateManualThreadTitle('line1\rline2')).toBeNull();
      expect(validateManualThreadTitle('line1\u2028line2')).toBeNull();
      expect(validateManualThreadTitle('a'.repeat(THREAD_TITLE_MANUAL_MAX_GRAPHEMES + 1))).toBeNull();
      expect(validateManualThreadTitle(null)).toBeNull();
    });
  });

  describe('sanitizeGeneratedThreadTitle', () => {
    it('strips wrapping quotes, boilerplate prefixes, and trailing punctuation', () => {
      expect(sanitizeGeneratedThreadTitle('标题：「排查登录 502 超时」。')).toBe('排查登录 502 超时');
      expect(sanitizeGeneratedThreadTitle('Title: "Fix iOS reconnect crash!"')).toBe('Fix iOS reconnect crash');
      expect(sanitizeGeneratedThreadTitle('《重构通知聚焦抑制》')).toBe('重构通知聚焦抑制');
      expect(sanitizeGeneratedThreadTitle('<think>reasoning here</think>\n**登录 502 排查**')).toBe('登录 502 排查');
      expect(sanitizeGeneratedThreadTitle('<think>unclosed')).toBeNull();
      expect(sanitizeGeneratedThreadTitle('title')).toBeNull();
      expect(sanitizeGeneratedThreadTitle('新话题')).toBeNull();
    });

    it('parses JSON { title, needsRefinement } responses and falls back to plain text', () => {
      expect(
        parseGeneratedThreadTitleResponse('<think>hmm</think>\n```json\n{"title":"排查连接池泄漏","needsRefinement":true}\n```'),
      ).toEqual({ title: '排查连接池泄漏', needsRefinement: true });
      expect(parseGeneratedThreadTitleResponse('「登录 502 超时排查」')).toEqual({
        title: '登录 502 超时排查',
        needsRefinement: false,
      });
      expect(parseGeneratedThreadTitleResponse('{"error":"insufficient context"}')).toBeNull();
    });

    it('preserves head and tail with surrogate safety in limitThreadTitleExcerpt', () => {
      const longMsg = `Investigate Android pairing. ${'log line '.repeat(80)} Preserve iOS pairing 🚀 flow.`;
      const limited = limitThreadTitleExcerpt(longMsg, 120);
      expect(limited.length).toBeLessThanOrEqual(120);
      expect(limited).toContain('Investigate Android pairing');
      expect(limited).toContain('[Content truncated]');
      expect(limited).toContain('Preserve iOS pairing');
      expect(() => JSON.stringify(limited)).not.toThrow();
    });

    it('preserves full English titles up to 60 graphemes, caps slightly longer ones, and rejects runaway output', () => {
      const enTitle = 'OAuth Refresh Token Invalidation on Network Switch';
      expect(sanitizeGeneratedThreadTitle(enTitle)).toBe(enTitle);

      const longTitle = '这是一个稍微超过六十个字素上限但语义仍然完整的单一话题标题测试字符串用来验证字素边界安全截断能力不会被错误拆开而且一定会触发省略号';
      const cleaned = sanitizeGeneratedThreadTitle(longTitle);
      expect(cleaned).not.toBeNull();
      expect([...cleaned!].length).toBeLessThanOrEqual(THREAD_TITLE_AUTO_MAX_GRAPHEMES);
      expect(cleaned!.endsWith('…')).toBe(true);

      expect(sanitizeGeneratedThreadTitle('line1\nline2\nline3\nline4')).toBeNull();
      expect(sanitizeGeneratedThreadTitle('。。。！？')).toBeNull();
      expect(sanitizeGeneratedThreadTitle('x'.repeat(105))).toBeNull();
    });
  });

  describe('deriveRootFallbackTitle', () => {
    it('cleans markdown syntax and skips bare code fences', () => {
      expect(
        deriveRootFallbackTitle({
          content: '```\nconst x = 1\n```\n## **排查** [登录超时](https://example.com) 问题\n第二行',
        }),
      ).toBe('const x = 1');
      expect(
        deriveRootFallbackTitle({
          content: '## **排查** [登录超时](https://example.com) 问题\n第二行',
        }),
      ).toBe('排查 登录超时 问题');
      expect(deriveRootFallbackTitle({ content: '> - [x] 完成数据库迁移\n更多说明' })).toBe('完成数据库迁移');
      expect(deriveRootFallbackTitle({ content: 'SqliteError (SQLITE_BUSY) _urgent_' })).toBe(
        'SqliteError (SQLITE_BUSY) urgent',
      );
    });

    it('resolves mention XML and strips redundant leading mentions when substantive text follows', () => {
      const mentionNames = new Map([['u_agent', 'Nano']]);
      expect(
        deriveRootFallbackTitle({
          content: '<mention type="user" target_id="u_agent" /> 帮我排查下 502 错误',
          mentionNames,
        }),
      ).toBe('排查下 502 错误');
      expect(
        deriveRootFallbackTitle({
          content: 'Can you please check https://github.com/org/repo/pull/999 auth timeout',
          mentionNames,
        }),
      ).toBe('check auth timeout');
      expect(
        deriveRootFallbackTitle({
          content: 'https://github.com/org/repo/pull/999',
          mentionNames,
        }),
      ).toBe('https://github.com/org/repo/pull/999');
      expect(
        deriveRootFallbackTitle({
          content: '<mention type="user" target_id="u_agent" />',
          mentionNames,
        }),
      ).toBe('@Nano');
    });

    it('produces localized readable labels for media, sticker, interactive card, and annotations', () => {
      expect(
        deriveRootFallbackTitle({
          content: '',
          attachments: [{ content_type: 'image/png', file_name: 'shot.png' }],
          locale: 'zh',
        }),
      ).toBe('[图片]');
      expect(
        deriveRootFallbackTitle({
          content: '',
          attachments: [{ content_type: 'image/png', file_name: 'shot.png' }],
          locale: 'en',
        }),
      ).toBe('[Image]');
      expect(
        deriveRootFallbackTitle({
          content: '',
          attachments: [{ content_type: 'video/mp4', file_name: 'demo.mp4' }],
          locale: 'en',
        }),
      ).toBe('[Video]');
      expect(
        deriveRootFallbackTitle({
          content: '',
          attachments: [{ content_type: 'application/pdf', file_name: 'Q3-report.pdf' }],
          locale: 'zh',
        }),
      ).toBe('Q3-report.pdf');
      expect(
        deriveRootFallbackTitle({
          content: '',
          interactive: { format: 'openui', source: 'Card()' },
          locale: 'zh',
        }),
      ).toBe('[交互卡片]');
      expect(
        deriveRootFallbackTitle({
          content: '',
          attachment_annotation: { file_name: 'spec.md', comment: '这里需要补充边界情况' },
        }),
      ).toBe('这里需要补充边界情况');
      expect(deriveRootFallbackTitle({ content: '   ' })).toBe('');
    });

    it('truncates long fallback lines safely at grapheme cap', () => {
      const result = deriveRootFallbackTitle({ content: '测'.repeat(60) });
      expect([...result].length).toBe(THREAD_TITLE_FALLBACK_MAX_GRAPHEMES);
      expect(result.endsWith('…')).toBe(true);
    });
  });
});
