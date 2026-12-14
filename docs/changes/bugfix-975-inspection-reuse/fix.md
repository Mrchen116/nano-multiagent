# bugfix-975 Windows 检查租约遇 PID 复用后恢复

## Relations

- Related: refactor-682，gateway/agent-capabilities.md

## 原始报告

2026-12-14 现场附件 Pasted text.txt 第 3 项（Windows 11 + WSL IM）：“节点 capabilities 持续 503 Catalog inspection unavailable，所有 agent 回合报"Runtime input acceptance is unavailable"；inspection 在 recovery 阶段反复 catalog_cleanup_failed（实测 27 次）。”

## 现象 / 复现

在隔离检查目录放入 id/pid 租约，使其 PID 指向晚于租约启动的无关进程。重复请求与重启都无法通过 recovery。聊天报错另查因果。

## 根因

0812c67ef 引入的独立检查要求回收前确认 worker 退出，保护聊天与存活状态。recover 只区分 PID 不存在、标记匹配和身份不明，无法区分 PID 后来被分配给其他进程。失败后新请求仍读到同一租约。必须保留身份不明时的拒绝和正常孤儿清理。

## 本次审查安排

独立代码审查 M1-fix，核实存量租约的时间证据、进程与目录安全、重试和重启，用隔离子进程与模拟 Windows 查询复核。后台恢复无可视操作，不录屏。
