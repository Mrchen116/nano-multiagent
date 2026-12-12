# M1 审计和验证

基线 6ef665a0a。现有设置组件测试传入的联系人没有 health，原三态规则用例从头像开始。新增两条真实视图回归在旧投影均收到 online；改用完整快照后两条通过。未改事件缓存。内存暂时把快照健康固定为 null 时同两条重新失败，Vitest 退出 1。

## 横向核查

[设计](../design.md)中的 610 个初筛结果只反映手工投影的数量。另用 TS 编译器检查同一批文件，查找从同一标识符显式读取至少两个属性、有推导目标类型且无 spread 的对象，按目标可选字段与来源同名而结果未赋值筛查。543 个有上下文的候选中命中 20 处，逐处核对如下。

| 位置 | 处数 | 处理依据 |
|---|---:|---|
| IM install、messaging、worker-permission-cards | 3 | 本地 manifest 排除在线兜底，外部消息不带内部卡片，待批卡片尚无决定 |
| Node model-setup、DSH dreaming、轨迹 navigation-model | 3 | 推理描述使用外层模型 id，子任务不复用父句柄，独立运行以 launchRuns 持有来源 |
| PA heartbeat、single-thread、worker-approvals、work-projection | 4 | 心跳在查询前后校验代次，审批受代次作用域或外层信封保护，跨页只带摘要必要事实 |
| Desktop 服务器切换、Web OAuth | 4 | 局部更新合并原平台，登录会话不复制刷新令牌 |
| 模型配置、聊天菜单、任务视图 | 6 | 四处显式 name 到 display_name 转换，菜单坐标改名，任务列在布局外渲染 |

没有据此确认新的用户故障。这个启发式看不到无目标类型的映射（包括本次原始错误），也不覆盖所有 spread、动态对象、原生语言和运行时语义，故不把它升格为全仓阻断规则。历史 831、687 的既有行为回归均在本机通过，保留会话身份和代次保护。状态点相关路径由实际消费者类型而非名字匹配保护。

## 反例

用 TypeScript CompilerHost 内存替换并读取生产调用诊断。删除快照 health 报 TS2741，设置投影只留下 node_status 时两视图均报 TS2322，省去判断第二参数报 TS2554，横幅删除 health 报 TS2345，新群 Agent 删除 status 报 TS2322。用户流补丁没有 health 保留状态，显式 null 清除。Web CI 的 tsc -b 和 Vitest 分别承接结构与传值，未修改工作流。
