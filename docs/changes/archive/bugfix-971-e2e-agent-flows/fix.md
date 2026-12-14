# bugfix-971 附件往返和跨聊天跟进回归测试

## Relations

附件旅程见 feat-920（0c0726bdd），跨聊天旅程见 test_global_agent_inbox_critical_path.py。

## 原始报告

发布前内网验证依赖仓库外的两份适配副本。用户要求“你快修直接改了，速度”。

## 现象 / 复现

直接跑下列用例，附件场景创建单线程助手返回 422，跨聊天场景等待完整消息 ID 超时，后续向子任务发消息的旧参数也已失效。

## 根因

测试准备和录制响应未跟上创建限制、收件箱短引用和后台任务接口的变化。应保留文件内容验证和同一任务跨聊天修订后只回复原聊天的约束。

## 本次审查安排

独立 change-code-review 对照真实工具和断言，检查是否绕过附件读取或误把另起任务判成跟进成功。

## 修复

见 [事后设计](design.md)。只改测试和受控模型录制脚本。

## 验证

在仓库根目录运行以下命令。两项均通过，用时 54.03 秒。

```sh
python -m pytest -q --timeout=300 tests/e2e/critical_paths/test_agent_dm_and_attachment_roundtrip_critical_path.py tests/e2e/critical_paths/test_global_agent_inbox_critical_path.py
```

限制 Node 外部 TCP 连接后再次执行，2 passed in 53.33s。记录到 39 次回环连接和 2 次被拦截的连接。
