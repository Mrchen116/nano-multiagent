# Gate 4 Review Record — `feat-1182-thread-title-display`

## 范围与版本

- **Change Unit**: `feat-1182-thread-title-display`
- **分支**: `unit/feat-1182-thread-title-display`
- **executed_base**: `127360732`（`origin/develop`）
- **validated_at**: `e891423bc`
- **effective_through**: `e891423bc`
- **整体结论**: `Approved`

## 审查结果

| 编组 | 能力 | 执行者 | 受审版本 | 判断 | 决定性证据与说明 |
| --- | --- | --- | --- | --- | --- |
| 编组 A | `change-code-review`（含 `corrected-delta`） | Gate 4 Code Reviewer（独立 subagent `bffef061`） | `e891423bc` | `pass` | 全量 diff（`127360732..e891423bc`，含 `3c77b8400` + `e891423bc` 摘要上下文与兜底清洗优化及增量复核闭环），0 存活发现；4 份 delta-spec（`conversations-messages.md`、`web-chat-ux.md`、`desktop-client.md`、`ios-client.md`）逐条校验全部 `aligned`。复核通过：`pnpm run check:client-contracts` 零漂移、`./scripts/docs-check`（258 源 / 77 路由）、`pytest` 架构与 400 行行数契约（19/19）、`product-contracts`（10/10）/`cli-runtime`（11/11）/`dsh-integration`（2/2）/`node`（4/4）/`im-server`（全部场景 + 50/50 RPC policy + E2E contract）/`frontend`（`thread-title` 3/3 + `thread-column` 15/15 + `chat-source-navigation` 16/16 + `vite build`）/`apps/desktop` `cargo test notifications::`（28/28）/`NanoIMTests`（含新 `ThreadTitleTests` 3/3）。 |
| 编组 B | `frontend-experience-review` | Gate 4 Frontend & Journey Reviewer（独立 subagent `a6053b98`） | `2f29d0218`（`e891423bc` 沿用） | `retained` | 2 轮实测闭环；在隔离存活 `--profile daily` 栈独立操作并核验 Desktop 宽屏（`1440×900`）、四栏 `thread-focus` 聚焦态（`mainHidden=true` 面包屑分离 + 编辑态 `Escape` 不退聚焦）、窄列（`1024×768`，话题列宽 `378px` 含群关注铃铛零溢出）与移动端（`390×844`）共 19 张独立实拍截图及关键旅程录屏。`2f29d0218..e891423bc` 未改变界面布局与交互，原 `pass` 结论有效沿用。 |
| 编组 B | `product-journey-review` | Gate 4 Frontend & Journey Reviewer（独立 subagent `a6053b98`） | `2f29d0218`（`e891423bc` 沿用 + `3c77b8400` 真实模型补验） | `retained` | 独立实测 600ms 模拟公网 RTT 下 `manual`/`auto`/新发 Markdown 根消息 0ms 呈现零 `"Thread"` 闪烁、Personal Agent 单聊真实模型（`codexOAuth:gpt-6.2-sol`，非审核模型 `gpt-6-luna`）经 `runtime.oneshot_text` 自动提炼并通过 SSE 实时同步、群聊纯人类话题由授权 PA 实时提炼、长话题点击顶栏标题平滑滚回 `scrollTop=0`（不误触编辑）、空串提交紧贴顶栏报错与手动改名永久锁定。上下文优化后在同配置 `--profile daily` 真实栈补验 3 组真实模型用例：长日志+末尾约束（`Android 配对偶发失败排查`）、模糊首轮 `needs_refinement` 自动二次精炼（`待补充具体报错` → `认证网关连接池耗尽导致502`）、过程指令过滤（`支付回调幂等改造方案`）。 |

## 桌面原生验收表

桌面操作范围：通知

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
| --- | --- | --- | --- | --- | --- | --- |
| 通知 | macOS WKWebView | 缺口 | — | — | — | 本轮仅通过 Rust `cargo test`（`classification.rs`/`unread.rs`/`notifications.rs` 28/28 通过）与共享 Web 端隔离栈实测，未执行 macOS 安装包系统通知中心交互实测 |
| 通知 | Windows WebView2 | 缺口 | — | — | — | 本机为 macOS，无可用 Windows WebView2 交互会话；已通过平台无关 Rust `cargo test` 与共享 Web 端验证 |

## 跨端旅程对账（Platform Parity）

| 场景/端 | 判断 | 测试 | 理由 |
| --- | --- | --- | --- |
| people/Web | retained | `src/IM/frontend/src/features/people/people-directory-page.test.tsx` | 本单仅新增侧边话题标题、独立改名与通知复用，未改动 Web 通讯录与联系人页面及接口语义 |
| people/iOS | retained | `src/IM/ios/UITests/LocalFirstLaunchUITests.swift` | 本单仅新增侧边话题标题、独立改名弹窗与前台横幅话题标题，未改动 iOS 通讯录与联系人页面及接口语义 |

> 平台覆盖诚实声明：iOS 端已完成 `xcodebuild test`（iPhone 17 Pro 模拟器 `NanoIMTests` 47/47 通过，含 `ThreadTitleTests` 3/3）及主 App 目标完整编译，未执行 iOS 模拟器交互界面截图实测，不宣称 iOS 界面视觉体验 `pass`。

## Findings 与闭环

| ID | 来源 | 严重度 | 摘要 | 修复提交与关闭依据 |
| --- | --- | --- | --- | --- |
| `A-1` | 编组 A Round 1 | HIGH | `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js` 契约生成物漂移 | `2f29d0218` 重新运行 `scripts/generate-client-contracts.ts`，`check:client-contracts` 归零，编组 A Round 2 `closed`。 |
| `A-2` | 编组 A Round 1 | HIGH | `thread-column.test.tsx:76` 因顶栏同显 `root.content` 导致 `getByText` 多节点冲突 | `2f29d0218` 将断言精确限定到顶栏与根消息节点，`thread-column.test.tsx` 15/15 通过，编组 A Round 2 `closed`。 |
| `A-3` | 编组 A Round 1 | MEDIUM | `design-review.md:34` 含仓外相对路径链接导致 `docs-check` 失败 | `2f29d0218` 改为纯文本引用，`./scripts/docs-check` 全绿，编组 A Round 2 `closed`。 |
| `A-4` | 编组 A Round 1 & 2 | HIGH | `sweepDueRetries()` 仅取最新 1 条回复可能在末尾 `NO_REPLY` 时卡死；Round 2 首修误引用不存在列 `last_error` 且缺少 `LEFT JOIN message_interactive` | `2f29d0218` + `14b585ec0` 改为拉取最近 12 条（联查 `message_interactive`）跳过非实质回复，无实质回复时更新 `attempts=?, retry_at=0, updated_at=?`，补齐场景 #8 与 #10 回归单测，编组 A Round 3 `closed`。 |
| `A-5` | 编组 A Round 1 | MEDIUM | 人↔Agent 单聊在 Agent 停用/陈旧/`relayedAgentIds=[]` 时可能回退至真人 PA | `2f29d0218` 在 `electCandidate()` 显式守卫 `conv.type==='direct'` 含 `agent:*` 成员时绝不回退 PA，补齐场景 #9 回归单测，编组 A Round 2 `closed`。 |
| `A-6` | 编组 A Round 1 | LOW | `packages/dsh-integration` 缺少直接覆盖 `runtime.oneshot_text` 的包级单测 | `2f29d0218` 在 `signature-native.test.ts` 新增 `runtime.oneshot_text`（`global` + `single_thread`、`tools: []`、`maxTokens: 2048`、工具块拒绝）单测 2/2 通过，编组 A Round 2 `closed`。 |
| `B-1` | 编组 B Round 1 | Blocking | Web 从主时间线打开话题时在 `GET /threads/:root_id` 返回前短暂闪现通用词 `"Thread"` / `"话题"` | `2f29d0218` 由 `MessagePane` 传入 `initialRootMessage` 供 `ThreadColumn` 在请求未返回前直接呈现已知标题或 0ms 兜底；编组 B 在 600ms 模拟公网 RTT 下对 `manual`/`auto`/新发根消息实测零闪烁，`thread-title.test.tsx` 补齐单测，编组 B Round 2 `closed`。 |
| `B-2` | 编组 B Round 1 | Minor Polish | 顶栏改名空白校验报错复用底部 `error` 区域（距顶栏约 750px） | `2f29d0218` 引入独立 `titleError` 紧贴 `<header>` 下方渲染（桌面与移动端 `gapBelowHeaderPx=0`，输入即清除），编组 B Round 2 `closed`。 |
| `P-1` | 编组 A Patch | MEDIUM | `notification-projector.ts` 未投影 `provisional`/`pending` 暂定标题 | `e891423bc` 对齐 `readStoredThreadTitle` 状态集合并补齐 `notification_hint` 断言，编组 A Patch Closure `closed`。 |
| `P-2` | 编组 A Patch | MEDIUM | `handleReply()` 陈旧 `pending` 精炼回收可能覆盖暂定标题 | `e891423bc` 遇非空暂定标题直接定稿 `status='ready'` 并守卫 `attempts >= MAX_AUTO_ATTEMPTS`，补齐单测，编组 A Patch Closure `closed`。 |
| `P-3` | 编组 A Patch | LOW | `parseGeneratedThreadTitleResponse` 对无 `title` 字段 JSON 对象误回退纯文本 | `e891423bc` 校验纯对象缺 `title` 时直接返回 `null` 并补齐单测，编组 A Patch Closure `closed`。 |

## 流程收口

- **开放问题**: 无
- **Canonical Spec 归并**: 已归并 `docs/specs/im/{conversations-messages,web-chat-ux,desktop-client,ios-client}.md` 并更新 `docs/specs/im/spec.md`（`> 对齐: feat-1182`）。
- **关键旅程录屏**: 已按最终前端构建在隔离 `--profile daily` 真实栈录制 H.264 MP4（1440×900，原速），保存路径（本机仓外）：`~/.cache/nano-evidence/journeys/feat-1182-thread-title-display/01-thread-title-journey.mp4`（说明与章节见同目录 `README.md`）。
- **验证资源回收**: 全部独立审查者闭环后通过 `./scripts/e2e-down.sh` 停止隔离栈并清理 `/tmp/nano-ios-build-feat-1182`。
