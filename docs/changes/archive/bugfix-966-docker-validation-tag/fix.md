# bugfix-966-docker-validation-tag · 手动验证镜像版本丢失首字母

## 现象与根因

[首发候选验证 49149880105](https://github.com/Mrchen116/nano-multiagent/actions/runs/49149880105) 的构建日志中，标签为 `validation-0eedd8f`，OCI version 为 `alidation-0eedd8f`。Resolve image tags 对所有首标签执行 `${VERSION#v}`，误删验证标签首字母，导致 smoke 严格相等检查失败。

## M1-fix

仅手动 validation_only 保留整个标签。正式 vX.Y.Z、自定义发布和 PR 的标签及版本规则保持原样。保留 smoke 和发布条件。先执行真实解析脚本复现，再用 Node 回归和本分支只验证的 Actions 核实。独立 change-code-review 检查分支隔离、原有契约与回归覆盖。仅涉及 CI，无产品契约变化。

## 修复与验证

仅在手动验证以外执行原先的首字母 v 剥离。新增测试直接执行工作流的标签解析脚本，旧版在 version 断言失败，修复后 `node --test tests/integration/release-im-image.test.mjs` 通过 3/3。手动验证与独立对照见 [审查记录](review.md)。
