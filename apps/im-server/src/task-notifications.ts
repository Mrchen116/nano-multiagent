import { TASK_NOTICE_STATUS_LABELS, type TaskStatus } from '@nano/product-contracts';
import type { Row } from './context.js';
import { EXPIRED_EVENT_CUE_CHANGE_NOTE } from './task-graphs.js';
const same = (a: Row | null, b: Row | null) => a?.type === b?.type && a?.id === b?.id;
const escape = (value: string) => value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replace(/[\[\]()*_`]/g, '\\$&');

function nodeById(graph: Row | null, id: string) {
  return graph?.nodes.find((node: Row) => node.id === id);
}

function incidentEdges(graph: Row, id: string): Row[] {
  return (graph.dependencies ?? []).filter((edge: Row) => edge.from === id || edge.to === id);
}

/** Describe real business changes once per node, using only current member mentions. */
export function taskNotices(doc: Row, before: Row | null, actorName: string,
  resolve: (ref: Row | null) => Row | null, canMention: (user: string) => boolean,
  actor?: { kind?: 'user' | 'agent'; id?: string }): Row[] {
  const messages: Row[] = [];
  const ids = new Set<string>([...doc.nodes,...(before?.nodes ?? [])].map(node=>node.id));
  for (const id of ids) {
    const n = nodeById(doc, id), old = nodeById(before, id);
    const node = n ?? old;
    const creatorSelfAction = actor?.kind === 'agent' && !!node?.created_by && node.created_by.type === 'agent' && actor.id === node.created_by.id;
    const changes:string[] = [], kinds:string[] = [], attention = new Map<string,Row>(), refs=new Set<string>([id]);
    const task=(nodeId:string|null|undefined) => {
      if(!nodeId)return '无';
      refs.add(nodeId);
      const current=nodeById(doc, nodeId);
      const title=escape((current ?? nodeById(before, nodeId))?.title ?? nodeId);
      return current?'['+title+'](/tasks/'+doc.graph_id+'?scope='+(current.container_id??doc.root_node_id)+'&node='+nodeId+')':title+'（原标识 '+escape(nodeId)+'，已删除）';
    };
    const add = (ref:Row | null | undefined) => {
      if (!ref || (actor?.kind === ref.type && actor?.id === ref.id)) return;
      const user = resolve(ref);
      if (user?.user_id && canMention(user.user_id)) attention.set(user.user_id,ref);
    };
    const assignmentChanged = !same(old?.assignee ?? null, n?.assignee ?? null);
    const statusChanged = old?.status !== n?.status;
    const returningToTodo = old?.status === 'doing' && n?.status === 'todo';
    const previousDecider = old?.status === 'proposed' && old.proposed_for_user_id ? {type:'user',id:old.proposed_for_user_id} : null;
    const decider = n?.status === 'proposed' && n.proposed_for_user_id ? {type:'user',id:n.proposed_for_user_id} : null;
    const deciderChanged = n?.status === 'proposed' && !same(previousDecider,decider);
    if (deciderChanged) add(decider);
    if (returningToTodo) add(old.assignee);
    if (n?.status === 'doing') {
      if (old?.status === 'doing' && assignmentChanged) add(old.assignee);
      if (statusChanged || assignmentChanged || old.description !== n.description) add(n.assignee);
    }
    if (n?.status === 'waiting') {
      const waitSubstantiveChanged = Boolean(
        old && old.status === 'waiting' && (
          old.description !== n.description ||
          (old.wait?.reason ?? '') !== (n.wait?.reason ?? '') ||
          (old.wait?.condition ?? null) !== (n.wait?.condition ?? null) ||
          (old.wait?.expires_at ?? null) !== (n.wait?.expires_at ?? null)
        ),
      );
      if (old?.status === 'waiting' && assignmentChanged) {
        add(old.assignee);
        add(n.assignee);
      } else if (waitSubstantiveChanged) {
        add(n.assignee);
      }
    }
    if (statusChanged && n?.status === 'paused' && ['doing','waiting'].includes(old?.status)) add(old.assignee);
    if ((!n || n.status === 'closed') && ['doing','waiting'].includes(old?.status) && old.assignee?.type === 'agent') add(old.assignee);
    if (statusChanged && ['done','in_review'].includes(n?.status)) {
      add(n.created_by);
      add(nodeById(doc,n.container_id)?.assignee);
    }
    const snapshot = (ref:Row|null) => ref ? {type:ref.type,id:ref.id,name:resolve(ref)?.display_name ?? ref.id} : null;
    const remaining = new Set(attention.keys());
    const token = (uid:string) => '<mention type="user" target_id="'+uid+'"/>';
    const person = (ref:Row) => {
      const user = resolve(ref);
      return user && remaining.delete(user.user_id) ? token(user.user_id) : escape(user?.display_name ?? ref.id);
    };
    const title = '「'+(n ? task(id) : escape(node.title))+'」';
    const approved = old?.status === 'proposed' && actor?.kind === 'user' && ['doing','todo'].includes(n?.status);
    const self = n?.assignee && actor?.kind === n.assignee.type && actor?.id === n.assignee.id;
    // One action can express several facts. Keep the event kinds independent of the sentence.
    let action = '';
    const note = (kind:string, text:string) => { kinds.push(kind);changes.push(text); };
    const expiredEventCueAutoClose = Boolean(
      old?.status === 'waiting' &&
      old.wait?.kind === 'event_cue' &&
      n?.status === 'closed' &&
      actor?.kind === 'agent' &&
      old.assignee?.type === 'agent' &&
      actor.id === old.assignee.id &&
      n.change_note === EXPIRED_EVENT_CUE_CHANGE_NOTE,
    );
    if (!n) {
      kinds.push('deleted');
      if (old.status !== 'proposed') action = '删除了'+title;
      else action = (creatorSelfAction ? '删除了过期提议' : '删除了待拍板的提议')+title;
      changes.push('原链接已失效');
    } else {
      if (!old) {
        kinds.push('created');
        if (n.status === 'todo') action = '创建了待办'+title;
        else if (n.status === 'proposed') {
          const verb = self && n.proposed_for_user_id ? '提议由自己负责' : '提出了';
          action = verb+title+'，待拍板';
        }
        else action = '创建了'+title;
      }
      if (assignmentChanged) {
        kinds.push('assignment');
        if (!old) {
          if (!self) changes.push('由 '+person(n.assignee)+' 负责');
          else if (n.status !== 'proposed') changes.push('自己负责');
        } else if (approved && n.status === 'doing' && n.assignee) {
          action = '批准了'+title;
          const next = self ? '自己' : person(n.assignee);
          changes.push(old.assignee ? '由 '+next+' 接替 '+person(old.assignee)+' 处理' : '由 '+next+' 开始处理');
        } else if (!n.assignee) action = '取消了'+title+'的负责人 '+person(old.assignee);
        else if (old.assignee) action = '把'+title+'从 '+person(old.assignee)+' 改派给 '+person(n.assignee);
        else action = self ? '认领了'+title : '把'+title+'交给 '+person(n.assignee)+' 负责';
      }
      const edits:string[] = [];
      if (old && old.title !== n.title) { kinds.push('title'); edits.push('标题'); }
      if (old && old.description !== n.description) { kinds.push('requirements'); edits.push('要求'); }
      if (old && old.result !== n.result) { kinds.push('result'); edits.push('结果'); }
      if(old?.status !== n.status) {
        const label = TASK_NOTICE_STATUS_LABELS[n.status as TaskStatus];
        kinds.push('status');
        if (returningToTodo) {
          if (action) changes.push('已退回待办');
          else action = '把'+title+'退回待办';
          if (old.assignee && !assignmentChanged && remaining.size) changes.push(person(old.assignee)+' 请先停下这项任务');
        } else if (expiredEventCueAutoClose) {
          if (action) changes.push('等待时间已到，已关闭');
          else action = '关闭了'+title+'，等待时间已到';
        } else if (old?.status === 'proposed') {
          // On a simultaneous reassignment the first clause already names the task and both people.
          const describeDecision = (verb:string, suffix='') => {
            if (action) changes.push(verb+'该提议'+suffix);
            else action = verb+title+suffix;
          };
          if (creatorSelfAction && n.status === 'closed') {
            if (action) changes.push('收起了过期提议');
            else action = '收起了过期提议'+title;
          } else if (actor?.kind === 'user' && n.status === 'closed') describeDecision('未采纳','，已关闭');
          else if (actor?.kind === 'user' && n.status === 'backlog') describeDecision('决定把','先存着');
          else if (approved) {
            if (n.status === 'todo') describeDecision('批准了','，列入待办');
            else if (!assignmentChanged || !n.assignee) {
              describeDecision('批准了');
              changes.push(n.assignee && !self ? '让 '+person(n.assignee)+' 开始处理' : '开始处理');
            }
          } else changes.push('从待拍板转为'+label);
        } else if (n.status === 'doing' && n.assignee && !assignmentChanged) {
          const verb = old?.status === 'paused' || old?.status === 'waiting' ? '继续处理' : '开始处理';
          action = (self ? '' : '让 '+person(n.assignee)+' ')+verb+title;
        } else if (!action) {
          action = '把'+title+'设为「'+label+'」';
        } else if (old || !['todo','proposed'].includes(n.status)) {
          changes.push(n.status === 'doing' ? '现在开始处理' : '状态为「'+label+'」');
        }
      }
      if (old && deciderChanged) {
        kinds.push('proposed_for');
        if (previousDecider && decider) {
          const handoff = '拍板人从 '+person(previousDecider)+' 改为 '+person(decider);
          if (action) changes.push(handoff);
          else action = '把'+title+'的'+handoff;
        } else if (decider) {
          const who = person(decider);
          if (action) changes.push('请 '+who+' 拍板');
          else action = '请 '+who+' 为'+title+'拍板';
        } else if (previousDecider) {
          if (action) changes.push('不再指定拍板人');
          else action = '取消了'+title+'的指定拍板人 '+person(previousDecider);
        }
      }
      if (edits.length) {
        if (!action) action = '更新了'+title+'的'+edits.join('、');
        else changes.push('同时更新了'+edits.join('、'));
        if (kinds.includes('requirements')) changes.push('请查看最新要求');
      }
      if(old && n.status === 'waiting' && JSON.stringify(old.wait) !== JSON.stringify(n.wait))note('wait','等待条件或下次检查时间已更新');
      for(const field of ['container_id','derived_from_id','selected_candidate_id'])if(old && old[field]!==n[field]) {
        const labels:Record<string,string>={container_id:'所属父任务',derived_from_id:'派生来源',selected_candidate_id:'选定的替代任务'};
        note('relationship',labels[field]+'从 '+task(old[field])+' 变为 '+task(n[field]));
      }
      if (old) {
        const prior = incidentEdges(before!, id), next = incidentEdges(doc, id);
        if ((prior.length || next.length) && JSON.stringify(prior) !== JSON.stringify(next)) {
          const describe = (edge: Row) => task(edge.from) + ' → ' + task(edge.to);
          const difference = (a: Row[], b: Row[]) => a.filter(e => !b.some(p => p.from === e.from && p.to === e.to));
          const removed = difference(prior, next).map(e => '已移除依赖 ' + describe(e));
          const added = difference(next, prior).map(e => '已新增依赖 ' + describe(e));
          if (removed.length || added.length) note('dependencies', [...removed, ...added].join('；'));
        }
      }
    }
    if(!kinds.length)continue;
    const labels = [...remaining].map(token);
    const sentence = [action || '更新了'+title,...changes].join('，');
    messages.push({content:escape(actorName)+' '+sentence+(labels.length?'。'+labels.join(' '):''),
      metadata:{kind:'task_graph',graph_id:doc.graph_id,node_id:id,scope_id:node.container_id??doc.root_node_id,
        title:node.title,actor_display_name:actorName,mentioned_user_ids:[...attention.keys()],
        ...(old && deciderChanged ? {previous_proposed_for:snapshot(previousDecider),proposed_for:snapshot(decider)} : {}),
        ...(old && (!n || assignmentChanged) ? {previous_assignee:snapshot(old.assignee)} : {}),
        ...(n && (!old || assignmentChanged) ? {assignee:snapshot(n.assignee)} : {}),
        revision:doc.revision,event_time:doc.updated_at,previous_status:old?.status??null,status:n?.status??null,
        task_refs:[...refs].map(node_id=>({graph_id:doc.graph_id,node_id})),change_kinds:kinds,
        attention_actor_ids:[...attention.values()].map(ref=>ref.id)}});
  }
  return messages;
}
