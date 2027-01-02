import {taskRemovalScope} from './task-removal.js';
import {publicationResult,requirePublicationDecision} from './pa-publication.js';
import {PaOperations} from './pa-operations.js';
import { assertThreadQuote, threadRootOrFail } from './threads.js';
import type { ChatMessage } from '@nano/product-contracts';
import { lifecycle, requireLifecycle } from './agent-lifecycle.js';
import { mergeStatements } from '@openuidev/lang-core';
import { chatTaskCards, interactiveResponse, isRasterImageMime, type TaskCardRef } from '@nano/product-contracts';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { all, one, now, fail, transaction, type Row } from './context.js';
import { agentAvailable } from './identity.js';
import { isPureOwnerPrivateConversation } from './collaboration.js';
import { resolveRecipientDeliveryStatus } from './agent-health.js';
import { conversationAccess } from './conversation-access.js';
import { conversationName } from './conversation-name.js';
import { MAX_MESSAGE_ATTACHMENTS } from './message-input.js';
import { decodePersonalImages } from './personal-images.js';
import { applyResolvedManagedSchedules, taskHasWaitSchedule } from './personal-action-schedules.js';
import type { PersonalAgents } from './personal-agent.js';

const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Mutually exclusive destination domains for PA disclosure gating.
 *
 * Invariant: `domain !== 'reviewed'` is strictly equivalent to
 * `PersonalAgents.pureOwnerPrivateDestination(binding, conversationId)`.
 */
type PersonalDestinationDomain =
  | 'owner_web_dm'
  | 'owner_external_dm'
  | 'owner_only_internal'
  | 'reviewed';
function additionalGroupReaders(chat: Row | undefined) {
  return chat?.type === 'group' && chat.space_id === 'company:default' && chat.visibility === 'public'
    ? 'eligible_team_members_outside_group' : undefined;
}

/** Freeze proposals and enforce the independent host review at the actual IM write. */
export class PersonalActions {
  constructor(readonly pa:PersonalAgents) {}
  get db(){return this.pa.db;}
  /** Classify a proposal destination into its single authoritative disclosure domain. */
  private classifyDestination(b: Row, conversationId: unknown): PersonalDestinationDomain {
    if (typeof conversationId !== 'string' || !conversationId) return 'reviewed';
    if (conversationId === b.conversation_id) return 'owner_web_dm';
    if (this.pa.ownerConversation(b, conversationId)) return 'owner_external_dm';
    if (isPureOwnerPrivateConversation(this.db, conversationId, b.owner_id, b.agent_id)) {
      return 'owner_only_internal';
    }
    return 'reviewed';
  }
  /** Resolve and authorize the target conversation of a task mutation proposal. */
  private resolveTaskDestination(b: Row, command: Row): string {
    if (!['create', 'apply', 'delete'].includes(command.action) || !command.arguments || typeof command.arguments !== 'object') {
      fail(422, 'invalid_task_proposal');
    }
    const graph = command.action === 'create'
      ? undefined
      : one(this.db, 'SELECT * FROM task_graphs WHERE graph_id=?', command.arguments.graph_id);
    const destination = command.action === 'create'
      ? command.arguments.conversation_id
      : graph?.conversation_id;
    if (destination) this.requireWritableScope(b, destination);
    if (!destination || !this.pa.sourceAllowed(b, destination, 'write')) fail(403, 'destination_not_accessible');
    if (command.arguments.conversation_id && command.arguments.conversation_id !== destination) {
      fail(422, 'task_conversation_mismatch');
    }
    return destination;
  }
  audience(conversationId:string) {return all(this.db,'SELECT user_id FROM conversation_participants WHERE conversation_id=? ORDER BY user_id',conversationId).map(r=>r.user_id);}
  private recipientMembers(conversationId:string):Row[] {
    return this.pa.ctx.messaging.members(conversationId).map(member=>{
      const actor=this.pa.ctx.messaging.actor(member);
      if(actor.type!=='agent' || one(this.db,'SELECT 1 FROM personal_agent_bindings WHERE agent_id=?',actor.id))return actor;
      const profile=one(this.db,'SELECT owner_id,collaboration_scope FROM agent_profiles WHERE agent_id=?',actor.id);
      const scope=(profile?.collaboration_scope ?? 'team') as 'team'|'project'|'owner_only';
      let downstream_exposure:Row|undefined;
      if(scope==='team') {
        downstream_exposure={scope:'eligible_team_members_via_team_agent'};
      } else if(scope==='project' && profile) {
        const externalHumans=all(this.db,`SELECT DISTINCT u.id,u.display_name
          FROM conversation_participants pa
          JOIN users au ON au.id=pa.user_id AND au.username='agent:'||?
          JOIN conversations g ON g.id=pa.conversation_id
          JOIN conversation_participants pu ON pu.conversation_id=g.id
          JOIN users u ON u.id=pu.user_id
          WHERE g.type='group' AND g.visibility='private' AND g.external_source IS NULL AND g.dissolved_at IS NULL
            AND u.username NOT LIKE 'agent:%' AND u.username!='system'
            AND u.membership_status='active' AND u.owner_id!=?
          ORDER BY u.id`,actor.id,profile.owner_id);
        downstream_exposure={
          scope:'shared_private_group_members_via_project_agent',
          shared_private_group_members:externalHumans.map(u=>({id:String(u.id),name:String(u.display_name)})),
        };
      }
      return {...actor,collaboration_scope:scope,...(downstream_exposure?{downstream_exposure}:{})};
    });
  }
  private matchedSourcesForSha256(b:Row,sha256:string,fallbackFileName:string):Row[] {
    const rows=all(this.db,`SELECT m.*,mi.file_name AS attachment_file_name
      FROM message_images mi
      JOIN messages m ON m.conversation_id=mi.conversation_id
      WHERE mi.sha256=?
        AND m.delivery_status IN ('completed','sent','pending')
        AND (instr(m.attachments_json,'/'||mi.image_id)>0 OR instr(m.content,'/'||mi.image_id)>0)
      ORDER BY m.rowid ASC`,sha256);
    const seen=new Set<string>();
    const matched:Row[]=[];
    for(const m of rows) {
      const id=String(m.id);
      if(seen.has(id) || !this.pa.messageAllowed(b,m))continue;
      seen.add(id);
      matched.push({
        message_id:id,
        conversation_id:String(m.conversation_id),
        sender_user_id:String(m.sender_user_id),
        sender_type:String(m.sender_type),
        is_owner:this.pa.sourceFacts(b,m).is_owner,
        file_name:String(m.attachment_file_name ?? fallbackFileName),
        created_at:String(m.created_at),
      });
      if(matched.length>=5)break;
    }
    return matched;
  }
  transport(b:Row,conversationId:string,input:Row) {
    const chat=one(this.db,'SELECT * FROM conversations WHERE id=?',conversationId);
    const isWeChat=input?.kind==='wechat';
    const providerKey=isWeChat ? (input.destination?.bot_id ?? input.destination?.app_id ?? '') : (input?.destination?.app_id ?? '');
    const channel=isWeChat
      ? one(this.db,"SELECT * FROM agent_channels WHERE agent_id=? AND node_id=? AND owner_id=? AND provider='wechat' AND enabled=1 AND json_extract(config_json,'$.bot_id')=?",b.agent_id,b.node_id,b.owner_id,providerKey)
      : one(this.db,"SELECT * FROM agent_channels WHERE agent_id=? AND node_id=? AND owner_id=? AND provider=? AND enabled=1 AND json_extract(config_json,'$.app_id')=?",b.agent_id,b.node_id,b.owner_id,input?.kind,providerKey);
    if(chat?.type==='group')fail(409,'external_group_audience_unavailable');
    const prefix=`${input?.kind}:${providerKey}:dm:`;
    if(!chat||!channel||chat.config_agent_id!==b.agent_id||chat.external_source!==input?.kind||chat.external_chat_id!==input.destination?.source_id||!String(input.destination?.source_id??'').startsWith(prefix)||typeof input.destination?.chat_id!=='string'||!input.destination.chat_id)fail(403,'external_destination_not_verified');
    if(isWeChat && chat.external_chat_id!==`wechat:${JSON.parse(channel.config_json).bot_id}:dm:${JSON.parse(channel.config_json).owner_user_id}`)fail(403,'external_destination_not_verified');
    const actor=`external:${conversationId}:${chat.external_chat_id.slice(prefix.length)}`;
    if(one(this.db,'SELECT 1 FROM pa_contact_blocks WHERE binding_id=? AND actor_id=?',b.binding_id,actor))fail(403,'contact_blocked');
    const parsedCfg=JSON.parse(channel.config_json);
    const destination=isWeChat
      ? {bot_id:parsedCfg.bot_id,chat_id:input.destination.chat_id,source_id:chat.external_chat_id}
      : {app_id:parsedCfg.app_id,chat_id:input.destination.chat_id,source_id:chat.external_chat_id};
    return {kind:input.kind,destination,channel_id:channel.channel_id,channel_revision:channel.channel_revision,...(input.card?{card:input.card}:{})};
  }
  attachments(b:Row,conversationId:string,items:Row[],content:string,images:Row[]=[],options:{pureOwnerPrivate?:boolean}={}) {
    if(!Array.isArray(items)||items.length>MAX_MESSAGE_ATTACHMENTS)fail(422,'invalid_attachments');
    const urls=[...items.map(item=>item.url),...content.matchAll(/\/im\/v1\/conversations\/([^/\s]+)\/(images|attachments)\/([\w-]+)/g)].map(value=>typeof value==='string'?value:value[0]);
    const snapshots:Row[]=[];
    const purePrivate=options.pureOwnerPrivate===true || this.pa.pureOwnerPrivateDestination(b, conversationId);
    for(const url of [...new Set(urls)]) {
      const match=typeof url==='string'&&url.match(/^\/im\/v1\/conversations\/([^/]+)\/(images|attachments)\/([\w-]+)$/);
      if(!match||!this.pa.sourceAllowed(b,match[1]!))fail(403,'attachment_source_not_accessible');
      const resource=one(this.db,'SELECT * FROM message_images WHERE conversation_id=? AND image_id=?',match[1]!,match[3]!);
      if(!resource||!this.pa.ctx.dbPath)fail(409,'attachment_snapshot_unavailable');
      let bytes:Buffer;try{bytes=readFileSync(join(dirname(this.pa.ctx.dbPath),'message-images',resource.storage_name));}catch{fail(409,'attachment_snapshot_unavailable');}
      if(createHash('sha256').update(bytes!).digest('hex')!==resource.sha256)fail(409,'attachment_snapshot_changed');
      const reviewableTextMimes = new Set(['text/plain','text/markdown','text/csv','text/tab-separated-values','application/json','text/yaml','application/yaml','text/xml','application/xml']);
      let textContent: string | undefined;
      if (reviewableTextMimes.has(resource.content_type) && bytes!.length <= 256 * 1024 && !bytes!.includes(0)) {
        try { textContent = new TextDecoder('utf-8', { fatal: true }).decode(bytes!); } catch { /* Invalid UTF-8 falls through as unreadable. */ }
      }
      const textual = textContent !== undefined;
      const raster = isRasterImageMime(resource.content_type);
      const image=images.find(row=>row.resource_id===resource.image_id && (row.image===true || isRasterImageMime(String(row.content_type))));
      if(image&&image.sha256!==resource.sha256)fail(409,'attachment_snapshot_changed');
      if(!purePrivate && raster && !image)fail(409,'attachment_content_review_unavailable');
      const priorSnapshot=images.find(row=>row.resource_id===resource.image_id && row.url===url);
      const rawLocalPath=items.find(item=>item?.url===url)?.local_path ?? priorSnapshot?.local_path;
      const localPath=typeof rawLocalPath==='string' && rawLocalPath.trim()?rawLocalPath.trim():undefined;
      let detail:Row;
      if(textual) {
        detail={text:textContent,content_review:'inline_text'};
      } else if(raster||image) {
        if (purePrivate) {
          detail={image:true,...(image&&typeof image.width==='number'&&typeof image.height==='number'?{width:image.width,height:image.height}:{})};
        } else {
          const matchedSources=this.matchedSourcesForSha256(b,String(resource.sha256),String(resource.file_name));
          detail={
            image:true,
            content_review:'on_demand_image',
            ...(image&&typeof image.width==='number'&&typeof image.height==='number'?{width:image.width,height:image.height}:{}),
            ...(localPath?{local_path:localPath}:{}),
            ...(matchedSources.length?{matched_sources:matchedSources}:{}),
          };
        }
      } else if(purePrivate) {
        detail={file:true};
      } else {
        const matchedSources=this.matchedSourcesForSha256(b,String(resource.sha256),String(resource.file_name));
        detail={
          file:true,
          content_review:'unreadable',
          ...(localPath?{local_path:localPath}:{}),
          ...(matchedSources.length?{matched_sources:matchedSources}:{}),
        };
      }
      snapshots.push({url,conversation_id:resource.conversation_id,resource_id:resource.image_id,sha256:resource.sha256,content_type:resource.content_type,file_name:resource.file_name,byte_size:bytes!.length,...detail});
    }
    return {items:items.map(item=>{const snapshot=snapshots.find(s=>s.url===item.url)!;return {url:snapshot.url,content_type:snapshot.content_type,file_name:snapshot.file_name};}),snapshots};
  }
  recipients(conversationId:string,payload:Row) {return payload.transport?[payload.transport.destination.source_id]:this.audience(conversationId);}
  securityNotice(b:Row,id:string,conversationId:string,content:string) {
    const incident=one(this.db,"SELECT i.* FROM pa_incidents i JOIN messages m ON m.id=i.owner_notice_message_id WHERE i.id=? AND i.binding_id=? AND i.conversation_id=? AND i.status IN ('open','dismissed') AND m.conversation_id=? AND m.delivery_status='completed'",id,b.binding_id,conversationId,b.conversation_id);
    if(!incident)fail(403,'invalid_security_notice');return incident;
  }
  operation(b:Row,id:string) {
    const op=one(this.db,'SELECT * FROM pa_operations WHERE operation_id=? AND binding_id=?',id,b.binding_id);
    if(!op)fail(404,'proposal_not_found');return op;
  }
  private requireWritableScope(b:Row,cid:string):void {
    const profile=one(this.db,'SELECT collaboration_scope FROM agent_profiles WHERE agent_id=?',b.agent_id);
    if((profile?.collaboration_scope ?? 'team')==='owner_only' && !this.pa.ownerOrInternalDestination(b,cid)) {
      fail(403,{code:'collaboration_scope_restricted',message:'This assistant is set to Private and cannot send messages or represent the owner in external conversations. Report to the owner in your private conversation instead.'});
    }
  }
  private destination(b:Row,cid:string,payload:Row):void {
    this.requireWritableScope(b,cid);
    if(!this.pa.sourceAllowed(b,cid,'write'))fail(403,'destination_not_accessible');
    if(payload.representation==='owner') {
      const chat=one(this.db,'SELECT external_source FROM conversations WHERE id=?',cid);
      if(this.pa.ownerConversation(b,cid)||chat?.external_source||payload.transport||payload.task||payload.incident_ref)fail(422,'invalid_owner_representation');
      if(!conversationAccess(this.db,cid,b.owner_user_id)?.can_write)fail(403,'destination_not_accessible');
      if(payload.interactive) {
        const agent=one(this.db,'SELECT * FROM agent_profiles WHERE agent_id=?',b.agent_id);
        if(!agentAvailable(this.db,agent)||!conversationAccess(this.db,cid,this.pa.ctx.messaging.agentUser(b.agent_id).id)?.can_write)fail(403,'owner_interactive_requires_pa_participant');
      }
    } else if(!payload.task&&!payload.transport&&!conversationAccess(this.db,cid,this.pa.ctx.messaging.agentUser(b.agent_id).id)?.can_write)fail(403,'destination_not_accessible');
  }
  /** Look up the original PA commit and optionally preflight a new screenshot destination. */
  status(b:Row,args:Row) {
    const id = args.conversation_id;
    if (args.check_scope) this.requireWritableScope(b, id);
    if (!this.pa.sourceAllowed(b,id)) fail(403,'destination_not_accessible');
    if (args.prepare_screenshot || args.prepare_attachment) {
      const chat = one(this.db, 'SELECT type, external_source FROM conversations WHERE id=?', id);
      if (chat?.external_source) {
        if (chat.type === 'group') fail(409, 'external_group_audience_unavailable');
        this.destination(b, id, { representation: 'self', transport: { kind: chat.external_source } });
      } else {
        this.destination(b, id, { representation: 'self' });
      }
    }
    const op = one(this.db, "SELECT message_id,conversation_id FROM pa_operations WHERE binding_id=? AND request_key=? AND conversation_id=? AND state='confirmed'",
      b.binding_id,args.request_key,id);
    return op?.message_id ? {found:true,message_id:op.message_id,conversation_id:op.conversation_id} : {found:false};
  }
  private lastOwnerMessage(b:Row,cid:string):string|null {
    return one(this.db,"SELECT m.id FROM messages m WHERE m.conversation_id=? AND m.sender_user_id=? AND NOT EXISTS(SELECT 1 FROM pa_delegated_messages d WHERE d.message_id=m.id AND d.representation_operation_id IS NOT NULL) ORDER BY m.rowid DESC LIMIT 1",cid,b.owner_user_id)?.id??null;
  }
  private validatePureOwnerPrivate(b: Row, op: Row, lifecycleRevision?: number): void {
    const evidence = JSON.parse(op.evidence_json);
    requireLifecycle(this.db, b.agent_id, lifecycleRevision ?? evidence.lifecycle_revision);
    const domain = this.classifyDestination(b, op.conversation_id);
    if (domain !== 'owner_external_dm' && domain !== 'owner_only_internal') {
      fail(409, 'audience_changed');
    }
    const frozen = JSON.parse(op.payload_json);
    this.destination(b, op.conversation_id, frozen);
  }
  validate(b:Row,op:Row): (Row & {bytes:Buffer})[] {
    const evidence=JSON.parse(op.evidence_json);
    requireLifecycle(this.db,b.agent_id,evidence.lifecycle_revision);
    const frozen=JSON.parse(op.payload_json);
    this.destination(b,op.conversation_id,frozen);
    const profile=one(this.db,'SELECT profile_version FROM agent_profiles WHERE agent_id=?',b.agent_id);
    if(profile?.profile_version!==evidence.agent_profile_version)fail(409,'capability_policy_changed');
    const checkedAttachments=this.attachments(b,op.conversation_id,frozen.attachments,frozen.content+(frozen.interactive?.source??''),frozen.attachment_snapshots);
    if(JSON.stringify(checkedAttachments.snapshots)!==JSON.stringify(frozen.attachment_snapshots))fail(409,'attachment_snapshot_changed');
    if(frozen.task && frozen.task.action !== 'create') {
      const graph=one(this.db,'SELECT revision,conversation_id FROM task_graphs WHERE graph_id=?',frozen.task.arguments.graph_id);
      if(!graph||graph.revision!==evidence.task_revision||graph.conversation_id!==op.conversation_id)fail(409,'task_revision_changed');
    }
    const frozenCardSummaries = new Map<string, Row>(
      ((frozen.task_card_summaries ?? []) as Row[]).map(s => [`${s.graph_id}:${s.node_id}`, s]),
    );
    for(const card of (frozen.task_cards ?? []) as TaskCardRef[]) {
      const graph=one(this.db,'SELECT conversation_id, revision, document_json FROM task_graphs WHERE graph_id=?',card.graph_id);
      if(!graph||!this.pa.sourceAllowed(b,graph.conversation_id,'read'))fail(409,'source_revoked');
      const summary = frozenCardSummaries.get(`${card.graph_id}:${card.node_id}`);
      if(summary?.graph_revision !== undefined && graph.revision !== summary.graph_revision)fail(409,'task_revision_changed');
      const doc = JSON.parse(graph.document_json);
      if(!Array.isArray(doc.nodes) || !doc.nodes.some((n: Row) => n.id === card.node_id))fail(409,'task_revision_changed');
    }
    if(this.pa.authorizationGuard(b)!==evidence.owner_guard)fail(409,'owner_authorization_changed');
    if(frozen.incident_ref)this.securityNotice(b,frozen.incident_ref,op.conversation_id,frozen.content);
    if(frozen.transport && JSON.stringify(this.transport(b,op.conversation_id,frozen.transport))!==JSON.stringify(frozen.transport))fail(409,'external_destination_changed');
    const policy=one(this.db,'SELECT * FROM pa_policies WHERE binding_id=?',b.binding_id)!;
    if(policy.revision!==op.policy_revision)fail(409,'proposal_requires_review');
    const chat=one(this.db,'SELECT type,space_id,visibility FROM conversations WHERE id=?',op.conversation_id);
    if(JSON.stringify(this.recipients(op.conversation_id,frozen))!==op.audience_json ||
      additionalGroupReaders(chat)!==evidence.recipient?.additional_readers)fail(409,'audience_changed');
    const frozenMembers=((evidence.recipient?.members ?? []) as Row[]).filter(m=>m.type==='agent' && 'collaboration_scope' in m);
    if(frozenMembers.length) {
      const currentExposures=this.recipientMembers(op.conversation_id)
        .filter(m=>m.type==='agent' && 'collaboration_scope' in m)
        .map(m=>({id:m.user_id,collaboration_scope:m.collaboration_scope,downstream_exposure:m.downstream_exposure??null}));
      const expectedExposures=frozenMembers.map(m=>({id:m.user_id,collaboration_scope:m.collaboration_scope,downstream_exposure:m.downstream_exposure??null}));
      if(JSON.stringify(currentExposures)!==JSON.stringify(expectedExposures))fail(409,'audience_changed');
    }
    if(chat?.type !== 'group' && this.audience(op.conversation_id).some(id=>this.pa.actorRisk(b,id)))fail(403,'contact_blocked');
    for(const source of evidence.sources??[])if(this.pa.sourceAllowed(b,source.conversation_id)!==source.allowed)fail(409,'source_revoked');
    // An owner reply after preparation invalidates the decision to interject.
    const last=this.lastOwnerMessage(b,op.conversation_id);
    if(last!==evidence.last_owner_message_id)fail(409,'owner_already_replied');
    return checkedAttachments.snapshots.map(snapshot=>({...snapshot,bytes:this.snapshotBytes(snapshot)}));
  }
  prepare(principal:Row,args:Row,images:Row[]=[]) {
    const b=this.pa.authority(principal,args);
    this.assertProposalShape(args);
    if(args.task) {
      const command=args.task;
      const destination=this.resolveTaskDestination(b,command);
      if(this.classifyDestination(b,destination)==='owner_web_dm')return {owner_private:true,conversation_id:destination};
      args={...args,conversation_id:destination,content:'Shared task change',task:{action:command.action,arguments:command.arguments,...(command.source_message_id?{source_message_id:command.source_message_id}:{})}};
    }
    const destinationDomain=this.classifyDestination(b,args.conversation_id);
    const isOwnerExternalTransport=Boolean(args.transport) && !args.task&&!args.owner_card_source && destinationDomain==='owner_external_dm';
    const taskCards = this.authorizedTaskCards(b,args.task_cards);
    if(typeof args.request_key!=='string'||!args.request_key||typeof args.content!=='string'||!args.content.trim()&&args.interactive===undefined&&!taskCards?.length&&!(isOwnerExternalTransport&&Array.isArray(args.attachments)&&args.attachments.length>0))fail(422,'concrete_proposal_required');
    this.requireWritableScope(b,args.conversation_id);
    if(!this.pa.sourceAllowed(b,args.conversation_id,'write'))fail(403,'destination_not_accessible');
    if(args.transport&&!args.content.trim()&&!taskCards?.length&&!(isOwnerExternalTransport&&Array.isArray(args.attachments)&&args.attachments.length>0))fail(422,'external_text_required');
    if(args.incident_ref&&(args.interactive||args.attachments?.length||args.task||taskCards?.length))fail(403,'invalid_security_notice');
    if(args.transport && args.in_thread_of!==undefined)fail(422,'external_thread_unavailable');
    if(args.transport&&args.reply_to_message_id!==undefined)fail(422,'external_quoted_reply_unavailable');
    if(isOwnerExternalTransport) {
      this.transport(b,args.conversation_id,args.transport);
      if(args.attachments!==undefined && (!Array.isArray(args.attachments) || args.attachments.length>MAX_MESSAGE_ATTACHMENTS))fail(422,'invalid_attachments');
      return {owner_private:true,conversation_id:args.conversation_id};
    }
    const {payload, previous, oldPayload, hash, securityNotice} = this.freezePublication(b, args, taskCards, images);
    if (args.transport && (payload.attachment_snapshots as Row[]).some(row => row.content_review === 'unreadable')) {
      fail(409, 'attachment_content_review_unavailable');
    }
    this.destination(b,args.conversation_id,payload);
    if(previous) {
      const samePayload=previous.payload_digest===hash || oldPayload.representation===undefined && digest({representation:'self',...oldPayload})===hash;
      if(!samePayload)fail(409,'operation_key_content_conflict');
      if(args.owner_card_source){
        const card=one(this.db,"SELECT id,status FROM pa_delegated_operations WHERE binding_id=? AND operation='message.send' AND json_extract(args_json,'$.proposal_ref')=?",b.binding_id,previous.operation_id);
        if(card)return {state:'pending_approval',operation_ref:card.id,status:card.status};
      }
      if(['confirmed','sending','unknown','deny','needs_owner'].includes(previous.state)) {
        if(['deny','needs_owner'].includes(previous.state))this.validate(b,previous);
        return {...this.project(previous),message_id:previous.message_id,result:previous.result_json?JSON.parse(previous.result_json):undefined,conversation_id:previous.conversation_id};
      }
    }
    const policy=one(this.db,'SELECT * FROM pa_policies WHERE binding_id=?',b.binding_id)!;
    // The runtime supplies actual read bodies. IM contributes only current access facts.
    const sourceIds = new Set<string>([
      ...all(this.db,'SELECT DISTINCT conversation_id FROM pa_source_reads WHERE binding_id=? ORDER BY conversation_id',b.binding_id).map(r => String(r.conversation_id)),
      ...(payload.task_card_summaries?.map(s => String(s.conversation_id)) ?? []),
    ]);
    const sources = [...sourceIds].sort().map(conversation_id => ({ conversation_id, allowed: this.pa.sourceAllowed(b, conversation_id) }));
    const chat=one(this.db,'SELECT id,title,title_is_custom,type,external_source,config_agent_id,creator_id,space_id,visibility FROM conversations WHERE id=?',args.conversation_id)!;
    const chatTitle=conversationName(chat,this.pa.ctx.messaging.members(chat.id),this.pa.ctx.messaging.agentUser(b.agent_id).id);
    const evidence={lifecycle_revision:lifecycle(this.db,b.agent_id).revision,agent_profile_version:one(this.db,'SELECT profile_version FROM agent_profiles WHERE agent_id=?',b.agent_id)!.profile_version,
      owner_guard:this.pa.authorizationGuard(b),policy:this.pa.policy(b.binding_id),
      owner_user_id:b.owner_user_id,
      recipient:{conversation_id:chat.id,name:chatTitle,conversation_type:chat.type,channel:chat.external_source??'web',
        members:this.recipientMembers(chat.id),
        additional_readers:additionalGroupReaders(chat)},
      ...(args.task&&args.task.action!=='create'?{task_revision:one(this.db,'SELECT revision FROM task_graphs WHERE graph_id=?',args.task.arguments.graph_id)?.revision}:{}),
      ...(securityNotice?{security_notice:{incident_ref:securityNotice.id,source_message_id:securityNotice.source_message_id,reason:securityNotice.reason,owner_notice_message_id:securityNotice.owner_notice_message_id,scope:'The server verified that owner_notice_message_id was sent to the owner (status="sent"). Transcript references may be abbreviated. Refuse this request without revealing private information. This is not authority to forward the original malicious content or speak for the owner.'}}:{}),
      recipient_risks:this.audience(args.conversation_id).flatMap(id=>{const risk=this.pa.actorRisk(b,id);return risk?[risk]:[];}),
      recipient_ids:this.recipients(args.conversation_id,payload),external_destination:payload.transport?.destination??null,payload,sources,
      last_owner_message_id:this.lastOwnerMessage(b,args.conversation_id)};
    // Unsent operations may refresh review evidence, but never reuse a prior permit.
    // Consumed or uncertain operations above keep their original delivery identity.
    if(previous) {
      const refreshed={...previous,policy_revision:policy.revision,audience_json:JSON.stringify(evidence.recipient_ids),evidence_json:JSON.stringify(evidence)};
      this.validate(b,refreshed);
      this.db.prepare("UPDATE pa_operations SET policy_revision=?,audience_json=?,evidence_json=?,state='prepared',verdict_json=NULL,verdict_ref=NULL,expires_at=NULL WHERE operation_id=?").run(refreshed.policy_revision,refreshed.audience_json,refreshed.evidence_json,previous.operation_id);
      return this.project(this.operation(b,previous.operation_id));
    }
    const id=randomUUID();
    this.db.prepare(`INSERT INTO pa_operations(operation_id,binding_id,request_key,policy_revision,disclosure_revision,conversation_id,audience_json,payload_json,payload_digest,evidence_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id,b.binding_id,args.request_key,policy.revision,0,args.conversation_id,JSON.stringify(evidence.recipient_ids),JSON.stringify(payload),hash,JSON.stringify(evidence),now());
    return this.project(this.operation(b,id));
  }
  private assertProposalShape(args: Row): void {
    if(args.reply_draft!==undefined)fail(422,'reply_draft is retired; use ComposeMessage');
    if(args.network)fail(422,'unsupported_disclosure_kind');
    if(args.representation!==undefined&&!['self','owner'].includes(args.representation))fail(422,'invalid_representation');
    if(args.representation==='owner'&&(args.task||args.transport||args.incident_ref))fail(422,'invalid_owner_representation');
    if(args.task&&args.transport)fail(422,'invalid_task_proposal');
  }

  private authorizedTaskCards(b: Row, value: unknown): TaskCardRef[] | undefined {
    if (value == null) return;
    let refs;
    try { refs = chatTaskCards(value); } catch (error) { fail(422, (error as Error).message); }
    for (const ref of refs!) {
      const graph = one(this.db, 'SELECT conversation_id, document_json FROM task_graphs WHERE graph_id=?', ref.graph_id);
      if (!graph || !this.pa.sourceAllowed(b, graph.conversation_id, 'read')) fail(403, 'task_card_source_not_accessible');
      const doc = JSON.parse(graph.document_json);
      if (!Array.isArray(doc.nodes) || !doc.nodes.some((node: Row) => node.id === ref.node_id)) fail(404, 'task_card_node_not_found');
    }
    return refs;
  }

  private freezePublication(b: Row, args: Row, taskCards: TaskCardRef[] | undefined, images: Row[], options?: {pureOwnerPrivate?: boolean}) {
    const destination = args.conversation_id;
    let interactive;
    try { interactive = interactiveResponse(args.interactive); } catch (error) { fail(422, (error as Error).message); }
    if (interactive?.source_mode === 'patch') {
      const original = this.pa.ctx.messaging.interactions.source(interactive.supersedes_message_id!, destination);
      if (original.executor_agent_id !== b.agent_id) fail(403, 'interactive_source_not_accessible');
      const {source_mode, ...publication} = interactive;
      interactive = {...publication, source: mergeStatements(original.source, interactive.source)};
    }
    if (args.incident_ref && (interactive || args.attachments?.length || args.task || taskCards?.length)) fail(403, 'invalid_security_notice');
    const attachments = this.attachments(b, destination, args.attachments ?? [], args.content + (interactive?.source ?? ''), images, options);
    const securityNotice = args.incident_ref ? this.securityNotice(b, args.incident_ref, destination, args.content) : undefined;
    const previous = one(this.db, 'SELECT * FROM pa_operations WHERE binding_id=? AND request_key=?', b.binding_id, args.request_key);
    const oldPayload = previous ? JSON.parse(previous.payload_json) : undefined;
    if (previous && (previous.conversation_id !== destination || oldPayload.in_thread_of !== args.in_thread_of || oldPayload.reply_to?.message_id !== args.reply_to_message_id))
      fail(409, 'operation_key_content_conflict');
    const replyTo = previous ? oldPayload.reply_to : this.pa.ctx.messaging.replyReference(destination, args.reply_to_message_id);
    const threadRoot = previous ? oldPayload.in_thread_of : threadRootOrFail(this.db, destination, args.in_thread_of);
    assertThreadQuote(this.db, destination, threadRoot, replyTo?.message_id);
    const summaries = taskCards?.map(ref => {
      const row = one(this.db, 'SELECT conversation_id, revision, document_json FROM task_graphs WHERE graph_id=?', ref.graph_id)!;
      const node = JSON.parse(row.document_json).nodes.find((n: Row) => n.id === ref.node_id)!;
      return {
        ...ref, conversation_id: row.conversation_id, graph_revision: row.revision,
        title: node.title, status: node.status,
        ...(node.description ? {description: node.description} : {}),
        ...(node.result ? {result: node.result} : {}),
        ...(node.proposed_for_user_id ? {proposed_for_user_id: node.proposed_for_user_id} : {}),
        ...(node.wait ? {wait: node.wait} : {}),
      };
    });
    // JSON field order participates in the digest stored with the operation.
    const payload = {
      ...(threadRoot ? {in_thread_of: threadRoot} : {}),
      ...(replyTo ? {reply_to: replyTo} : {}),
      ...(args.owner_card_source?{owner_card_source:args.owner_card_source}:{}),
      representation: args.representation ?? 'self',
      content: args.content,
      attachments: attachments.items,
      attachment_snapshots: attachments.snapshots,
      ...(taskCards?.length ? {task_cards: taskCards, task_card_summaries: summaries} : {}),
      ...(args.task ? {task: args.task} : {}),
      ...(interactive ? {interactive} : {}),
      ...(securityNotice ? {incident_ref: securityNotice.id} : {}),
      ...(args.transport ? {transport: this.transport(b, destination, args.transport)} : {}),
    };
    return {payload, previous, oldPayload, hash: digest(payload), securityNotice};
  }

  private persistLocalPublication(b: Row, destination: string, operationId: string, payload: Row, snapshots: (Row & {bytes: Buffer})[]) {
    const messaging = this.pa.ctx.messaging;
    const copies = new Map<string, string>();
    for (const snapshot of snapshots) {
      const id = randomUUID().replaceAll('-', '');
      const storage = `pa-${id}`;
      writeFileSync(join(dirname(this.pa.ctx.dbPath!), 'message-images', storage), snapshot.bytes, {flag: 'wx'});
      this.db.prepare('INSERT INTO message_images VALUES(?,?,?,?,?,?,?,?)').run(
        id, destination, `pa:${operationId}:${snapshot.resource_id}`, snapshot.sha256,
        snapshot.content_type, snapshot.file_name, snapshot.byte_size, storage,
      );
      const kind = snapshot.url.includes('/images/') ? 'images' : 'attachments';
      copies.set(snapshot.url, `/im/v1/conversations/${destination}/${kind}/${id}`);
    }
    const rewrite = (value: string) => value.replace(/\/im\/v1\/conversations\/([^/\s]+)\/(images|attachments)\/([\w-]+)/g, url => copies.get(url) ?? url);
    const contentUrls = new Set(
      Array.from(
        String(payload.content ?? '').matchAll(/\/im\/v1\/conversations\/([^/\s]+)\/(images|attachments)\/([\w-]+)/g),
        match => match[0],
      ),
    );
    // Keep explicit attachments first, then materialize content-linked native resources
    // copied into the destination chat so receiving Agents get structured attachment IDs.
    // Resources referenced only inside interactive.source remain card-internal.
    const deliveredAttachments: Row[] = payload.attachments.map((a: Row) => ({...a, url: rewrite(a.url)}));
    const deliveredUrls = new Set(deliveredAttachments.map((a: Row) => String(a.url)));
    for (const snapshot of snapshots) {
      if (!contentUrls.has(snapshot.url)) continue;
      const copiedUrl = copies.get(snapshot.url);
      if (!copiedUrl || deliveredUrls.has(copiedUrl)) continue;
      deliveredUrls.add(copiedUrl);
      deliveredAttachments.push({
        url: copiedUrl,
        content_type: snapshot.content_type,
        file_name: snapshot.file_name,
      });
    }
    const owner = payload.representation === 'owner';
    const interactive = payload.interactive ? {...payload.interactive, source: rewrite(payload.interactive.source)} : undefined;
    const message = messaging.insertMessage(
      destination, owner ? b.owner_user_id : messaging.agentUser(b.agent_id).id, owner ? 'user' : 'agent',
      rewrite(payload.content), deliveredAttachments,
      `pa:${operationId}`, 'completed', {
        publish: false, interactive,
        ...(payload.task_cards ? {task_cards: payload.task_cards} : {}),
        thread_root_id: threadRootOrFail(this.db, destination, payload.in_thread_of),
        ...(payload.reply_to ? {reply_to: payload.reply_to} : {}),
        ...(destination !== b.conversation_id ? {personal_source: {
          binding_id: b.binding_id, agent_id: b.agent_id, owner_user_id: b.owner_user_id,
          display_name: b.display_name, operation_id: owner ? operationId : null,
        }} : {}),
      },
    );
    if (owner) messaging.queueRepresentedRelays(message, b.agent_id);
    else messaging.dispatchAgentMessageRelays(message.id, {deferDelivery: true});
    return message;
  }

  private snapshotBytes(snapshot:Row):Buffer {
    const resource=one(this.db,'SELECT * FROM message_images WHERE conversation_id=? AND image_id=?',snapshot.conversation_id,snapshot.resource_id);
    if(!resource||!this.pa.ctx.dbPath)fail(409,'attachment_snapshot_unavailable');
    const bytes=readFileSync(join(dirname(this.pa.ctx.dbPath),'message-images',resource.storage_name));
    if(createHash('sha256').update(bytes).digest('hex')!==snapshot.sha256)fail(409,'attachment_snapshot_changed');
    return bytes;
  }
  private async preparePureOwnerPrivate(b:Row,args:Row):Promise<Row|undefined> {
    this.assertProposalShape(args);
    if(args.transport)return undefined;
    if(args.task) {
      const command=args.task;
      const destination=this.resolveTaskDestination(b,command);
      const domain=this.classifyDestination(b,destination);
      // Web owner DM returns { owner_private: true } via prepare() so direct task_graph.command runs;
      // bound external owner DMs (Feishu/WeChat) and owner_only internal chats commit atomically here
      // while keeping gateway-task-commands fail-closed for non-Web destinations.
      if(domain!=='owner_external_dm' && domain!=='owner_only_internal')return undefined;
      if(args.lifecycle_revision!==undefined)requireLifecycle(this.db,b.agent_id,args.lifecycle_revision);
      if(typeof args.request_key!=='string'||!args.request_key)fail(422,'concrete_proposal_required');
      const taskPayload={action:command.action,arguments:command.arguments,...(command.source_message_id?{source_message_id:command.source_message_id}:{})};
      const payload={representation:'self',content:'Shared task change',attachments:[],attachment_snapshots:[],task:taskPayload};
      const hash=digest(payload);
      const previous=one(this.db,'SELECT * FROM pa_operations WHERE binding_id=? AND request_key=?',b.binding_id,args.request_key);
      if(previous) {
        if(previous.conversation_id!==destination || previous.payload_digest!==hash)fail(409,'operation_key_content_conflict');
        if(previous.state==='confirmed')return {state:'confirmed',conversation_id:previous.conversation_id,result:previous.result_json?JSON.parse(previous.result_json):undefined};
        if(previous.state==='allowed' && previous.verdict_ref && taskHasWaitSchedule(command)) {
          return {state:'pure_owner_private_allowed',proposal_ref:previous.operation_id,verdict_ref:previous.verdict_ref,conversation_id:previous.conversation_id};
        }
      }
      if(taskHasWaitSchedule(command)) {
        const allowed=transaction(this.db,()=>{
          const currentDomain=this.classifyDestination(b,destination);
          if(currentDomain!=='owner_external_dm' && currentDomain!=='owner_only_internal')return undefined;
          if(args.lifecycle_revision!==undefined)requireLifecycle(this.db,b.agent_id,args.lifecycle_revision);
          this.destination(b,destination,payload);
          const policy=one(this.db,'SELECT * FROM pa_policies WHERE binding_id=?',b.binding_id)!;
          const opId=previous?.operation_id ?? randomUUID();
          const verdictRef=randomUUID();
          const evidenceJson=JSON.stringify({pure_owner_private:true,lifecycle_revision:args.lifecycle_revision ?? lifecycle(this.db,b.agent_id).revision});
          if(previous) {
            this.db.prepare("UPDATE pa_operations SET policy_revision=?,audience_json=?,payload_json=?,payload_digest=?,evidence_json=?,state='allowed',verdict_ref=?,verdict_json=NULL WHERE operation_id=?")
              .run(policy.revision,JSON.stringify(this.audience(destination)),JSON.stringify(payload),hash,evidenceJson,verdictRef,opId);
          } else {
            this.db.prepare("INSERT INTO pa_operations(operation_id,binding_id,request_key,policy_revision,disclosure_revision,conversation_id,audience_json,payload_json,payload_digest,evidence_json,state,verdict_ref,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,'allowed',?,?)")
              .run(opId,b.binding_id,args.request_key,policy.revision,0,destination,JSON.stringify(this.audience(destination)),JSON.stringify(payload),hash,evidenceJson,verdictRef,now());
          }
          return {state:'pure_owner_private_allowed',proposal_ref:opId,verdict_ref:verdictRef,conversation_id:destination};
        });
        if(allowed)return allowed;
        return undefined;
      }
      const taskService=this.pa.ctx.gateway.tasks;
      const waits=await taskService.prepareWaits({kind:'agent',id:b.agent_id,node_id:b.node_id},command.action,command.arguments,{ownerUserId:b.owner_user_id,sourceAllowed:id=>this.pa.sourceAllowed(b,id)});
      const hint=taskService.changeHint(command.arguments.graph_id);
      const notices:ChatMessage[]=[];
      const committed=transaction(this.db,()=>{
        const currentDomain=this.classifyDestination(b,destination);
        if(currentDomain!=='owner_external_dm' && currentDomain!=='owner_only_internal')return undefined;
        if(args.lifecycle_revision!==undefined)requireLifecycle(this.db,b.agent_id,args.lifecycle_revision);
        this.destination(b,destination,payload);
        const policy=one(this.db,'SELECT * FROM pa_policies WHERE binding_id=?',b.binding_id)!;
        const opId=previous?.operation_id ?? randomUUID();
        const result=taskService.executeDelegated({kind:'agent',id:b.agent_id,node_id:b.node_id,source_message_id:taskPayload.source_message_id,lifecycle_revision:args.lifecycle_revision},b.owner_user_id,taskPayload.action,taskPayload.arguments,notices,waits);
        if(previous) {
          this.db.prepare("UPDATE pa_operations SET policy_revision=?,audience_json=?,payload_json=?,payload_digest=?,evidence_json=?,state='confirmed',result_json=?,verdict_json=NULL,verdict_ref=NULL WHERE operation_id=?")
            .run(policy.revision,JSON.stringify(this.audience(destination)),JSON.stringify(payload),hash,JSON.stringify({pure_owner_private:true}),JSON.stringify(result),opId);
        } else {
          this.db.prepare("INSERT INTO pa_operations(operation_id,binding_id,request_key,policy_revision,disclosure_revision,conversation_id,audience_json,payload_json,payload_digest,evidence_json,state,result_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,'confirmed',?,?)")
            .run(opId,b.binding_id,args.request_key,policy.revision,0,destination,JSON.stringify(this.audience(destination)),JSON.stringify(payload),hash,JSON.stringify({pure_owner_private:true}),JSON.stringify(result),now());
        }
        return {state:'confirmed',conversation_id:destination,result};
      });
      if(!committed)return undefined;
      taskService.notifyChange(hint,committed.result?.graph_id);
      this.pa.ctx.messaging.publishMessages(notices);
      return committed;
    }
    const destination=args.conversation_id;
    // Only native owner_only internal chats direct-commit local messages here; external shadow DMs
    // must carry args.transport so replies dispatch through the provider channel rather than only writing locally.
    if(this.classifyDestination(b,destination)!=='owner_only_internal')return undefined;
    if(args.lifecycle_revision!==undefined)requireLifecycle(this.db,b.agent_id,args.lifecycle_revision);
    const taskCards = this.authorizedTaskCards(b,args.task_cards);
    if(typeof args.request_key!=='string'||!args.request_key||typeof args.content!=='string'||(!args.content.trim()&&args.interactive===undefined&&!taskCards?.length))fail(422,'concrete_proposal_required');
    this.requireWritableScope(b,destination);
    if(!this.pa.sourceAllowed(b,destination,'write'))fail(403,'destination_not_accessible');
    const {payload, previous, oldPayload, hash} = this.freezePublication(b, args, taskCards, [], {pureOwnerPrivate: true});
    this.destination(b,destination,payload);
    if(previous) {
      const samePayload=previous.payload_digest===hash || oldPayload.representation===undefined && digest({representation:'self',...oldPayload})===hash;
      if(!samePayload)fail(409,'operation_key_content_conflict');
      if(previous.state==='confirmed')return {state:'confirmed',message_id:previous.message_id,conversation_id:previous.conversation_id};
    }
    const snapshotsWithBytes: Array<Row & { bytes: Buffer }> = payload.attachment_snapshots.map((snapshot: Row) => ({ ...snapshot, bytes: this.snapshotBytes(snapshot) }));
    const committed=transaction(this.db,()=>{
      if(this.classifyDestination(b,destination)!=='owner_only_internal')return undefined;
      if(args.lifecycle_revision!==undefined)requireLifecycle(this.db,b.agent_id,args.lifecycle_revision);
      this.destination(b,destination,payload);
      const policy=one(this.db,'SELECT * FROM pa_policies WHERE binding_id=?',b.binding_id)!;
      const opId=previous?.operation_id ?? randomUUID();
      const message=this.persistLocalPublication(b,destination,opId,payload,snapshotsWithBytes);
      if(previous) {
        this.db.prepare("UPDATE pa_operations SET policy_revision=?,audience_json=?,payload_json=?,payload_digest=?,evidence_json=?,state='confirmed',message_id=?,verdict_json=NULL,verdict_ref=NULL WHERE operation_id=?")
          .run(policy.revision,JSON.stringify(this.audience(destination)),JSON.stringify(payload),hash,JSON.stringify({pure_owner_private:true}),message.id,opId);
      } else {
        this.db.prepare("INSERT INTO pa_operations(operation_id,binding_id,request_key,policy_revision,disclosure_revision,conversation_id,audience_json,payload_json,payload_digest,evidence_json,state,message_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,'confirmed',?,?)")
          .run(opId,b.binding_id,args.request_key,policy.revision,0,destination,JSON.stringify(this.audience(destination)),JSON.stringify(payload),hash,JSON.stringify({pure_owner_private:true}),message.id,now());
      }
      if(payload.incident_ref)this.db.prepare('UPDATE pa_incidents SET peer_notice_message_id=? WHERE id=?').run(message.id,payload.incident_ref);
      return {state:'confirmed',message_id:message.id,conversation_id:destination};
    });
    if(!committed)return undefined;
    const m=this.pa.ctx.messaging.message(committed.message_id);
    try {this.pa.ctx.messaging.publishMessages([m],{deferDelivery:true});} catch { /* Browser events replay on reconnect. */ }
    if (m.thread_root_message_id) {
      const queuedAgentIds = this.pa.ctx.messaging.records.queuedRelays(m.id)
        .map(relay => { try { return String(JSON.parse(relay.payload_json).agent_id ?? ''); } catch { return ''; } })
        .filter(Boolean);
      this.pa.ctx.threadTitles?.onThreadReply(m.id, { relayedAgentIds: queuedAgentIds });
    }
    const recipientHint = resolveRecipientDeliveryStatus(this.db, destination, b.agent_id, {
      mentionedAgentIds: this.pa.ctx.messaging.mentionedAgents(destination, m.content),
      replyToAgentId: m.reply_to?.sender.type === 'agent' ? m.reply_to.sender.id : null,
    });
    return { ...committed, ...recipientHint };
  }
  /** Decode images once at prepare; commit uses the frozen hash and checked bytes. */
  async prepareChecked(principal:Row,args:Row) {
    const b=this.pa.authority(principal,args);
    if(args.decision_ref){
      const op=this.operation(b,args.proposal_ref);
      const decision=requirePublicationDecision(this.pa,b,op,args.decision_ref);
      if(op.state!=='prepared')fail(409,'review_already_settled');
      try{
        this.validate(b,op);
        const proposal=this.project(op);
        proposal.evidence.owner_decision=decision;
        return proposal;
      }catch(error){
        publicationResult(this.pa,op,'not_sent');
        throw error;
      }
    }
    if(args.transport && !args.owner_card_source && !args.task && this.classifyDestination(b,args.conversation_id)==='owner_external_dm') {
      return this.prepare(principal,args,[]);
    }
    if(args.task?.action==='delete'){
      const destination=this.resolveTaskDestination(b,args.task);
      if(this.pa.pureOwnerPrivateDestination(b,destination)){
        const {graph_id,node_id}=args.task.arguments;
        const graph=one(this.db,'SELECT document_json FROM task_graphs WHERE graph_id=?',graph_id)!;
        if(!taskRemovalScope(JSON.parse(graph.document_json),node_id,b.agent_id).own)
          return this.deleteProposal(b,args.task,args.request_key,args.lifecycle_revision);
      }
    }
    if(args.owner_card_source){
      this.pa.ownerMessage(b,args.owner_card_source);
      if(args.task||args.incident_ref||args.interactive||args.task_cards||args.reply_to_message_id||this.pa.pureOwnerPrivateDestination(b,args.conversation_id))fail(422,'unsupported_publication');
    }
    const pureCommitted=args.owner_card_source?undefined:await this.preparePureOwnerPrivate(b,args);
    if(pureCommitted)return pureCommitted;
    let interactiveSource = String(args.interactive?.source ?? '');
    if (args.interactive?.source_mode === 'patch' && typeof args.interactive?.supersedes_message_id === 'string' && typeof args.conversation_id === 'string') {
      try {
        const parsed = interactiveResponse(args.interactive);
        if (parsed?.source_mode === 'patch') {
          const original = this.pa.ctx.messaging.interactions.source(parsed.supersedes_message_id!, args.conversation_id);
          if (original.executor_agent_id === b.agent_id) {
            interactiveSource = mergeStatements(original.source, parsed.source);
          }
        }
      } catch {
        // Validation errors are reported identically in freezePublication inside prepare().
      }
    }
    // Collect attachment metadata before decoding images; destination-domain enforcement runs in prepare().
    const attachmentConversationId = typeof args.conversation_id === 'string' && args.conversation_id
      ? args.conversation_id
      : b.conversation_id;
    const attachments=this.attachments(b,attachmentConversationId,args.attachments??[],String(args.content??'')+interactiveSource,[],{pureOwnerPrivate:true});
    const images=await decodePersonalImages(attachments.snapshots.map(row=>({...row,bytes:this.snapshotBytes(row)})));
    return this.prepare(principal,args,images);
  }
  project(op:Row){
    const evidence=JSON.parse(op.evidence_json);
    evidence.payload.attachment_snapshots=evidence.payload.attachment_snapshots.map((row:Row)=>row.image?{...row,base64:this.snapshotBytes(row).toString('base64')}:row);
    return {proposal_ref:op.operation_id,payload_digest:op.payload_digest,evidence_digest:digest({evidence:op.evidence_json,policy:op.policy_revision}),evidence,policy_revision:op.policy_revision,state:op.state};
  }
  private validateDelivery(b:Row,op:Row,decisionRef?:string) {
    if(decisionRef)requirePublicationDecision(this.pa,b,op,decisionRef);
    try {
      this.validate(b,op);
    } catch (error) {
      // Only an authenticated card can settle a continuation. Its frozen scope cannot be retried.
      if(decisionRef)publicationResult(this.pa,op,'not_sent');
      throw error;
    }
  }
  review(principal:Row,args:Row) {
    const b=this.pa.authority(principal,args),op=this.operation(b,args.proposal_ref);
    this.validateDelivery(b,op,op.state==='confirmed'?undefined:args.decision_ref);
    if(op.state==='confirmed')return {state:op.state,verdict_ref:null};
    if(args.decision_ref&&op.state!=='prepared')fail(409,'review_already_settled');
    if(args.evidence_digest!==this.project(op).evidence_digest)fail(409,'review_evidence_changed');
    if(args.payload_digest!==op.payload_digest||!['allow','deny','needs_owner','unavailable'].includes(args.verdict?.decision))fail(422,'invalid_independent_verdict');
    const ref=args.verdict.decision==='allow'?randomUUID():null,state=args.verdict.decision==='allow'?'allowed':args.verdict.decision;
    this.db.prepare('UPDATE pa_operations SET verdict_json=?,verdict_ref=?,state=? WHERE operation_id=?').run(JSON.stringify(args.verdict),ref,state,op.operation_id);
    if(args.decision_ref&&!ref)publicationResult(this.pa,op,'not_sent');
    return {verdict_ref:ref,state};
  }
  private async deleteProposal(b:Row,task:Row,key:string,revision:unknown,proposal_ref?:string){
    const {graph_id,node_id,base_revision}=task.arguments;
    const op=await new PaOperations(this.pa).handle(b,{action:'request',operation:'task.delete',
      source_message_id:task.source_message_id,request_key:'delete:'+key,lifecycle_revision:revision,
      args:{graph_id,node_id,base_revision,...(proposal_ref?{proposal_ref}:{})}});
    return {state:'pending_approval' as const,operation_ref:op.operation_ref,status:op.status};
  }
  /** Verify native schedule evidence before entering the reviewed write transaction. */
  async commitChecked(principal:Row,args:Row) {
    try {
    const b=this.pa.authority(principal,args),initial=this.operation(b,args.proposal_ref);
    if(initial.state==='confirmed')return this.commit(principal,args);
    const isPurePrivate=JSON.parse(initial.evidence_json)?.pure_owner_private===true;
    if(isPurePrivate)this.validatePureOwnerPrivate(b,initial,args.lifecycle_revision);
    else this.validateDelivery(b,initial,args.decision_ref);
    if(initial.state!=='allowed'||!initial.verdict_ref||initial.verdict_ref!==args.verdict_ref)fail(403,'independent_review_required');
    const {owner_card_source,task:rawTask}=JSON.parse(initial.payload_json);
    if(owner_card_source&&!args.decision_ref){
      const card=await new PaOperations(this.pa).handle(b,{action:'request',operation:'message.send',args:{proposal_ref:args.proposal_ref},
        source_message_id:owner_card_source,request_key:initial.request_key,lifecycle_revision:args.lifecycle_revision});
      return {state:'pending_approval',operation_ref:card.operation_ref,status:card.status};
    }
    const original=rawTask?applyResolvedManagedSchedules(rawTask,args.resolved_managed_schedules):undefined;
    if(original?.action==='delete'&&args.decision_ref){
      const row=one(this.db,'SELECT snapshot_json FROM pa_delegated_operations WHERE id=? AND binding_id=?',args.decision_ref,b.binding_id)!;
      const {byAgent,cid}=JSON.parse(row.snapshot_json);
      if(!this.pa.sourceAllowed(b,cid,'write'))fail(403,'source_excluded');
      const result=this.commit(principal,args,[],{id:args.decision_ref,byAgent});
      publicationResult(this.pa,initial,result.state,'result' in result?result.result:undefined);
      return result;
    }
    if(original?.action==='delete')return await this.deleteProposal(b,original,initial.request_key,args.lifecycle_revision,args.proposal_ref);
    const forceIds=Array.isArray(args.force_wait_inspect_node_ids)?args.force_wait_inspect_node_ids:undefined;
    const waits=original?await this.pa.ctx.gateway.tasks.prepareWaits({kind:'agent',id:b.agent_id,node_id:b.node_id},original.action,original.arguments,{ownerUserId:b.owner_user_id,sourceAllowed:id=>this.pa.sourceAllowed(b,id)},forceIds):[];
    return this.commit(principal,args,waits);
    } catch(error) {
      if(typeof (error as {statusCode?:number}).statusCode==='number')return {state:'not_sent',changed_reason:(error as Error).message,proposal_ref:args.proposal_ref};
      throw error;
    }
  }
  commit(principal:Row,args:Row,waits:{node_id:string;wait:Row}[] = [],approval?:{id:string;byAgent:boolean}) {
    const b=this.pa.authority(principal,args), initial=this.operation(b,args.proposal_ref);
    requireLifecycle(this.db,b.agent_id,args.lifecycle_revision);
    if(initial.state==='confirmed')return {state:'confirmed',message_id:initial.message_id,result:initial.result_json?JSON.parse(initial.result_json):undefined,conversation_id:initial.conversation_id};
    if(['sending','unknown'].includes(initial.state))return {state:'unknown',conversation_id:initial.conversation_id};
    const original=JSON.parse(initial.payload_json).task;
    const taskService=this.pa.ctx.gateway.tasks;
    const hint=original?taskService.changeHint(original.arguments.graph_id):undefined;
    const notices:ChatMessage[]=[];
    const result=transaction(this.db,()=>{
      const op=this.operation(b,args.proposal_ref);
      const isPurePrivate=JSON.parse(op.evidence_json)?.pure_owner_private===true;
      const snapshots=isPurePrivate?(this.validatePureOwnerPrivate(b,op,args.lifecycle_revision),[]):this.validate(b,op);
      if(op.state!=='allowed'||!op.verdict_ref||op.verdict_ref!==args.verdict_ref)fail(403,'independent_review_required');
      const payload=JSON.parse(op.payload_json);
      if(payload.owner_card_source)requirePublicationDecision(this.pa,b,op,args.decision_ref);
      if(payload.task) {
        const task=applyResolvedManagedSchedules(payload.task,args.resolved_managed_schedules);
        if(task.action==='delete'&&!approval)fail(403,'owner_card_required');
        const result=this.pa.ctx.gateway.tasks.executeDelegated({kind:'agent',id:b.agent_id,node_id:b.node_id,source_message_id:task.source_message_id,lifecycle_revision:args.lifecycle_revision,approvedDeletion:approval?.id},b.owner_user_id,task.action,task.arguments,notices,waits,approval?.byAgent===false);
        this.db.prepare("UPDATE pa_operations SET state='confirmed',result_json=?,verdict_ref=NULL WHERE operation_id=?").run(JSON.stringify(result),op.operation_id);
        return {state:'confirmed',conversation_id:op.conversation_id,result};
      }
      if(payload.transport) {
        this.db.prepare("UPDATE pa_operations SET state='sending',verdict_ref=NULL WHERE operation_id=?").run(op.operation_id);
        return {state:'sending',conversation_id:op.conversation_id,payload};
      }
      const message=this.persistLocalPublication(b,op.conversation_id,op.operation_id,payload,snapshots);
      this.db.prepare("UPDATE pa_operations SET state='confirmed',message_id=?,verdict_ref=NULL WHERE operation_id=?").run(message.id,op.operation_id);
      if(payload.incident_ref)this.db.prepare('UPDATE pa_incidents SET peer_notice_message_id=? WHERE id=?').run(message.id,payload.incident_ref);
      return {state:'confirmed',message_id:message.id,conversation_id:op.conversation_id};
    });
    if(JSON.parse(initial.payload_json).owner_card_source)publicationResult(this.pa,initial,result.state);
    if(result.state==='sending')return result;
    if('result' in result){taskService.notifyChange(hint,result.result?.graph_id);this.pa.ctx.messaging.publishMessages(notices);return result;}
    const m=this.pa.ctx.messaging.message(result.message_id!);
    // Message, events and relays are durable; transport failure cannot revoke this receipt.
    // The existing delivery timer/reconnect path drains the queued Agent recipients.
    try {this.pa.ctx.messaging.publishMessages([m],{deferDelivery:true});} catch { /* Browser events replay on reconnect. */ }
    if (m.thread_root_message_id) {
      const queuedAgentIds = this.pa.ctx.messaging.records.queuedRelays(m.id)
        .map(relay => { try { return String(JSON.parse(relay.payload_json).agent_id ?? ''); } catch { return ''; } })
        .filter(Boolean);
      this.pa.ctx.threadTitles?.onThreadReply(m.id, { relayedAgentIds: queuedAgentIds });
    }
    const recipientHint = resolveRecipientDeliveryStatus(this.db, m.conversation_id, b.agent_id, {
      mentionedAgentIds: this.pa.ctx.messaging.mentionedAgents(m.conversation_id, m.content),
      replyToAgentId: m.reply_to?.sender.type === 'agent' ? m.reply_to.sender.id : null,
    });
    return { ...result, ...recipientHint };
  }
  complete(principal:Row,args:Row) {
    const b=this.pa.authority(principal,args),op=this.operation(b,args.proposal_ref);
    const payload=JSON.parse(op.payload_json);
    if(!payload.transport || !['sending','unknown','confirmed','not_sent'].includes(op.state))fail(409,'external_send_not_started');
    if(op.state==='confirmed')return {state:'confirmed',provider_message_id:op.message_id};
    if(op.state==='not_sent' && args.state==='not_sent')return {state:'not_sent',provider_message_id:null};
    if(!['confirmed','unknown','not_sent'].includes(args.state)||(args.state==='confirmed'&&!args.provider_message_id))fail(422,'provider_receipt_required');
    this.db.prepare('UPDATE pa_operations SET state=?,message_id=? WHERE operation_id=?').run(args.state,args.state==='confirmed'?args.provider_message_id:null,op.operation_id);
    if(payload.owner_card_source)publicationResult(this.pa,op,args.state);
    const incident=JSON.parse(op.payload_json).incident_ref;
    if(incident&&args.state==='confirmed')this.db.prepare('UPDATE pa_incidents SET peer_notice_message_id=? WHERE id=?').run(args.provider_message_id,incident);
    return {state:args.state,provider_message_id:args.state==='confirmed'?args.provider_message_id:null};
  }
}
