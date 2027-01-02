import type { Agent } from "@deepseek-ai/dsh-agent";
import {
  assertObjectJsonSchema,
  ToolArgsError,
  validateJsonSchemaValue,
  type ObjectJsonSchema,
  type ToolExecution,
} from "@deepseek-ai/dsh-tools";

export interface WorkflowOutput {
  schema: ObjectJsonSchema;
  value?: unknown;
}

/** Bind one schema to one child attempt, committing only after the final tool result.
 *
 * Args:
 *   agent: Child owned by this Workflow invocation.
 *   output: Attempt-local result consumed after the native child settles.
 */
export function attachWorkflowOutput(agent: Agent, output: WorkflowOutput) {
  const { ctx } = agent;
  assertObjectJsonSchema(output.schema);
  let submitted: {token: ToolExecution["token"]; value: unknown} | undefined;
  ctx.tools.register({
    name: "structured_output",
    description: "Submit the final result of this workflow task.",
    parameters: { ...output.schema },
    guidance: {
      order: "TOOL_SUBAGENT",
      text: "Finish this task with one structured_output call matching its schema. Do all other work first. A text reply cannot submit the result.",
    },
    output: {
      schema: { type: "boolean" },
      render: () => [{ type: "text", text: "Result accepted." }],
    },
    async execute(args, exec) {
      const issues = validateJsonSchemaValue(output.schema, args);
      if (issues.length) throw new ToolArgsError(issues);
      submitted = {token: exec.token, value: args};
      exec.concludeTurn();
      return true;
    },
  });
  // concludeTurn ends the model step, but does not stop later calls in that batch.
  ctx.tools.guard(() => submitted || output.value !== undefined ? "This workflow task has already submitted its result." : undefined);
  ctx.on("tools/result", (exec, result) => {
    if (submitted?.token !== exec.token) return;
    if (!result.isError && exec.parent) {
      submitted.token = exec.parent.token;
      return;
    }
    if (!result.isError) output.value = submitted.value;
    submitted = undefined;
  });
}
