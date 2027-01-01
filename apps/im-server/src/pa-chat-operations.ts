import {chatOperationGuide, chatQueries, parseChatOperation} from '@nano/product-contracts/im-personal-http';
import {all, fail, one, type ImContext, type Row} from './context.js';
import {canViewAgentWork, sharesActivePrivateGroupWithAgent, type User} from './identity.js';
import {contactDetail, contactPage, peoplePage, personProfile} from './contacts.js';
import {conversationAccess} from './conversation-access.js';
import {conversationName, listConversationTitleMembers} from './conversation-name.js';
import {isActiveOrPendingPersonalConversation} from './conversation-hidden.js';
import {prepareConversationFork, prepareDistillPrompt} from './conversation-actions.js';
import {listUnreadThreads, threadRootOrFail} from './threads.js';
import {resolveThreadTitle} from './thread-titles.js';

export {chatOperationGuide, chatQueries};

type SourceAllowed = (id:string) => boolean;
type Participant = {type:'agent'|'user';id:string};
type Detail = {label:string;value:string};
type ChatPlan = {
  title:string; summary:string; impact:string; details:Detail[]; requiresConfirmation:boolean;
  snapshot:unknown;
  execute:() => Record<string,unknown>;
  executeAsync?:(revalidate:()=>User) => Promise<Record<string,unknown>>;
};

function source(ctx:ImContext, owner:User, id:string, allowed:SourceAllowed, joining = false) {
  if (!allowed(id)) fail(404,'source_not_accessible');
  const chat = ctx.messaging.access(owner,id);
  if (!chat.is_member && !(joining && chat.can_join)) fail(404,'conversation_id not found');
  return chat;
}

/** Check access to every source and the destination before replaying a chat receipt.
 *
 * Args:
 *   ctx: Current IM services.
 *   owner: Owner of the delegated operation.
 *   action: Stored operation name.
 *   args: Original operation arguments.
 *   result: Stored receipt, if already available.
 *   sourceAllowed: Current PA source exclusions.
 */
export function assertChatReceiptAccess(ctx:ImContext, owner:User, action:string, args:Record<string,unknown>, result:Row|undefined, sourceAllowed:SourceAllowed):void {
  const input = parseChatOperation(action,args);
  if (!input) fail(400,'invalid_arguments');
  if (input.action==='chat.distill') {
    for (const item of input.sources) source(ctx,owner,item.conversation_id,sourceAllowed);
  }
  // A successful leave or hard deletion removes the owner's access by design.
  // Its receipt contains just the affected IDs and outcome, never chat contents.
  if (result && (input.action==='chat.leave' || input.action==='chat.delete' && result.deleted)) {
    if (!sourceAllowed(input.conversation_id)) fail(404,'source_not_accessible');
    return;
  }
  if ('conversation_id' in input) source(ctx,owner,input.conversation_id,sourceAllowed,input.action==='chat.join_as_owner');
  if (result?.conversation_id) source(ctx,owner,result.conversation_id,sourceAllowed);
}

function directoryEntry(person:Row) {
  const {user_id,display_name,username,agent_id,owner_display_name,owner_user_id,role} = person;
  return agent_id
    ? {type:'agent',id:agent_id,user_id,display_name,owner_display_name,owner_user_id,role}
    : {type:'user',id:user_id,user_id,display_name,username};
}

function publicProfile({person,agents}:{person:Row;agents:Row[]}) {
  return {person:directoryEntry(person),agents:agents.map(directoryEntry)};
}

/** Read the owner's directory and thread state without touching receipts or opening a chat.
 *
 * Args:
 *   ctx: IM services for the current team.
 *   owner: Current authenticated owner.
 *   action: A read-only chat operation.
 *   args: The selected operation's fields only.
 *   sourceAllowed: Current PA source restrictions, including exclusions.
 * Returns:
 *   Directory candidates or the requested owner-specific metadata.
 */
export function queryChatOperation(ctx:ImContext, owner:User, action:string, args:Record<string,unknown>, sourceAllowed:SourceAllowed):Row {
  const {db} = ctx;
  const input = parseChatOperation(action,args);
  if (!input) fail(400,'invalid_arguments');
  switch (input.action) {
    case 'chat.people': {
      const page = peoplePage(db,owner,{q:input.query,cursor:input.cursor});
      return {items:page.items.map(publicProfile),next_cursor:page.next_cursor};
    }
    case 'chat.person': return publicProfile(personProfile(db,owner,input.user_id));
    case 'chat.contacts': {
      const page = contactPage(db,owner,{q:input.query,kind:input.kind,cursor:input.cursor});
      return {items:page.items.map(directoryEntry), next_cursor:page.next_cursor};
    }
    case 'chat.contact': {
      const row = contactDetail(db,owner,input.user_id);
      if (!row) fail(404,'contact not found');
      return directoryEntry(row);
    }
    case 'chat.public_groups': {
      // Listing chats would also load previews and unread anchors before the owner joins.
      const term = input.query?.trim().toLowerCase() ?? '';
      const groups = all(db,"SELECT id FROM conversations WHERE type='group' AND visibility='public' AND dissolved_at IS NULL");
      return {items:groups.flatMap(({id}) => {
        if (!sourceAllowed(id)) return [];
        const c = conversationAccess(db,id,owner.id);
        if (!c) return [];
        const title = conversationName(c,listConversationTitleMembers(db,id),owner.id);
        return title.toLowerCase().includes(term) ? [{conversation_id:id,title,is_member:c.is_member}] : [];
      })};
    }
    case 'chat.unread_threads':
    case 'chat.thread': {
      const {conversation_id:id} = input;
      const c = source(ctx,owner,id,sourceAllowed);
      const binding = ctx.personal!.binding(owner.owner_id)!;
      const visible = (root:string) => c.type==='group' || ctx.personal!.messageAllowed(binding,{id:root,conversation_id:id});
      if (input.action === 'chat.unread_threads') return {unread_threads:listUnreadThreads(db,id,owner.id).filter(t=>visible(t.root_message_id))};
      if (!visible(input.root_id)) fail(404,'thread root not found');
      threadRootOrFail(db,id,input.root_id);
      const state = one(db,'SELECT following,unread_count FROM thread_follows WHERE conversation_id=? AND root_message_id=? AND user_id=?',id,input.root_id,owner.id);
      return {conversation_id:id,root_id:input.root_id,...resolveThreadTitle(db,id,input.root_id,owner.id),
        following:!!state?.following,unread_count:state?.unread_count ?? 0};
    }
    default: fail(400,'unknown_chat_query');
  }
}

const memberFields = `SELECT u.id,u.username,u.membership_status,COALESCE(a.display_name,u.display_name) display_name,
  COALESCE(a.owner_id,u.owner_id) owner_id,a.agent_id,a.work_mode,a.collaboration_scope,a.space_id,a.is_stale,a.profile_version
  FROM users u LEFT JOIN agent_profiles a ON u.username='agent:'||a.agent_id`;

// Resolve stable actors first. Messaging.agentUser can provision a missing runtime user on a manual request.
function resolveMember(ctx:ImContext, actor:Participant) {
  const member = actor.type === 'agent'
    ? one(ctx.db,memberFields+' WHERE a.agent_id=?',actor.id)
    : one(ctx.db,memberFields+" WHERE u.id=? AND u.username NOT LIKE 'agent:%' AND u.username NOT LIKE 'shadow:%' AND u.username!='system'",actor.id);
  if (!member) fail(404,'participant not found');
  return member;
}

function memberLabel(member:Row):string {
  return member.agent_id ? `${member.display_name}（助手 ${member.agent_id}）` : `${member.display_name}（@${member.username}）`;
}

function history(ctx:ImContext,id:string) {
  const messages = one(ctx.db,'SELECT count(*) AS count,max(rowid) AS latest FROM messages WHERE conversation_id=?',id)!;
  const tasks = all(ctx.db,'SELECT graph_id,revision FROM task_graphs WHERE conversation_id=? ORDER BY graph_id',id);
  return {messages,tasks};
}

// Compare the actual private-group relationship. A new project link can also unlock global Work.
function projectImpact(ctx:ImContext, members:Row[]) {
  const projects = members.filter(m=>m.collaboration_scope==='project' && !m.is_stale);
  const links = projects.flatMap(agent => members
    .filter(m=>!m.agent_id && m.owner_id!==agent.owner_id)
    .map(m=>({agent:agent.agent_id, user:m.id,
      shared:sharesActivePrivateGroupWithAgent(ctx.db,m.id,agent.agent_id),
      work:agent.work_mode==='global' && canViewAgentWork(ctx.db,m,agent)})));
  const warning = !links.length ? '' : projects.some(m=>m.work_mode==='global')
    ? '群成员可联系项目助手并查看其全局工作记录。助手可能在不同群间共享记忆和工作目录。'
    : '群成员可通过项目关系联系项目助手。';
  return {links,warning};
}

function chatResult(chat:Row) {
  return {conversation_id:chat.id,title:chat.title,visibility:chat.visibility,creator_id:chat.creator_id,
    participant_ids:chat.participant_ids,pinned:chat.is_pinned,muted:chat.is_muted};
}

/** Authorize and describe an owner operation without submitting it.
 *
 * Args:
 *   ctx: IM services for the current team.
 *   owner: Current authenticated owner, never the PA runtime account.
 *   action: The requested write operation.
 *   args: Explicit values for this operation.
 *   sourceAllowed: Current PA source restrictions, including exclusions.
 * Returns:
 *   Server-derived impact and a single submission function. Replan and compare the
 *   snapshot on approval. Never retain these closures while waiting for a decision.
 */
export function planChatOperation(ctx:ImContext,owner:User,action:string,args:Record<string,unknown>,sourceAllowed:SourceAllowed,onGroupCreated?:(id:string)=>void):ChatPlan {
  const {db,messaging:s} = ctx;
  const input = parseChatOperation(action,args);
  if (!input || chatQueries.includes(action)) fail(400,'invalid_arguments');
  const snapshot:Row = {input,owner:owner.id};
  const details:Detail[] = [];
  function plan(title:string,summary:string,impact:string,requiresConfirmation:boolean,execute:ChatPlan['execute']):ChatPlan {
    return {title,summary,impact,details,requiresConfirmation,snapshot,execute};
  }
  function remote(title:string,summary:string,impact:string,submit:NonNullable<ChatPlan['executeAsync']>):ChatPlan {
    return {...plan(title,summary,impact,true,()=>fail(409,'node_request_required')),executeAsync:revalidate=>{
      function check() {
        const fresh = revalidate();
        const current = planChatOperation(ctx,fresh,action,args,sourceAllowed);
        if (JSON.stringify(snapshot)!==JSON.stringify(current.snapshot)) fail(409,'chat_operation_changed');
        return fresh;
      }
      check();
      return submit(check);
    }};
  }

  if (input.action==='chat.create_group' || input.action==='chat.create_direct') {
    const group = input.action==='chat.create_group';
    const participants = group ? input.participants : [input.participant];
    const members = participants.map(actor=>resolveMember(ctx,actor));
    const title = group ? input.title : members[0]!.display_name;
    const visibility = group ? input.visibility ?? 'private' : 'private';
    const external = members.some(m=>m.owner_id!==owner.owner_id);
    const project = projectImpact(ctx,members);
    const prepared = s.prepareCreateConversation(owner,{title,type:group?'group':'direct',participants,visibility,
      confirm_project_context_share:group && external},false,group?onGroupCreated:undefined);
    if (prepared.existingId) source(ctx,owner,prepared.existingId,sourceAllowed);
    Object.assign(snapshot,{members,existingId:prepared.existingId,project});
    details.push(...members.map(m=>({label:group?'群成员':'联系人',value:memberLabel(m)})));
    const impact = group ? (visibility==='public'?'团队成员可查看群历史并加入。':'只有你和所选成员加入私密群。')+project.warning : '只打开你的私聊，不发送消息。';
    return plan(group?'创建群聊':'打开私聊',title,impact,group && (visibility==='public'||external),
      ()=>chatResult(prepared.execute()));
  }

  if (input.action==='chat.distill') {
    snapshot.sources = input.sources.map(({conversation_id:id,source_agent_id})=>{
      const c = source(ctx,owner,id,sourceAllowed);
      const title = conversationName(c,listConversationTitleMembers(db,id),owner.id);
      details.push({label:'来源',value:title});
      return {title,...history(ctx,id),agent:resolveMember(ctx,{type:'agent',id:source_agent_id})};
    });
    const execution = resolveMember(ctx,{type:'agent',id:input.execution_agent_id});
    snapshot.execution = execution;
    const submit = prepareDistillPrompt(ctx,owner,input);
    return remote('准备技能提炼草稿',memberLabel(execution),
      '读取以上聊天并生成'+(input.target_scope==='global'?'全局':'助手专用')+'技能提炼提示。创建私聊，不自动发送。',async check=>{
        const {conversation,prompt} = await submit(check);
        return {...chatResult(conversation),prompt,impact:'草稿已生成，尚未发送。可复制以下内容到目标私聊。\n\n'+prompt};
      });
  }
  if (!('conversation_id' in input)) fail(400,'unknown_chat_operation');
  const id = input.conversation_id;
  const chat = source(ctx,owner,id,sourceAllowed,input.action==='chat.join_as_owner');
  const members = all(db,memberFields+' JOIN conversation_participants cp ON cp.user_id=u.id WHERE cp.conversation_id=? ORDER BY cp.rowid',id);
  const name = conversationName(chat,members,owner.id);
  Object.assign(snapshot,{name,members,visibility:chat.visibility,creator:chat.creator_id});
  const ownerResult = {conversation_id:id,owner_user_id:owner.id};
  const update = (commit:()=>Row) => () => ({...ownerResult,...chatResult(commit())});
  switch (input.action) {
    case 'chat.join_as_owner':
      return plan('加入公开群',name,'以你的账号加入，群成员可以看到你。',false,update(s.prepareJoinConversation(owner.id,id)));
    case 'chat.set_preferences':
      return plan('调整聊天偏好',name,'只更改你的置顶或免打扰设置。',false,
        update(s.prepareUpdateConversation(owner,id,{is_pinned:input.pinned,is_muted:input.muted})));
    case 'chat.rename':
      return plan('修改聊天名称',name+' → '+input.title,'新名称对所有成员可见。',false,
        update(s.prepareUpdateConversation(owner,id,{title:input.title})));
    case 'chat.hide': {
      const submit = s.prepareHideConversation(owner,id);
      return plan('隐藏聊天',name,'从你的聊天列表隐藏并清除未读提示。',false,()=>{
        submit();
        return {...ownerResult,hidden:true};
      });
    }
    case 'chat.follow_thread':
    case 'chat.rename_thread': {
      const follow = input.action==='chat.follow_thread';
      const commit = follow ? s.prepareThreadFollow(owner,id,input.root_id,{following:input.following})
        : s.prepareThreadTitle(owner,id,input.root_id,{title:input.title});
      return plan(follow ? (input.following?'关注话题':'取消关注话题') : '修改话题名称',name,
        follow?'只更改你的关注状态。':'新话题名称对所有成员可见。',false,
        ()=>({...ownerResult,root_id:input.root_id,...commit()}));
    }
    case 'chat.fork': {
      if (isActiveOrPendingPersonalConversation(db,id)) fail(403,'personal_assistant_chat_protected');
      const submit = prepareConversationFork(ctx,owner,id,input);
      snapshot.history = history(ctx,id);
      details.push({label:'分支起点',value:input.fork_message_id});
      return remote('创建聊天分支',name,'把截至所选回复的消息与附件复制到和同一助手的新私聊。',async check=>chatResult(await submit(check)));
    }
  }

  const previous = history(ctx,id);
  snapshot.history = previous;
  const historyLabel = `${previous.messages.count} 条历史消息、${previous.tasks.length} 项任务`;
  details.push({label:`申请时成员（${members.length} 人）`,value:members.map(memberLabel).join('、')},{label:'聊天记录',value:historyLabel});
  switch (input.action) {
    case 'chat.set_visibility': {
      const publish = input.visibility==='public';
      return plan(publish?'公开群聊':'改为私密群',name,publish?'全团队可查看群历史和加入群聊。':'只允许群成员查看群聊。',publish,
        update(s.prepareUpdateConversation(owner,id,{visibility:input.visibility})));
    }
    case 'chat.add_participants': {
      const requested = input.participants.map(actor=>resolveMember(ctx,actor));
      const added = [...new Map(requested.map(m=>[m.id,m])).values()].filter(m=>!members.some(existing=>existing.id===m.id));
      const project = projectImpact(ctx,[...members,...added]);
      const newAudience = added.some(m=>m.owner_id!==owner.owner_id || !m.agent_id);
      const privateHistory = chat.visibility==='private' && (previous.messages.count>0 || previous.tasks.length>0);
      const confirm = added.length>0 && (newAudience || privateHistory || project.links.length>0);
      const commit = s.prepareAddParticipants(owner,id,{participants:input.participants,confirm_project_context_share:confirm});
      Object.assign(snapshot,{added,project});
      details.push(...added.map(m=>({label:'邀请',value:memberLabel(m)})));
      const impact = added.length ? '新成员可查看群历史和后续消息。'+project.warning : '所选成员已在群里。';
      const summary = added.length
        ? `${name} · 邀请 ${added.length} 位：${added.map(memberLabel).join('、')}` : name;
      return plan('邀请加入群聊',summary,impact,confirm,update(commit));
    }
    case 'chat.remove_participant':
    case 'chat.leave': {
      const leave = input.action==='chat.leave';
      const member = leave ? members.find(m=>m.id===owner.id) : members.find(m=>input.participant.type==='agent'
        ? m.agent_id===input.participant.id : !m.agent_id && m.id===input.participant.id);
      if (!member || (!leave && member.id===owner.id)) fail(400,'invalid_group_member');
      const commit = s.prepareRemoveParticipant(owner,id,member.id);
      details.push({label:'离开群聊',value:memberLabel(member)});
      const impact = (chat.visibility==='public'?'离开后仍可查看公开历史。':'离开后失去群历史访问权。')+
        (members.some(m=>m.collaboration_scope==='project')?'可能同时失去项目助手联系和工作记录访问权。':'');
      return plan(leave?'退出群聊':'移除群成员',leave?name:`${name} · ${memberLabel(member)}`,impact,true,()=>{
        commit();
        return {...ownerResult,removed_user_id:member.id};
      });
    }
    case 'chat.delete': {
      const group = chat.type==='group';
      const commit = s.prepareDeleteConversation(owner,id);
      return plan(group?'解散群聊':'永久删除私聊',name,group?'群聊变为只读，关闭未完成任务并取消在途投递。':'永久删除这段私聊的历史和附件，无法恢复。',true,()=>{
        commit();
        return {...ownerResult,dissolved:group,deleted:!group};
      });
    }
    default: fail(400,'unknown_chat_operation');
  }
}
