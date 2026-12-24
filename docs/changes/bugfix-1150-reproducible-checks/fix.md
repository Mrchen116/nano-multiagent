# 分辨三条间歇失败的实际触发条件

基线 6ed3f9fde。macOS 自启动用例在重新模拟登录后已登记 IM，却未等到 ready 且 connected 的本地状态。主干 CI 51500601350 第一次运行时，后端 4/6 的 resident-catalog-parity 返回 unmounted_custom_agent_plugins，iOS InteractiveRuntimeTests 等待“确认安排”超时。三项均曾原样复跑通过，尚无共因证据。

## M1-fix

按失败边界分别查运行时输入、状态顺序与夹具隔离。先取差异证据再修改，保留原有断言、时限、真实进程与 CI 选择，禁止用重试掩盖失败。新探针只作用于隔离环境，不操作生产数据。核实修前、修后与未证实部分，独立审查修复和测试。
