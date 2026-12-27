import { z } from 'zod';

/** Authoritative node-level independent AI safety review (LLM Gate) status. */
export const guardrailStatusSchema = z.object({
  enabled: z.boolean(),
  source: z.enum(['explicit', 'default_model', 'none']),
  model: z.string().nullable(),
  model_display_name: z.string().nullable().optional(),
});

export type GuardrailStatus = z.output<typeof guardrailStatusSchema>;
