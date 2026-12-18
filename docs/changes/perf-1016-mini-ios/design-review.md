# Design review

## Round 1

- reviewer: Codex iosdesign（独立审查）
- target: bd705e1dd，base 0ec590dc4
- review_mode: full
- mode_reason: 首轮覆盖完整设计及唯一里程碑
- started_at: 2026-12-18T19:13:24+09:00
- completed_at: 2026-12-18T19:13:49+09:00
- duration: 25s

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### Coverage 与证据

- 现状及目标。核对 `.github/workflows/ci.yml` 44–46、226–279，changes 分开输出 test、journey 和 archive。仅在 test 前分流可保留 archive 和其余托管路径。本人同仓、事件及两类触发人复核、当前合并树和 attempt 绑定覆盖外部来源、重跑及陈旧结果。未领取走云，已领取未知阻断，符合直接上线且不漏测的要求。
- 职责与资源。主账号只核验和回传，独立账号执行固定源码，比让公共工作流直接调度主机更符合信任范围。单并发、启动前准入、运行中看门狗与回收覆盖 CPU、内存、磁盘。普通账号隔离的适用前提是信任本人代码与依赖。
- 复用与验收。核对 `src/IM/ios/scripts/build.sh` 14–21、`ci-test.sh` 6–37、`scripts/tests/contract-server.ts` 85、138，可指定构建版本和目录，沿用原测试与动态端口临时 IM。M1 单组无并行冲突。合同测试、Mini 预检与实际 PR 对应分流、主机和 GitHub 结论，尚未执行实施验收。
- 仅 CI 调度，换用等价调度方式也不改变产品契约。无 delta、迁移、模型输入、客户端旅程或发行载体变更。无需专项、原型或录屏。

### 历史问题与 Issues

首轮，无历史问题，无阻断项。

### Recommendations

- R1-R1：用归档执行时显式传 `NANO_IOS_BUILD_REVISION`，避免默认读取缺失的 Git 元数据。
- R1-R2：Mini 预检区分临时 IM 定向和网络隔离。普通账号共享宿主回环，若宣称强制禁止访问生产端口，应通过受控监听验证拦截。另覆盖领取回执恰逢等待截止的分流结果。

### Author Resolutions
无阻塞，接受 R1。部署前核对权限、回环访问和版本。
