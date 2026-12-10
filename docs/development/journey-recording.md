# Nano 关键旅程录屏

何时交付录屏、由谁录、与审查的关系见通用 [关键旅程录屏](https://github.com/Mrchen116/dev-workflow-skills/blob/main/docs/development/change-workflow.md#关键旅程录屏)；怎样选旅程、录得真实易看见 [录屏方法](https://github.com/Mrchen116/dev-workflow-skills/blob/main/skills/product-journey-review/references/journey-recording.md)。本文只写 Nano 的判断样例、录制入口、保存位置和 PR 写法。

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

用前端已有依赖中的 Playwright 录制浏览器页面，再转成可直接预览的 MP4。Playwright 的视频没有鼠标，录制脚本需要注入指针与点击高亮；下例在 `src/IM/frontend` 下以 `node` 运行（ESM），只展示录制骨架，具体操作按本次旅程编写：

```js
import { chromium } from 'playwright';

const viewport = { width: 1440, height: 900 }; // 手机宽度用 390×844
const browser = await chromium.launch();
const context = await browser.newContext({ viewport, recordVideo: { dir: OUT_DIR, size: viewport } });
await context.addInitScript(() => addEventListener('DOMContentLoaded', () => {
  const c = Object.assign(document.createElement('div'), { id: '__rec_cursor' });
  Object.assign(c.style, { position: 'fixed', width: '18px', height: '18px', margin: '-9px 0 0 -9px',
    borderRadius: '50%', background: 'rgba(255,80,60,.55)', border: '2px solid #fff',
    zIndex: 2147483647, pointerEvents: 'none', transition: 'transform .12s' });
  document.documentElement.appendChild(c);
  addEventListener('mousemove', (e) => { c.style.left = `${e.clientX}px`; c.style.top = `${e.clientY}px`; }, true);
  addEventListener('mousedown', () => { c.style.transform = 'scale(1.8)'; }, true);
  addEventListener('mouseup', () => { c.style.transform = 'scale(1)'; }, true);
}));
const page = await context.newPage();
// 操作前用 page.mouse.move(x, y, { steps: 15 }) 把指针移到目标；输入用 pressSequentially(text, { delay: 80 })；
// 关键状态后 page.waitForTimeout(1000)。记录每步相对开始的秒数，用于写章节。
await context.close(); // 关闭 context 后视频才写完
await browser.close();
```

```bash
ffmpeg -i "$OUT_DIR"/<playwright 生成的>.webm -c:v libx264 -pix_fmt yuv420p -crf 26 -movflags +faststart "$OUT".mp4
# 可选：每 5 秒取一帧拼成关键帧总览
ffmpeg -i "$OUT".mp4 -vf "fps=1/5,scale=480:-1,tile=4x3" -frames:v 1 "$OUT"-contact.png
```

编写旅程时注意：

- 登录后会恢复上次会话，导航用侧栏或稳定的产品入口，不依赖首次登录才有的引导内容。
- 等待 Agent 回复以“消息区出现新内容后再稳定数秒”为结束条件；只看页面稳定会在回复到达前停录。
- 用 `ffmpeg -ss <秒> -i 片段.mp4 -frames:v 1` 抽取发送后、等待中、结果出现等关键帧逐张自看，确认画面与章节一致。

一次完整样例（登录 → PA 私聊 → 提问 → 真实模型回复，0:36）及其说明格式保存在本机 `~/.cache/nano-evidence/journeys/sample-pa-chat/`。

Desktop（Tauri）窗口特有的行为（窗口切换、系统菜单、原生焦点）不能用浏览器录屏代替；需要时用 macOS 录屏单独录该窗口，并在说明中写明。

### iOS

需要 iOS 实测的改动（见 [前端体验与验收](frontend-experience.md#验证平台与深度)）在模拟器中录制：

```bash
xcrun simctl io booted recordVideo --codec=h264 "$OUT".mp4   # Ctrl+C 结束
```

AltStore 真机安装验证不录屏；真机才有的权限或硬件行为无法录制时，写明豁免原因并附截图序列。

## 保存与 PR

- 原件保存到 `~/.cache/nano-evidence/journeys/<unit>/`，命名 `<NN>-<旅程>[-before|-after].mp4`，同目录放 `README.md` 记录版本 SHA、现场、视口、章节、加速与重录说明。该目录不随 worktree 清理或 `e2e-down.sh` 删除；PR 合入且用户看过后可自行清理。
- PR 按 [PR 模板](../../.github/pull_request_template.md) 的“关键旅程录屏”段填写片段表和章节；位置写本机绝对路径（GitHub 网页编辑 PR 时也可拖入视频附件）。不提交视频到仓库。
- unit 的 `review.md` 流程收口记录片段与位置；仓内文档写纯文本路径，不对 Git 外的媒体写 Markdown 链接，以免文档检查失败。
- 最终回复列出录屏路径与最值得看的章节，便于用户直接打开。
