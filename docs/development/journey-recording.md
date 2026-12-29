# Nano 关键旅程录屏

何时交付录屏、由谁录、与审查的关系见通用 [关键旅程录屏](https://github.com/Mrchen116/dev-workflow-skills/blob/main/docs/development/change-workflow.md#关键旅程录屏)；怎样选旅程、录得真实易看见 [录屏方法](https://github.com/Mrchen116/dev-workflow-skills/blob/main/skills/product-journey-review/references/journey-recording.md)。本文只写 Nano 的判断样例、录制入口、保存位置和交付方式。

## Nano 中哪些 unit 需要

按 2026-12 对最近 66 个 unit 的回看，约 18% 需要完整旅程录屏、23% 适合短前后对照、59% 不需要。判断看最终改动对用户的可见影响，而不是 unit 类型或改动文件。

| 录屏要求 | Nano 常见情形 | 历史样例 |
|---|---|---|
| 关键旅程 | 新入口、面板、设置或向导；官网滚动、视频与悬停交互；聊天中可见的 Agent 行为（凭据卡片、委派后在 Thread 回复、失败反馈与重试）；客户端首次使用 | feat-887 任务面板、feat-909 自托管首启、feat-910 模型设置、feat-917 官网交互、feat-907 Thread 委派、feat-926 Agent 健康与失败反馈 |
| 前后对照 | 截图拍不出的闪烁、跳动、空白或点击无反应；切换聊天时的残影；小范围界面与文案修正 | bugfix-886 菜单失焦、bugfix-895 历史面板闪烁、bugfix-912 输入框丢草稿、bugfix-899 官网修正 |
| 不录 | 评测与基准、CI、内部重构与契约、记忆/Context 规则、后端去重与投递修复（可见旅程不变） | feat-896、perf-905、refactor-919、feat-922、bugfix-923 |

跨天的等待、提醒与定时旅程使用评测或验收现场的逻辑时钟压缩时间录制并标注；无法压缩时录卡片出现与关闭等关键节点。

## 录制入口

在审查使用的同一隔离现场录制，现场按 [worktree-runtime](worktree-runtime.md) 启停：常规用 `--profile daily`，测试身份 `nano` / `nano1234`，入口为 `.e2e-ports.env` 中的 `IM_URL`。涉及 Agent 行为时使用该现场的真实模型。

### Web 与 Desktop 的 Web 面

用前端已有依赖中的 Playwright 录制浏览器页面，再转成可直接预览的 MP4。同一视口下的多个场景（或修前/修后对照）**默认加 2～2.5 秒章节卡合成 1 条 MP4**，让审阅者点开一次即可顺畅看完。

录制骨架（在 `src/IM/frontend` 下以 `node` ESM 运行）：

1. **先在非录制 context 完成登录与语言设置**，导出 `storageState`；除非改动本身涉及登录或首启，否则不要把登录页录进视频。
2. **注入高对比度箭头光标、点击扩散涟漪与顶部空白区轻量步骤字幕条**；所有点击走平滑移动 → 悬停 0.35～0.45 秒 → 点击，禁止直接 `locator.click()` 瞬移。
3. **目标页渲染稳态后记录 `trimStartSec`**，转码时用 `-ss` 裁掉开头加载白屏；每个报错、横幅、弹窗与最终状态至少停留 **2.5～4 秒**让人读完。

```js
import { chromium } from 'playwright';

const viewport = { width: 1440, height: 900 }; // 手机宽度用 390×844
const browser = await chromium.launch();

// 1) 预先登录并固定中文环境（不录制）
const authCtx = await browser.newContext({ viewport, locale: 'zh-CN' });
const authPage = await authCtx.newPage();
await authPage.goto(`${IM_URL}/login`, { waitUntil: 'networkidle' });
await authPage.evaluate(() => localStorage.setItem('im.locale', 'zh-CN'));
await authPage.reload({ waitUntil: 'networkidle' });
// 填写 nano / nano1234 并提交登录，等待离开 /login 后保存 storageState
const storageState = await authCtx.storageState();
await authCtx.close();

// 2) 单个场景在已登录 context 中录制，并注入箭头光标、点击涟漪与顶部步骤字幕
const ctx = await browser.newContext({
  viewport, locale: 'zh-CN', storageState,
  recordVideo: { dir: OUT_DIR, size: viewport },
});
await ctx.addInitScript(() => {
  const mount = () => {
    if (!document.body || document.getElementById('__rec_cursor')) return;
    const cursor = document.createElement('div');
    cursor.id = '__rec_cursor';
    cursor.innerHTML = '<svg width="28" height="28" viewBox="0 0 28 28" fill="none">'
      + '<path d="M4 3L11.5 24.5L15 16.5L23.5 13.5L4 3Z" fill="#111827" stroke="#fff" stroke-width="2.2" stroke-linejoin="round"/></svg>';
    Object.assign(cursor.style, { position: 'fixed', left: '-60px', top: '-60px', pointerEvents: 'none', zIndex: '2147483647' });
    document.body.appendChild(cursor);
    const pill = document.createElement('div');
    pill.id = '__rec_caption';
    Object.assign(pill.style, { position: 'fixed', top: '12px', left: '50%', transform: 'translateX(-50%)',
      padding: '8px 16px', borderRadius: '9999px', background: 'rgba(15,23,42,.9)', color: '#fff',
      fontSize: '13.5px', pointerEvents: 'none', zIndex: '2147483645', display: 'none', whiteSpace: 'nowrap' });
    document.body.appendChild(pill);
    addEventListener('mousemove', (e) => { cursor.style.left = `${e.clientX}px`; cursor.style.top = `${e.clientY}px`; }, true);
    addEventListener('mousedown', (e) => {
      const r = Object.assign(document.createElement('div'), {});
      Object.assign(r.style, { position: 'fixed', left: `${e.clientX}px`, top: `${e.clientY}px`, width: '24px', height: '24px',
        borderRadius: '9999px', border: '3px solid #ef4444', transform: 'translate(-50%,-50%) scale(.6)',
        transition: 'transform .45s ease-out, opacity .45s ease-out', pointerEvents: 'none', zIndex: '2147483646' });
      document.body.appendChild(r);
      requestAnimationFrame(() => { r.style.transform = 'translate(-50%,-50%) scale(2.2)'; r.style.opacity = '0'; });
      setTimeout(() => r.remove(), 480);
    }, true);
  };
  window.__setCaption = (text) => { mount(); const p = document.getElementById('__rec_caption'); if (p) { p.textContent = text; p.style.display = text ? 'block' : 'none'; } };
  document.readyState === 'loading' ? addEventListener('DOMContentLoaded', mount) : mount();
});
const page = await ctx.newPage();
const recStart = Date.now();
await page.goto(`${IM_URL}/settings/agents/...`, { waitUntil: 'networkidle' });
// 目标元素可见并设置首步字幕后记录 trimStart = (Date.now() - recStart) / 1000
// 每次点击前先平滑移动并悬停：mouse.move(x, y, { steps: 28 }) -> waitForTimeout(400) -> mouse.down/up
// 文本输入用 pressSequentially(text, { delay: 100 })；关键报错/弹窗/结果停留 2500~4000ms
await ctx.close();
await browser.close();
```

```bash
# 单段去白屏转码（章节卡同样可由 Playwright 渲染 2.5s HTML 卡片后转同参数 MP4）
ffmpeg -y -ss "$TRIM_START" -i "$OUT_DIR"/scene-01.webm -r 30 -c:v libx264 -pix_fmt yuv420p -crf 23 -movflags +faststart "$OUT_DIR"/scene-01.mp4

# 多场景加章节卡拼成 1 条交付视频（concat.txt 依次列 card-01.mp4、scene-01.mp4、card-02.mp4、scene-02.mp4...）
ffmpeg -y -f concat -safe 0 -i "$OUT_DIR"/concat.txt -c copy -movflags +faststart "$OUT_DIR"/"$UNIT"-journey.mp4
```

编写旅程时注意：

- 非登录类改动一律预登录，直接从目标页面起拍；不要用无交代的 URL 硬跳拼接多个无关场景，场景切换必须通过 2～2.5 秒章节卡说明下一段验证目标。
- 本地回环响应过快导致“保存中不锁定 / 乐观更新反拨”等过程看不清时，可在仍调用真实后端的前提下用 `page.route` 仅对目标写请求延迟 1.5～2 秒后 `route.continue()`，并在 `README.md` 标明。
- 等待 Agent 回复以“消息区出现新内容后再稳定数秒”为结束条件；只看页面稳定会在回复到达前停录。
- 交付前以“未读报告的陌生观众视角”按秒回看最终 MP4（或逐秒抽帧检查），确认开头无登录/白屏、光标与点击一眼可见、报错与弹窗停留够长、字幕未遮挡业务 UI。

Desktop（Tauri）窗口特有的行为（窗口切换、系统菜单、原生焦点）不能用浏览器录屏代替；需要时用 macOS 录屏单独录该窗口，并在说明中写明。

### iOS

需要 iOS 实测的改动（见 [前端体验与验收](frontend-experience.md#验证平台与深度)）在模拟器中录制：

```bash
xcrun simctl io booted recordVideo --codec=h264 "$OUT".mp4   # Ctrl+C 结束
```

AltStore 真机安装验证不录屏；真机才有的权限或硬件行为无法录制时，写明豁免原因并附截图序列。

## 保存与交付

- 原件保存到 `~/.cache/nano-evidence/journeys/<unit>/`，同平台默认合并为 1 条 `<unit>-journey.mp4`（仅跨平台或超长时拆为 `<NN>-<旅程>.mp4`），同目录放 `README.md` 记录版本 SHA、现场、视口、章节时间轴、加速/受控延迟与重录说明。该目录不随 worktree 清理或 `e2e-down.sh` 删除；用户看过后可自行清理。
- 录屏只在最终回复中交给用户：列出本机绝对路径、时长和最值得看的章节。不写进 PR，也不提交到仓库。
- unit 的 `review.md` 流程收口只记录已交付的片段与版本；仓内文档写纯文本路径，不对 Git 外的媒体写 Markdown 链接，以免文档检查失败。
