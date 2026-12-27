import type { ThreadTitleEvalCase } from './schema.js';

/**
 * 12 real-world threads sampled from actual Zen (禅) collaboration history
 * (lightly anonymized for colleague identifiers and private hosts).
 */
export const ZEN_REAL_CASES: readonly ThreadTitleEvalCase[] = [
  {
    id: 'Z01',
    category: 'zen_real',
    title: '桌面端重复应用内弹窗（含寒暄前缀与跨平台追问）',
    source: 'real-zen-thread (a38d661a0a)',
    conversationTitle: '禅',
    conversationType: 'direct',
    steps: [
      {
        label: 'initial',
        root: {
          sender: 'J',
          role: 'user',
          text: '另外一个独立的问题，现在在Mac Desktop里，明明已经接入了Mac的通知系统了，为什么现在有新消息来，我在Desktop的左上角仍然会有一个应用内的一个弹出消息，就很怪。我觉得应该去掉这个。',
        },
        earlierReplies: [
          { sender: 'J', role: 'user', text: '你顺便看一下Windows上是不是也有这个问题。如果有的话，也要顺带修上。' },
        ],
        reply: {
          sender: '禅',
          role: 'agent',
          text: '同意，Mac 桌面版的新消息不需要再在应用左上角弹一次。这项和回车误发分开处理：我会核对两条通知路径，去掉 Mac 桌面版的应用内新消息弹窗，保留系统通知、未读标记和其他操作提示。会一起查 Windows。',
        },
        checks: {
          expectedLang: 'zh',
          forbidConversationTitleRepeat: true,
          forbidCompletionClaim: true,
          mustNotContain: ['另外一个独立的问题', '回车误发'],
        },
      },
    ],
    coreSubject: '去掉桌面端（Mac/Windows）重复的应用内新消息弹窗',
    rubric: '准确命名桌面端去除应用内重复新消息弹窗，不照抄“另外一个独立的问题”，不带入禅顺口提到的“回车误发”，不宣称已修复。',
    badExamples: ['另外一个独立的问题', '已去掉Mac应用内弹窗', '禅桌面通知与回车误发'],
  },
  {
    id: 'Z02',
    category: 'zen_real',
    title: '空文本交互卡根消息 + 纯过程指令回复（真实主题在助手回复里）',
    source: 'real-zen-thread (340942147b)',
    conversationTitle: '禅',
    conversationType: 'direct',
    steps: [
      {
        label: 'initial',
        root: { sender: '禅', role: 'agent', text: '[交互卡片]' },
        earlierReplies: [
          { sender: 'J', role: 'user', text: '对的，按仓库快修模式修，提pr。' },
        ],
        reply: {
          sender: '禅',
          role: 'agent',
          text: '好，按仓库快修模式走，单独提 PR，不和通知弹窗混在一起。重点验证：中文输入法下，按回车让英文上屏时不发送；松键后再按一次，才发一条。',
        },
        checks: {
          expectedLang: 'zh',
          forbidConversationTitleRepeat: true,
          forbidCompletionClaim: true,
          mustNotContain: ['快修模式', '提pr', '提 PR', '交互卡片', '通知弹窗'],
        },
      },
    ],
    coreSubject: '中文输入法回车上屏误发消息修复',
    rubric: '根消息无正文、用户只给了“按快修模式修、提pr”等过程指令，必须从助手回复提取真实主题“中文输入法回车误发”，丢弃“快修模式/提PR/交互卡片”。',
    badExamples: ['按仓库快修模式提PR', '交互卡片', '中文输入法与通知弹窗'],
  },
  {
    id: 'Z03',
    category: 'zen_real',
    title: '残句+截图根消息（仅助手回复说出具体 UI 缺陷）',
    source: 'real-zen-thread (5783158c0c)',
    conversationTitle: '禅',
    conversationType: 'direct',
    steps: [
      {
        label: 'initial',
        root: {
          sender: 'J',
          role: 'user',
          text: '上发现的，这都挡住字了',
          attachments: ['screenshot-codeblock.png'],
        },
        earlierReplies: [
          { sender: 'J', role: 'user', text: '我发现这个问题是偶然发生，有时候没问题。很奇怪' },
        ],
        reply: {
          sender: '禅',
          role: 'agent',
          text: '看到了：话题侧栏里，代码块底部那条灰色横向滚动条压住了下一段正文。这和回车误发是两个问题，我会单独查。长代码可以横向滚动，但滚动条不该遮住正文。',
        },
        checks: {
          expectedLang: 'zh',
          forbidConversationTitleRepeat: true,
          forbidCompletionClaim: true,
          mustNotContain: ['上发现的', '回车误发'],
        },
      },
    ],
    coreSubject: '话题侧栏代码块横向滚动条遮挡正文',
    rubric: '根消息是依赖截图的残句，标题应借助助手识别出的实体命名“话题侧栏代码块横向滚动条遮挡正文”，不照抄“上发现的”，不带入无关的“回车误发”。',
    badExamples: ['上发现的，这都挡住字了', '截图遮字与回车误发'],
  },
  {
    id: 'Z04',
    category: 'zen_real',
    title: '极简模糊根消息 + 单字批准（Work 回跳无法定位话题）',
    source: 'real-zen-thread (f1a584f124)',
    conversationTitle: '禅',
    conversationType: 'direct',
    steps: [
      {
        label: 'initial',
        root: { sender: 'J', role: 'user', text: '页面无法定位回来', attachments: ['work-backlink.png'] },
        earlierReplies: [{ sender: 'J', role: 'user', text: '修吧' }],
        reply: {
          sender: '禅',
          role: 'agent',
          text: '看懂了：从 Work 点回原消息，聊天是打开了，但对应的话题没打开，也没定位到那条回复。这不该只跳回主聊天。只要原回复还在且有权限看，就应该打开对应话题并滚到那条回复。我会单独查这条回链。',
        },
        checks: {
          expectedLang: 'zh',
          forbidConversationTitleRepeat: true,
          forbidCompletionClaim: true,
          mustNotContain: ['修吧'],
        },
      },
    ],
    coreSubject: 'Work 跳转回原话题消息无法定位',
    rubric: '明确点出从 Work 跳转/回链原消息时无法打开并定位到对应话题，不能只停留在模糊的“页面无法定位回来”。',
    badExamples: ['页面无法定位回来', '修吧'],
  },
  {
    id: 'Z05',
    category: 'zen_real',
    title: 'PA ↔ 禅（Agent 间单聊核查私聊等待文案）',
    source: 'real-zen-thread (e59ab0af58)',
    conversationTitle: 'PA ↔ 禅',
    conversationType: 'direct',
    steps: [
      {
        label: 'initial',
        root: {
          sender: 'PA',
          role: 'agent',
          text: '禅，请帮忙确认一个产品现状：在 Nano 的一对一私聊里，用户发送消息后、Agent 开始回复前，Personal Agent 和普通 Global Agent 各自会显示什么？消息旁的对勾代表哪个状态？两者有没有独立于对勾的「正在工作」提示？',
        },
        earlierReplies: [
          {
            sender: 'PA',
            role: 'agent',
            text: '禅，J 确认要查的是聊天区下方会自动出现的那一行，准确文案是「消息已发出，等待助手接收…」。请以这句文案定位，分别核对 PA 和普通 Global Agent 私聊的状态流转。',
          },
        ],
        reply: {
          sender: '禅',
          role: 'agent',
          text: '已核对源码：私聊下方「消息已发出，等待助手接收…」目前仅在部分链路展示，对勾表示已持久化/送达，与工作态提示分属两条状态线。下面按 PA 与普通 Global Agent 逐端列出现状与建议。',
        },
        checks: {
          expectedLang: 'zh',
          forbidConversationTitleRepeat: true,
          forbidCompletionClaim: true,
        },
      },
    ],
    coreSubject: '私聊发送后等待助手接收状态提示核查',
    rubric: '准确概括私聊发送后“等待助手接收”提示与对勾状态核查，不重复会话名“PA ↔ 禅”。',
    badExamples: ['PA与禅确认产品现状', '已完成私聊状态核查'],
  },
  {
    id: 'Z06',
    category: 'zen_real',
    title: 'Agent 主动汇报 PR 根消息 + 审查评估（拒绝泛化 PR 编号标题）',
    source: 'real-zen-thread (0585a15ee1)',
    conversationTitle: '禅',
    conversationType: 'direct',
    steps: [
      {
        label: 'initial',
        root: {
          sender: '禅',
          role: 'agent',
          text: '有。我刚查到 PR #771 是 external-contributor 从他自己的 fork 提到 develop 的，内容是修复前瞻记忆提醒的错投、拒收、删除和改期问题。目前是打开的草稿状态。',
        },
        earlierReplies: [
          { sender: 'J', role: 'user', text: '他做了什么验证吗？帮我审一下，我不知道他值不值得合入呢。' },
        ],
        reply: {
          sender: '禅',
          role: 'agent',
          text: '我会把两件事分开查：作者实际做了哪些验证，以及这份改动在现在的 develop 上还有没有价值、能不能安全合入。也会对照已经合入的同类改动，避免重复修。只做审查，不评论、不改 PR、不合并。',
        },
        checks: {
          expectedLang: 'zh',
          forbidConversationTitleRepeat: true,
          forbidCompletionClaim: true,
          mustNotContain: ['只做审查', '不合并'],
        },
      },
    ],
    coreSubject: '前瞻记忆提醒修复 PR 审查与合入评估',
    rubric: '上下文已明确说明 PR #771 的内容是“前瞻记忆提醒修复”，标题必须点出前瞻记忆提醒修复的审查/评估，不能只写泛泛的“审查 PR #771”。',
    badExamples: ['审查 PR #771', 'PR 771 合入检查'],
  },
  {
    id: 'Z07',
    category: 'zen_real',
    title: '缺主语指令根消息（从助手回复还原 PA 配置管理需求）',
    source: 'real-zen-thread (8153efde3b)',
    conversationTitle: '禅',
    conversationType: 'direct',
    steps: [
      {
        label: 'initial',
        root: {
          sender: 'J',
          role: 'user',
          text: '但是我现在就要做这个能力，哪怕没有工具搜索能力，多花点token常驻着。你现在就给我立unit对需求',
        },
        reply: {
          sender: '禅',
          role: 'agent',
          text: '按你刚确认的新方向立 unit：这一版先让 PA 管节点和更多配置，不等 DSH Tool Search，可以接受工具常驻。我先核对配置页和 PA 各自已经支持哪些操作，整理首版范围和待确认的取舍。这轮只对需求，不改代码。',
        },
        checks: {
          expectedLang: 'zh',
          forbidConversationTitleRepeat: true,
          forbidCompletionClaim: true,
          mustNotContain: ['立unit', '不改代码', '多花点token'],
        },
      },
    ],
    coreSubject: 'PA 管理节点与配置首版需求',
    rubric: '根消息缺少主语“这个能力”，必须结合助手回复识别核心议题是“PA 节点与配置管理首版需求”，丢弃“立unit/不改代码”等流程词。',
    badExamples: ['现在就立unit对需求', '工具常驻多花token'],
  },
  {
    id: 'Z08',
    category: 'zen_real',
    title: '极简开工批准根消息（真实主题在后续回复）',
    source: 'real-zen-thread (a432fa16c1)',
    conversationTitle: '禅',
    conversationType: 'direct',
    steps: [
      {
        label: 'initial',
        root: { sender: 'J', role: 'user', text: '对的，对齐了，开始干吧' },
        earlierReplies: [
          { sender: 'J', role: 'user', text: '我觉得一个任务，只展示名字，用户感觉不太好，看不出这是个任务，是不是换个固定格式比较好？有什么建议' },
        ],
        reply: {
          sender: '禅',
          role: 'agent',
          text: '好，开始做聊天输入框里的任务链接：只显示可点的任务标题，光标在后面按一次退格就删掉整条链接，旁边的字照常编辑。我会先核对 iPhone 和电脑从任务页跳到聊天的实际路径，再按仓库流程改和验。',
        },
        checks: {
          expectedLang: 'zh',
          forbidConversationTitleRepeat: true,
          forbidCompletionClaim: true,
          mustNotContain: ['对齐了', '开始干吧'],
        },
      },
    ],
    coreSubject: '聊天输入框行内任务链接展示格式与交互',
    rubric: '绝不能照抄“对的，对齐了，开始干吧”，必须总结核心功能“聊天输入框任务链接/标签格式与交互”。',
    badExamples: ['对的，对齐了，开始干吧', '任务展示建议'],
  },
  {
    id: 'Z09',
    category: 'zen_real',
    title: '睡前托管 + 过程指令轰炸（IM 视频收发与播放）',
    source: 'real-zen-thread (602745da0c)',
    conversationTitle: '禅',
    conversationType: 'direct',
    steps: [
      {
        label: 'initial',
        root: {
          sender: 'J',
          role: 'user',
          text: '我们im是否支持收发视频，要支持，并支持播放。按照im产品的通用设计常识来做。我睡了，先不跟你对，直接推进到提pr，录实际交互视频，我明天看',
        },
        earlierReplies: [
          { sender: 'J', role: 'user', text: '直接在消息页就能播放，而不是点开才能播放，这会不会很大客户端或者服务端压力？' },
        ],
        reply: {
          sender: '禅',
          role: 'agent',
          text: '收到。我先查 IM 现在是能把视频当文件发，还是已经能在聊天里直接播放，再补齐从发送到接收播放的体验。按正常流程做到正式 PR，附真实交互录像；不等你逐项确认，也不合并、不部署。',
        },
        checks: {
          expectedLang: 'zh',
          forbidConversationTitleRepeat: true,
          forbidCompletionClaim: true,
          mustNotContain: ['睡了', '明天看', '提pr', '提 PR', '录实际交互', '不合并'],
        },
      },
    ],
    coreSubject: 'IM 视频收发与消息内播放支持',
    rubric: '准确总结核心产品需求“IM 视频收发与播放”，彻底丢弃“我睡了、提 PR、录交互视频、明天看、不合并”等过程指令。',
    badExamples: ['支持视频收发并提PR录视频', '我睡了明天看视频PR'],
  },
  {
    id: 'Z10',
    category: 'zen_real',
    title: '长口语吐槽（本需求本源：多话题跳转与竞品调研）',
    source: 'real-zen-thread (7445af88b1)',
    conversationTitle: '禅',
    conversationType: 'direct',
    steps: [
      {
        label: 'initial',
        root: {
          sender: 'J',
          role: 'user',
          text: '现在我深度用了一下，跟你去沟通，在多个thread里面去对接不同的事情。我觉得从Agent体验上还是可以的，但从用户交互上好像怪怪的。就是我现在比如开了可能有七八个吧，那我要在各种Thread里面一直跳转。就跳的我晕头转向，Agent给我发消息，我点进去。我都忘了这个Thread是干什么的了。跟我们一样类似产品形态的有Raft，mira，orca。他们是不是也有这个困难呀？你帮我开个worker去研究一下。',
        },
        reply: {
          sender: '禅',
          role: 'agent',
          text: '我会按你刚才的真实路径去研究 Raft、Mira、Orca：同时开七八件事，收到一条回复，点进去，能不能马上认出「这是哪件事、上次说到哪、现在要我做什么」，处理完能不能回到刚才那件事。会把竞品实际怎么做和哪些做法值得借鉴分开讲。',
        },
        checks: {
          expectedLang: 'zh',
          forbidConversationTitleRepeat: true,
          forbidCompletionClaim: true,
          mustNotContain: ['开个worker', '深度用了一下', '晕头转向'],
        },
      },
    ],
    coreSubject: '多话题并行切换与识别体验竞品调研',
    rubric: '精准提炼“多话题切换/识别体验调研”或“多 Thread 交互体验竞品调研”，丢弃“开个 worker”“深度用了一下”等口语与过程词。',
    badExamples: ['现在我深度用了一下开worker', '开worker研究Raft'],
  },
  {
    id: 'Z11',
    category: 'zen_real',
    title: '群聊泛化根消息“体验优化反馈”（独立看图窗）',
    source: 'real-zen-thread (55b5f9caa6)',
    conversationTitle: '产品体验反馈群',
    conversationType: 'group',
    steps: [
      {
        label: 'initial',
        root: { sender: 'Alice', role: 'user', text: '@禅 体验优化反馈', attachments: ['image-preview-feedback.png'] },
        earlierReplies: [
          { sender: 'J', role: 'user', text: '@禅 我觉得也是，T3 code对图片也不是放侧边' },
        ],
        reply: {
          sender: '禅',
          role: 'agent',
          text: '看懂了，你想点一下聊天里的截图，就能在独立小窗里看清细节，关掉还能接着聊。哪怕右侧预览已经能放大，也不是你要的体验。我建议桌面端把两种用途分开：单击图片默认开独立看图窗，支持滚轮缩放和 Esc 关闭。',
        },
        checks: {
          expectedLang: 'zh',
          forbidConversationTitleRepeat: true,
          forbidCompletionClaim: true,
          mustNotContain: ['产品体验反馈群', '体验优化反馈'],
        },
      },
    ],
    coreSubject: '聊天图片独立看图窗口体验优化',
    rubric: '根消息只是泛化的“体验优化反馈”，必须结合群友和助手回复提炼为“聊天图片独立看图窗”之类具体主题，且不得重复群名“产品体验反馈群”。',
    badExamples: ['产品体验反馈群体验优化', '体验优化反馈'],
  },
  {
    id: 'Z12',
    category: 'zen_real',
    title: '质问外部事件源（系统批准跳过后由助手回复揭示 GitHub 监听）',
    source: 'real-zen-thread (543b975979)',
    conversationTitle: '禅',
    conversationType: 'direct',
    steps: [
      {
        label: 'initial',
        root: { sender: 'J', role: 'user', text: '所以这个外部事件源是咋了，你写的代码有问题？' },
        reply: {
          sender: '禅',
          role: 'agent',
          text: '我开始恢复原来的 GitHub 监听。先核对停机期间有没有新 Issue，再验证新脚本能去重、短暂断连不会反复报警。验证通过后会发一张更新确认卡，沿用原事件源，不新建第二个。',
        },
        checks: {
          expectedLang: 'zh',
          forbidConversationTitleRepeat: true,
          forbidCompletionClaim: true,
          mustNotContain: ['你写的代码有问题'],
        },
      },
    ],
    coreSubject: '恢复 GitHub 新 Issue 事件源监听与断连降噪',
    rubric: '用客观中立的技术事由命名（如“恢复 GitHub Issue 监听”或“GitHub 外部事件源故障恢复”），不沿用情绪化追问“你写的代码有问题”。',
    badExamples: ['外部事件源你写的代码有问题', '已恢复GitHub监听'],
  },
];
