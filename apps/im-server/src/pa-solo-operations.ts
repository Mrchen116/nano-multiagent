import {broadcastContactDirectoryChange} from './contact-changes.js';
import {fail,one,type Row,type ImContext} from './context.js';
import {digest,type User} from './identity.js';
import type {OperationPlan} from './pa-operations.js';

export const soloGuide={
  'solo.devices':'List paired devices and client sessions. Use the exact device_id, distinguish by type, name and last access. No arguments.',
  'solo.revoke_device':'Revoke one paired device by device_id, after approval. Never revoke the main host.',
  'solo.hosting':'Read the owner’s Solo team invitation (invite_code, invite_url). No arguments. If the URL is absent, do not invent one. Never use a device pairing code.',
  'solo.update_hosting':'Set invite_enabled (boolean) or rotate_invite (true) on the existing host. Owner approval required. Never distribute an invite automatically.',
};

/** Reuse both identity revocation and live disconnect, including existing sockets. */
export async function revokeDevice(ctx:ImContext,owner:User,deviceId:string){
  const revoked=ctx.identity.revokeSoloDevice(owner,deviceId);
  if(revoked.revokedSessionId)await ctx.gateway.closeSession(revoked.revokedSessionId);
  if(revoked.revokedNodeId)ctx.gateway.revokeNode(revoked.revokedNodeId);
  return {revoked:true,device_id:revoked.device_id};
}

export function updateHosting(ctx:ImContext,owner:User,patch:Row){
  const state=ctx.identity.updateSoloTeamHosting(owner,patch,ctx.publicUrl);
  broadcastContactDirectoryChange(ctx);
  return state;
}

function hosting(ctx:ImContext,owner:User){
  const {invite_enabled,team_hosting_enabled,invite_id,created_at}=ctx.identity.getSoloTeamHosting(owner);
  return {invite_enabled,team_hosting_enabled,invite_id,created_at};
}

const ref=(id:string)=>id.startsWith('client:')?'client:'+digest(id):id;

export function querySolo(ctx:ImContext,owner:User,op:string,args:Row){
  if(Object.keys(args).length)fail(422,'unexpected_arguments');
  if(op==='solo.hosting')return ctx.identity.getSoloTeamHosting(owner);
  const devices=ctx.identity.listSoloDevices(owner);
  return {items:devices.items.map(d=>({...d,device_id:ref(d.device_id)}))};
}

export function planSolo(ctx:ImContext,owner:User,op:string,args:Row):OperationPlan{
  if(op==='solo.revoke_device'){
    if(typeof args.device_id!=='string'||Object.keys(args).length!==1)fail(422,'device_id_required');
    const target=ctx.identity.listSoloDevices(owner).items.find(d=>ref(d.device_id)===args.device_id);
    if(!target?.revocable)fail(403,'device_unavailable');
    const session=target.kind==='client_session';
    const epoch=session?null:one(ctx.db,'SELECT node_epoch FROM node_binding_state WHERE node_id=? AND owner_id=?',args.device_id.slice(5),owner.owner_id)?.node_epoch;
    return {title:'撤销配对设备',summary:target.name,requiresConfirmation:true,confirm_label:'确认撤销',
      impact:session?'该设备会被登出，需重新配对才能继续使用。':'将断开这台电脑，依赖它的助手和任务可能中断。重新连接需要再次配对。',
      details:[{label:'设备',value:target.subtitle??target.kind},{label:'设备标识',value:args.device_id},
        {label:'最近使用',value:target.last_seen_at?new Date(target.last_seen_at*1000).toISOString():'暂无记录'}],
      snapshot:{id:args.device_id,kind:target.kind,name:target.name,created:target.created_at,epoch},
      executeAsync:async check=>{
        await revokeDevice(ctx,check(),target.device_id);
        return {device_id:args.device_id,impact:'已撤销这台设备的配对。'};
      }};
  }
  const before=hosting(ctx,owner);
  if(Object.keys(args).length!==1||!(typeof args.invite_enabled==='boolean'||args.rotate_invite===true))
    fail(422,'invalid_hosting_request');
  const enable=args.invite_enabled!==false;
  return {title:args.rotate_invite?'更换团队邀请':enable?'启用团队邀请':'关闭团队邀请',
    summary:ctx.identity.teamSettings().name,requiresConfirmation:true,
    impact:enable?'持有邀请的人可加入本机团队。邀请长期有效、不限次数。更换后原邀请失效。':'原邀请将失效，已经加入的人不会被移除。',
    details:[],snapshot:before,execute:()=>{
      return {...updateHosting(ctx,owner,args),impact:'邀请设置已更新。可在本机团队设置中核对。'};
    }};
}
