import {TaskGraphService} from '../src/task-graphs.js';
import * as taskReads from '../src/pa-task-queries.js';
import {expect,it,vi} from 'vitest';
import {createIdentity} from '../src/identity.js';
import {personalFixture} from './personal-fixture.js';

import * as chat from '../src/pa-chat-operations.js';
import * as account from '../src/pa-account-operations.js';
import * as team from '../src/pa-admin-operations.js';
import * as desktop from '../src/pa-desktop-operations.js';
import * as solo from '../src/pa-solo-operations.js';
import * as connection from '../src/pa-connection-operations.js';
import * as setting from '../src/pa-settings-operations.js';
import * as agent from '../src/pa-agent-operations.js';
import * as work from '../src/pa-work-operations.js';
import * as creation from '../src/pa-create-agent.js';
import * as task from '../src/pa-task-deletion.js';
import * as publication from '../src/pa-publication.js';

function catalog(solo=false) {
 const f=personalFixture();
 f.ctx.gateway.tasks=new TaskGraphService(f.db,f.ctx.messaging);
 f.db.exec("UPDATE users SET password_hash='fixture-auth' WHERE id='u1'");
 f.db.prepare("UPDATE agent_profiles SET tool_allowlist_json=? WHERE agent_id='a'")
   .run('["crewden","agent_creation","agent_management","task_graph","node_management"]');
 if(solo){
   f.ctx.soloMode=true;
   f.db.exec("INSERT OR REPLACE INTO company_initialization VALUES(1,'u1','[]')");
   f.ctx.identity=createIdentity(f.db,'testing',undefined,{soloMode:true});
 }
 const call=(params:Record<string,unknown>)=>f.service.handle(f.principal,'pa.operation',{...f.args,...params});
 return {...f,call};
}

// Exercise the public PA entry with a live owner. The invalid field prevents effects.
// A generic rejection from another handler is not evidence of dispatch to this domain.
it('routes every advertised query and request to its registered domain',async()=>{
 const routes=[
   [vi.spyOn(taskReads,'queryOwnerTask'),'task.focus task.activity task.nodes task.runtime'],
   [vi.spyOn(account,'planAccountOperation'),'account.clear_avatar account.set_avatar account.update account.update_policies message.retry'],
   [vi.spyOn(account,'queryAccountOperation'),'account.policies account.profile message.retry_status'],
   [vi.spyOn(agent,'planAgentOperation'),'agent.delete agent.reconnect agent.restore_role agent.update agent.update_role pa.restore_role pa.update pa.update_role'],
   [vi.spyOn(chat,'planChatOperation'),'chat.add_participants chat.create_direct chat.create_group chat.delete chat.distill chat.follow_thread chat.fork chat.hide chat.join_as_owner chat.leave chat.remove_participant chat.rename chat.rename_thread chat.set_preferences chat.set_visibility'],
   [vi.spyOn(chat,'queryChatOperation'),'chat.contact chat.contacts chat.people chat.person chat.public_groups chat.thread chat.unread_threads'],
   [vi.spyOn(connection,'planConnectionOperation'),'agent.restart channels.authorize channels.connect channels.reconnect channels.remove channels.retry_removal channels.set_enabled events.authorize events.enable events.pause events.remove events.retry events.rotate node.cancel_update node.configure node.update node.verify_runtime'],
   [vi.spyOn(connection,'queryConnectionOperation'),'channels.list events.list events.proposal_status events.recent node.update_status'],
   [vi.spyOn(creation,'planAgentCreation'),'agent.create'],
   [vi.spyOn(desktop,'planDesktopOperation'),'desktop.clone_agent desktop.disable_lan desktop.disable_tailscale desktop.enable_lan desktop.enable_tailscale desktop.export desktop.import_models desktop.manage_workspaces desktop.retry_lan'],
   [vi.spyOn(publication,'planPublication'),'message.send'],
   [vi.spyOn(setting,'planSetting'),'agent.plugin agent.remove_schedule'],
   [vi.spyOn(setting,'querySetting'),'agent.capability_usage agent.heartbeat agent.plugins agent.schedules agent.skill_usage'],
   [vi.spyOn(solo,'planSolo'),'solo.revoke_device solo.update_hosting'],
   [vi.spyOn(solo,'querySolo'),'solo.devices solo.hosting'],
   [vi.spyOn(task,'planTaskDeletion'),'task.delete'],
   [vi.spyOn(team,'planAdminOperation'),'team.approve team.invite team.reject team.revoke_invite team.settings team.suspend'],
   [vi.spyOn(team,'queryAdminOperation'),'team.invites team.members team.overview team.storage team.usage'],
   [vi.spyOn(work,'planWorkOperation'),'work.interrupt_turn'],
   [vi.spyOn(work,'planWorkStop'),'work.stop'],
   [vi.spyOn(work,'queryWorkHistory'),'work.history'],
   [vi.spyOn(work,'queryWorkTurns'),'work.active_turns'],
 ] as const;
 const local=['pa.profile','account.usage_consent','pa.blocks','pa.incidents'];
 try {
   const normal=catalog(),host=catalog(true);
   const teamCatalog=await normal.call({action:'describe'}),soloCatalog=await host.call({action:'describe'});
   const all={...teamCatalog.operations,...soloCatalog.operations};
   const keys=routes.flatMap(([,ops])=>ops.split(' '));
   expect([...keys,...local].sort()).toEqual(Object.keys(all).sort());
   for(const [spy,ops] of routes){
     for(const operation of ops.split(' ')){
       const solo=operation.startsWith('solo.');
       const f=solo?host:normal;
       const query=(solo?soloCatalog:teamCatalog).queries.includes(operation);
       const source_message_id=f.ctx.messaging.insertMessage('chat','u1','user','核实指定操作').id;
       const before=spy.mock.calls.length;
       await expect(f.call({action:query?'query':'request',operation,args:{bad:true},source_message_id,
         request_key:operation}),operation).rejects.toMatchObject({statusCode:expect.any(Number)});
       expect(spy,operation).toHaveBeenCalledTimes(before+1);
     }
   }
   for(const operation of local){
     expect(teamCatalog.queries).toContain(operation);
     expect(await normal.call({action:'query',operation,args:{}})).toBeDefined();
   }
   expect(normal.db.prepare('SELECT count(*) n FROM pa_delegated_operations').get()).toEqual({n:0});
 } finally { vi.restoreAllMocks(); }
});

it('withdraws old descriptions and rejects direct requests after loss of tool or administrator rights',async()=>{
 const f=catalog();
 const before=await f.call({action:'describe'});
 const source_message_id=f.ctx.messaging.insertMessage('chat','u1','user','按原计划办理').id;
 f.db.exec(`UPDATE users SET is_company_admin=0 WHERE id='u1';
   UPDATE agent_profiles SET tool_allowlist_json='["crewden"]' WHERE agent_id='a'`);
 const after=await f.call({action:'describe'});
 for(const operation of Object.keys(before.operations)){
   if(!/^(agent|node|desktop|team|task)\./.test(operation)&&!['account.update_policies','task.delete'].includes(operation))continue;
   expect(after.operations,operation).not.toHaveProperty([operation]);
   expect(after.queries).not.toContain(operation);
   await expect(f.call({action:'describe',operation})).rejects.toThrow('unavailable_operation');
   await expect(f.call({action:before.queries.includes(operation)?'query':'request',operation,source_message_id,
      request_key:operation,args:{}}),operation).rejects.toBeDefined();
 }
 expect(f.db.prepare('SELECT count(*) n FROM pa_delegated_operations').get()).toEqual({n:0});
});

it('does not turn a client command or a protected draft into a delegated request',async()=>{
 const f=catalog();
 const source_message_id=f.ctx.messaging.insertMessage('chat','u1','user','核对本机设置').id;
 for(const operation of ['desktop.networkProxy','desktop.updateNetworkProxy','desktop.updaterApply','desktop.attachmentCancel',
   'desktop.displayUpdatePrefs','desktop.sidebarUpdatePrefs','media.transcribeAudio','usage.setConsent','chat.markConversationRead']){
   await expect(f.call({action:'describe',operation})).rejects.toThrow('unavailable_operation');
   await expect(f.call({action:'query',operation})).rejects.toThrow('unknown_query');
   await expect(f.call({action:'request',operation,args:{},source_message_id,request_key:operation})).rejects.toBeDefined();
 }
 expect(f.db.prepare('SELECT count(*) n FROM pa_delegated_operations').get()).toEqual({n:0});
});

it('describes only the requested domain or operation within the current owner and tool scope',async()=>{
 const f=catalog();
 const describe=(operation?:string)=>f.call({action:'describe',operation});
 const all=await describe();
 const chat=await describe('chat');
 expect(chat.operations).toEqual(Object.fromEntries(Object.entries(all.operations).filter(([k])=>k.startsWith('chat.'))));
 expect(chat.queries).toEqual(all.queries.filter((k:string)=>k.startsWith('chat.')));
 expect(await describe('chat.people')).toEqual({operations:{'chat.people':all.operations['chat.people']},queries:['chat.people']});
 expect(await describe('chat.rename')).toEqual({operations:{'chat.rename':all.operations['chat.rename']},queries:[]});
 for(const partial of ['cha','chat.create','chat.','__proto__'])await expect(describe(partial)).rejects.toThrow('unavailable_operation');
 expect((await describe('team')).queries).toContain('team.members');
 f.db.exec(`UPDATE users SET is_company_admin=0 WHERE id='u1';
   UPDATE agent_profiles SET tool_allowlist_json='["crewden","agent_creation"]' WHERE agent_id='a'`);
 for(const hidden of ['team','node','task'])await expect(describe(hidden)).rejects.toThrow('unavailable_operation');
 expect(Object.keys((await describe('agent')).operations)).toEqual(['agent.create']);
 expect((await describe('account')).operations).not.toHaveProperty(['account.update_policies']);
 await expect(f.call({action:'query',operation:'chat'})).rejects.toThrow('unknown_query');
 expect(f.db.prepare('SELECT count(*) n FROM pa_delegated_operations').get()).toEqual({n:0});
});
