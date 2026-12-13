import { useLayoutEffect, useRef, useState } from "react";
import { getCurrentLanguage, useTranslation } from "../../../i18n";
import { randomUuid } from "../../../random-uuid";
import { cliRuntimeLabel } from "./agent-model-field";
import { verifyRuntime, type MainAgentRuntime, type RuntimeVerification, type WorkerRuntimeCatalogItem } from "./im-agent-config-api";

type Candidate = {
  main_runtime?: MainAgentRuntime;
  default_model?: string | null;
  reasoning_effort?: string | null;
  setup_operation_id?: string;
};
type Intent = "create" | "switch" | "reconnect";
type Apply = (receipt: RuntimeVerification) => void;
type Status =
  | { phase: "checking" }
  | { phase: "applying"; skipped: boolean }
  | { phase: "failed"; message: string; proceed?: () => void };

const text = (zh: string, en: string) => getCurrentLanguage() === "zh" ? zh : en;

export function runtimeLabel(candidate: Candidate, entries: readonly WorkerRuntimeCatalogItem[] = [], platformDefault?: string | null) {
  const runtime = candidate.main_runtime ?? "dsh";
  const entry = entries.find(item => item.runtime === runtime);
  const engine = runtime === "dsh" ? text("内置 API", "Built-in API") : cliRuntimeLabel(runtime, entry);
  const model = candidate.default_model || (runtime === "dsh" ? platformDefault : entry?.default_model);
  const modelName = entry?.models?.find(item => item.id === model)?.display_name || model;
  return engine + " · " + (modelName || text("默认模型", "Default model"));
}

function failure(code?: string) {
  switch (code) {
    case "auth_failed": return text("登录或密钥无效，请重新登录或检查密钥。", "Check your API key or sign in again.");
    case "quota_or_rate_limited": return text("额度不足或请求过于频繁，请检查额度或稍后重试。", "Check your quota or retry after the rate limit clears.");
    case "model_not_found": return text("找不到该模型，请重新选择。", "Model not found. Choose another model.");
    case "network_unreachable": return text("无法连接模型服务，请检查电脑的网络和服务地址。", "Check the computer’s network and the service URL.");
    case "empty_response": return text("模型没有返回内容，请重试或换一个模型。", "No reply from the model. Retry or choose another model.");
    case "connection_failed": return text("引擎连接失败，请检查引擎设置后重试。", "Could not connect. Check the engine settings and retry.");
    default: return text("未能验证回复，请检查电脑连接和模型设置后重试。", "Could not verify a reply. Check the computer and model settings, then retry.");
  }
}

/** Keep a verification and any exception bound to the exact draft that started it. */
export function useRuntimeVerification(nodeId: string, draftKey: string) {
  const [status, setStatus] = useState<Status | null>(null);
  const active = useRef<string | null>(null);

  function cancel() {
    const id = active.current;
    active.current = null;
    if (id) void verifyRuntime(nodeId, {action:"cancel", verification_id:id}).catch(() => {});
    setStatus(null);
  }
  useLayoutEffect(() => cancel, [nodeId, draftKey]);

  async function start(candidate: Candidate, apply: Apply) {
    if (status?.phase === "applying") return;
    if (active.current && status?.phase === "failed") active.current = null;
    if (active.current) return;
    const id = randomUuid();
    active.current = id;
    setStatus({phase:"checking"});
    const result = await verifyRuntime(nodeId, {
      action:"verify", verification_id:id, main_runtime:candidate.main_runtime ?? "dsh",
      default_model:candidate.default_model ?? null, reasoning_effort:candidate.reasoning_effort ?? null,
      setup_operation_id:candidate.setup_operation_id,
    }).catch(() => null);
    if (active.current !== id) return;
    const ticket = result?.ticket;
    function commit(skipped: boolean) {
      if (active.current !== id || !ticket) return;
      active.current = null;
      setStatus({phase:"applying", skipped});
      apply(skipped ? {ticket, allow_unverified:true} : {ticket});
    }
    if (result?.status === "verified" && ticket) return commit(false);
    if (ticket && (result?.status === "timeout" || result?.status === "unsupported")) {
      setStatus({phase:"failed", proceed:() => commit(true), message:result.status === "timeout"
        ? text("验证超时。", "Verification timed out.")
        : text("此引擎不支持标准验证。", "This engine cannot verify replies.")});
      return;
    }
    active.current = null;
    setStatus({phase:"failed",message:failure(result?.code)});
  }
  return {status, start, cancel, busy: status?.phase === "checking" || status?.phase === "applying"};
}

export function RuntimeFeedback({check, intent, target, current}: {
  check: ReturnType<typeof useRuntimeVerification>; intent:Intent; target:string; current?:string;
}) {
  useTranslation();
  const {status, cancel} = check;
  const creating = intent === "create";
  const reconnect = intent === "reconnect";
  const unchanged = creating ? text("尚未创建。", "Nothing created.") :
    reconnect ? text("尚未重连，原连接可能仍不可用。", "No reset. The connection may still be unavailable.") :
      text("当前配置仍为 ", "Current configuration is still ") + current + text("。", ".");
  const action = creating ? text("正在创建…","Creating…") : reconnect ? text("正在重置连接…","Resetting connection…") : text("正在切换…","Switching…");
  return <div className="min-w-0 text-xs leading-5 text-slate-600 [overflow-wrap:anywhere]" role={!status ? undefined : status.phase === "failed" ? "alert" : "status"}>
    {!status && <>{text("将验证 ", "Check that ")}<strong>{target}</strong>{text(" 能否回复，可能使用少量额度。", " can reply. This may use a small amount of credit.")}
      {!creating && text("通过后可能中断当前处理。", " This may interrupt work in progress.")}</>}
    {status?.phase === "checking" && <>{text("正在验证 ", "Checking ")}<strong>{target}</strong>…
      <button type="button" className="ml-2 text-[var(--im-accent)] hover:underline" onClick={cancel}>{text("取消验证","Cancel verification")}</button></>}
    {status?.phase === "applying" && <>{status.skipped ? text("未验证，","Unverified. ") : text("已验证，","Verified. ")}{action} {target}</>}
    {status?.phase === "failed" && <>
      <strong className="text-red-700">{target} · {status.message}</strong> {unchanged}
      {status.proceed && <div>
        {text("可重试。继续后模型可能无法回复。", "Retry or continue knowing the model may not reply.")}
        {!creating && text("也可能中断当前处理。", " Ongoing work may be interrupted.")}
        <button type="button" className="ml-2 underline" onClick={status.proceed}>
          {creating ? text("仍然创建","Create anyway") : reconnect ? text("仍然重连","Reconnect anyway") : text("仍然切换","Switch anyway")}
        </button>
        <button type="button" className="ml-2 text-[var(--im-accent)]" onClick={cancel}>{text("取消","Cancel")}</button>
      </div>}
    </>}
  </div>;
}
