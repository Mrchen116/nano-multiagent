// This module is bundled into the iOS app. Keep transport, UI, and server dependencies outside the validator.
import type { z } from 'zod';
import {imHttpError, imResourceError} from './im-http-error.js';
import {userControl, userEventFrame, userPong, userResync} from './im-chat-frames.js';
import {wkOperations, decodeWKReply, type WKOperation} from './window-bridge.js';
import { domains } from './im-operation-domains.js';

interface NativeOperation {
  bodySchema?: z.ZodType;
  body?: z.ZodType;
  programBody?: z.ZodType;
  response?: z.ZodType;
  session?: { program: z.ZodType };
  emptySuccess?: boolean;
}

/** Execute the domain's original validator on the actual UTF-8 packet, including nested and custom rules. */
export function accepts(operation: string, direction: 'request' | 'reply', json: string | null, status: number): boolean {
  const [domain, key] = operation.split('.');
  const op = domains[domain]?.[key] as NativeOperation | undefined;
  if (!op) return false;
  if (direction === 'reply' && op.emptySuccess && status === 204) return json === null;
  const schema = direction === 'reply' ? op.session?.program ?? op.response : op.programBody ?? op.bodySchema ?? op.body;
  const value: unknown = json === null ? undefined : JSON.parse(json);
  if (schema) return schema.safeParse(value).success;
  // Operations allowing an optional JSON marker carry no business input.
  return direction === 'request' && (value === undefined || (value !== null && typeof value === 'object'
    && !Array.isArray(value) && !Object.keys(value).length));
}

/** Decode only IM-owned failure envelopes. Proxies may send HTML or their own JSON. */
export function acceptsError(path:string, json:string):boolean {
  const payload:unknown = JSON.parse(json);
  return imHttpError.safeParse(payload).success ||
    path.startsWith('/im/v1/intelligent-ui/api/') && imResourceError.safeParse(payload).success;
}

/** Check actual WebSocket data before Swift sends or consumes a frame. */
export function acceptsUserFrame(outgoing:boolean, json:string):boolean {
  const frame=JSON.parse(json);
  if (!frame || typeof frame !== 'object') return false;
  if (outgoing) {
    const parsed=userControl(frame);
    if (parsed?.op === 'resume') return parsed.after_event_id === frame.after_event_id;
    return parsed?.op === 'ping';
  }
  if (frame.op === 'event') return userEventFrame(frame) !== null;
  return frame.op === userPong.op || userResync.schema.safeParse(frame).success;
}

/** Use the same WK request, tool result and resource reply validators as the embedded web app. */
export function acceptsWindowCall(operation: string, request: string, reply: string | null, resourcePath: string): boolean {
  if (!Object.hasOwn(wkOperations,operation)) return false;
  const parsed = wkOperations[operation as WKOperation].request.safeParse(JSON.parse(request));
  if (!parsed.success) return false;
  if (reply !== null) decodeWKReply(parsed.data, JSON.parse(reply), resourcePath);
  return true;
}
