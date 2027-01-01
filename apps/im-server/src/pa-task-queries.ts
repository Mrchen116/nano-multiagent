import {fail,one,type Row} from './context.js';
import type {User} from './identity.js';
import type {PersonalAgents} from './personal-agent.js';
import {requirePaTool} from './pa-operations.js';
import {TaskGraphError} from './task-graphs.js';

export const taskQueries={
  'task.focus':'Read task dashboard sections and counts. Optional conversation_id, scope, section, limit, cursor, query.',
  'task.activity':'Read recent task activity for conversation_id.',
  'task.nodes':'Read named task cards. Pass refs as comma-separated graph_id:node_id pairs.',
  'task.runtime':'Check actual execution state for one task by graph_id and node_id. Unknown does not mean idle.',
};

/** Read task views with the same source policy as task_graph. Never accept an assignee from the model. */
export async function queryOwnerTask(pa:PersonalAgents,b:Row,owner:User,operation:string,args:Row) {
  const tasks=pa.ctx.gateway.tasks;
  requirePaTool(pa,b,'task_graph');
  try {
    if(operation!=='task.runtime'){
      return tasks.readPersonal({kind:'agent',id:b.agent_id,node_id:b.node_id},owner.id,operation.slice(5),args,
        id=>pa.sourceAllowed(b,id));
    }
    const {graph_id,node_id}=args;
    if(typeof graph_id!=='string'||typeof node_id!=='string'||Object.keys(args).length!==2)fail(422,'invalid_task_target');
    const revision=()=>{
      const graph=one(pa.db,'SELECT conversation_id,revision FROM task_graphs WHERE graph_id=?',graph_id);
      if(!graph||!pa.sourceAllowed(b,graph.conversation_id))fail(404,'task_not_available');
      return graph.revision;
    };
    const before=revision();
    const result=await tasks.runtimeState({kind:'user',id:owner.id},{graph_id,node_id});
    requirePaTool(pa,b,'task_graph');
    if(revision()!==before)fail(409,'task_revision_changed');
    return result;
  }catch(error){
    if(error instanceof TaskGraphError)fail(422,error.code);
    throw error;
  }
}
