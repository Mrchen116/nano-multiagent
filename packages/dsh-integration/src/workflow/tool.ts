import { relatedToolTargets } from '../tool-presentation.js';
import {
  freezeMessage,
  MessageId,
  type UserMessage,
} from "@deepseek-ai/dsh-llm";
import type { Context } from "@deepseek-ai/cordis";
import type { NanoWorkflowEngine } from "./engine.js";
import type { WorkflowMeta } from "@deepseek-ai/dsh-workflow";
import type { AgentConfiguration } from "../index.js";
import type { WorkflowRecord } from "./state.js";
import { isHumanSource, isPrincipalSource } from "../input-source.js";

/** Keep replay/accounting identities in storage, outside model-facing run results. */
function presentRun(record: WorkflowRecord) {
  const { parentSessionId: _parent, inputIds: _inputs, budgetId: _budget, workChildren: _children, ...run } = record;
  return { ...run, calls: run.calls.map(({ key: _key, attempts, ...call }) => ({
    ...call, attempts: attempts.map(({ id: _id, ...attempt }) => attempt),
  })) };
}

declare module "@deepseek-ai/dsh-llm" {
  interface MessageSourceMap {
    "nano-workflow-invocation": {
      kind: "nano-workflow-invocation";
      form: "instructions";
      name: string;
    };
  }
}

/** The only model-facing Workflow launch path; selection uses native tools scopes. */
export function registerWorkflowTool(
  ctx: Context,
  engine: NanoWorkflowEngine,
  configuration: (
    agent: import("@deepseek-ai/dsh-agent").Agent,
  ) => AgentConfiguration,
) {
  const instructions =
    "Launch ONLY on explicit human orchestration request or active Ultracode (+500k/+2m sets output-token target). Runs background JS via meta{name,description}+script (top-level await/return), name/scriptPath, or resumeFromRunId. API: agent(prompt,{label?,phase?,provider?,model?,reasoningEffort?,schema?}), parallel([()=>...]) (ordered), pipeline(items,...stages) ((prev,item,idx)), phase(title), log(text), workflow(nameOrPath,args) (1 nesting max), budget.spent()/remaining(). Omit reasoningEffort to inherit; never invent unsupported values. Child failure returns null (see read calls[].error); host/cap errors fail workflow; children cannot launch agents/workflows. Max 8 concurrent, 1000 total, 4096 items. resumeFromRunId starts new run reusing completed prefix without undoing side effects.";
  ctx.on("agent/pre-step", async ({ agent, messages }, next) => {
    const decision = await next();
    if (decision.kind === "reject" || !ctx.tools.get("workflow", agent))
      return decision;
    const isPersonal = Boolean(configuration(agent)?.personal);
    const inputs = [
      ...messages
        .filter((message) => (isPersonal ? isHumanSource(message.source) : isPrincipalSource(message.source)))
        .map((message) => ({
          id: message.id as string,
          text: (isPrincipalSource(message.source) ? message.source.directHumanText : undefined) ?? message.content
            .filter((block) => block.type === "text")
            .map((block) => block.text)
            .join("\n"),
        })),
      ...ctx.nanoApproval.sources.humanInputs(agent, { personal: isPersonal }),
    ];
    const seen = new Set(
      agent.session
        .snapshotEvents()
        .flatMap((event) =>
          event.type === "user/message" ? [event.data.id as string] : [],
        ),
    );
    const additions: UserMessage[] = [];
    for (const input of inputs) {
      const match =
        /^(?:\[[^\]]*\]\s*)*\/([a-z0-9][a-z0-9:._-]*)(?:\s+([\s\S]*))?$/.exec(
          input.text.trim(),
        );
      if (
        !match ||
        ["new", "stop", "workflows", "effort", "compact"].includes(match[1]!)
      )
        continue;
      const definition = (await engine.catalog(agent).list()).find(
        (item) => item.name === match[1],
      );
      if (!definition) continue;
      const id = `nano-workflow:${input.id}:${definition.name}`;
      if (seen.has(id)) continue;
      seen.add(id);
      let args: unknown = match[2] ?? null;
      try {
        args = JSON.parse(match[2]!);
      } catch {}
      additions.push(
        freezeMessage({
          id: MessageId(id),
          role: "user",
          source: {
            kind: "nano-workflow-invocation",
            form: "instructions",
            name: definition.name,
          },
          content: [
            {
              type: "text",
              text: `The human explicitly selected a saved Workflow. Launch it once through the workflow tool with ${JSON.stringify({ name: definition.name, args })}. Preserve normal approval and background-result handling.`,
            },
          ],
        }),
      );
    }
    return additions.length
      ? { ...decision, messages: [...decision.messages, ...additions] }
      : decision;
  });
  ctx.tools.register({
    name: "workflow",
    description: instructions,
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["launch", "read", "control", "list", "save"],
        },
        script: { type: "string" },
        scriptPath: { type: "string" },
        name: { type: "string" },
        meta: {
          type: "object",
          additionalProperties: true,
          description: "{name,description,whenToUse?}",
        },
        args: {},
        resumeFromRunId: { type: "string" },
        runId: { type: "string" },
        control: {
          type: "string",
          enum: ["pause", "resume", "stop", "restart_child", "stop_child"],
        },
        ordinal: { type: "integer" },
        scope: { type: "string", enum: ["project", "personal"] },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: "object", additionalProperties: true },
      render: (_args, result) => [
        { type: "text", text: JSON.stringify(result) },
      ],
    },
    execute: async (raw, exec) => {
      const args = raw as {
        action?: string;
        script?: string;
        scriptPath?: string;
        name?: string;
        meta?: WorkflowMeta;
        args?: unknown;
        resumeFromRunId?: string;
        runId?: string;
        control?: string;
        ordinal?: number;
        scope?: "project" | "personal";
      };
      const parent = exec.agent!;
      if (args.action === "list")
        return { definitions: await engine.catalog(parent).list() };
      if (args.action === "read")
        return { runs: (await engine.read(parent, args.runId)).map(presentRun) };
      if (args.action === "control") {
        const result = await engine.control(parent, args.runId!, args.control!, args.ordinal, id => relatedToolTargets.set(exec, id));
        return 'runId' in result ? result : presentRun(result);
      }
      if (args.action === "save")
        return engine
          .catalog(parent)
          .save(args.meta!, args.script!, args.scope!);
      let script = args.script;
      let meta = args.meta;
      let input = args.args;
      if (args.resumeFromRunId) {
        const previous = (await engine.read(parent, args.resumeFromRunId))[0]!;
        script ??= previous.script;
        meta ??= previous.meta;
        if (input === undefined) input = previous.args;
      }
      if (args.name || args.scriptPath) {
        const definition = await engine
          .catalog(parent)
          .resolve(args.scriptPath ?? args.name!);
        script = definition.script;
        meta = definition.meta;
      }
      exec.signal.throwIfAborted();
      const run = await engine.launch({
        parent,
        script: script!,
        meta: meta!,
        args: input,
        resumeFromRunId: args.resumeFromRunId,
        outputTokenTarget: configuration(parent).workflow?.outputTokenTarget,
      });
      return { runId: run.id, status: "running", name: run.meta.name };
    },
  });
  ctx.systemPrompt.section({
    name: "nano-workflow-activation",
    order: 806,
    text: ({ scope, agent }) => {
      if (!agent || !ctx.tools.get("workflow", scope)) return "";
      if (ctx.nanoModels.ultracode(agent))
        return "Ultracode is on: use Workflow for every substantive task and optimize for exhaustive correctness. Solo work is appropriate for conversational turns and trivial edits. This standing opt-in does not grant child tools additional permissions.";
      return ctx.nanoApproval.sources
        .humanText(agent, { personal: Boolean(configuration(agent)?.personal) })
        .toLowerCase()
        .includes("ultracode")
        ? "The human included ultracode in the current input, opting this turn into multi-agent orchestration. Use the workflow tool to fulfill the request."
        : "";
    },
  });
  ctx.systemPrompt.section({
    name: "nano-workflow",
    order: 805,
    text: ({ scope, agent }) =>
      ctx.tools.get("workflow", scope) && agent
        ? `Workflow size guideline: ${configuration(agent).workflow?.sizeGuideline ?? "medium"} (small: under 5 agents; medium: under 15; large: under 50; unrestricted: no size guidance). This is guidance, not an admission limit.`
        : "",
  });
}
