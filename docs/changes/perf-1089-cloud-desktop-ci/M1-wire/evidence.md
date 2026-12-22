# macOS wire 验证

## 同作业内的编译与测试

基线 d1040208c，macOS arm64，Cargo 1.93.1，CARGO_INCREMENTAL=0，CARGO_BUILD_JOBS=3。与 CI 同样使用 Node 24.22.1、pnpm 11.7.0，安装冻结依赖，构建 Node 和 IM 依赖闭包并在前端执行 npm ci。Cargo 额外使用 --offline -v。原件保留于本机临时目录 /tmp/perf-1089，未提交。

- before.log 从缺目录开始，依次执行 cargo test --manifest-path apps/desktop/Cargo.toml --locked --offline --no-run -v，后两次分别追加 --test im_auth、--lib。两次均报告 Dirty crewden-desktop，原因是 the file `capabilities` is missing，构建用时 45.85、24.35 秒。仅比较编译阶段。
- after.log 在 mkdir -p apps/desktop/capabilities 后运行 CI 原三条测试（附 --offline -v）。首次编译 28.01 秒，普通测试通过 149 + 9 + 1，三个 ignored 在后两次实际运行，分别通过 1、2。两次均为 Fresh，编译阶段 0.44、0.18 秒。首次冷热条件不同，不比较。生成的 gen/schemas/capabilities.json 与 before-acl.json 均为空对象，cmp 一致。
- invalid.log 在该目录临时写入仅含左花括号的 JSON，再次 mkdir -p 后执行 --no-run --lib。Cargo 检出目录改变，Tauri 解析失败，退出 101。移出临时文件后 recovery.log 同命令重新构建成功，权限清单不变。

## 保障与范围

- red.log 是原工作流未准备目录时新增测试的预期失败。green.log 为 pytest -q tests/contract/test_ci_change_scope_contract.py 共 109 项通过。cases.py 在内存去掉认证 ignored、给 lib 失败添加放行、允许认证步骤报错继续，三者均被拒绝。cases.log 另验独立候选、仅 wire、两者、均无、共享协议、共享翻译、混合未知七种分流。
- replay.py 对 git log --first-parent --merges -100 d1040208c 的每个合并，调用 ci_change_scope 的 _git_touched_paths 取第一父到第二父三点差异，按 PR 分类并应用未知路径全包规则。base.json、after.json 全部输出逐字节一致，分布见设计。此项为路径回放，非 100 次远端耗时实测。
- 历史远端基线链接见 motivation.md。检查实际 PR 时分别记录排队、步骤、作业与整轮耗时，链接随 PR 交付。候选与 wire 环境不同，两套 Cargo 测试均保留。
