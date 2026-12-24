# 局域网同源浏览器无法查看已授权轨迹

## 现象与复现

在普通 HTTP 团队用局域网 IP 打开 IM。绑定在线节点并登记可查看的会话，使用同一来源连接聊天和已准备好的轨迹。聊天收到 stream.ready，轨迹 prepare 成功后浏览器连接却以 1008 关闭。交接探针在 287ff33ac 用相同短票改回配置来源即可收到 ready。

## 根因

40a79bf56 的 trajectory.ts 浏览器入口只传 Origin，共享 isTrustedBrowserOrigin 缺少用于匹配 Host、协议和监听端口的请求。聊天入口已传请求。单点恢复既有规则，按 Bugfix lite 的 M1-fix 执行，独立代码审查覆盖来源、授权与短票回归。无客户端契约、节点路由或历史会话裁决变更。

## 修复

浏览器轨迹握手向共享判断传入 Fastify 请求，使普通 HTTP 团队也能按实际协议、Host（含端口）与 IP 字面量核对 Origin。来源检查仍在消费短票前执行。未改变 HTTP 登录、节点连接、权限或票据规则。

## 验证

- 新增 trajectory.test.ts 真实进程用例，回环连接使用实际随机端口和局域网 Host。修复前等待轨迹首帧超时，修复后聊天及已授权轨迹分别收到 stream.ready 和带匹配 observerId 的 ready。缺来源、跨站、错端口、错协议、同名 DNS 主机均关闭 1008，拒绝后原票可用，成功后重放关闭 1008。
- IM build 和 typecheck 通过。根目录运行 pnpm exec vitest run apps/im-server/tests/{gateway-ws-origin,solo-bootstrap,e2e/trajectory}.test.ts --maxWorkers=2，首次已有首帧超时用例记录异常长耗时后失败，原命令重跑 17/17 通过。公网模式、HTTPS 和 Solo 的来源分支由既有共享判断测试覆盖。
- 隔离 Chrome 将 192.168.1.50 映射至回环，加载真实 Web 登录页，使用临时账号既有令牌在页面内请求聊天票与轨迹准备，通过原生 WebSocket 收到两条就绪帧。配置来源为回环时该 IP 的浏览器登录和刷新返回 403，未走通表单到轨迹界面的点击流程。本次仅修握手，页面无交互改动，首帧以协议断言验证，无完整界面录屏。Windows 实机另行联验。
