# M1-ci 验证

baddb52f6 相对 3cbfe7e49。先修改归档与选路断言，原工作流 3 failed，合并检出后 tests/contract/test_ci*.py 与 test_change_skill_archive_contract.py 199 passed。tests/contract/test_mini_ios*.py 58 passed。覆盖真实 Git 合并树、工具环境变化、非受信来源、API 异常、同尺寸错误内容、删除改名和中断。独立 git archive 输入清单从 0 到 640/640 项恢复。ruff check、format 和 docs-check 通过。

CI 配置与工具变动按全量处理，真实原生与托管验证见主 PR。合入后同一单元单独探针，按工作流从创建到结束计时，不能由局部命中推断总耗时。无产品变更和部署迁移。
