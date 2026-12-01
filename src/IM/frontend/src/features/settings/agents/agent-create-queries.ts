import { queryOptions } from "@tanstack/react-query";
import { getNodeCreateState, listNodes, type NodeSummary } from "./im-agent-config-api";

// UserMenu and the device settings already read this directory.
export const createNodesQuery = queryOptions({
  queryKey: ["settings", "nodes"],
  queryFn: ({client, signal}) => listNodes(state => {
    const {queryKey} = creationStateQuery(state.capabilities.node_id);
    const current = client.getQueryState(queryKey);
    if (!current || (current.isInvalidated && current.fetchStatus === "idle")) {
      client.setQueryData(queryKey, state);
    }
  }, signal),
  staleTime: 30_000,
});

export function defaultCreationNode(nodes: NodeSummary[] = []) {
  return nodes.find(node => node.status !== "offline") ?? nodes[0];
}

export function creationStateQuery(nodeId: string) {
  return {
    queryKey: ["settings", "nodes", nodeId, "create-state"],
    queryFn: () => getNodeCreateState(nodeId),
    staleTime: 30_000,
  };
}
