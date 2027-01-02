import * as Dialog from "@radix-ui/react-dialog";
import { CircleHelp, X } from "lucide-react";
import { useId } from "react";
import { useTranslation } from "../../../i18n";
import "./execution-mode-field.css";

export type ExecutionMode = "native" | "super";

/** Explain how to recover when no background engine can run Super tasks. */
export function superWorkerRequirement(zh: boolean) {
  return zh
    ? "Super 需要至少一个兼容的后台引擎。请在节点设置中启用，或改用 Native。"
    : "Super needs a compatible background engine. Enable one in node settings or switch to Native.";
}

/** Keep the comparison independent of the draft so dismissing it never changes the selection. */
export function ExecutionModeField({ value, saved, disabled, quickSetup, onChange }: {
  value: ExecutionMode;
  saved?: ExecutionMode;
  disabled?: boolean;
  quickSetup?: boolean;
  onChange(value: ExecutionMode): void;
}) {
  const {i18n} = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const id = useId();
  const tasks = zh ? ["整理周报", "排查故障"] : ["Write a weekly report", "Investigate an outage"];
  const main = zh ? "主 Agent" : "Main agent";
  return <div className="execution-mode" role="radiogroup" aria-labelledby={id}>
    <div className="execution-heading">
      <span id={id}>{zh ? "执行架构" : "Execution mode"}</span>
      <Dialog.Root>
        <Dialog.Trigger type="button" aria-label={zh ? "了解执行架构" : "About execution modes"}>
          <CircleHelp size={21} aria-hidden/>
        </Dialog.Trigger>
        <Dialog.Portal>
          <Dialog.Overlay className="execution-overlay"/>
          <Dialog.Content className="execution-help" aria-describedby={undefined}>
            <header>
              <Dialog.Title>{zh ? "Native 和 Super 有什么区别？" : "How do Native and Super differ?"}</Dialog.Title>
              <Dialog.Close type="button" aria-label={zh ? "关闭" : "Close"}><X size={21} aria-hidden/></Dialog.Close>
            </header>
            <div className="execution-diagrams">
              <figure>
                <h3><strong>Native</strong> · {zh ? "主 Agent 直接做" : "The main agent does the work"}</h3>
                <p>{zh ? "主 Agent 亲自完成任务。需要帮手时，由引擎决定是否调用子 Agent。" : "The main agent handles the tasks directly. Its engine decides whether to use subagents."}</p>
                <div className="root direct">{main}<span>{tasks.join(" · ")}</span></div>
                <div className="stem"/>
                <div className="child">{zh ? "子 Agent · 按需协助" : "Subagent · as needed"}</div>
              </figure>
              <figure>
                <h3><strong>Super</strong> · {zh ? "多件事分头做" : "Workers share the work"}</h3>
                <p>{zh ? "主 Agent 可以把不同的事交给不同的 Worker 在后台推进。每个 Worker 也能找子 Agent 帮忙。" : "The main agent can assign tasks to separate background Workers. Each Worker can ask subagents for help."}</p>
                <div className="root">{main}</div>
                <div className="neck"/><div className="fork"/>
                <div className="branches">
                  {tasks.map(task => <div key={task}>
                    <div className="worker">Worker<span>{task}</span></div>
                    <div className="stem"/>
                    <div className="child">{zh ? "子 Agent · 按需" : "Subagent · as needed"}</div>
                  </div>)}
                </div>
              </figure>
            </div>
            <footer>{zh ? "图中人数仅为示例。子 Agent 是否可用取决于引擎。" : "Agent counts are examples. Subagent availability depends on the engine."}</footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
    {(["native", "super"] as const).map(mode => <label key={mode} className="execution-option">
      <input type="radio" name={id} value={mode} checked={mode === value} disabled={disabled} onChange={() => onChange(mode)}/>
      {mode === "native"
        ? <span>Native<small>{zh ? "主 Agent 直接处理任务" : "The main agent handles tasks directly"}</small></span>
        : <span>Super<small>{zh ? "主 Agent 可以把不同的事交给 Worker" : "The main agent can assign tasks to Workers"}</small></span>}
    </label>)}
    {quickSetup && value === "super" && <p className="im-agent-field-help">{zh
      ? "后台执行引擎跟随节点默认，创建后可在运行设置中修改。"
      : "Background tasks follow this computer’s defaults. You can change them in runtime settings after setup."}</p>}
    {saved && saved !== value && <p role="status" className="im-agent-field-help">{zh
      ? "保存后将开启新的执行上下文。聊天、记忆和工作历史会保留，并交接近期背景，但临时推理可能无法完整延续。"
      : "Saving starts a new execution context. Chats, memories and work history stay available. Recent context carries over, but some in-progress reasoning may be lost."}</p>}
  </div>;
}
