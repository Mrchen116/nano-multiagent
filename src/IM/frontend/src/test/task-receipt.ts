import type { taskHttp } from '@nano/product-contracts/im-task-http';

export function taskReceipt(graphId:string, revision:number): ReturnType<typeof taskHttp.apply.response.parse> {
  const timestamp = '2026-10-12T00:00:00Z';
  return {
    graph_id:graphId, revision, root_node_id:'root', title:'Task', mode:'none', status:'todo',
    created_at:timestamp, updated_at:timestamp, updated_by:'Owner', relative_url:'/tasks/' + graphId,
    client_refs:{}, changed_ids:['root'],
  };
}
