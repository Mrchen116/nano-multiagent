import { z } from 'zod';

// The IM projection is written verbatim to the desktop host, including legacy rows without identity.
export const readHistoryText = z.object({
  id: z.string(), root_id: z.string().nullable(), author: z.string(), text: z.string(),
  created_at: z.string(), position: z.int(),
  sender_user_id: z.string().optional(), sender_type: z.enum(['user', 'agent']).optional(),
});
