import { z } from 'zod';

/** IM-attested identity shared only by node-bound projections. */
export const paPrincipal = z.object({id:z.string().min(1), name:z.string()});
export const threadPrincipals = {
  thread_root_represents: paPrincipal.optional(),
  thread_earlier: z.array(z.object({represents:paPrincipal.optional()})).optional(),
};
