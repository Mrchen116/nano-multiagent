import type { NanoEvaluationOptions } from '@nano/dsh-integration/evaluation';
import { createOwnerChatProduct } from '../owner-chat-product.js';
import { parseHistoryDate } from './dataset.js';

/** Preserve the original LongMemEval date on the relay while storing UTC time in IM. */
export const createNanoProduct: NanoEvaluationOptions['createProduct'] = options => createOwnerChatProduct(
  options,
  raw => ({ timestamp: parseHistoryDate(raw), createdAt: raw }),
  type => `Operation is unavailable in the isolated owner chat: ${type}`,
);
