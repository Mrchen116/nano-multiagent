import { describe, expect, it } from 'vitest';
import {
  DEFAULT_INLINE_EMOJIS,
  DEFAULT_STICKERS,
  DEFAULT_STICKER_PACK_ID,
  extractInlineEmojis,
  findAtomicEmojiRangeBeforeCaret,
  findInlineEmojiById,
  findInlineEmojiByToken,
  findSticker,
  formatInlineEmojiNoteForAgent,
  formatStickerForAgent,
  formatStickerPreview,
  isStandaloneInlineEmojiMessage,
  localizeInlineEmojiPreview,
  matchesEmojiQuery,
  parseInlineEmojiSegments,
  projectChatReplyContext,
  projectInlineEmojisForAgent,
  projectStickerForAgent,
  stickerSearchText,
} from '../src/index.js';

describe('default-emojis catalog & parser', () => {
  it('provides 64 unique inline emojis and 24 unique Crewden Buddy stickers', () => {
    expect(DEFAULT_INLINE_EMOJIS).toHaveLength(64);
    expect(DEFAULT_STICKERS).toHaveLength(24);
    expect(new Set(DEFAULT_INLINE_EMOJIS.map(e => e.id)).size).toBe(64);
    expect(new Set(DEFAULT_INLINE_EMOJIS.map(e => e.token_zh)).size).toBe(64);
    expect(new Set(DEFAULT_INLINE_EMOJIS.map(e => e.shortcode)).size).toBe(64);
    expect(new Set(DEFAULT_STICKERS.map(s => s.id)).size).toBe(24);
    for (const sticker of DEFAULT_STICKERS) {
      expect(sticker.pack_id).toBe(DEFAULT_STICKER_PACK_ID);
      expect(findSticker(sticker.pack_id, sticker.id)).toEqual(sticker);
    }
    expect(findInlineEmojiByToken('[吃瓜]')?.id).toBe('watermelon');
    expect(findInlineEmojiByToken(':cheers:')?.id).toBe('cheers');
    expect(findInlineEmojiByToken('[发财]')?.id).toBe('fortune');
    expect(findSticker(DEFAULT_STICKER_PACK_ID, 'overtime')?.label_zh).toBe('加班中');
    expect(findSticker(DEFAULT_STICKER_PACK_ID, 'pro_respect')?.label_en).toBe('Total pro!');
  });

  it('parses Chinese bracket tokens and English shortcodes into identical canonical emojis', () => {
    const zh = parseInlineEmojiSegments('好的 [收到] 辛苦了 [抱拳]');
    expect(zh).toEqual([
      { kind: 'text', text: '好的 ' },
      { kind: 'emoji', emoji: findInlineEmojiById('roger')!, raw: '[收到]' },
      { kind: 'text', text: ' 辛苦了 ' },
      { kind: 'emoji', emoji: findInlineEmojiById('thanks')!, raw: '[抱拳]' },
    ]);

    const en = parseInlineEmojiSegments('Great :roger: thanks :thanks:!');
    expect(en.filter(s => s.kind === 'emoji').map(s => (s.kind === 'emoji' ? s.emoji.id : ''))).toEqual([
      'roger',
      'thanks',
    ]);
    expect(findInlineEmojiByToken('[狗头]')?.id).toBe('doge');
    expect(findInlineEmojiByToken(':doge:')?.id).toBe('doge');
  });

  it('never alters code blocks, inline code, markdown links, URLs, or engineering log brackets', () => {
    const samples = [
      '`[微笑]` and `:smile:`',
      '```\n[收到] :roger:\n```',
      '[微笑](https://example.com)',
      '[OK] build passed [TODO] fix [DONE] +1',
      'https://example.com:smile:/test foo:smile:bar 12:30:00',
    ];
    for (const sample of samples) {
      const segments = parseInlineEmojiSegments(sample);
      expect(segments.every(s => s.kind === 'text')).toBe(true);
      expect(segments.map(s => (s.kind === 'text' ? s.text : '')).join('')).toBe(sample);
    }
  });

  it('detects 1-3 standalone inline emojis for enlarged rendering', () => {
    expect(isStandaloneInlineEmojiMessage('[撒花]')).toBe(true);
    expect(isStandaloneInlineEmojiMessage(' [微笑] :thumbs_up: [收到] ')).toBe(true);
    expect(isStandaloneInlineEmojiMessage('[微笑][微笑][微笑][微笑]')).toBe(false);
    expect(isStandaloneInlineEmojiMessage('太棒了 [撒花]')).toBe(false);
    expect(isStandaloneInlineEmojiMessage('   ')).toBe(false);
  });

  it('finds atomic inline emoji token range before caret for single-key backspace', () => {
    expect(findAtomicEmojiRangeBeforeCaret('你好[微笑]', 6)).toEqual({
      start: 2,
      end: 6,
      emoji: findInlineEmojiById('smile'),
    });
    expect(findAtomicEmojiRangeBeforeCaret('hi :facepalm: next', 13)).toEqual({
      start: 3,
      end: 13,
      emoji: findInlineEmojiById('facepalm'),
    });
    expect(findAtomicEmojiRangeBeforeCaret('你好[不是表情]', 8)).toBeNull();
  });

  it('formats localized previews and concise Agent semantic projections', () => {
    const sticker = { pack_id: DEFAULT_STICKER_PACK_ID, sticker_id: 'slacking' };
    expect(formatStickerPreview(sticker, 'zh-CN')).toBe('[贴纸: 摸鱼中]');
    expect(formatStickerPreview(sticker, 'en')).toBe('[Sticker: Taking five]');
    expect(formatStickerForAgent(sticker)).toContain('摸鱼中');
    expect(formatStickerForAgent(sticker)).toContain('Taking five');
    expect(projectStickerForAgent(sticker)).toMatchObject({
      type: 'sticker',
      pack_id: DEFAULT_STICKER_PACK_ID,
      sticker_id: 'slacking',
    });
    expect(stickerSearchText(sticker)).toContain('摸鱼');
    expect(stickerSearchText(sticker)).toContain('slacking');

    expect(localizeInlineEmojiPreview('Nice :roger:!', 'zh')).toBe('Nice [收到]!');
    expect(localizeInlineEmojiPreview('好的 [收到]!', 'en')).toBe('好的 [Got It]!');

    expect(extractInlineEmojis('行吧 [狗头][狗头] :coffee:').map(x => x.emoji.id)).toEqual(['doge', 'coffee']);
    expect(formatInlineEmojiNoteForAgent('普通消息没有表情')).toBeNull();
    expect(formatInlineEmojiNoteForAgent('行吧 [狗头]')).toContain('sarcasm');
    expect(projectInlineEmojisForAgent('行吧 [狗头]')).toHaveLength(1);

    expect(matchesEmojiQuery(findInlineEmojiById('slacking')!, 'moyu')).toBe(true);
    expect(matchesEmojiQuery(findSticker(DEFAULT_STICKER_PACK_ID, 'coffee_break')!, 'coffee')).toBe(true);
  });

  it('projects quoted sticker replies cleanly in projectChatReplyContext', () => {
    const projected = projectChatReplyContext({
      message_id: 'msg-1',
      sender: { type: 'user', id: 'u1', user_id: 'u1', display_name: 'Alice', is_stale: null },
      content: '',
      attachments: [],
      sticker: { pack_id: DEFAULT_STICKER_PACK_ID, sticker_id: 'got_it' },
    });
    expect(projected.sticker_text).toContain('收到！');
    expect(projected.text).toBeUndefined();
  });
});
