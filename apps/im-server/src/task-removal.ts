import type {Row} from './context.js';

/** Use the same descendant set for permission checks, owner preview and deletion. */
export function taskRemovalScope(doc:Row, nodeId:string|undefined, agentId:string) {
  const ids=new Set([nodeId??doc.root_node_id]);
  for(let previous=-1;previous!==ids.size;){
    previous=ids.size;
    for(const n of doc.nodes)if(ids.has(n.container_id))ids.add(n.id);
  }
  const nodes:Row[]=doc.nodes.filter((n:Row)=>ids.has(n.id));
  const own=nodes.length>0 && nodes.every(n=>n.created_by?.type==='agent'&&n.created_by.id===agentId);
  return {ids,nodes,own};
}
