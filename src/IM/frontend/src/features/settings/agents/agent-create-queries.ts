import { getNodeCreateState, listNodes, type NodeSummary } from "./im-agent-config-api";

// UserMenu and the device settings already read this directory.
export const createNodesQuery = {
  queryKey: ["settings", "nodes"],
  queryFn: () => listNodes(),
  staleTime: 30_000,
};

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
