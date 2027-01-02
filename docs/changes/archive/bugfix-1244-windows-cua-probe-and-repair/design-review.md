# Gate 2 Design Review — `bugfix-1244-windows-cua-probe-and-repair`

## Round 1

### Metadata

- **Review target**: `docs/changes/archive/bugfix-1244-windows-cua-probe-and-repair/`（`spec.md`、`design.md`）
- **Scope**: Audit R3-20、R3-21 与产品决策 D3

### Verdict

**Approved**

方案完整覆盖三项根因修复与边界约束：
1. `evaluateWindowsDoctorOutput()` / `evaluateWindowsDoctorResult()` 严格 fail-closed，拒绝空输出、非法 JSON、空探针、无通过探针与 `ok: false`，同时完整保留 Session 0 诊断且绝不通过回退内置掩盖 Session 0。
2. Decision D3 明确优先校验系统候选双二进制完整性与 `doctor --json` 兼容性，移除 `--version` 盲判 `ready`，不兼容时自动回退并按需解压内置 `0.87.0`，且通过 `getLastVerifiedCuaDriver()` 确保 `DesktopBackend` 启动已验证二进制，同时继续尊重显式环境变量覆盖。
3. Node 与 Rust 双侧同步升级 `.cua-driver-ready.json` 记录提取文件 SHA-256（向下兼容旧标记），常规路径自动校验并自愈损坏二进制，`repair: true` 跳过短路强制原子重解压，并将修复超时预算对齐至 `12_000ms`（严格低于 15s RPC 上限）。
4. 独立拆出 `desktop-driver-extract.ts` 保持所有生产文件严格 <= 800 行，五端对齐矩阵准确反映无前端/iOS 契约变化。
