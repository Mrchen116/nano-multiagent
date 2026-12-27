# Windows 发布与更新测试隔离设计审查

## Round 1

### Metadata

- reviewer 为独立审查 Agent `/root/design`
- target 为 `3eadd418b656835867b4c5806b36a14eda2b1b2a` 的 incident.md、design.md 与 M1，基线 `origin/develop@2e9325081`
- review_mode 为 full
- mode_reason 为首次 Gate 2，覆盖整个设计及基线
- started_at 为 2026-12-22T15:41:57+00:00
- completed_at 为 2026-12-22T15:43:00+00:00
- duration 为 63 秒

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### Coverage 与证据

- 核对运行 51091637783 的原始日志。157762927021.log 第 1035–1472 行的 9 项发布失败中，7 项出现真实 Git 仓库错误，2 项缺少上传副本。第 1486–1515 行的进程用例均得到 failed。157762927076.log 第 4457–4459 行记录系统 curl.exe 对 GitHub 的请求返回 404。比对 ba55d3c04 至 2e9325081，三个测试、发布入口与 update-worker.ts 无差异。日志没有证明发生实际发布。
- 发布与下载路径分别从 scripts/publish-node-release.mjs 第 30–48、109–148 行和 apps/node/src/update-worker.ts 第 28–34、172–193 行核对。前者同步执行 git、gh、curl，桌面材料还经 scripts/release-im-image.mjs 的 tar 校验。后者在模块加载时绑定异步执行函数并优先选择系统 curl。测试进程提前加载本地命令路由可同时覆盖两者。单改 PATH 无法覆盖绝对路径。按场景限制命令、缺失即失败、移除凭据和保留真实解包、摘要与元数据校验，符合隔离约束。
- 复核 node-release.test.ts 第 36–178 行与 node-updater.test.ts 第 74–97 行。保留匿名请求、HTTPS 及重定向限制、上传字节、发布模式、拒绝覆盖、失败后旧清单、私有 pnpm 执行与无效地址和错误摘要断言，配合缺失替身反例，可区分预期拒绝与命令提前失败。
- 进程失败的具体异常未见于两条断言输出。update-process.test.ts 第 64–81 行构造无平台的 tgz，按 update-worker.ts 第 475–507 行，在 Windows 必然无法通过目标平台判断。设计给 Windows 提供两个受管版本，替代 Crewden.exe prepare 的外部动作，保留第 200–209 行的安装身份复核。Unix 继续走实际 installRelease。两端都经过 NodeUpdater 的租约与交接、worker 第 513–600 行的停止、切换、注册验证及失败恢复。旧 PID 消失、新 PID 与版本摘要、switching 后 verifying 或 rolling_back 仍是验收依据。
- Windows 宿主复用 windows-host.test.mjs 中的版本目录、runtime/node.exe、.ready 和 serve。packaging/windows-host/GatewayHost.cs 第 79–109、201–219、258–285 行确认 serve 可绕开任务注册，并依据租约选版本、经命名管道核对 PID 与出生时间。使用临时配置和回环 IM，清理限于自有进程。该职责留在测试夹具，不给生产模块增加绕过可信命令的接口。
- docs/specs/gateway/service-lifecycle.md 第 372–384 行要求固定版本校验、成功切换和启动失败恢复。测试替身形式可以替换，外部行为和生成契约均不变，no spec delta 合理。五端矩阵覆盖受影响的 Node 平台。无新增交付载体、交互、模型输入、部署或迁移，无需产品旅程或上下文专项、原型、录屏或部署提示词。
- 单一 M1 无并行冲突，范围限定三个测试及辅助文件。审查组 A 先查隔离再在本机和原生 Windows 定向运行，原始失败、缺失替身、真实进程及退出证据均有对应验收位置。临时工作流限自身分支且收尾删除，不调整既有 CI 保障。本轮只审设计，未执行旧测试或触发 CI，实际结果待 M1 验收。

### 历史问题闭环

首次审查，无历史问题。

### Issues

无。

### Recommendations

- R1-R1 可让缺失替身反例直接核对被拦截的命令及拒绝原因，避免把环境中恰好缺少工具造成的非零退出当成隔离成功。

### Author Resolutions

R1-R1 accepted。M1 缺失替身反例核对命令名及拒绝原因，避免用任意非零退出代替证据。
