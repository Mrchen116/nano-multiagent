import type { Context } from '@deepseek-ai/cordis';
import type { SkillChange } from '../knowledge/files.js';
import type {} from '../knowledge/runtime.js';
export const name = 'nano-skill-creation';
export const inject = ['tools', 'skills', 'systemPrompt', 'nanoKnowledge'];
export interface Config { agentId: string }
/** Foreground learning guidance is independent from background evolution and tool permissions. */
export function apply(ctx: Context, config: Config) {
  ctx.systemPrompt.section({ name: 'nano-skill-creation', order: 830, text: 'When a Skill you use has verified errors or missing steps, update it. When difficult or iterative work yields a proven, reusable method, offer to save it as a Skill. Do not turn one-off task details, transient failures, or unverified workarounds into reusable instructions.' });

}

/** Register the callable interface independently from automatic Feature behavior. */
export function registerTool(ctx: Context) {
  ctx.tools.register({ name: 'skill_manage', description: 'Manage persistent Skills in project (<workspace>/.agents/skills, default) or global (~/.agents/skills). Load skill-creator for authoring rules. Actions: list, create/edit (full SKILL.md with YAML name+description; read first), patch (unique old_string->new_string), write_file/remove_file (under references/|templates/|scripts/|assets/). Cannot delete whole Skill; calls are non-transactional—verify state.',
    parameters: { type: 'object', properties: { action: { enum: ['create', 'edit', 'patch', 'list', 'write_file', 'remove_file'] }, name: { type: 'string' }, scope: { enum: ['project', 'global'] }, content: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' }, file_path: { type: 'string' }, file_content: { type: 'string' } }, required: ['action'], additionalProperties: false },
    output: { schema: { type: 'object' }, render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }] },
    execute: async (args, exec) => (args as { action: string }).action === 'list'
      ? { skills: await ctx.skills.list({ scope: exec.agent, cwd: exec.agent?.session.header.cwd }) }
      : ctx.nanoKnowledge.skill(exec, args as SkillChange),
  });
}
