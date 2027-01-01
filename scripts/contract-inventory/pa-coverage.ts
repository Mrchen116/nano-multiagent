import {existsSync} from 'node:fs';
import {domains} from './im-domains.js';
import {desktopHttp,desktopUpstreamHttp} from '../../packages/product-contracts/src/desktop-http.js';
import {z} from 'zod';
import {desktopBridgeRequests,localAdminCommands,nodeAdminBridgeRequests} from '../../packages/product-contracts/src/desktop-local-wire.js';


interface Scope {
  domain:string;
  operations:string;
  permission:string;
  // Test modules relative to apps/im-server/tests, shared by operations with the same decision.
  test:string;
  rationale:string;
}

// Classify business effects, including exceptions. Multiple letters mean the
// endpoint is shared and the actual fields/actor must be assessed separately.
export const paCoverage:Scope[] = [
  {domain:'chat', operations:'listPeople getPerson listContacts getContact', permission:'A', test:'pa-chat-operations',
    rationale:"找同事与联系人，读取主人可见资料，重名给候选"},
  {domain:'chat', operations:'listConversations getConversation searchMessages resolveMessagePreviews messageContext listMessages getMessageDetail listAttachmentAnnotations getConversationCommands', permission:'A', test:'conversation-search message-previews message-context attachment-annotations-routing personal-input-context',
    rationale:"按获准来源找聊天、上下文、详情和附件批注，命令与预览按同一可见性"},
  {domain:'chat', operations:'createConversation forkConversation createDistillPrompt', permission:'D/C', test:'pa-chat-operations',
    rationale:"以主人建立私聊、分支或内部空历史群；普通组队 D，新增敏感受众、复制敏感内容或目录授权 C"},
  {domain:'chat', operations:'updateConversation', permission:'D/C', test:'pa-chat-operations',
    rationale:"改名、置顶、静音 D；收紧为私密 D，改为公开 C，校验管理员和受限成员"},
  {domain:'chat', operations:'hideConversation joinConversation', permission:'D', test:'pa-chat-operations',
    rationale:"隐藏本人聊天、加入本人有资格的公开群"},
  {domain:'chat', operations:'addParticipants removeParticipant deleteConversation', permission:'D/C', test:'pa-chat-operations',
    rationale:"加自有助手且无新增敏感披露 D，其他拉人、移除、退群、解散 C"},
  {domain:'chat', operations:'markConversationRead reconcileReadHistory', permission:'H', test:'sync-unread-correctness',
    rationale:"本人阅读事实只能由真实阅读产生，代查不改已读"},
  {domain:'chat', operations:'createMessage lookupMessageAttempt retryProcessing', permission:'A/D/C', test:'pa-invite-publication pa-account-operations personal-disclosure',
    rationale:"查原回执 A，受托发言 D，新增私密披露、重大承诺 C，保留披露审核；重试处理需定位原消息，可能重复外部效果先确认"},
  {domain:'chat', operations:'readInteractionDraft saveInteractionDraft discardInteractionBackground submitCredentialRequest cancelCredentialRequest', permission:'H', test:'credential-requests-http',
    rationale:"私人未提交的交互草稿、凭据填写和撤销保留本人，PA 可协助说明"},
  {domain:'chatRelay', operations:'unreadThreads thread follow updateThreadTitle', permission:'A/D', test:'pa-chat-operations',
    rationale:"查询本人未读和话题 A，为本人关注或取消关注、改话题名"},
  {domain:'chatRelay', operations:'permission', permission:'H', test:'project-work-ws-and-watchdog-permissions',
    rationale:"真人工具审批不能由执行者替批"},
  {domain:'chatRelay', operations:'wsTicket userSocket gatewaySocket sync syncCursor receipts externalChat externalIncoming gatewayMessage externalTerminal', permission:'I', test:'sync-unread-correctness',
    rationale:"登录会话传输、同步、回执和外部渠道收发承载层"},
  {domain:'media', operations:'capacity', permission:'A', test:'pa-admin-operations media-quota',
    rationale:"仅当前团队管理员可查询团队与成员容量"},
  {domain:'media', operations:'transcribeAudio', permission:'H', test:'audio-transcriptions',
    rationale:"仅本人提交录音用于未发送草稿，不向主 PA 提供麦克风、未发送音频或转写草稿"},
  {domain:'media', operations:'upload uploadImage uploadFile', permission:'D/C', test:'media media-upload-limits pa-forwarded-attachments-and-agent-dm-relay',
    rationale:"受托上传或转交已选附件 D，新增私密披露须审批 C"},
  {domain:'media', operations:'readImage readFile htmlPreview videoStream', permission:'A', test:'media pa-disclosure-and-unreadable-attachments',
    rationale:"按当前可读范围取获准附件，不发放真人浏览器预览票据"},
  {domain:'media', operations:'readAvatar', permission:'A', test:'user-avatar agent-avatar',
    rationale:"仅查看有权访问的头像"},
  {domain:'media', operations:'setAvatar deleteAvatar', permission:'C', test:'pa-account-operations',
    rationale:"从本人选定附件设置或删除公开头像"},
  {domain:'media', operations:'target fileReceipt imageReceipt htmlPreviewUrl videoStreamUrl', permission:'I', test:'media',
    rationale:"交付凭证、临时预览或流地址只由授权客户端使用"},
  {domain:'tasks', operations:'list focus nodes get activity runtime', permission:'A', test:'pa-task-queries personal-agent',
    rationale:"按主人资格读取任务、焦点、活动及执行情况，核对原群访问范围"},
  {domain:'tasks', operations:'create apply delete', permission:'D/C', test:'task-collaboration personal-agent pa-operations',
    rationale:"新建、领取、分派、编辑、状态、依赖 D；永久删除含子树、依赖和活动，及新增私密披露 C，范围不清先澄清；创建人和负责人分开"},
  {domain:'work', operations:'view activity delegation focus catalog session turns turn controls items item', permission:'A', test:'pa-work-operations work-sync work-progress',
    rationale:"按主人权限与来源逐项过滤进度、会话、轮次与记录，含工作区附件的权限另判"},
  {domain:'work', operations:'stop cancel', permission:'C', test:'pa-work-operations',
    rationale:"现有停止含跨会话暂缓，S8 仅中断指定主轮次使用新增动作。广域停止 C，精确单轮 D（新增动作单独登记）"},
  {domain:'work', operations:'permission', permission:'H', test:'project-work-ws-and-watchdog-permissions',
    rationale:"本人独立许可决定"},
  {domain:'trajectory', operations:'prepare authorize attachment workspace browser node', permission:'A/H', test:'desktop-trajectory-auth',
    rationale:"按 Work 权限代查可见事实和产物；私密浏览器、原生工作区查看授权只交给本人客户端，PA 不持票"},
  {domain:'trajectory', operations:'assets', permission:'I', test:'desktop-trajectory-auth',
    rationale:"查看器静态资源"},
  {domain:'control', operations:'agents nodes config settings nodeApproval nodeCatalog agentCatalog creationNodes', permission:'A', test:'personal-agent-management',
    rationale:"助手与 PA 状态、电脑和引擎配置、诊断与创建选项，脱敏并按归属核实"},
  {domain:'control', operations:'nodePreview agentPreview role heartbeat cron skillUsage capabilityUsage plugins', permission:'A', test:'pa-connection-operations agent-settings personal-agent-management',
    rationale:"预览、职责、心跳、定时安排、用量和插件详情、节点非密配置。职责复用 get_role"},
  {domain:'control', operations:'create configure saveRole', permission:'D/C', test:'personal-agent-creation personal-agent-management pa-operations',
    rationale:"普通创建、常规配置及可恢复职责改写 D。扩权、需确认的已有目录、不可恢复的职责覆盖或清空、重大切换或未验证重连 C"},
  {domain:'control', operations:'verifyRuntime restart refreshWorkers updateRuntimeSettings deleteJob managePlugins', permission:'D/C', test:'personal-node-management pa-connection-operations',
    rationale:"刷新、已明确的后台引擎与审核模型设置 D；删除可重建提醒按原授权，不追加卡。独立试答费用、重启中断及高影响插件变更按原保护及风险 C"},
  {domain:'control', operations:'probeAcpWorker upsertAcpWorker deleteAcpWorker sealedProbeAcpWorker sealedUpsertAcpWorker ensureDesktopControl', permission:'D/H', test:'personal-node-management',
    rationale:"已明确的 ACP 常规增改删 D，保留探活与审核。未点名删除先澄清。受保护字段走本人入口；系统级桌面控制许可本人开启"},
  {domain:'sections', operations:'plugins cron usage', permission:'A', test:'personal-agent-management',
    rationale:"设置分区沿用相应普通查询"},
  {domain:'personal', operations:'state rename', permission:'A/D', test:'personal-agent-management',
    rationale:"本人 PA 状态 A，更名 D"},
  {domain:'personal', operations:'sources policy', permission:'A/D', test:'personal-sources',
    rationale:"列来源 A，按主人明确要求排除或恢复指定来源，不允许模型自行扩权"},
  {domain:'personal', operations:'incidents blocks decide unblock', permission:'A/H', test:'personal-contact-blocks',
    rationale:"风险事件、屏蔽清单可查；解除屏蔽及本人风险决定留现有独立入口"},
  {domain:'personal', operations:'create', permission:'H', test:'personal-agent',
    rationale:"初建或删除后重建没有可接受委托的 PA"},
  {domain:'settings', operations:'account updateAccount policies updatePolicies', permission:'A/D/C', test:'pa-account-operations',
    rationale:"查询 A，修改昵称、签名、语言或默认节点 D，权限、留存或系统范围变更 C"},
  {domain:'settings', operations:'timezone', permission:'I', test:'settings-http-contract',
    rationale:"前台报告实际时区"},
  {domain:'settings', operations:'nodeConfig lifecycle changeLifecycle retryLifecycle', permission:'A/D/C/H', test:'personal-agent-lifecycle-reconnect',
    rationale:"节点别名 D，转发或上报变化 C。其他助手状态查询 A，明确的启停按原指令直接提交，重试需符合原条件；PA 自身会失去执行权的步骤由主人接手"},
  {domain:'settings', operations:'deletion dismissDeletion deleteAgent retryDeletion', permission:'A/D/C/H', test:'pa-operations',
    rationale:"查删除状态 A，收起结果 D；删除其他助手与重试 C；删除 PA 本身保留本人终态控制"},
  {domain:'nodeUpdate', operations:'begin cancel', permission:'C', test:'pa-connection-operations',
    rationale:"更新或取消，说明电脑、影响与不可取消阶段"},
  {domain:'nodeUpdate', operations:'report', permission:'I', test:'node-updates',
    rationale:"节点发布进度"},
  {domain:'events', operations:'list recent', permission:'A', test:'pa-connection-operations event-sources',
    rationale:"列事件源、看最近事件及故障，隐去凭据，按源读取"},
  {domain:'events', operations:'createSealed updateSealed oauthStartSealed confirmSealed create update remove rotate retry oauthStart confirm cancel', permission:'D/C/H', test:'pa-connection-operations',
    rationale:"仅暂停已有监听 D。新增、启用、改规则、删除、轮换、重试用现有提案和确认或补齐提案；授权、令牌领取和取消决定由本人在原窗口完成"},
  {domain:'events', operations:'webhook callback', permission:'I', test:'event-delivery',
    rationale:"外部事件推送与授权回调"},
  {domain:'channels', operations:'list pendingWechat', permission:'A', test:'pa-connection-operations event-sources',
    rationale:"查询本人助手的渠道状态和微信配对进度，禁止返回二维码凭据"},
  {domain:'channels', operations:'create edit remove reconnect retryRemoval sealedCreate sealedEdit sealedWechat wechat', permission:'D/C/H', test:'pa-connection-operations',
    rationale:"原账号同范围重连 D。接入、修改、删除及重试移除，切换收发范围 C，扫码和受保护字段 H"},
  {domain:'onboarding', operations:'onboarding setup browser sealedSetup sealedBrowser install', permission:'C/H', test:'onboarding',
    rationale:"已安装后的接入预检、模型和浏览器配置，非密设置 C；受保护输入、首次接入和安装在本人端"},
  {domain:'onboarding', operations:'credentialTarget', permission:'I', test:'onboarding',
    rationale:"交接加密材料"},
  {domain:'identity', operations:'teamSettings members invites me soloDevices soloTeamHosting', permission:'A', test:'pa-admin-operations pa-operations pa-account-operations',
    rationale:"团队名称与准入、成员和邀请状态、个人公开资料、本人设备、托管状态，隐藏令牌"},
  {domain:'identity', operations:'updateTeamSettings soloAccessPolicy revokeSoloDevice updateSoloTeamHosting changeMember createInvite revokeInvite', permission:'D/C', test:'pa-admin-operations pa-operations team-admission',
    rationale:"团队设置、邀请与成员按管理员表拆分。撤销设备与局域网策略按 C 复核真实角色，宿主操作由指定电脑接手"},
  {domain:'identity', operations:'security createMemberResetLink createSoloPairing pairRedeem redeemInvite register login confirmPasswordReset inspectResetLink confirmResetLink logout changePassword sendBindEmailCode confirmBindEmail startOAuthLink unlinkOAuth sendEmailCode oauthStart', permission:'H', test:'identity-http-contract',
    rationale:"登录、安全验证或加入另一团队需要本人选定信任域，重置链接及配对凭证只给本人；可先说明入口和影响"},
  {domain:'identity', operations:'join invitePreview config setup soloBootstrap lanIdentity oauthCallback oauthExchange refresh', permission:'I', test:'team-admission',
    rationale:"登录前的发现、初始化与票据交换。旧 join 已固定返回 410，加入申请由本人注册时提交"},
  {domain:'device', operations:'start inspect accept accept-pairing decline prepare prove commit recover recover-device cancel', permission:'H', test:'device-transfer-history',
    rationale:"本机设备绑定与恢复必须证明在场和持有，PA 仅提供状态解释、引导"},
  {domain:'usage', operations:'consent summary', permission:'A', test:'usage-http',
    rationale:"当前同意状态及本人有权看的统计摘要"},
  {domain:'usage', operations:'setConsent', permission:'H', test:'usage-http',
    rationale:"独立知情决定"},
  {domain:'usage', operations:'activity ingest', permission:'I', test:'usage-telemetry',
    rationale:"统计传输"},
  {domain:'service', operations:'bind', permission:'H', test:'selfhost-bootstrap',
    rationale:"新设备绑定的持有证明"},
  {domain:'service', operations:'health healthz gateway script archiveRedirect downloads artifact media mediaAsset unix windows macDesktop windowsDesktop headlessLinuxX64 headlessLinuxArm64 headlessDarwinArm64 headlessDarwinX64 candidate', permission:'I', test:'selfhost-bootstrap',
    rationale:"健康检查、传输、安装与静态分发"},
  {domain:'resources', operations:'wiki images street', permission:'A', test:'intelligent-ui-resources',
    rationale:"对话中检索资料、图片与路线，保留原访问限制"},
  {domain:'workSync', operations:'cursor append uploadPart', permission:'I', test:'work-sync',
    rationale:"工作记录同步"},
  {domain:'desktop', operations:'displayUpdatePrefs updater updaterCheck updaterPreferences updaterApply updaterCancel updaterOpenInstaller updaterDismiss sidebarUpdatePrefs', permission:'H', test:'desktop-local-inventory',
    rationale:"显示、侧栏和应用更新由本人在客户端操作"},
  {domain:'desktop', operations:'networkProxy updateNetworkProxy', permission:'H', test:'desktop-local-inventory',
    rationale:"本机代理跨工作区共用，也影响托管节点、模型和外部连接，涉及网络信任与认证信息，由本人在原入口核对和修改"},
  {domain:'desktop', operations:'usagePreference setUsagePreference', permission:'A/H', test:'usage-http',
    rationale:"查看当前采集状态 A，决定由本人作出"},
  {domain:'desktop', operations:'localInspect localProbeWorkers localRefreshWorkers localProbeAcpWorker localUpsertAcpWorker localDeleteAcpWorker localBrowser localConnect localLifecycle localConfig', permission:'A/D/C/H', test:'pa-desktop-operations',
    rationale:"查看本地节点与引擎 A，刷新与配置复用节点操作；密钥、设备归属变化、实机权限 H"},
  {domain:'desktop', operations:'workspaces manageWorkspaces switchServer lanStatus lanRetry lanVerify lanCommit soloNetwork updateSoloNetwork soloDockerExport localSoloAssets localImportSoloModels localCloneSoloAgent', permission:'A/D/C/H', test:'pa-desktop-operations desktop-local-inventory',
    rationale:"本机普通状态 A，重试连接 D；跨团队选择源和目标、指定本机目录、配对或开启托管要本人在场。确认后按本机资产执行导入、克隆、网络调整或导出，秘密与迁移包留在本机"},
  {domain:'desktop', operations:'attachmentSave attachmentStatus attachmentPreview attachmentCancel attachmentAction workspaceOpen workspacePickDirectory workspaceFileMeta workspaceFileRead workspaceHtmlPreview trajectoryPrepare workPrepare openDesktopPermissions openExternal openMail soloDockerExportReveal sidebarBrowserOpen sidebarBrowserAction sidebarBrowserDownloadAction sidebarRecentDelete sidebarConversationClose sidebarTerminalCreate sidebarTerminalClose', permission:'H', test:'desktop-downloads',
    rationale:"客户端文件选择、下载管理、预览窗口、最近记录、系统应用、浏览器和终端的本机操作留给本人。获准的消息附件、工作记录与工作区产物另按 media、work 和 trajectory 判定"},
  {domain:'desktop', operations:'authOAuthStart authOAuthLink authOAuthCancel authLogin authRegister authSetup authPairRedeem authOAuthExchange authLogout', permission:'H', test:'desktop-oauth',
    rationale:"桌面登录、配对及切换身份"},
  {domain:'desktop', operations:'bootstrap internalStatus internalReload internalDeepLink internalAttention internalShutdown context usageEvent readHistorySocket readHistoryState readHistoryRead readHistoryWrite attention dismissPendingServer seedRetry soloRetry lanNotice lanAcknowledge imageViewerOpen imageViewerState imageViewerInvalidate trajectorySocket workSocket sidebarBootstrap sidebarEventsPrepare sidebarEventsSocket sidebarBrowserSnapshot sidebarBrowserSnapshotBytes sidebarTerminalSocket sidebarTerminalStatus authRefresh imWebSocketProxy imHttpProxy staticFallback', permission:'I', test:'desktop-local-inventory',
    rationale:"启动、进程控制、回调、个人阅读事实投影和原生显示或传输；不让模型持有代理、终端或套接字"},
  {domain:'identity',operations:'protectedInvites',permission:'A', test:'pa-protected-invites',rationale:'管理员只能查询不含凭证的邀请元数据。'},
  {domain:'identity',operations:'claimProtectedInvite claimPublishedInvite',permission:'H', test:'pa-protected-invites',rationale:'凭本人会话领取，限制发起人或获批准的指定收件人。'},
  {domain:'identity',operations:'revokeProtectedInvite',permission:'D', test:'pa-protected-invites',rationale:'管理员明确撤销指定邀请。'},
  {domain:'personal',operations:'claimDesktopOperation finishDesktopOperation',permission:'H', test:'pa-desktop-operations',rationale:'在指定的已登录桌面设备接手并报告本机结果。'},
  {domain:'personal',operations:'operation',permission:'A', test:'pa-operations pa-catalog',rationale:'仅本人和有效主 PA 按绑定读取代办结果。'},
  {domain:'personal',operations:'decideOperation',permission:'H', test:'pa-operations',rationale:'审批必须由主人亲自决定。'},
];

/** Require an explicit classification for every current client operation.
 *
 * Returns:
 *   Missing, stale, ambiguous or incomplete entries. Registration alone
 *   cannot demonstrate that a delegated action has the expected effect.
 */
export function paCoverageErrors(scopes:Scope[]=paCoverage,registry:Record<string,object>={...domains,desktop:desktopHttp}):string[]{
  const remaining=new Set(Object.entries(registry).flatMap(([domain,group])=>Object.keys(group).map(k=>domain+'.'+k)));
  const issues:string[]=[];
  for(const {domain,operations,permission,rationale,test} of scopes){
    const verified=test&&test.split(' ').every(name=>
      existsSync(new URL(`../../apps/im-server/tests/${name}.test.ts`,import.meta.url)));
    for(const id of operations.split(' ')){
      const key=domain+'.'+id;
      if(!verified)issues.push('missing PA verification '+key);
      if(!remaining.delete(key))issues.push('duplicate or stale PA operation '+key);
      if(!/^[ADCHI](\/[ADCH])*$/.test(permission)||!rationale.trim())issues.push('missing PA permission or rationale '+key);
    }
  }
  return issues.concat([...remaining].map(k=>'unclassified PA operation '+k));
}


// Keep field-level decisions separate where one user command has different consequences.
const commonProfile={
  'agent.update D':'display_name description skills skills_selection_mode worker_policy heartbeat_json',
  'agent.create C':'workspace_root confirm_existing_workspace',
  'owner H':'approval_mode',
  'agent.update D/C':'features tool_allowlist main_runtime default_model model_fallbacks reasoning_effort collaboration_scope signature_mode execution_mode',
  'configuration I':'runtime_verification confirm_scope_widen confirm_runtime_switch work_mode',
};
const sharedFields:Record<string,Record<string,string>>={
  'chat.updateConversation':{'chat.rename D':'title','chat.set_preferences D':'is_pinned is_muted','chat.set_visibility D/C':'visibility'},
  'chat.createConversation':{'chat.create_direct / chat.create_group D/C':'type participants title visibility confirm_project_context_share'},
  'chat.createMessage':{'send_message / send_user_message / message.send D/C':'sender content attachments reply_to_message_id reply_quoted_text thread_root_message_id sticker attachment_annotation attachment_annotations',
    'owner interaction H':'interaction_reply','client I':'timezone'},
  'control.create':{...commonProfile,'agent_creation D':'agent_id initial_role avatar_variant','identity I':'owner_id'},
  'control.configure':{...commonProfile,'agent_management D':'heartbeat','version I':'profile_version'},
  'settings.updateAccount':{'account.update D':'display_name signature locale default_entry_node_id'},
  'settings.nodeConfig':{'node_management D':'alias','node.configure C':'relay_enabled reporting_enabled'},
  'identity.updateTeamSettings':{'team.settings D':'name welcome_note','team.settings D/C':'public_application_enabled open_join_enabled open_join_max_members'},
  'identity.updateSoloTeamHosting':{'solo.update_hosting C':'invite_enabled rotate_invite'},
  'channels.create':{'channels.connect C':'provider config enabled','owner H':'credentials'},
  'channels.edit':{'channels.authorize C':'config','channels.set_enabled D/C':'enabled','owner H':'credentials','version I':'channel_revision'},
  'events.update':{'events.pause / events.enable D/C':'enabled','propose_event_source C':'display_name config','owner H':'secret secret_mode','version I':'expected_revision'},
  'tasks.apply':{'task_graph D/C':'operations change_note conversation_id','version I':'base_revision request_key'},
};
const choices:Record<string,string>={
  'events.update.secret_mode':'keep replace',
  'chat.updateConversation.visibility':'public private','chat.createConversation.visibility':'public private',
  'chat.createConversation.type':'direct group',
  ...Object.fromEntries(['control.configure','control.create'].flatMap(k=>[
    [k+'.signature_mode','manual auto'],[k+'.execution_mode','native super'],[k+'.collaboration_scope','team project owner_only'],
  ])),
};

// Local transports inherit the classification of their user-facing entry.
// Host-only verbs have no model-facing endpoint.
const localOwners=[
  [localAdminCommands,{
    localInspect:'inspect', localProbeWorkers:'probe-workers',localRefreshWorkers:'refresh-workers',
    localProbeAcpWorker:'acp-worker-probe',localUpsertAcpWorker:'acp-worker-upsert',localDeleteAcpWorker:'acp-worker-delete',
    localBrowser:'browser',localConnect:'connect',localLifecycle:'lifecycle',localConfig:'config',
    localSoloAssets:'inspect-solo-assets',localImportSoloModels:'import-solo-models',
    localCloneSoloAgent:'prepare-solo-agent-clone finalize-solo-agent-clone cleanup-solo-agent-clone',
    workspaceOpen:'resolve-workspace',internalStatus:'supervise',
  }],
  [desktopBridgeRequests,{
    internalStatus:'ping',localInspect:'inspect',lanCommit:'holdLanMove',localRefreshWorkers:'refreshWorkers',
    localConfig:'updateRuntimeSettings',localProbeAcpWorker:'probeAcpWorker',localUpsertAcpWorker:'upsertAcpWorker',
    localDeleteAcpWorker:'deleteAcpWorker',trajectoryPrepare:'prepare attachmentSources request close',
    workPrepare:'workCheck workPrepare workRequest workClose',
  }],
  [nodeAdminBridgeRequests,{localInspect:'diagnostics workerSnapshot',localImportSoloModels:'importModels',localCloneSoloAgent:'syncAgentKnowledge'}],
  [desktopUpstreamHttp,{
    usageEvent:'usageIngest',internalStatus:'health',bootstrap:'soloBootstrap lanIdentity',soloNetwork:'soloAccessPolicy',
    authOAuthLink:'startOAuthLink',context:'imMe teamMembers nodes',workspaceOpen:'workspaceAuthorize',
    trajectoryPrepare:'trajectoryAuthorize attachmentAuthorize',readHistoryState:'sync receipts',
    imHttpProxy:'conversations createNodeAgent configureAgent nodeUpdate cancelNodeUpdate',
    imWebSocketProxy:'wsTicket userSocket',updater:'windowsManifest macManifest',
  }],
] as const;

function compare(known:string[],actual:string[],kind:string,path:string,issues:string[]){
  const pending=new Set(actual);
  for(const name of known)if(!pending.delete(name))issues.push('duplicate or stale PA '+kind+' '+path+'.'+name);
  for(const name of pending)issues.push('unclassified PA '+kind+' '+path+'.'+name);
}

/** Reject unclassified fields, audience choices and native operations even when no HTTP route changed. */
export function paBusinessCoverageErrors(overrides:Record<string,z.ZodObject>={}):string[]{
  const issues:string[]=[];
  for(const [key,entries] of Object.entries(sharedFields)){
    const [domain,name]=key.split('.');
    const op=(domains[domain as keyof typeof domains] as Record<string,{body?:unknown;bodySchema?:unknown}>)[name];
    const body=overrides[key]??op?.body??op?.bodySchema;
    if(!(body instanceof z.ZodObject)){issues.push('PA input schema changed '+key);continue;}
    compare(Object.values(entries).join(' ').split(' '),Object.keys(body.shape),'field',key,issues);
    for(const [field,raw] of Object.entries(body.shape)){
      const schema=raw instanceof z.ZodOptional?raw.unwrap():raw;
      const path=key+'.'+field;
      if(schema instanceof z.ZodEnum||choices[path])
        compare(choices[path]?.split(' ')??[],schema instanceof z.ZodEnum?schema.options.map(String):[],'choice',path,issues);
    }
  }
  for(const [routes,owners] of localOwners){
    for(const key of Object.keys(owners))if(!Object.hasOwn(desktopHttp,key))issues.push('missing desktop owner '+key);
    compare(Object.values(owners).join(' ').split(' '),Object.keys(routes),'bridge','desktop',issues);
  }
  return issues;
}
