import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { getOnboarding } from "../../onboarding/onboarding-api";
import { getAgentConfig } from "../agents/im-agent-config-api";
import type { CustomAcpWorkerRuntime } from "@nano/product-contracts/worker-runtimes";

interface Props {
  nodeId: string;
  runtime: CustomAcpWorkerRuntime;
  zh: boolean;
  busy: boolean;
  deleting: boolean;
  testId: string;
  onConfirm: () => void;
}

/** Resolve only this owner's live assignments when removal is requested. */
export function EngineRemoval({ nodeId, runtime, zh, busy, deleting, testId, onConfirm }: Props) {
  const uses = useQuery({
    queryKey: ["engine-removal", nodeId, runtime],
    gcTime: 0,
    retry: false,
    queryFn: async () => {
      const { agents } = await getOnboarding();
      const local = agents.filter(agent => agent.node_id === nodeId);
      const configs = await Promise.all(local.map(agent => getAgentConfig(agent.agent_id, "live")));
      return configs.flatMap((cfg, i) => {
        if (cfg.node_id !== nodeId || cfg.agent_id !== local[i].agent_id) throw new Error("Assignment changed");
        const main = cfg.main_runtime === runtime;
        const worker = cfg.execution_mode !== "native" && cfg.worker_policy?.allowed_runtimes.includes(runtime);
        return main || worker ? [{agent:local[i], main, worker}] : [];
      });
    },
  });
  if (uses.isFetching) return <span role="status">{zh ? "检查使用情况…" : "Checking usage…"}</span>;
  if (uses.isError || uses.data?.length) {
    return <div className="engine-uses">
      <p>{uses.isError ? (zh ? "无法核对使用情况，请检查电脑连接。" : "Could not verify usage. Check the connection.")
        : (zh ? "请先为这些助手更换引擎" : "Switch these assistants first")}</p>
      {uses.data?.map(({agent,main,worker}) =>
        <Link key={agent.agent_id} to={`/settings/agents/${encodeURIComponent(agent.agent_id)}?view=config`}>
          {agent.display_name} · {[main && (zh ? "主引擎" : "Main"),worker && (zh ? "后台" : "Background")].filter(Boolean).join(" / ")} ›
        </Link>)}
      <button type="button" className="nodes-btn sm" onClick={() => void uses.refetch()}>
        {zh ? "重新检查使用情况" : "Recheck usage"}
      </button>
    </div>;
  }
  return <button type="button" className="nodes-btn danger sm" disabled={busy || !uses.data} data-testid={testId} onClick={onConfirm}>
    {deleting ? (zh ? "删除中…" : "Deleting…") : (zh ? "确认删除" : "Confirm")}
  </button>;
}
