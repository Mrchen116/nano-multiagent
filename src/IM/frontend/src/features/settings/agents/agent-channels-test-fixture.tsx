import { render } from "@testing-library/react";
import { createTestQueryClient, withQueryClient } from "../../../test/query-providers";
import { AgentChannelsPanel } from "./agent-channels-panel";

export function renderAgentChannels(nodeStatus = "online") {
  const queryClient = createTestQueryClient({ mutations: { retry: false } });
  const view = render(withQueryClient(queryClient, <AgentChannelsPanel nodeId="node-1" agentId="agent-1" nodeStatus={nodeStatus} />));
  return { ...view, queryClient };
}
