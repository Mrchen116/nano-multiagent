# Review: feat-1183-nodes-commercial-redesign

- **Reviewed HEAD**: `a3e80b489`
- **Base**: `origin/develop` (`09e42910e`)

## 评审结论

| 审查项 | 执行角色 / 能力 | 轮次 | 判断 | 摘要 |
| --- | --- | --- | --- | --- |
| Gate 2 设计与原型审查 | `change-design-reviewer` | Round 2 | Approved | `0 CRITICAL / 0 WARNING`，详见 `design-review.md` |
| 代码与 Delta-Spec 审查 | `change-code-review` | Round 2 | Approved | `0 CRITICAL / 0 WARNING`，Round 1 的 1 CRITICAL / 6 WARNING 全部修复并复审通过 |
| 前端体验审查 | `frontend-experience-review` | Round 1 | Approved | `0 CRITICAL / 0 WARNING`，`1280×800`、`900×640`、`390×844` 三视口实机视觉与交互验收通过（33 张截图，0 pageErrors） |
| 真实产品旅程审查 | `product-journey-review` | Round 1 | Approved | `0 CRITICAL / 0 WARNING`，隔离实机 `--profile daily` 端到端链路与 3 条 H.264 效果录屏全部通过 |

## 交付摘要

1. **统一商业化节点目录页（`/settings/nodes`）**：
   - 将桌面端本机托管节点以统一目录行置顶（紫色左描边 + `本机` 标签），彻底移除原本 1,299 行平铺在列表页的 `DesktopLocalComputerCard` 大卡片。
   - 取消健康已更新/源码部署节点的低价值横幅噪音，仅在可操作更新、进行中、失败、需升级桌面端、需恢复或本机异常/冲突时渲染紧凑行内提示条。
   - `unbound` / `takeover_available` / `foreign_owner` 继续由 `DesktopNodeOnboardingBanner inline` 清晰承载。
2. **设置中心内全宽统一节点详情子页（`/settings/nodes/:nodeId`）**：
   - 取代原 456px 右侧 `NodeDrawer` 抽屉；桌面宽屏与 `900×640` 持续保留设置中心左侧导航并高亮「节点」（`aria-current="page"`），顶部提供 `‹ 节点` 面包屑返回；移动端（`< 768px`）提供简洁顶部返回。
   - 扁平 `#f6f6f7` 画布与 `#ffffff` 卡片、1px 发丝分割线，彻底消除嵌套套娃框；统一本机与远端节点详情骨架（身份与生命周期、开机自启与网络代理、日常 Chrome、执行引擎与安全审核、可点击跳转的「此节点上的助手」、默认折叠的「高级与诊断」）。
   - 本机详情页底部采用上下文浮动保存条（干净态隐藏；仅改引擎/安全审核模型时热生效免重启，改本机环境变量时切换为平滑重启并在有活跃任务时二次确认）。
3. **兼容性与分解治理**：
   - 完整保留 `/settings/nodes?node=<id>`、`?pair_browser=1|<nodeId>`、`#node-<id>`、`/settings/nodes/:nodeId/agents/new`（不入设置中心）与 `in-app-im-link.ts`（`settings_node_detail`）以及 `getting-started.md` 文案同步。
   - 将原 1,299 行 `desktop-local-computer-card.tsx` 拆解为 `use-desktop-local-node.ts`、`desktop-local-node-detail-sections.tsx`、`desktop-local-node-advanced-card.tsx`、`desktop-local-save-bar.tsx` 与轻量兼容包装，所有变更文件 0 项源码体积阻断。

## Stage 4 审查修复闭环

- Group 1 Round 1 提出的 `1 CRITICAL / 6 WARNING` 全部修复并经 Round 2 独立复审通过：
  1. `guardrail-models-nodes.test.tsx` 补全 `returnTo` 为 `/settings/nodes/<nodeId>` 的严格断言。
  2. `?pair_browser=<nodeId>` 仅在节点在线且本地状态非 pending 时直跳详情页并开启配对。
  3. `NodeDetailPage` 补齐 `stillLoading` 竞态保护，避免本地/远端首次加载闪现「节点不存在」。
  4. `BrowserPairingSection` 在 `disabled` 态不自动触发 `defaultExpanded`。
  5. 统一本机冲突态 `conflictLocked` 与 `recheckBusy` 控制语义，禁止非法写入。
  6. 本地改名增加 `!canManageRemote` 守卫并在进入冲突态时自动退出编辑态。
  7. 目录行 `onKeyDown` 增加子元素目标判断与 `onlineCount` 统计一致性修正。
- Group 2 唯一 Minor 建议（窄屏长节点名换行微调）同步修复。

## 自动化验证

- `npx tsc --noEmit`：PASS
- 受影响 Vitest 套件（13 个测试文件 / 80 个用例，含 `nodes-page.test.tsx`、`settings-center.test.tsx`、`in-app-im-link.test.ts`、`guardrail-models-nodes.test.tsx`、`desktop-local-computer-card.test.tsx`、`desktop-workspace.test.tsx`、`desktop-client.test.tsx`、`custom-acp-worker.test.tsx`、`web-browser-pairing.test.tsx` 等）：PASS
- `npm run build`：PASS
- `./scripts/docs-check`：PASS
- `python3 scripts/check_source_size.py --base origin/develop`：PASS（0 blocking）
- `python3 scripts/check_platform_parity.py --base origin/develop`：PASS
- `python3 scripts/check_change_unit_archived.py --base-ref origin/develop --head-ref unit/feat-1183-nodes-commercial-redesign`：PASS

## 实机验收与效果视频证据（保存在仓库外缓存目录）

- Stage 4 三视口实机截图（33 张）：`~/.cache/nano-evidence/feat-1183-stage4/`
- 效果录屏与逐帧检视目录：`~/.cache/nano-evidence/journeys/feat-1183-nodes-commercial-redesign/`
  - `01-nodes-list-and-detail-1280x800.mp4`（隔离实机 `--profile daily` Web 端节点目录、连接弹窗、全宽详情子页、内联改名、引擎/助手/高级诊断与面包屑返回）
  - `02-desktop-local-node-detail-1280x800.mp4`（真实构建前端 + Playwright Desktop boot 上下文与 `/desktop/v1/*` 本地 fixture 演示本机置顶目录、本机详情页、引擎勾选唤出浮动保存条免重启热生效与高级诊断展开）
  - `03-nodes-responsive-mobile-390x844.mp4`（隔离实机移动端 `390×844` 节点列表与全宽详情子页浏览及返回）
