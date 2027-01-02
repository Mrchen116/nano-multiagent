# bugfix-1238 Gate 4 审查结论与验收证据

- **受审版本**：`unit/bugfix-1238-workspace-absolute-path-validation`
- **总体结论**：`Approved`
- **开放问题**：无

## 审查结果

| 审查编组 / 能力 | 判断 | 证据摘要 |
|---|---|---|
| `change-code-review` | `pass` | 已核对 `packages/product-contracts/src/workspace-path.ts`、`apps/node/src/{configuration,capability-requests,node-command-handlers}.ts`、`apps/im-server/src/{control,control-routes}.ts`、`src/IM/frontend/src/features/settings/agents/agent-create-page.tsx` 与 `src/IM/frontend/src/i18n/{zh,en}.json`：Windows 盘符/UNC、POSIX 绝对路径与跨系统 `'any'` 预检边界清晰；Node 在 Global 比较与 `mkdir` 之前权威拒绝非法路径且零磁盘副作用；IM 将 `workspace_path_invalid` 纳入 `safeRejections` 并返回 HTTP 422；前端文案移除不实 `~/` 声称并补充提交前校验、聚焦与错误映射；所有新建/改动生产文件与测试文件均符合行数约束。 |
| `product-journey-review` | `pass` | `creation` 旅程 Web 端自定义工作区创建体验与跨平台错误反馈已通过 `agent-create-workspace-path.test.tsx`、`agent-create-workspace.test.tsx`、`agent-create.test.tsx` 与 `cli-main-runtime.test.tsx` 全绿验证；iOS 端无新增必需协议字段，沿用原生创建恢复测试与服务端权威 422 兜底。 |

## 多端旅程核对

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| creation/iOS | retained | src/IM/ios/Tests/AssistantCreationRecoveryTests.swift | iOS 已有助手创建表单未新增必需客户端协议字段，工作区路径沿用既有表单提交流程，并由 IM Server 与目标 Node 权威校验统一返回 HTTP 422 `workspace_path_invalid` 兜底，无需修改 iOS Swift 业务代码。 |
| settings/Web | retained | src/IM/frontend/src/features/settings/agents/agent-edit.test.tsx | 助手创建后 `workspace_root` 在编辑设置页为只读不可变字段；本次仅加强创建阶段与 IM/Node 显式 `workspace_root` 绝对路径校验，未改变设置编辑页字段与保存契约，已实跑 `agent-edit.test.tsx` 复验无回归。 |
| settings/iOS | retained | src/IM/ios/Tests/AgentContractsTests.swift | iOS 助手设置页不提供 `workspace_root` 修改入口，本次在 IM/Node 新增的 `workspace_path_invalid` 校验不影响既有设置读取与更新协议，且已同步更新 `NativeHTTPValidation.js` 校验包，无需改动 iOS 设置页代码。 |

## 自动化验证记录

- **包构建与客户端契约**：
  - `pnpm --filter @nano/product-contracts build` -> passed
  - `pnpm exec tsx scripts/generate-client-contracts.ts --check` -> passed
  - `pnpm --filter "@nano/node..." build` -> passed
  - `pnpm --filter "@nano/im-server..." build` -> passed
- **Node & IM Server Vitest**：
  - `pnpm exec vitest run apps/node/tests/workspace-path-validation.test.ts apps/node/tests/configuration.test.ts apps/node/tests/node-rpc.test.ts apps/im-server/tests/workspace-path-validation.test.ts apps/im-server/tests/configuration-boundaries.test.ts apps/im-server/tests/control.test.ts apps/im-server/tests/agent-settings.test.ts` -> `7 files, 92 passed, 0 failed`
- **Frontend 类型检查与 Vitest**：
  - `cd src/IM/frontend && npx tsc -b --noEmit` -> `0 errors`
  - `cd src/IM/frontend && npx vitest run src/features/settings/agents/agent-create-workspace-path.test.tsx src/features/settings/agents/agent-create-workspace.test.tsx src/features/settings/agents/agent-create.test.tsx src/features/settings/agents/cli-main-runtime.test.tsx` -> `4 files, 69 passed, 0 failed`
  - `cd src/IM/frontend && npx vitest run src/features/settings/agents/agent-edit.test.tsx` -> `1 file, 56 passed, 0 failed`
- **仓级门禁**：
  - `python scripts/check_source_size.py --base origin/develop --head HEAD` -> `0` 阻断
  - `python scripts/check_change_unit_archived.py --base-ref origin/develop --head-ref unit/bugfix-1238-workspace-absolute-path-validation` -> passed
  - `python scripts/check_platform_parity.py --base-ref origin/develop --head-ref unit/bugfix-1238-workspace-absolute-path-validation` -> passed
