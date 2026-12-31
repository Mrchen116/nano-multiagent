import {createHash,randomBytes} from 'node:crypto';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import {desktopActions,desktopProofInput,desktopSelection,personalHttp,type DesktopReceipt} from '@nano/product-contracts/im-personal-http';
import {all,fail,one,params,type ImContext,type Row} from './context.js';
import {bearer,type User} from './identity.js';
import {jsonRouteOptions} from './json-response.js';
import {PaOperations,type OperationPlan} from './pa-operations.js';

type Action=typeof desktopActions[number];
const titles:Record<Action,string>={
  'desktop.import_models':'从本机团队导入模型服务',
  'desktop.clone_agent':'从本机团队克隆助手',
  'desktop.export':'导出本机团队迁移包',
  'desktop.enable_lan':'开启本机团队局域网访问',
  'desktop.disable_lan':'关闭本机团队局域网访问',
  'desktop.enable_tailscale':'开启本机团队 Tailscale 访问',
  'desktop.disable_tailscale':'关闭本机团队 Tailscale 访问',
  'desktop.manage_workspaces':'管理这台电脑上的团队',
  'desktop.retry_lan':'重试局域网连接',
};
export const desktopOperationGuide:Record<string,string>=Object.fromEntries(desktopActions.map(action=>[
  action,titles[action]+'。可选 node_id，默认当前 PA 电脑。在该电脑上的 Crewden 桌面端由主人选择并确认。勿传地址、目录或凭据。',
]));

function checkTarget(ctx:ImContext,owner:User,operation:Action,nodeId:string) {
  const importing=operation==='desktop.import_models'||operation==='desktop.clone_agent';
  if (operation!=='desktop.manage_workspaces' && (importing ? ctx.soloMode : !ctx.soloMode || owner.team_role!=='owner')) fail(403,importing?'target_team_required':'solo_host_owner_required');
  const node=one(ctx.db,`SELECT n.node_id,coalesce(nullif(n.alias,''),n.node_name) name,b.node_epoch FROM nodes n
    JOIN node_binding_state b ON b.node_id=n.node_id AND b.owner_id=n.owner_id
    WHERE n.node_id=? AND n.owner_id=? AND n.revoked_at IS NULL`,nodeId,owner.owner_id);
  if (!node) fail(404,'desktop_node_not_found');
  return node;
}

/** List only the owner's current computer names and connection states. */
export function queryDesktopStatus(ctx:ImContext,owner:User,args:Row):Row {
  const selection=desktopSelection.safeParse(args);
  if (!selection.success) fail(422,'invalid_desktop_selection');
  const id=selection.data.node_id??null;
  const nodes=all(ctx.db,`SELECT node_id,coalesce(nullif(alias,''),node_name) name FROM nodes
    WHERE owner_id=? AND revoked_at IS NULL AND (? IS NULL OR node_id=?)`,owner.owner_id,id,id);
  return {nodes:nodes.map(n=>({...n,online:ctx.gateway.isOnline(n.node_id)}))};
}

/** Bind an owner-only handoff to a named computer. Asset choices stay in the local dialog. */
export function planDesktopOperation(ctx:ImContext,owner:User,operation:string,args:Row,defaultNode:string):OperationPlan {
  const selection=desktopSelection.safeParse(args);
  if (!selection.success || !Object.hasOwn(titles,operation)) fail(422,'invalid_desktop_selection');
  const action=operation as Action;
  const node=checkTarget(ctx,owner,action,selection.data.node_id??defaultNode);
  return {title:titles[action],summary:'请在「'+node.name+'」的 Crewden 桌面端打开这张卡片。',
    impact:action==='desktop.export'?'迁移包保存在这台电脑的导出目录，凭据和文件不会进入聊天。':
      action.startsWith('desktop.enable')?'确认后其他设备可通过此网络访问本机团队。':
      action.startsWith('desktop.disable')?'确认后通过此网络连接的其他设备可能离线。':
      action==='desktop.manage_workspaces'?'在这台电脑上选择团队，调整后台在线设置或移除已保存的团队。':
      action==='desktop.retry_lan'?'在该电脑上检查局域网连接。':'在目标团队核对来源和需要导入的内容。登录凭据和聊天不会跨团队转移。',
    details:[{label:'电脑',value:node.name}],requiresConfirmation:false,snapshot:{...node,action}};
}

const hash=(text:string)=>createHash('sha256').update(text).digest('hex');

function workspaceResult(keep:boolean|null) {
  if(keep===null)return '已从这台电脑移除所选团队。';
  return keep?'已开启所选团队的后台在线。':'已关闭所选团队的后台在线。';
}

function matchingReceipt(action:Action,receipt:DesktopReceipt) {
  if (receipt.kind==='unconfirmed') return true;
  if (action==='desktop.manage_workspaces') return receipt.kind==='managed';
  if (action==='desktop.clone_agent') return receipt.kind==='cloned';
  if (action==='desktop.import_models') return receipt.kind==='imported';
  if (action==='desktop.export') return receipt.kind==='exported';
  if (action==='desktop.retry_lan') return receipt.kind==='retried';
  return receipt.kind==='network' && receipt.enabled===action.startsWith('desktop.enable_');
}

/** Redeem a local form once. Completion also requires the original login, live node and device proof. */
export function registerDesktopOperations(app:FastifyInstance,ctx:ImContext) {
  const ops=new PaOperations(ctx.personal!);
  function read(req:FastifyRequest) {
    const owner=ctx.identity.authenticateRequest(req);
    const session=ctx.identity.accessSession(bearer(req)).sid;
    const {b,row}=ops.fromUser(owner,params(req).operation_ref);
    if (!Object.hasOwn(titles,row.operation)) fail(409,'invalid_desktop_operation');
    const frozen=JSON.parse(row.snapshot_json);
    const current=checkTarget(ctx,owner,row.operation,frozen.node_id);
    if (current.node_epoch!==frozen.node_epoch || b.node_epoch!==row.node_epoch) fail(409,'desktop_changed');
    return {owner,b,row,session,node:current};
  }
  app.route({...jsonRouteOptions(personalHttp.claimDesktopOperation),handler:async(req,reply)=>{
    reply.header('cache-control','no-store');
    const parsed=personalHttp.claimDesktopOperation.bodySchema.safeParse(req.body);
    if (!parsed.success) fail(422,'invalid_desktop_claim');
    const input=parsed.data;
    const {row,owner,node,session}=read(req);
    if ((input.operation==='desktop.manage_workspaces')!==!!input.workspace || row.status!=='needs_owner' || row.revision!==input.revision || row.operation!==input.operation ||
        input.node_id!==node.node_id) fail(409,'desktop_operation_changed');
    const {verified}=await ctx.gateway.request(node.node_id,'node.desktop.verify',{
      owner_id:owner.owner_id,node_epoch:node.node_epoch,operation:input.operation,workspace:input.workspace,
      challenge:desktopProofInput(row.id,input),proof:input.proof,
    });
    if (!verified) fail(403,'desktop_verification_failed');
    const {b,row:fresh}=read(req);
    if (fresh.status!=='needs_owner'||fresh.revision!==row.revision) fail(409,'desktop_operation_changed');
    ops.assertSource(b,row.source_id);
    if (ctx.personal!.authorizationGuard(b)!==row.owner_guard) fail(409,'owner_instruction_changed');
    const ticket=randomBytes(32).toString('hex');
    const progress={workspace:input.workspace,session:hash(session),ticket:hash(ticket),epoch:input.context_epoch,claimed_at:Date.now()};
    ctx.db.prepare('UPDATE pa_delegated_operations SET progress_json=? WHERE id=?').run(JSON.stringify(progress),row.id);
    const updated=ops.update(row,{status:'running',actions:[],impact:'正在所选电脑上办理，请勿重复提交。'});
    return {ticket,revision:updated.revision};
  }});
  app.route({...jsonRouteOptions(personalHttp.finishDesktopOperation),handler:async(req,reply)=>{
    reply.header('cache-control','no-store');
    const parsed=personalHttp.finishDesktopOperation.bodySchema.safeParse(req.body);
    if (!parsed.success) fail(422,'invalid_desktop_receipt');
    const input=parsed.data;
    const {owner,row,session,node}=read(req);
    const {receipt}=input;
    const progress=JSON.parse(row.progress_json);
    if (row.status!=='running'||row.revision!==input.revision || row.operation!==input.operation ||
        input.node_id!==node.node_id || progress.session!==hash(session) || progress.epoch!==input.context_epoch ||
        JSON.stringify(progress.workspace)!==JSON.stringify(input.workspace) || progress.ticket!==hash(input.ticket) || !matchingReceipt(input.operation,receipt)) fail(409,'desktop_operation_changed');
    const {verified}=await ctx.gateway.request(node.node_id,'node.desktop.verify',{
      owner_id:owner.owner_id,node_epoch:node.node_epoch,operation:input.operation,workspace:input.workspace,
      challenge:desktopProofInput(row.id,input,hash(input.ticket)),proof:input.proof,receipt,claimed_at:progress.claimed_at,
    });
    const {row:fresh}=read(req);
    if (fresh.revision!==row.revision || !verified) fail(409,'desktop_result_not_verified');
    if (receipt.kind==='cloned' && !one(ctx.db,`SELECT 1 FROM agent_profiles WHERE owner_id=? AND agent_id=?
      AND node_id=? AND is_stale=0 AND created_at>=?`,owner.owner_id,receipt.agent_id,node.node_id,new Date(progress.claimed_at).toISOString()))
      fail(409,'clone_not_verified');
    const status=receipt.kind==='unconfirmed'?'unknown':'completed';
    const impact=status==='unknown'?'本机操作结果尚未核实，请在这台电脑上检查。':
      receipt.kind==='managed'?workspaceResult(input.workspace!.keep):
      receipt.kind==='retried'?'桌面端已报告重试完成。':'已在所选电脑核对结果。';
    const updated=ops.update(row,{status,actions:[],summary:node.name,impact},{status});
    return JSON.parse(updated.card_json);
  }});
}
