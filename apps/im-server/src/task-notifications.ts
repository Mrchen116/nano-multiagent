import { TASK_NOTICE_STATUS_LABELS, type TaskStatus } from '@nano/product-contracts';
import type { Row } from './context.js';
import { EXPIRED_EVENT_CUE_CHANGE_NOTE } from './task-graphs.js';
const same = (a: Row | null, b: Row | null) => a?.type === b?.type && a?.id === b?.id;
const escape = (value: string) => value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replace(/[\[\]()*_`]/g, '\\$&');

const proposedDecision: Record<string, string> = {
  closed: '未采纳（已关闭）',
  backlog: '暂存待定（先存着）',
  todo: '已批准（待办）',
  doing: '已批准（推进中）',
};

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
  const ids = new Set<string>();
  for (const node of doc.nodes) ids.add(node.id);
  if (before) for (const node of before.nodes) ids.add(node.id);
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
    const add = (ref:Row | null | undefined) => { if(ref)attention.set(ref.type + ':' + ref.id,ref); };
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
    add(n?.assignee);add(old?.assignee);
    if (expiredEventCueAutoClose) attention.delete('agent:' + actor!.id);
    if (old?.status === 'proposed' && old.status !== n?.status) {
      if (creatorSelfAction) attention.delete('agent:' + actor!.id);
      else add(n?.created_by ?? old.created_by);
    }
    if(!n) {
      let message = '已删除，原入口已失效';
      if (old?.status === 'proposed') {
        message = creatorSelfAction ? '过期提议已收起（已删除，原入口已失效）' : '待拍板提议已删除，原入口已失效';
      }
      note('deleted', message);
      add(nodeById(before, old.container_id)?.assignee);
    } else {
      if(!old)note('created','已创建');
      if(!same(old?.assignee ?? null,n.assignee)) {
        const person = (ref: Row) => escape(resolve(ref)?.display_name ?? ref.id);
        note('assignment',!n.assignee?'已取消原负责人 '+person(old.assignee)+' 的分配':old?.assignee?'已从 '+person(old.assignee)+' 改派给 '+person(n.assignee):'已分配给 '+person(n.assignee));
      }
      if(old && old.title !== n.title)note('title','标题已更新');
      if(old && old.description !== n.description)note('requirements','正文要求已更新，请读取最新正文');
      if(old && old.result !== n.result)note('result','结果已更新');
      if(old?.status !== n.status) {
        const label = TASK_NOTICE_STATUS_LABELS[n.status as TaskStatus];
        let statusText = label;
        if (expiredEventCueAutoClose) {
          statusText = '等待窗口已过（已关闭）';
        } else if (old?.status === 'proposed') {
          if (creatorSelfAction && n.status === 'closed') statusText = '过期提议已收起（已关闭）';
          else {
            const decision = (!actor?.kind || actor.kind === 'user') ? proposedDecision[n.status] : undefined;
            statusText = decision ?? `从待拍板转为${label}`;
          }
        }
        note('status',statusText);
        if(['done','in_review'].includes(n.status)){add(n.created_by);add(nodeById(doc, n.container_id)?.assignee);}
        if(['paused','closed'].includes(n.status))for(const child of doc.nodes.filter((p:Row) => p.container_id===n.id&&p.assignee?.type==='agent'))add(child.assignee);
      }
      if(old && n.status === 'waiting' && JSON.stringify(old.wait) !== JSON.stringify(n.wait))note('wait','等待条件或下次检查时间已更新');
      for(const field of ['container_id','derived_from_id','selected_candidate_id'])if(old && old[field]!==n[field]) {
        const labels:Record<string,string>={container_id:'所属父任务',derived_from_id:'派生来源',selected_candidate_id:'选定的替代任务'};
        note('relationship',labels[field]+'从 '+task(old[field])+' 变为 '+task(n[field]));
        for(const nodeId of [old[field],n[field]])add((nodeById(doc, nodeId) ?? nodeById(before, nodeId))?.assignee);
      }
      if (old) {
        const prior = incidentEdges(before!, id), next = incidentEdges(doc, id);
        if ((prior.length || next.length) && JSON.stringify(prior) !== JSON.stringify(next)) {
          const describe = (edge: Row) => task(edge.from) + ' → ' + task(edge.to);
          const difference = (a: Row[], b: Row[]) => a.filter(e => !b.some(p => p.from === e.from && p.to === e.to));
          const removed = difference(prior, next).map(e => '已移除依赖 ' + describe(e));
          const added = difference(next, prior).map(e => '已新增依赖 ' + describe(e));
          note('dependencies', [...removed, ...added].join('；'));
          for (const edge of [...prior, ...next]) for (const nodeId of [edge.from, edge.to]) add((nodeById(doc, nodeId) ?? nodeById(before, nodeId))?.assignee);
        }
      }
    }
    if(!changes.length)continue;
    const mentioned=new Set<string>();
    const labels=[...attention.values()].map(ref=>resolve(ref)).filter((actor):actor is Row => !!actor).map(actor=>{
      if(!actor.user_id||!canMention(actor.user_id)||mentioned.has(actor.user_id))return escape(actor.display_name);
      mentioned.add(actor.user_id);return '<mention type="user" target_id="'+actor.user_id+'"/>';
    });
    const title=escape(node.title), link='/tasks/'+doc.graph_id+'?scope='+(node.container_id??doc.root_node_id)+'&node='+id;
    messages.push({content:escape(actorName)+'：'+(n?'['+title+']('+link+')':title)+'，'+changes.join('；')+(labels.length?'。'+labels.join(' '):''),
      metadata:{kind:'task_graph',graph_id:doc.graph_id,node_id:id,scope_id:node.container_id??doc.root_node_id,
        revision:doc.revision,event_time:doc.updated_at,previous_status:old?.status??null,status:n?.status??null,
        task_refs:[...refs].map(node_id=>({graph_id:doc.graph_id,node_id})),change_kinds:kinds,
        attention_actor_ids:[...attention.values()].map(ref=>ref.id)}});
  }
  return messages;
}
