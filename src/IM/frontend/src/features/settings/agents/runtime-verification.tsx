import { useLayoutEffect, useRef, useState } from "react";
import { getCurrentLanguage, useTranslation } from "../../../i18n";
import { randomUuid } from "../../../random-uuid";
import { humanizeModelLabel } from "../models/humanize-model-label";
import { cliRuntimeLabel } from "./agent-model-field";
import { AgentConfigRequestError, verifyRuntime, type MainAgentRuntime, type RuntimeVerification, type WorkerRuntimeCatalogItem } from "./im-agent-config-api";

type Candidate = {
  main_runtime?: MainAgentRuntime;
  default_model?: string | null;
  reasoning_effort?: string | null;
  setup_operation_id?: string;
};
type Intent = "create" | "switch" | "test";
type Apply = (receipt: RuntimeVerification) => void;
type Status =
  | { phase: "checking" | "passed" }
  | { phase: "applying"; skipped: boolean }
  | { phase: "failed"; message: string; proceed?: () => void };

const text = (zh: string, en: string) => getCurrentLanguage() === "zh" ? zh : en;

export function runtimeSummaryParts(candidate: Candidate, entries: readonly WorkerRuntimeCatalogItem[] = [], platformDefault?: string | null) {
  const runtime = candidate.main_runtime ?? "dsh";
  const entry = entries.find(item => item.runtime === runtime);
  const engine = runtime === "dsh" ? text("内置 API", "Built-in API") : cliRuntimeLabel(runtime, entry);
  const model = candidate.default_model || (runtime === "dsh" ? platformDefault : entry?.default_model);
  const explicitDisplay = entry?.models?.find(item => item.id === model)?.display_name;
  const modelName = humanizeModelLabel(explicitDisplay || model) || text("默认模型", "Default model");
  return { engine, modelName };
}

export function runtimeLabel(candidate: Candidate, entries: readonly WorkerRuntimeCatalogItem[] = [], platformDefault?: string | null) {
  const { engine, modelName } = runtimeSummaryParts(candidate, entries, platformDefault);
  return engine + " · " + modelName;
}

export function AgentRuntimeSummaryBar({
  candidate,
  entries,
  platformDefault,
  showTestButton,
  testDisabled,
  onStartTest,
  zh,
}: {
  candidate: Candidate;
  entries?: readonly WorkerRuntimeCatalogItem[];
  platformDefault?: string | null;
  showTestButton: boolean;
  testDisabled: boolean;
  onStartTest: () => void;
  zh: boolean;
}) {
  const { engine, modelName } = runtimeSummaryParts(candidate, entries, platformDefault);
  return (
    <div className="im-agent-runtime-bar" data-testid="agent-runtime-summary-bar">
      <div className="im-agent-runtime-meta">
        <span>{zh ? "当前配置" : "Current"}</span>
        <span className="im-agent-runtime-engine-pill">{engine}</span>
        <span className="im-agent-runtime-model-pill">{modelName}</span>
      </div>
      {showTestButton && (
        <button
          type="button"
          className="im-agent-share-btn"
          disabled={testDisabled}
          onClick={onStartTest}
        >
          {zh ? "测试模型" : "Test model"}
        </button>
      )}
    </div>
  );
}

/** Return a specific runtime/verification recovery reason when the code is known; otherwise null. */
export function knownRuntimeRecoveryReason(code?: string | null): string | null {
  switch (code) {
    case "node_updating": return text("所属电脑正在更新，请等更新完成后重试。", "The computer is updating. Retry when the update finishes.");
    case "agent_deletion_cleanup_incomplete": return text("该助手已删除，但本地清理未完成，已无法继续使用。请前往删除状态彻底清理。", "This assistant has been deleted, but local cleanup did not finish and it can no longer be used. Go to deletion status to finish removing it.");
    case "agent_deletion_requested": return text("该助手正在删除中，无法修改设置。请前往删除状态查看进度。", "This assistant is being deleted and cannot be edited. Go to deletion status to check progress.");
    case "config_operation_pending": return text("正在应用配置，请等配置生效后重试。", "Configuration is being applied. Retry when it finishes.");
    case "agent_disabled": return text("助手未启用，请先启用助手再重试。", "Enable the assistant before retrying.");
    case "agent_node_offline": return text("所属电脑已离线，请等电脑上线后重试。", "The computer is offline. Retry when it reconnects.");
    case "recovery_failed": return text("无法重置当前会话，请检查电脑上的引擎是否正常运行后重试。", "Could not reset the current session. Check that the engine is running on the computer and retry.");
    case "cli_runtime_unready": return text("所选引擎尚未就绪，请在所属电脑上检查安装和登录状态。", "The selected engine is not ready. Check its installation and sign-in on the computer.");
    case "runtime_verification_failed": return text("未能验证回复，请检查模型设置后重试。", "Could not verify a reply. Check the model settings and retry.");
    case "verification_timeout": return text("验证超时，请检查模型服务后重试。", "Verification timed out. Check the model service and retry.");
    case "upstream_server_error": return text("模型服务暂时不可用，请稍后重试或切换服务。", "The model service is unavailable. Try again later or switch services.");
    case "access_denied": return text("模型服务拒绝访问，请检查账号权限。", "The service denied access. Check your account permissions.");
    case "endpoint_not_found": return text("找不到模型服务接口，请检查服务地址。", "Model endpoint not found. Check the service URL.");
    case "invalid_request": return text("模型服务拒绝了验证请求，请检查模型和接口设置。", "The service rejected the verification request. Check the model and API settings.");
    case "agent_busy": return text("助手还有工作在进行，请等它完成后重试。", "The assistant is still working. Wait for it to finish and retry.");
    case "runtime_verification_expired": return text("验证已过期，请重新验证。", "Verification expired. Verify again.");
    case "agent_unavailable": return text("请确认助手已启用且电脑在线，再重试。", "Check that the assistant is enabled and the computer is online, then retry.");
    case "auth_failed": return text("登录或密钥无效，请重新登录或检查密钥。", "Check your API key or sign in again.");
    case "quota_or_rate_limited": return text("额度不足或请求过于频繁，请检查额度或稍后重试。", "Check your quota or retry after the rate limit clears.");
    case "model_not_found": return text("找不到该模型，请重新选择。", "Model not found. Choose another model.");
    case "network_unreachable": return text("无法连接模型服务，请检查电脑的网络和服务地址。", "Check the computer’s network and the service URL.");
    case "empty_response": return text("模型没有返回内容，请重试或换一个模型。", "No reply from the model. Retry or choose another model.");
    case "connection_failed": return text("引擎连接失败，请检查引擎设置后重试。", "Could not connect. Check the engine settings and retry.");
    default: return null;
  }
}

/** Explain only known rejection codes without exposing runtime diagnostics. */
export function runtimeRecoveryReason(code?: string | null) {
  return knownRuntimeRecoveryReason(code)
    ?? text("请检查电脑连接和模型设置后重试。", "Check the computer connection and model settings, then retry.");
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

  async function start(candidate: Candidate, apply?: Apply) {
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
    }).catch((error: unknown) => ({
      status: "failed" as const,
      code: error instanceof AgentConfigRequestError ? error.code : null,
      ticket: undefined,
    }));
    if (active.current !== id) return;
    // A saved-model test never authorizes a write, even with a valid ticket.
    if (!apply) {
      active.current = null;
      if (result.status === "verified") setStatus({phase:"passed"});
      else setStatus({phase:"failed", message:result.status === "unsupported"
        ? text("此引擎不支持标准验证，请检查引擎设置。", "This engine cannot verify replies. Check its settings.")
        : runtimeRecoveryReason(result.status === "timeout" ? "verification_timeout" : result.code)});
      return;
    }
    const ticket = result.ticket;
    const commit = (skipped: boolean) => {
      if (active.current !== id || !ticket) return;
      active.current = null;
      setStatus({phase:"applying", skipped});
      apply(skipped ? {ticket, allow_unverified:true} : {ticket});
    };
    if (result.status === "verified" && ticket) return commit(false);
    if (ticket && (result.status === "timeout" || result.status === "unsupported")) {
      setStatus({phase:"failed", proceed:() => commit(true), message:result.status === "timeout"
        ? text("验证超时。", "Verification timed out.")
        : text("此引擎不支持标准验证。", "This engine cannot verify replies.")});
      return;
    }
    active.current = null;
    setStatus({phase:"failed",message:runtimeRecoveryReason(result.code)});
  }
  return {status, start, cancel, busy: status?.phase === "checking" || status?.phase === "applying"};
}

export function RuntimeFeedback({check, intent, target, current, onRepair}: {
  onRepair?: () => void;
  check: ReturnType<typeof useRuntimeVerification>; intent:Intent; target:string; current?:string;
}) {
  useTranslation();
  const {status, cancel} = check;
  const creating = intent === "create";
  const testing = intent === "test";
  const unchanged = creating ? text("尚未创建。", "Nothing created.") :
    testing ? "" :
      text("当前配置仍为 ", "Current configuration is still ") + current + text("。", ".");
  const action = creating ? text("正在创建…","Creating…") : text("正在切换…","Switching…");
  return <div className="min-w-0 text-xs leading-5 text-slate-600 [overflow-wrap:anywhere]" role={!status ? undefined : status.phase === "failed" ? "alert" : "status"}>
    {!status && <>{text("将验证 ", "Check that ")}<strong>{target}</strong>{text(" 能否回复，可能使用少量额度。", " can reply. This may use a small amount of credit.")}
      {testing && text("仅测试已保存的配置，不会中断当前工作。", " Only the saved configuration is tested. Work will continue uninterrupted.")}
      {intent === "switch" && text("通过后可能中断当前处理。", " This may interrupt work in progress.")}</>}
    {status?.phase === "passed" && <>{text("模型测试通过。", "Model test passed. ")}<strong>{target}</strong></>}
    {status?.phase === "checking" && <>{text("正在验证 ", "Checking ")}<strong>{target}</strong>…
      <button type="button" className="ml-2 text-[var(--im-action)] hover:underline" onClick={cancel}>{text("取消验证","Cancel verification")}</button></>}
    {status?.phase === "applying" && <>{status.skipped ? text("未验证，","Unverified. ") : text("已验证，","Verified. ")}{action} {target}</>}
    {status?.phase === "failed" && <>
      <strong className="text-red-700">{target} · {status.message}</strong> {unchanged}
      {onRepair && <button type="button" className="setup-action ml-2" onClick={() => { cancel(); onRepair(); }}>
        {text("检查配置", "Check setup")}
      </button>}
      {status.proceed && <div>
        {text("可重试。继续后模型可能无法回复。", "Retry or continue knowing the model may not reply.")}
        {!creating && text("也可能中断当前处理。", " Ongoing work may be interrupted.")}
        <button type="button" className="ml-2 underline" onClick={status.proceed}>
          {creating ? text("仍然创建","Create anyway") : text("仍然切换","Switch anyway")}
        </button>
        <button type="button" className="ml-2 text-[var(--im-action)]" onClick={cancel}>{text("取消","Cancel")}</button>
      </div>}
    </>}
  </div>;
}
