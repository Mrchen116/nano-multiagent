# bugfix-1236 设计审查

## Round 1

- reviewer: Change Unit Design Reviewer
- target: `docs/changes/archive/bugfix-1236-desktop-updater-unsaved-protection/spec.md`, `design.md`
- review_mode: full
- Verdict: Approved

### Coverage 与证据

- **R3-08 完整性**：`composer-draft-store.ts` 的 `hasAnyVolatileComposerUploads` / `subscribeVolatileComposerUploads` 覆盖所有会话与话题的 `queued` / `uploading` / `failed` 三种易失状态（符合决策 D2），并通过 `useHasDesktopUnsavedForm` 在根级路由布局保持生效；6 处遗漏表单均已定位且边界清晰（`account-security-card.tsx` 严格隔离 OAuth 路径）。
- **R3-19 正确性**：单飞协调器在模块级串行化常规 POST，从根源消除慢速旧 `false` 覆写新 `true` 的竞态；失败退避（`300ms` → `600ms` → `1200ms` → `2400ms` → `5000ms`）与 `visibilitychange`/`pagehide`/`focus`/`online`/`desktopWindowEvents.context` 重同步形成闭环，且 `keepalive: true` 仅作客户端 `fetch` 选项不破坏契约。
- **工程约束**：将 ACP 弹窗脏态判定抽为纯函数放入 `custom-acp-env-fields.tsx`，确保 `custom-acp-worker-modal.tsx` 不突破 800 行源码门禁；五端对齐矩阵准确反映前端共享与 iOS/Node 豁免边界。

### Issues

无。

### Verdict

Approved
