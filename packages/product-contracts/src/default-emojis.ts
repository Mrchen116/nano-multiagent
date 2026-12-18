import { z } from 'zod';

/** Official built-in Crewden sticker pack identifier. */
export const DEFAULT_STICKER_PACK_ID = 'crewden-buddies' as const;

export const DEFAULT_STICKER_PACK_META = {
  id: DEFAULT_STICKER_PACK_ID,
  name_zh: 'Crewden 团子',
  name_en: 'Crewden Buddies',
} as const;

/** Structured sticker payload carried by human-authored sticker messages. */
export const messageStickerSchema = z.object({
  pack_id: z.string().min(1),
  sticker_id: z.string().min(1),
});

export type MessageSticker = z.output<typeof messageStickerSchema>;

export type DefaultInlineEmojiCategory = 'emotion' | 'work';

export interface DefaultInlineEmoji {
  readonly id: string;
  readonly token_zh: string;
  readonly shortcode: string;
  readonly label_zh: string;
  readonly label_en: string;
  readonly category: DefaultInlineEmojiCategory;
  readonly keywords: readonly string[];
  readonly meaning_for_agent: string;
}

export interface DefaultSticker {
  readonly pack_id: typeof DEFAULT_STICKER_PACK_ID;
  readonly id: string;
  readonly label_zh: string;
  readonly label_en: string;
  readonly keywords: readonly string[];
  readonly meaning_for_agent: string;
}

/** Canonical 64 Crewden built-in inline emojis (36 daily emotions + 28 work, gesture & life symbols). */
export const DEFAULT_INLINE_EMOJIS: readonly DefaultInlineEmoji[] = [
  // ── Emotion & Daily (36) ──────────────────────────────────────────────────
  {
    id: 'smile',
    token_zh: '[微笑]',
    shortcode: ':smile:',
    label_zh: '微笑',
    label_en: 'Smile',
    category: 'emotion',
    keywords: ['微笑', '开心', '笑', 'weixiao', 'smile', 'happy'],
    meaning_for_agent: 'Warm, friendly smile',
  },
  {
    id: 'grin',
    token_zh: '[大笑]',
    shortcode: ':grin:',
    label_zh: '大笑',
    label_en: 'Big Laugh',
    category: 'emotion',
    keywords: ['大笑', '哈哈', '开心', 'daxiao', 'haha', 'laugh', 'grin'],
    meaning_for_agent: 'Laughing happily / amused',
  },
  {
    id: 'joy',
    token_zh: '[破涕为笑]',
    shortcode: ':joy:',
    label_zh: '破涕为笑',
    label_en: 'Tears of Joy',
    category: 'emotion',
    keywords: ['破涕为笑', '笑哭', '哈哈', 'xiaoku', 'joy', 'lol', 'funny'],
    meaning_for_agent: 'Laughing so hard with tears of joy / finding something hilarious',
  },
  {
    id: 'chuckle',
    token_zh: '[偷笑]',
    shortcode: ':chuckle:',
    label_zh: '偷笑',
    label_en: 'Chuckle',
    category: 'emotion',
    keywords: ['偷笑', '坏笑', '嘻嘻', 'touxiao', 'chuckle', 'giggle', 'hehe'],
    meaning_for_agent: 'Playful chuckle or cheeky amusement',
  },
  {
    id: 'doge',
    token_zh: '[狗头]',
    shortcode: ':doge:',
    label_zh: '狗头',
    label_en: 'Doge',
    category: 'emotion',
    keywords: ['狗头', '保命', '开玩笑', '反话', 'goutou', 'doge', 'joke', 'sarcasm'],
    meaning_for_agent: 'Playful joking or light sarcasm (not meant literally or seriously)',
  },
  {
    id: 'facepalm',
    token_zh: '[捂脸]',
    shortcode: ':facepalm:',
    label_zh: '捂脸',
    label_en: 'Facepalm',
    category: 'emotion',
    keywords: ['捂脸', '无奈', '尴尬', '笑哭', 'wulian', 'facepalm', 'oops', 'embarrassed'],
    meaning_for_agent: 'Helpless amusement, mild embarrassment, or facepalm',
  },
  {
    id: 'thinking',
    token_zh: '[思考]',
    shortcode: ':thinking:',
    label_zh: '思考',
    label_en: 'Thinking',
    category: 'emotion',
    keywords: ['思考', '想想', '琢磨', 'sikao', 'thinking', 'hmm', 'ponder'],
    meaning_for_agent: 'Thinking carefully or considering options',
  },
  {
    id: 'confused',
    token_zh: '[疑惑]',
    shortcode: ':confused:',
    label_zh: '疑惑',
    label_en: 'Confused',
    category: 'emotion',
    keywords: ['疑惑', '问号', '不懂', 'yihuo', 'confused', 'question', 'huh'],
    meaning_for_agent: 'Puzzled, uncertain, or asking for clarification',
  },
  {
    id: 'surprised',
    token_zh: '[惊讶]',
    shortcode: ':surprised:',
    label_zh: '惊讶',
    label_en: 'Surprised',
    category: 'emotion',
    keywords: ['惊讶', '震惊', '哇', 'jingya', 'surprised', 'wow', 'shocked'],
    meaning_for_agent: 'Surprised or amazed',
  },
  {
    id: 'sweat',
    token_zh: '[流汗]',
    shortcode: ':sweat:',
    label_zh: '流汗',
    label_en: 'Awkward Sweat',
    category: 'emotion',
    keywords: ['流汗', '汗', '擦汗', '尴尬', 'liuhan', 'sweat', 'awkward', 'nervous'],
    meaning_for_agent: 'Slightly awkward, nervous, or relieved sweat',
  },
  {
    id: 'cracked',
    token_zh: '[裂开]',
    shortcode: ':cracked:',
    label_zh: '裂开',
    label_en: 'Mind Blown',
    category: 'emotion',
    keywords: ['裂开', '崩溃', '麻了', 'liekai', 'cracked', 'overwhelmed', 'stunned'],
    meaning_for_agent: 'Playfully stunned, overwhelmed, or exasperated',
  },
  {
    id: 'pout',
    token_zh: '[委屈]',
    shortcode: ':pout:',
    label_zh: '委屈',
    label_en: 'Pout',
    category: 'emotion',
    keywords: ['委屈', '可怜', '哭', 'weiqu', 'pout', 'sad', 'teary'],
    meaning_for_agent: 'Playfully pouting, feeling wronged, or asking for sympathy',
  },
  {
    id: 'blush',
    token_zh: '[害羞]',
    shortcode: ':blush:',
    label_zh: '害羞',
    label_en: 'Blush',
    category: 'emotion',
    keywords: ['害羞', '脸红', '不好意思', 'haixiu', 'blush', 'shy'],
    meaning_for_agent: 'Shy, flattered, or pleasantly bashful',
  },
  {
    id: 'cool',
    token_zh: '[酷]',
    shortcode: ':cool:',
    label_zh: '酷',
    label_en: 'Cool',
    category: 'emotion',
    keywords: ['酷', '墨镜', '帅', 'ku', 'cool', 'sunglasses', 'smooth'],
    meaning_for_agent: 'Confident, impressed, or cool',
  },
  {
    id: 'star_eyes',
    token_zh: '[星星眼]',
    shortcode: ':star_eyes:',
    label_zh: '星星眼',
    label_en: 'Star-Struck',
    category: 'emotion',
    keywords: ['星星眼', '崇拜', '期待', 'xingxingyan', 'star', 'excited', 'amazed'],
    meaning_for_agent: 'Excited, admiring, or eagerly looking forward to something',
  },
  {
    id: 'sleepy',
    token_zh: '[困]',
    shortcode: ':sleepy:',
    label_zh: '困',
    label_en: 'Sleepy',
    category: 'emotion',
    keywords: ['困', '犯困', '累', '睡觉', 'kun', 'sleepy', 'tired', 'zzz'],
    meaning_for_agent: 'Tired, sleepy, or ready to rest',
  },
  {
    id: 'sigh',
    token_zh: '[叹气]',
    shortcode: ':sigh:',
    label_zh: '叹气',
    label_en: 'Sigh',
    category: 'emotion',
    keywords: ['叹气', '唉', '累了', 'tanqi', 'sigh', 'phew', 'exhale'],
    meaning_for_agent: 'Sighing from tiredness, resignation, or relief',
  },
  {
    id: 'peek',
    token_zh: '[暗中观察]',
    shortcode: ':peek:',
    label_zh: '暗中观察',
    label_en: 'Peeking',
    category: 'emotion',
    keywords: ['暗中观察', '偷看', '盯', 'anzhongguancha', 'peek', 'watching', 'curious'],
    meaning_for_agent: 'Quietly watching, peeking in, or checking progress curiously',
  },
  {
    id: 'cry',
    token_zh: '[大哭]',
    shortcode: ':cry:',
    label_zh: '大哭',
    label_en: 'Cry',
    category: 'emotion',
    keywords: ['大哭', '哭', '泪流满面', '呜呜', 'daku', 'cry', 'sob', 'tears'],
    meaning_for_agent: 'Crying dramatically or expressing sadness / playful distress',
  },
  {
    id: 'happy_squint',
    token_zh: '[笑眯眯]',
    shortcode: ':happy_squint:',
    label_zh: '笑眯眯',
    label_en: 'Beaming',
    category: 'emotion',
    keywords: ['笑眯眯', '开心', '眯眼笑', '满足', 'xiaomimi', 'beaming', 'bliss', 'happy'],
    meaning_for_agent: 'Warmly beaming with closed happy eyes, content and pleased',
  },
  {
    id: 'wink',
    token_zh: '[调皮]',
    shortcode: ':wink:',
    label_zh: '调皮',
    label_en: 'Playful Wink',
    category: 'emotion',
    keywords: ['调皮', '眨眼', '吐舌', '俏皮', 'tiaopi', 'wink', 'playful', 'cheeky'],
    meaning_for_agent: 'Playful wink with cheeky, lighthearted humor',
  },
  {
    id: 'smug',
    token_zh: '[得意]',
    shortcode: ':smug:',
    label_zh: '得意',
    label_en: 'Smug',
    category: 'emotion',
    keywords: ['得意', '傲娇', '厉害吧', '骄傲', 'deyi', 'smug', 'proud', 'smirk'],
    meaning_for_agent: 'Playfully proud, smug, or satisfied with an accomplishment',
  },
  {
    id: 'eyeroll',
    token_zh: '[翻白眼]',
    shortcode: ':eyeroll:',
    label_zh: '翻白眼',
    label_en: 'Eye Roll',
    category: 'emotion',
    keywords: ['翻白眼', '白眼', '无语', '嫌弃', 'fanbaiyan', 'eyeroll', 'unimpressed', 'speechless'],
    meaning_for_agent: 'Playfully unimpressed, exasperated, or rolling eyes',
  },
  {
    id: 'blank',
    token_zh: '[发呆]',
    shortcode: ':blank:',
    label_zh: '发呆',
    label_en: 'Blank Stare',
    category: 'emotion',
    keywords: ['发呆', '呆滞', '放空', '懵', 'fadai', 'blank', 'zone out', 'stare'],
    meaning_for_agent: 'Zoning out, momentarily blank, or silently processing',
  },
  {
    id: 'petrified',
    token_zh: '[石化]',
    shortcode: ':petrified:',
    label_zh: '石化',
    label_en: 'Petrified',
    category: 'emotion',
    keywords: ['石化', '呆住', '震惊', '僵住', 'shihua', 'petrified', 'frozen', 'stunned'],
    meaning_for_agent: 'Frozen in comical disbelief or shock',
  },
  {
    id: 'angry',
    token_zh: '[发怒]',
    shortcode: ':angry:',
    label_zh: '发怒',
    label_en: 'Angry',
    category: 'emotion',
    keywords: ['发怒', '生气', '愤怒', '气死', 'fanu', 'shengqi', 'angry', 'mad', 'grumpy'],
    meaning_for_agent: 'Annoyed, frustrated, or expressing anger',
  },
  {
    id: 'shush',
    token_zh: '[闭嘴]',
    shortcode: ':shush:',
    label_zh: '闭嘴',
    label_en: 'Hush',
    category: 'emotion',
    keywords: ['闭嘴', '嘘', '保密', '静音', 'bizui', 'xu', 'shush', 'quiet', 'secret'],
    meaning_for_agent: 'Signaling hush, keeping a secret, or staying quiet',
  },
  {
    id: 'watermelon',
    token_zh: '[吃瓜]',
    shortcode: ':watermelon:',
    label_zh: '吃瓜',
    label_en: 'Eating Melon',
    category: 'emotion',
    keywords: ['吃瓜', '围观', '看戏', '西瓜', 'chigua', 'watermelon', 'popcorn', 'spectator'],
    meaning_for_agent: 'Playfully watching from the sidelines / enjoying an interesting development',
  },
  {
    id: 'giggle',
    token_zh: '[捂嘴笑]',
    shortcode: ':giggle:',
    label_zh: '捂嘴笑',
    label_en: 'Giggle',
    category: 'emotion',
    keywords: ['捂嘴笑', '窃笑', '忍笑', '哈哈', 'wuzuixiao', 'giggle', 'snicker', 'teehee'],
    meaning_for_agent: 'Covering mouth while giggling or holding back laughter',
  },
  {
    id: 'heart_eyes',
    token_zh: '[色]',
    shortcode: ':heart_eyes:',
    label_zh: '色',
    label_en: 'Heart Eyes',
    category: 'emotion',
    keywords: ['色', '花痴', '喜欢', '爱了', 'se', 'aile', 'heart eyes', 'adore', 'love'],
    meaning_for_agent: 'Enthusiastically adoring or loving something',
  },
  {
    id: 'kiss',
    token_zh: '[飞吻]',
    shortcode: ':kiss:',
    label_zh: '飞吻',
    label_en: 'Blowing Kiss',
    category: 'emotion',
    keywords: ['飞吻', '亲亲', '么么哒', '比心', 'feiwen', 'kiss', 'muah', 'affection'],
    meaning_for_agent: 'Sending a warm playful kiss or affectionate thanks',
  },
  {
    id: 'dizzy',
    token_zh: '[晕]',
    shortcode: ':dizzy:',
    label_zh: '晕',
    label_en: 'Dizzy',
    category: 'emotion',
    keywords: ['晕', '头晕', '晕倒', '迷糊', 'yun', 'dizzy', 'woozy', 'overwhelmed'],
    meaning_for_agent: 'Feeling dizzy, confused, or overwhelmed by complexity',
  },
  {
    id: 'scared',
    token_zh: '[害怕]',
    shortcode: ':scared:',
    label_zh: '害怕',
    label_en: 'Scared',
    category: 'emotion',
    keywords: ['害怕', '慌', '吓人', '瑟瑟发抖', 'haipa', 'scared', 'nervous', 'panic'],
    meaning_for_agent: 'Playfully nervous, startled, or worried about something risky',
  },
  {
    id: 'pray',
    token_zh: '[祈祷]',
    shortcode: ':pray:',
    label_zh: '祈祷',
    label_en: 'Please',
    category: 'emotion',
    keywords: ['祈祷', '拜托', '许愿', '保佑', 'qidao', 'baituo', 'pray', 'please', 'hope'],
    meaning_for_agent: 'Politely pleading, hoping for good luck, or saying please/thank you',
  },
  {
    id: 'worship',
    token_zh: '[膜拜]',
    shortcode: ':worship:',
    label_zh: '膜拜',
    label_en: 'Respect',
    category: 'emotion',
    keywords: ['膜拜', '大佬', '佩服', '跪了', 'mobai', 'worship', 'bow', 'impressed'],
    meaning_for_agent: 'Playfully bowing in deep admiration for impressive work',
  },
  {
    id: 'bye',
    token_zh: '[再见]',
    shortcode: ':bye:',
    label_zh: '再见',
    label_en: 'Wave Bye',
    category: 'emotion',
    keywords: ['再见', '拜拜', '挥手', '回见', 'zaijian', 'baibai', 'bye', 'wave', 'goodbye'],
    meaning_for_agent: 'Waving goodbye or signing off warmly',
  },

  // ── Work, Gestures & Life Symbols (28) ────────────────────────────────────
  {
    id: 'roger',
    token_zh: '[收到]',
    shortcode: ':roger:',
    label_zh: '收到',
    label_en: 'Got It',
    category: 'work',
    keywords: ['收到', '明白', '了解', 'shoudao', 'roger', 'got it', 'ack', 'copy'],
    meaning_for_agent: 'Acknowledging receipt and confirming understanding',
  },
  {
    id: 'ok_hand',
    token_zh: '[好的]',
    shortcode: ':ok_hand:',
    label_zh: '好的',
    label_en: 'OK',
    category: 'work',
    keywords: ['好的', '没问题', '行', 'haode', 'ok', 'okay', 'sure', 'agreed'],
    meaning_for_agent: 'Agreeing or confirming OK',
  },
  {
    id: 'thumbs_up',
    token_zh: '[点赞]',
    shortcode: ':thumbs_up:',
    label_zh: '点赞',
    label_en: 'Thumbs Up',
    category: 'work',
    keywords: ['点赞', '赞', '强', '棒', 'dianzan', 'zan', 'thumbs', 'like', 'good', 'great'],
    meaning_for_agent: 'Approving, praising, or giving a thumbs up',
  },
  {
    id: 'clap',
    token_zh: '[鼓掌]',
    shortcode: ':clap:',
    label_zh: '鼓掌',
    label_en: 'Applause',
    category: 'work',
    keywords: ['鼓掌', '掌声', '厉害', 'guzhang', 'clap', 'applause', 'bravo'],
    meaning_for_agent: 'Applauding or congratulating a job well done',
  },
  {
    id: 'celebrate',
    token_zh: '[撒花]',
    shortcode: ':celebrate:',
    label_zh: '撒花',
    label_en: 'Celebrate',
    category: 'work',
    keywords: ['撒花', '庆祝', '恭喜', 'sahua', 'celebrate', 'party', 'tada', 'confetti'],
    meaning_for_agent: 'Celebrating a milestone, success, or good news',
  },
  {
    id: 'thanks',
    token_zh: '[抱拳]',
    shortcode: ':thanks:',
    label_zh: '抱拳',
    label_en: 'Thanks',
    category: 'work',
    keywords: ['抱拳', '感谢', '谢谢', '辛苦了', 'baoquan', 'xiexie', 'thanks', 'thank you', 'respect'],
    meaning_for_agent: 'Expressing polite gratitude, appreciation, or respect',
  },
  {
    id: 'heart',
    token_zh: '[比心]',
    shortcode: ':heart:',
    label_zh: '比心',
    label_en: 'Heart',
    category: 'work',
    keywords: ['比心', '爱心', '喜欢', '谢谢', 'bixin', 'heart', 'love', 'appreciate'],
    meaning_for_agent: 'Warm appreciation, fondness, or heartfelt thanks',
  },
  {
    id: 'hug',
    token_zh: '[抱抱]',
    shortcode: ':hug:',
    label_zh: '抱抱',
    label_en: 'Hug',
    category: 'work',
    keywords: ['抱抱', '安慰', '辛苦', 'baobao', 'hug', 'comfort', 'warm'],
    meaning_for_agent: 'Offering a warm hug, comfort, or encouragement',
  },
  {
    id: 'cheer',
    token_zh: '[加油]',
    shortcode: ':cheer:',
    label_zh: '加油',
    label_en: 'Keep Going',
    category: 'work',
    keywords: ['加油', '冲', '鼓励', 'jiayou', 'cheer', 'fighting', 'go', 'encourage'],
    meaning_for_agent: 'Cheering on and encouraging',
  },
  {
    id: 'salute',
    token_zh: '[敬礼]',
    shortcode: ':salute:',
    label_zh: '敬礼',
    label_en: 'Salute',
    category: 'work',
    keywords: ['敬礼', '致敬', '收到', 'jingli', 'salute', 'respect', 'sir'],
    meaning_for_agent: 'Respectful salute, acknowledgment, or solidarity',
  },
  {
    id: 'plus_one',
    token_zh: '[赞同]',
    shortcode: ':plus_one:',
    label_zh: '赞同',
    label_en: '+1 Agree',
    category: 'work',
    keywords: ['赞同', '同意', '加一', 'zantong', 'plus one', 'agree', '+1'],
    meaning_for_agent: 'Strong agreement / +1 vote in favor',
  },
  {
    id: 'awesome',
    token_zh: '[666]',
    shortcode: ':awesome:',
    label_zh: '666',
    label_en: 'Awesome',
    category: 'work',
    keywords: ['666', '厉害', '牛', '绝了', 'awesome', 'amazing', 'pro', 'legend'],
    meaning_for_agent: 'Praising impressive skill or an awesome result ("666")',
  },
  {
    id: 'coffee',
    token_zh: '[喝咖啡]',
    shortcode: ':coffee:',
    label_zh: '喝咖啡',
    label_en: 'Coffee',
    category: 'work',
    keywords: ['喝咖啡', '咖啡', '提神', '休息', 'kafei', 'coffee', 'break', 'morning'],
    meaning_for_agent: 'Having coffee, taking a brief break, or starting the workday',
  },
  {
    id: 'slacking',
    token_zh: '[摸鱼]',
    shortcode: ':slacking:',
    label_zh: '摸鱼',
    label_en: 'Slacking Off',
    category: 'work',
    keywords: ['摸鱼', '划水', '休息', 'moyu', 'fish', 'slacking', 'chill', 'break'],
    meaning_for_agent: 'Playfully joking about taking a break or slacking off at work',
  },
  {
    id: 'idea',
    token_zh: '[灵光一闪]',
    shortcode: ':idea:',
    label_zh: '灵光一闪',
    label_en: 'Bright Idea',
    category: 'work',
    keywords: ['灵光一闪', '灵感', '点子', '灯泡', 'linggan', 'idea', 'lightbulb', 'aha'],
    meaning_for_agent: 'Having a sudden inspiration or bright idea',
  },
  {
    id: 'rocket',
    token_zh: '[冲鸭]',
    shortcode: ':rocket:',
    label_zh: '冲鸭',
    label_en: 'Ship It',
    category: 'work',
    keywords: ['冲鸭', '火箭', '上线', '出发', 'chongya', 'rocket', 'ship', 'launch', 'go'],
    meaning_for_agent: 'Enthusiastic readiness to launch, ship, or push forward',
  },
  {
    id: 'done',
    token_zh: '[搞定]',
    shortcode: ':done:',
    label_zh: '搞定',
    label_en: 'Done',
    category: 'work',
    keywords: ['搞定', '完成', '解决', 'gaoding', 'done', 'finished', 'fixed', 'check'],
    meaning_for_agent: 'Signaling a task is completed or resolved',
  },
  {
    id: 'goodnight',
    token_zh: '[晚安]',
    shortcode: ':goodnight:',
    label_zh: '晚安',
    label_en: 'Goodnight',
    category: 'work',
    keywords: ['晚安', '睡觉', '下班', '月亮', 'wanan', 'goodnight', 'night', 'sleep'],
    meaning_for_agent: 'Wishing goodnight or signing off to sleep',
  },
  {
    id: 'handshake',
    token_zh: '[握手]',
    shortcode: ':handshake:',
    label_zh: '握手',
    label_en: 'Handshake',
    category: 'work',
    keywords: ['握手', '合作', '成交', '达成一致', 'woshou', 'handshake', 'deal', 'partner'],
    meaning_for_agent: 'Confirming agreement, deal, or warm collaboration',
  },
  {
    id: 'high_five',
    token_zh: '[击掌]',
    shortcode: ':high_five:',
    label_zh: '击掌',
    label_en: 'High Five',
    category: 'work',
    keywords: ['击掌', '默契', '漂亮', '耶', 'jizhang', 'high five', 'teamwork', 'nice'],
    meaning_for_agent: 'Sharing a celebratory high five for great teamwork',
  },
  {
    id: 'peace',
    token_zh: '[胜利]',
    shortcode: ':peace:',
    label_zh: '胜利',
    label_en: 'Victory',
    category: 'work',
    keywords: ['胜利', '耶', '比耶', '成功', 'shengli', 'ye', 'peace', 'victory', 'win'],
    meaning_for_agent: 'Flashing a cheerful victory / peace sign',
  },
  {
    id: 'thumbs_down',
    token_zh: '[弱]',
    shortcode: ':thumbs_down:',
    label_zh: '弱',
    label_en: 'Thumbs Down',
    category: 'work',
    keywords: ['弱', '踩', '不行', '反对', 'ruo', 'cai', 'thumbs down', 'dislike', 'no'],
    meaning_for_agent: 'Disapproving, voting against, or playfully teasing',
  },
  {
    id: 'fire',
    token_zh: '[火]',
    shortcode: ':fire:',
    label_zh: '火',
    label_en: 'Fire',
    category: 'work',
    keywords: ['火', '燃', '爆', '热点', '厉害', 'huo', 'ran', 'fire', 'lit', 'hot'],
    meaning_for_agent: 'Calling something exciting, trending, or awesome ("fire")',
  },
  {
    id: 'rose',
    token_zh: '[玫瑰]',
    shortcode: ':rose:',
    label_zh: '玫瑰',
    label_en: 'Rose',
    category: 'work',
    keywords: ['玫瑰', '鲜花', '送花', '感谢', 'meigui', 'rose', 'flower', 'thanks'],
    meaning_for_agent: 'Offering a polite rose as appreciation or warm greeting',
  },
  {
    id: 'cake',
    token_zh: '[蛋糕]',
    shortcode: ':cake:',
    label_zh: '蛋糕',
    label_en: 'Cake',
    category: 'work',
    keywords: ['蛋糕', '生日', '庆祝', '甜点', 'dangao', 'shengri', 'cake', 'birthday', 'party'],
    meaning_for_agent: 'Wishing happy birthday or celebrating a special occasion with cake',
  },
  {
    id: 'cheers',
    token_zh: '[干杯]',
    shortcode: ':cheers:',
    label_zh: '干杯',
    label_en: 'Cheers',
    category: 'work',
    keywords: ['干杯', '碰杯', '庆祝', '啤酒', 'ganbei', 'cheers', 'toast', 'celebrate'],
    meaning_for_agent: 'Raising a toast / saying cheers to celebrate together',
  },
  {
    id: 'fortune',
    token_zh: '[发财]',
    shortcode: ':fortune:',
    label_zh: '发财',
    label_en: 'Fortune',
    category: 'work',
    keywords: ['发财', '红包', '暴富', '恭喜', 'facai', 'hongbao', 'fortune', 'lucky', 'money'],
    meaning_for_agent: 'Playfully wishing good fortune, wealth, or thanking for a treat/bonus',
  },
  {
    id: 'alert',
    token_zh: '[惊叹]',
    shortcode: ':alert:',
    label_zh: '惊叹',
    label_en: 'Heads Up',
    category: 'work',
    keywords: ['惊叹', '注意', '提醒', '重点', 'jingtian', 'zhuyi', 'alert', 'important', 'heads up'],
    meaning_for_agent: 'Highlighting an important point or giving a friendly heads up',
  },
] as const;

/** Canonical 24 Crewden Buddies official large stickers. */
export const DEFAULT_STICKERS: readonly DefaultSticker[] = [
  {
    pack_id: DEFAULT_STICKER_PACK_ID,
    id: 'got_it',
    label_zh: '收到！',
    label_en: 'Got it!',
    keywords: ['收到', '明白', '好的', 'shoudao', 'got it', 'roger', 'ack', 'ok'],
    meaning_for_agent: 'User is acknowledging receipt and confirming they got the message',
  },
  {
    pack_id: DEFAULT_STICKER_PACK_ID,
    id: 'thumbs_up',
    label_zh: '太棒了',
    label_en: 'Awesome!',
    keywords: ['太棒了', '点赞', '赞', '强', 'taibangle', 'awesome', 'great', 'thumbs up'],
    meaning_for_agent: 'User is giving enthusiastic praise and approval',
  },
  {
    pack_id: DEFAULT_STICKER_PACK_ID,
    id: 'ship_it',
    label_zh: '冲鸭！',
    label_en: "Let's go!",
    keywords: ['冲鸭', '出发', '加油', '上线', 'chongya', 'lets go', 'ship it', 'rocket'],
    meaning_for_agent: 'User is energized and ready to move forward or launch',
  },
  {
    pack_id: DEFAULT_STICKER_PACK_ID,
    id: 'coffee_break',
    label_zh: '喝杯咖啡',
    label_en: 'Coffee time',
    keywords: ['喝杯咖啡', '咖啡', '休息', '提神', 'kafei', 'coffee', 'break'],
    meaning_for_agent: 'User is taking a coffee break or offering a friendly chill vibe',
  },
  {
    pack_id: DEFAULT_STICKER_PACK_ID,
    id: 'slacking',
    label_zh: '摸鱼中',
    label_en: 'Taking five',
    keywords: ['摸鱼', '摸鱼中', '划水', '休息', 'moyu', 'slacking', 'break', 'chill'],
    meaning_for_agent: 'User is playfully joking about taking a short break / slacking off',
  },
  {
    pack_id: DEFAULT_STICKER_PACK_ID,
    id: 'thinking',
    label_zh: '思考ing',
    label_en: 'Thinking...',
    keywords: ['思考', '想想', '琢磨', 'sikao', 'thinking', 'hmm', 'pondering'],
    meaning_for_agent: 'User is pausing to think carefully about the topic',
  },
  {
    pack_id: DEFAULT_STICKER_PACK_ID,
    id: 'thank_you',
    label_zh: '谢谢你',
    label_en: 'Thank you!',
    keywords: ['谢谢', '谢谢你', '感谢', '比心', 'xiexie', 'thanks', 'thank you', 'heart'],
    meaning_for_agent: 'User is expressing warm gratitude and appreciation',
  },
  {
    pack_id: DEFAULT_STICKER_PACK_ID,
    id: 'celebrate',
    label_zh: '搞定撒花',
    label_en: 'Nailed it!',
    keywords: ['搞定', '撒花', '庆祝', '完成', 'gaoding', 'sahua', 'celebrate', 'nailed it'],
    meaning_for_agent: 'User is celebrating completing a task or achieving a win',
  },
  {
    pack_id: DEFAULT_STICKER_PACK_ID,
    id: 'sos',
    label_zh: '救命裂开',
    label_en: 'Send help',
    keywords: ['救命', '裂开', '崩溃', '头大', 'jiuming', 'liekai', 'help', 'sos', 'overwhelmed'],
    meaning_for_agent: 'User is humorously expressing feeling overwhelmed, stuck, or asking for help',
  },
  {
    pack_id: DEFAULT_STICKER_PACK_ID,
    id: 'peeking',
    label_zh: '暗中观察',
    label_en: 'Peeking...',
    keywords: ['暗中观察', '盯', '看看', '围观', 'anzhongguancha', 'peeking', 'watching'],
    meaning_for_agent: 'User is playfully peeking in to check on status or observe',
  },
  {
    pack_id: DEFAULT_STICKER_PACK_ID,
    id: 'applause',
    label_zh: '鼓掌！',
    label_en: 'Bravo!',
    keywords: ['鼓掌', '掌声', '牛', '棒', 'guzhang', 'applause', 'bravo', 'clap'],
    meaning_for_agent: 'User is applauding and congratulating the work',
  },
  {
    pack_id: DEFAULT_STICKER_PACK_ID,
    id: 'goodnight',
    label_zh: '晚安',
    label_en: 'Goodnight',
    keywords: ['晚安', '睡觉', '下班', '明早见', 'wanan', 'goodnight', 'night', 'sleep'],
    meaning_for_agent: 'User is saying goodnight and heading to sleep',
  },
  {
    pack_id: DEFAULT_STICKER_PACK_ID,
    id: 'good_morning',
    label_zh: '早安',
    label_en: 'Good morning!',
    keywords: ['早安', '早上好', '早', '元气', 'zaoan', 'morning', 'sunrise', 'hello'],
    meaning_for_agent: 'User is cheerfully greeting good morning to start the day',
  },
  {
    pack_id: DEFAULT_STICKER_PACK_ID,
    id: 'off_work',
    label_zh: '下班啦',
    label_en: 'Clocking out!',
    keywords: ['下班', '下班啦', '溜了', '拜拜', 'xiaban', 'off work', 'clock out', 'bye'],
    meaning_for_agent: 'User is happily signing off / clocking out for the day',
  },
  {
    pack_id: DEFAULT_STICKER_PACK_ID,
    id: 'on_the_way',
    label_zh: '在路上',
    label_en: 'On my way!',
    keywords: ['在路上', '马上到', '赶来', '出发', 'zailushang', 'omw', 'on my way', 'coming'],
    meaning_for_agent: 'User is letting others know they are on their way right now',
  },
  {
    pack_id: DEFAULT_STICKER_PACK_ID,
    id: 'hold_on',
    label_zh: '等一下',
    label_en: 'One sec!',
    keywords: ['等一下', '稍等', '马上', '一会', 'dengyixia', 'shaodeng', 'wait', 'hold on', 'one sec'],
    meaning_for_agent: 'User is asking for a brief moment before replying or continuing',
  },
  {
    pack_id: DEFAULT_STICKER_PACK_ID,
    id: 'watching_drama',
    label_zh: '吃瓜',
    label_en: 'Grabbing popcorn',
    keywords: ['吃瓜', '围观', '看戏', '西瓜', 'chigua', 'watermelon', 'popcorn', 'watching'],
    meaning_for_agent: 'User is playfully spectating and enjoying the conversation',
  },
  {
    pack_id: DEFAULT_STICKER_PACK_ID,
    id: 'overtime',
    label_zh: '加班中',
    label_en: 'Working late',
    keywords: ['加班', '加班中', '搬砖', '敲代码', 'jiaban', 'overtime', 'working late', 'coding'],
    meaning_for_agent: 'User is humorously showing they are working late / grinding at the computer',
  },
  {
    pack_id: DEFAULT_STICKER_PACK_ID,
    id: 'lol',
    label_zh: '哈哈大笑',
    label_en: 'LOL!',
    keywords: ['哈哈', '大笑', '笑死', '哈哈哈', 'haha', 'daxiao', 'lol', 'laugh', 'hilarious'],
    meaning_for_agent: 'User is laughing hard because something is hilarious',
  },
  {
    pack_id: DEFAULT_STICKER_PACK_ID,
    id: 'big_cry',
    label_zh: '大哭',
    label_en: 'Waaah!',
    keywords: ['大哭', '呜呜', '委屈', '求安慰', 'daku', 'cry', 'sob', 'sad', 'hug'],
    meaning_for_agent: 'User is playfully crying dramatically and looking for sympathy or comfort',
  },
  {
    pack_id: DEFAULT_STICKER_PACK_ID,
    id: 'oops',
    label_zh: '不好意思',
    label_en: 'My bad!',
    keywords: ['不好意思', '抱歉', '尴尬', '我的锅', 'buhaoyisi', 'baoqian', 'oops', 'sorry', 'my bad'],
    meaning_for_agent: 'User is shyly apologizing or acknowledging a small mistake',
  },
  {
    pack_id: DEFAULT_STICKER_PACK_ID,
    id: 'cheers',
    label_zh: '干杯',
    label_en: 'Cheers!',
    keywords: ['干杯', '碰杯', '庆祝', '开心', 'ganbei', 'cheers', 'toast', 'party'],
    meaning_for_agent: 'User is raising a glass to celebrate a win together',
  },
  {
    pack_id: DEFAULT_STICKER_PACK_ID,
    id: 'lunch_time',
    label_zh: '干饭啦',
    label_en: 'Time to eat!',
    keywords: ['干饭', '干饭啦', '吃饭', '午饭', '晚饭', 'ganfan', 'chifan', 'lunch', 'dinner', 'food', 'eat'],
    meaning_for_agent: 'User is excitedly heading off for a meal / inviting others to eat',
  },
  {
    pack_id: DEFAULT_STICKER_PACK_ID,
    id: 'pro_respect',
    label_zh: '大佬牛',
    label_en: 'Total pro!',
    keywords: ['大佬', '大佬牛', '太强了', '膜拜', '666', 'dalao', 'pro', 'legend', 'respect', 'crown'],
    meaning_for_agent: 'User is admiringly praising someone as a total pro / expert',
  },
] as const;

const INLINE_BY_ID = new Map<string, DefaultInlineEmoji>(
  DEFAULT_INLINE_EMOJIS.map(item => [item.id, item]),
);
const INLINE_BY_TOKEN = new Map<string, DefaultInlineEmoji>();
for (const item of DEFAULT_INLINE_EMOJIS) {
  INLINE_BY_TOKEN.set(item.token_zh, item);
  INLINE_BY_TOKEN.set(item.shortcode, item);
}

const STICKER_BY_KEY = new Map<string, DefaultSticker>(
  DEFAULT_STICKERS.map(item => [`${item.pack_id}:${item.id}`, item]),
);

const MAX_TOKEN_LENGTH = Math.max(
  ...DEFAULT_INLINE_EMOJIS.map(item => Math.max(item.token_zh.length, item.shortcode.length)),
);

/** Look up a built-in inline emoji by its canonical ID. */
export function findInlineEmojiById(id: string): DefaultInlineEmoji | undefined {
  return INLINE_BY_ID.get(id);
}

/** Look up a built-in inline emoji by either its Chinese `[...]` token or English `:...:` shortcode. */
export function findInlineEmojiByToken(token: string): DefaultInlineEmoji | undefined {
  return INLINE_BY_TOKEN.get(token);
}

/** Look up an official built-in sticker by pack ID and sticker ID. */
export function findSticker(packId: string, stickerId: string): DefaultSticker | undefined {
  return STICKER_BY_KEY.get(`${packId}:${stickerId}`);
}

/** Return the canonical composer token to insert for the requested UI locale. */
export function inlineEmojiInsertToken(emoji: DefaultInlineEmoji, locale: string): string {
  return locale.toLowerCase().startsWith('zh') ? emoji.token_zh : emoji.shortcode;
}

export type InlineEmojiSegment =
  | { kind: 'text'; text: string }
  | { kind: 'emoji'; emoji: DefaultInlineEmoji; raw: string };

function isShortcodeBoundaryViolated(ch: string | undefined): boolean {
  if (!ch) return false;
  return /[A-Za-z0-9/]/.test(ch);
}

function trySkipMarkdownLink(text: string, start: number): number | null {
  if (text[start] !== '[') return null;
  let i = start + 1;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '\n' || ch === '\r' || ch === '[') return null;
    if (ch === '\\' && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (ch === ']') {
      if (text[i + 1] !== '(') return null;
      let j = i + 2;
      let depth = 0;
      while (j < text.length) {
        const c = text[j]!;
        if (/\s/.test(c)) return null;
        if (c === '(') depth += 1;
        else if (c === ')') {
          if (depth === 0) return j + 1;
          depth -= 1;
        }
        j += 1;
      }
      return null;
    }
    i += 1;
  }
  return null;
}

/** Tokenize text into plain text and built-in inline emoji spans while skipping code blocks,
 * inline code spans, and Markdown links (`[label](url)`).
 *
 * Args:
 *   text: Raw message text.
 * Returns:
 *   Ordered segments preserving every character of the input verbatim.
 */
export function parseInlineEmojiSegments(text: string): InlineEmojiSegment[] {
  if (!text) return [];
  const segments: InlineEmojiSegment[] = [];
  let textStart = 0;
  let i = 0;

  const flushText = (end: number) => {
    if (end <= textStart) return;
    const slice = text.slice(textStart, end);
    const prev = segments[segments.length - 1];
    if (prev && prev.kind === 'text') prev.text += slice;
    else segments.push({ kind: 'text', text: slice });
  };

  while (i < text.length) {
    const ch = text[i]!;

    // Skip fenced code blocks (``` ... ```).
    if (ch === '`' && text.startsWith('```', i)) {
      const closeIdx = text.indexOf('```', i + 3);
      i = closeIdx === -1 ? text.length : closeIdx + 3;
      continue;
    }

    // Skip inline code spans (`...`).
    if (ch === '`') {
      const closeIdx = text.indexOf('`', i + 1);
      if (closeIdx !== -1 && !text.slice(i + 1, closeIdx).includes('\n')) {
        i = closeIdx + 1;
        continue;
      }
      i += 1;
      continue;
    }

    // Skip Markdown links `[label](url)` so link labels are never altered.
    if (ch === '[') {
      const linkEnd = trySkipMarkdownLink(text, i);
      if (linkEnd !== null) {
        i = linkEnd;
        continue;
      }
      const closeBracket = text.indexOf(']', i + 1);
      if (closeBracket !== -1 && closeBracket - i + 1 <= MAX_TOKEN_LENGTH) {
        const candidate = text.slice(i, closeBracket + 1);
        const emoji = INLINE_BY_TOKEN.get(candidate);
        if (emoji) {
          flushText(i);
          segments.push({ kind: 'emoji', emoji, raw: candidate });
          i = closeBracket + 1;
          textStart = i;
          continue;
        }
      }
      i += 1;
      continue;
    }

    // Match `:shortcode:` only on safe boundaries (not inside URLs or identifiers).
    if (ch === ':' && !isShortcodeBoundaryViolated(text[i - 1])) {
      const closeColon = text.indexOf(':', i + 1);
      if (closeColon !== -1 && closeColon - i + 1 <= MAX_TOKEN_LENGTH) {
        const candidate = text.slice(i, closeColon + 1);
        if (!isShortcodeBoundaryViolated(text[closeColon + 1])) {
          const emoji = INLINE_BY_TOKEN.get(candidate);
          if (emoji) {
            flushText(i);
            segments.push({ kind: 'emoji', emoji, raw: candidate });
            i = closeColon + 1;
            textStart = i;
            continue;
          }
        }
      }
      i += 1;
      continue;
    }

    i += 1;
  }

  flushText(text.length);
  return segments;
}

/** Return true when `text` consists strictly of 1–3 built-in inline emojis (plus optional whitespace). */
export function isStandaloneInlineEmojiMessage(text: string): boolean {
  const segments = parseInlineEmojiSegments(text);
  let emojiCount = 0;
  for (const segment of segments) {
    if (segment.kind === 'emoji') {
      emojiCount += 1;
    } else if (segment.text.trim() !== '') {
      return false;
    }
  }
  return emojiCount >= 1 && emojiCount <= 3;
}

/** Extract deduplicated built-in inline emojis appearing in `text`, in order of first appearance. */
export function extractInlineEmojis(text: string): { emoji: DefaultInlineEmoji; token: string }[] {
  const seen = new Set<string>();
  const result: { emoji: DefaultInlineEmoji; token: string }[] = [];
  for (const segment of parseInlineEmojiSegments(text)) {
    if (segment.kind !== 'emoji') continue;
    if (seen.has(segment.emoji.id)) continue;
    seen.add(segment.emoji.id);
    result.push({ emoji: segment.emoji, token: segment.raw });
  }
  return result;
}

/** Find a built-in inline emoji token immediately ending at `caret`, for atomic backspace deletion. */
export function findAtomicEmojiRangeBeforeCaret(
  text: string,
  caret: number,
): { start: number; end: number; emoji: DefaultInlineEmoji } | null {
  if (caret <= 1 || caret > text.length) return null;
  const endChar = text[caret - 1];
  if (endChar !== ']' && endChar !== ':') return null;
  const searchFloor = Math.max(0, caret - MAX_TOKEN_LENGTH);
  const openChar = endChar === ']' ? '[' : ':';
  for (let start = caret - 2; start >= searchFloor; start -= 1) {
    if (text[start] !== openChar) continue;
    const candidate = text.slice(start, caret);
    const emoji = INLINE_BY_TOKEN.get(candidate);
    if (emoji) {
      return { start, end: caret, emoji };
    }
  }
  return null;
}

/** Format a localized human-readable preview label for a sticker message. */
export function formatStickerPreview(sticker: MessageSticker, locale: string = 'zh'): string {
  const found = findSticker(sticker.pack_id, sticker.sticker_id);
  const isZh = locale.toLowerCase().startsWith('zh');
  if (!found) return isZh ? '[贴纸]' : '[Sticker]';
  return isZh ? `[贴纸: ${found.label_zh}]` : `[Sticker: ${found.label_en}]`;
}

/** Replace built-in inline emoji tokens with localized readable bracket labels for list/quote previews. */
export function localizeInlineEmojiPreview(text: string, locale: string = 'zh'): string {
  if (!text) return text;
  const segments = parseInlineEmojiSegments(text);
  if (segments.every(s => s.kind === 'text')) return text;
  const isZh = locale.toLowerCase().startsWith('zh');
  return segments
    .map(segment =>
      segment.kind === 'text'
        ? segment.text
        : isZh
          ? segment.emoji.token_zh
          : `[${segment.emoji.label_en}]`,
    )
    .join('');
}

/** Build structured semantic projection for a sticker consumed by an Agent via JSON tools. */
export function projectStickerForAgent(sticker: MessageSticker): {
  type: 'sticker';
  pack_id: string;
  sticker_id: string;
  label: string;
  meaning: string;
} {
  const found = findSticker(sticker.pack_id, sticker.sticker_id);
  if (!found) {
    return {
      type: 'sticker',
      pack_id: sticker.pack_id,
      sticker_id: sticker.sticker_id,
      label: sticker.sticker_id,
      meaning: 'Built-in IM sticker sent by human user',
    };
  }
  return {
    type: 'sticker',
    pack_id: found.pack_id,
    sticker_id: found.id,
    label: `${found.label_zh} / ${found.label_en}`,
    meaning: found.meaning_for_agent,
  };
}

/** Build concise model-readable text for a standalone sticker message (SingleThread / Worker / quotes). */
export function formatStickerForAgent(sticker: MessageSticker): string {
  const found = findSticker(sticker.pack_id, sticker.sticker_id);
  if (!found) return `[Sticker: ${sticker.pack_id}/${sticker.sticker_id}]`;
  return `[Sticker: 「${found.label_zh}」 (${found.label_en}) — ${found.meaning_for_agent}]`;
}

/** Build a compact one-line semantic gloss for built-in inline emojis present in human text, or null if none. */
export function formatInlineEmojiNoteForAgent(text: string): string | null {
  const emojis = extractInlineEmojis(text);
  if (!emojis.length) return null;
  const items = emojis.map(
    ({ emoji, token }) => `${token} (${emoji.label_en}) = ${emoji.meaning_for_agent}`,
  );
  return `[IM Emoji meaning: ${items.join('; ')}]`;
}

/** Build structured semantic entries for built-in inline emojis present in human text, for JSON tools. */
export function projectInlineEmojisForAgent(text: string): {
  id: string;
  token: string;
  label: string;
  meaning: string;
}[] {
  return extractInlineEmojis(text).map(({ emoji, token }) => ({
    id: emoji.id,
    token,
    label: `${emoji.label_zh} / ${emoji.label_en}`,
    meaning: emoji.meaning_for_agent,
  }));
}

/** Build searchable FTS / literal matching text for a sticker message. */
export function stickerSearchText(sticker: MessageSticker): string {
  const found = findSticker(sticker.pack_id, sticker.sticker_id);
  if (!found) return `贴纸 sticker ${sticker.sticker_id}`;
  return [
    '贴纸',
    'sticker',
    found.label_zh,
    found.label_en,
    found.id,
    ...found.keywords,
  ].join(' ');
}

/** Match a user search query against inline emojis and stickers (supports Chinese, English, pinyin, shortcode). */
export function matchesEmojiQuery(
  item: { label_zh: string; label_en: string; id: string; keywords: readonly string[]; token_zh?: string; shortcode?: string },
  rawQuery: string,
): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  if (item.label_zh.toLowerCase().includes(q)) return true;
  if (item.label_en.toLowerCase().includes(q)) return true;
  if (item.id.toLowerCase().includes(q)) return true;
  if (item.token_zh?.toLowerCase().includes(q)) return true;
  if (item.shortcode?.toLowerCase().includes(q)) return true;
  return item.keywords.some(kw => kw.toLowerCase().includes(q));
}
