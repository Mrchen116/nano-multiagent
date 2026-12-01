import type {preSerializationHookHandler} from 'fastify';
import { chatHttp, type ChatOperation } from '@nano/product-contracts/im-chat-http';

/** Validate the successful IM projection after the handler applies the viewer's access checks. */
export function chatRoute(name: ChatOperation) {
  const op = chatHttp[name];
  const preSerialization: preSerializationHookHandler = async (_request, reply, value) => {
    if (reply.statusCode >= 200 && reply.statusCode < 300) {
      const result = op.response.safeParse(value);
      if (!result.success) throw new Error(`Invalid IM response for ${name}: ${result.error.issues[0]?.path.join('.')}`);
    }
    // Preserve the exact data returned by the handler, including extension fields and property order.
    return value;
  };
  return {...op.route,preSerialization};
}
