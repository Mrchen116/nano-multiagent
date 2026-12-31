# 节点凭据保护设计审查

## Round 1

- reviewer / target 为独立审查者 `/root/credential_review`，`904988681` 上 feat-1252 首稿 spec、design 与 M1 骨架。
- review_mode 为 full，mode_reason 为 Gate 2 首轮，覆盖 S1–S5 及全部跨端边界。
- started_at 2026-12-30T22:57:45+09:00
- completed_at 2026-12-30T23:00:00+09:00，duration 135s

### Verdict

Issues Found，3 CRITICAL / 1 WARNING。无历史问题。

### Coverage 与证据

- S1、S2 的入口成立。Web `model-services-panel.tsx:389,444,509`、iOS `ModelServiceModels.swift:273–284`、Desktop `im_proxy.rs:237` 对应 IM `onboarding.ts:80–108,184–194`、`node-control-helpers.ts:347–354,414–424` 与节点 `node-command-handlers.ts:156–197,293–297,376–445`。在构造请求前封装、节点按用途解封，保留模型同源和确认规则、聊天卡片独立门槛，符合职责。公钥登记核对见 `gateway-registration.ts:75–77`，密钥及用途分离见 `channel-credentials.ts:158–194`。复用合理，首次信任、HTTP 会话与本机边界已说明。
- S3–S5 的产品保证及 delta 主要落点正确，通道、恢复与事件源的差异见下。单一 M1 无并行冲突，双读未要求生产批量改写。保留现有布局和明确文字替换无需原型。真实包、非回环 HTTP、录屏及跨层合成标记观察与影响相称，Google 外部验证仍是发布前置。未改变模型工具语义。此轮只审设计，不作实现、画面或实网验收。
- 用户新增的管理员重置链接约束与 IM 身份另案相容。现行 `docs/specs/im/auth-tenancy.md:351–365`、`apps/im-server/tests/auth-email-recovery.test.ts:330–369` 可承接回归，冻结首稿未载该澄清。

### Issues

- **R1-C1 · CRITICAL**　spec:30–32、design:47,69,102,123 将飞书视为可离线新写。现行 `docs/specs/im/agents-nodes.md:655–666`、`apps/im-server/src/channels.ts:875–901`、`apps/im-server/tests/agent-settings.test.ts:191–215` 明确拒绝全部离线变更。应保留离线只读和在线受理后断线续用，分别验收。否则将放开原权限条件，且与要求保留的 Scenario 正面冲突。
- **R1-C2 · CRITICAL**　design:67–71 只保留上次密文，以解密确认生效，无法兑现 S4。飞书换 App ID 后旧密文绑定的是旧 ID。即使新密文能解开，`managed-channels.ts:229–235,267–293` 已写缓存并停旧实例，之后 `packages/channels/src/feishu.ts:114–119` 才检查身份；`packages/personal-assistant/src/event-sources.ts:504–541` 对解密或启动失败也会移除实例。须明确保留完整已确认目标和版本、节点缓存及切换判据，区分已解密、已应用、已连接。验收可解密但鉴权或启动失败再断线重启，旧配置仍可用，不恢复已撤销项。
- **R1-C3 · CRITICAL**　design:63,71,81 未覆盖首次注册时仅存节点的旧通道。节点 `apps/node/src/channel-host.ts:218–229` 及 `managed-channels.ts:88–112,163–166` 从本机配置或既有缓存引导，IM `channels.ts:538–598` 可能尚无记录。此时按中心既存记录判 v1 会拒绝正常升级。明确由节点在首次 bootstrap 前将本机旧凭据按当前归属封为 v2，保留资源身份，与已有中心清单双读分开验证。
- **R1-W1 · WARNING**　design:75–77,117 未覆盖聊天提案发起 Gmail 的失败恢复。`apps/im-server/src/event-source-proposals.ts:437–487` 先建来源，后发起 OAuth，最后标记提案已确认。增加节点往返后，若取得 challenge 时断线，重试同一卡片可能重复建源。应明确同一提案沿用同一来源，从设置或卡片续办，并覆盖失败后重试与正常授权两种旅程。

### Recommendations

无额外要求。

### Author Resolutions

- R1-C1 accepted。agents-nodes.md 的离线只读和已受理续办具有不同条件。已改 S3、取钥、持久清单与 M1。
- R1-C2 accepted。核实 managed-channels.ts 与 event-sources.ts 后删除了仅靠旧密文回滚的假设。S4 与“切换边界”明确保护完整旧条目的时点，保留当前已受理后外部连接失败与换绑停旧语义，避免突破用户指定的现状。
- R1-C3 accepted。按 channel-host.ts 与 channels.bootstrap 的现有本机首引导增加 v2 封装与双路径验收。
- R1-W1 accepted。按 event-source-proposals.ts 创建顺序规定了异步授权前的原子确认、重入与续办。
- 另依用户明确补充，增加 S6 管理员生成和复制一次性重置链接的回归，不改登录或重置协议。

## Round 2

- reviewer / target 为独立审查者 `/root/credential_review`，`904988681` 上 feat-1252 修订稿及 Round 1 Author Resolutions。
- review_mode 为 full，mode_reason 为 S3、S4 受理边界调整及 S6 新增用户约束，重核核心流程、契约与 M1。
- started_at 2026-12-30T23:01:17+09:00
- completed_at 2026-12-30T23:01:58+09:00，duration 41s

### Verdict

Approved，0 CRITICAL / 0 WARNING。

### Coverage 与证据

- S1、S2、S5 的 Web、Desktop、iOS、IM、Node 与运行时组装见 Round 1 Coverage。对照 design:14,29–33,41–65,81–90，客户端封装、注册公钥、用途隔离、敏感回执、无明文降级、同源沿用与原卡片门槛仍匹配。部署不需批量改写。无法独立确认网页来源、旧端首次明文请求及 Google PKCE 发布前置均已标明。
- S6 沿用 `company-members-page.tsx:51–53,129–175` 的生成和复制入口，`identity-routes.ts:1181–1189` 由管理员发起，`identity.ts:1496–1529,1563–1585` 负责成员条件、摘要、15 分钟期限、单次消费和旧会话撤销。design:25,112,125 保留 IM 自身责任，节点离线可用，符合 `auth-tenancy.md:351–365`。保留 `auth-email-recovery.test.ts:272–369` 与独立浏览器角色实测安排，未扩大保密声明。
- design:96–131 按现有产品入口与实际包验证，录屏和敏感信息遮挡适当，未新增布局决定或模型工具语义。单 M1 覆盖 S1–S6 及下面的恢复路径。delta 归属与现行条件相容，身份协议保持不变。本轮只审设计，尚无产品实测结论。

### 历史问题闭环

- **R1-C1 · closed**　Author accepted。spec:32–34、design:49,71,125 已区分离线新写拒绝与在线受理后续办。符合 `agents-nodes.md:655–667` 及 `agent-settings.test.ts:191–215`。
- **R1-C2 · closed**　Author accepted，按保留现有体验校准失败承诺。spec:38–40、design:73,125 分开未受理、本地验证、实际运行。保护完整旧条目及缓存，已换绑或撤销的不复活。已应用后第三方鉴权或启动失败按现行规则报告和重启，不自动恢复旧身份。符合 `external-channels.md:441–473` 及 Round 1 查明的实际启动顺序。
- **R1-C3 · closed**　Author accepted。design:75,125 对应 `managed-channels.ts:88–112,163–166` 与 `channels.ts:538–598`，仅中心要求首次引导时在节点本地重封，保留通道身份，禁止旧缓存覆盖已有权威清单或删除记录。
- **R1-W1 · closed**　Author accepted。design:79,125 针对 `event-source-proposals.ts:411–429,437–487` 的建源与确认分离，在网络请求前原子关联提案与唯一来源，重复确认复用，删除后终止，断线可从原来源续办。

### Issues 与 Recommendations

无。

### Author Resolutions

复核通过，R1 四项已闭环，R2 无新增问题。设计完成，实施与跨端验收尚未执行。

## Round 3

- reviewer / target 为独立审查者 `/root/credential_review`，`24ae13adf` 上 feat-1252 兼容期修订稿。
- review_mode 为 full，mode_reason 为用户授权过渡期旧路径可见原文，改变了保密边界、协议选择、升级及回退条件。
- started_at 2026-12-30T23:21:36+09:00
- completed_at 2026-12-30T23:23:06+09:00，duration 90s

### Verdict

Issues Found，1 CRITICAL / 2 WARNING。

### Coverage 与证据

- S1–S6 复核 Round 1、2 入口与 design:14,41–43,71–107。保密承诺缩至已协商密封路径，HTTP 与接收方界限清晰，卡片原限制、身份与重置流程不变。R1-C1/C2/C3、R1-W1 仍 closed，见 design:95–103 的只读、受理与启动区分、双读首引导和提案幂等，作者已于前轮处理。
- S7–S9 对照 `im-identity-http.ts:166–179`、`im-chat-frames.ts:198–220`，能力声明可兼容追加。design:59 的新鲜响应约束应使用实际请求，符合 `use-auth-config.ts:55–87` 存在旧缓存和 404 默认值的现状。保护下限按设备持久化，版本化路由隔离，握手前恢复按清单格式双读，符合 IM/节点分工。兼容关闭由部署者决定，未安排批量数据迁移。
- design:123–158 的真实包、八组合、录屏与按协议分开取证合适，单 M1 可统筹接口，未改变模型工具语义或要求新增布局。delta 目标适用。下列问题需补齐设计和验收。本轮未运行产品或访问外部账号。

### Issues

- **R3-C1 · CRITICAL**　spec:69、design:113 承诺漏升旧端能看到更新提示，部分已发页面没有对应错误显示能力。`src/IM/frontend/src/features/settings/nodes/browser-pairing-section.tsx:19–42,167` 只识别四种固定错误，其他一律提示检查电脑在线状态，用户可能反复提交旧请求。不能仅约定返回新版错误码。对能显示服务端文案的入口沿用旧格式，对固定文案入口明确可达的更新通知渠道和切换前置，按实际可达范围写 S9。用保留旧页面在严格模式提交配对，验证用户能找到升级动作且配置未改变。
- **R3-W1 · WARNING**　spec:60、design:111,154 未区分已载入表单与尚未访问的懒加载页面。`src/IM/frontend/src/app/router.tsx:40–41` 按需加载模型和引导，`apps/im-server/src/server.ts:831–844` 只查当前 dist，旧资源缺失时 `lazy-chunk-recovery.ts:54–56,258–280` 自动重载。明确保留支持期旧哈希资源，或将保证限定为不因协议强刷、沿用既有资源失效恢复。分别验收旧表单提交与旧标签升级后首次进入模型页。
- **R3-W2 · WARNING**　design:65,69,103–107 没有明确旧 Gmail 回调在兑换中跨代并发的提交条件。`apps/im-server/src/event-sources.ts:763–769,791–799,850–881` 旧 state 不存来源版本，先消费再异步兑换，写入时读取当时最新版本递增。旧兑换已开始后再使待办失效，仍可能覆盖较晚完成的新授权。应让两代回调共用同一来源的提交条件，包括已消费尚未完成及升级前无版本的记录。验收旧回调等待期间新授权完成，迟到结果不覆盖新连接。

### Recommendations

无额外要求。

### Author Resolutions

- R3-C1 accepted。旧 browser-pairing-section.tsx:19–42 将未知错误固定映射为检查在线。S9 与“风险与回退”规定可显示处原位提示，固定文案入口依赖切换前已送达的团队更新通知，缺少可达渠道继续兼容。
- R3-W1 accepted。server.ts 只服务现有 dist，懒加载恢复可能重载页面。S7 与 Web 发布契约增加旧哈希资源保留、已填表单及未加载页面的分开验收。
- R3-W2 accepted。event-sources.ts 的旧回调在授权完成后才重读当前版本。两代回调现共用申请代次与提交条件，已消费在途和无版本老记录均有验收。

## Round 4

- reviewer / target 为独立审查者 `/root/credential_review`，`24ae13adf` 上 feat-1252 混版兼容修订及 Round 3 Author Resolutions。
- review_mode 为 delta，mode_reason 为旧端通知、静态资源保留和 Gmail 提交并发的有界修订，协议分工、用户授权和里程碑数量不变。
- started_at 2026-12-30T23:24:07+09:00
- completed_at 2026-12-30T23:24:34+09:00，duration 27s

### Verdict

Approved，0 CRITICAL / 0 WARNING。

### Coverage 与证据

retained_from: Round 3。S1–S6 的其余入口、S7–S9 的版本路由、旧设备兼容与禁止降级，保留前轮契约及组装证据。R1 四项仍 closed。design:59 已明确独立读取能力，避免 `use-auth-config.ts:65–76` 的缓存和 404 默认值。design:123,156–163 对应正常增量 schema、每版发布脚本与真实旧包验收，无需单独迁移历史数据。本轮仅审方案。

### 历史问题闭环

- **R3-C1 · closed**　Author accepted。spec:69、design:114–115,157 区分能展示服务端文案的入口和 `browser-pairing-section.tsx:19–42` 的固定错误。关闭前须有可查通知、可用更新包及离线成员覆盖，缺失则继续兼容。以旧页面和真实可查的测试通知核验升级动作及零写入。
- **R3-W1 · closed**　Author accepted。spec:60、design:113,157,163 将不可变哈希资源和懒加载依赖按原 URL 纳入发布产物，保留当前 HTML。符合 `server.ts:831–844` 的静态服务边界。分别验证升级前已填表单及尚未加载 `router.tsx:40–41` 的旧标签，覆盖重载风险。
- **R3-W2 · closed**　Author accepted。design:109,157 以最新授权尝试、原归属和预期版本统一约束两代提交，覆盖 `event-sources.ts:763–769,791–799,850–881` 的先消费、后兑换窗口。旧写入者排空，无法判定的历史待办改在原来源重新授权。可控同步点覆盖迟到与反向完成，核查未覆盖新连接或重复推送。

### Issues 与 Recommendations

无。

### Author Resolutions

复核 R4 无新增问题，兼容期决策与 S7–S9 已覆盖。真实旧包矩阵留待实施后验收。
