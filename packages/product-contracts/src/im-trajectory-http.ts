import {z} from 'zod';
import {imJsonOperation} from './im-json-operation.js';
import type {ImHttpRouteTemplate} from './im-http-routes.js';

const text = z.string(), session = z.object({session_id:text.min(1)});
export const trajectoryAttachmentSource = z.discriminatedUnion('kind', [
  z.looseObject({kind:z.literal('workspace')}), z.looseObject({kind:z.literal('chat'), conversationId:text, messageId:text, url:text}),
]);
function upgrade<const P extends ImHttpRouteTemplate,S extends z.ZodType<Record<string,string>>>(url:P, query:S) {
  return { route:{method:'GET' as const,url}, query, socketUrl(base: string | URL, values:z.input<S>, resolvePath: (path:string)=>string = path=>path) {
    const target = new URL(resolvePath(url), base);
    target.protocol = target.protocol === 'https:' || target.protocol === 'wss:' ? 'wss:' : 'ws:';
    target.search = new URLSearchParams(query.parse(values)).toString();
    target.hash = '';
    return target;
  }};
}
const assetRoute = '/trajectory/*' satisfies ImHttpRouteTemplate;
export const trajectoryHttp = {
  prepare:imJsonOperation('/im/v1/agents/:agent_id/trajectory/prepare','POST',
    z.object({ticket:text,expires_in:z.number(),expires_at:z.number()}),session),
  authorize:imJsonOperation('/im/v1/agents/:agent_id/trajectory/authorize','POST',
    z.object({authorized:z.literal(true),node_id:text,owner_id:text,node_epoch:z.number().int(),auth_session_id:text}),session),
  attachment:imJsonOperation('/im/v1/agents/:agent_id/trajectory/authorize-attachment','POST',
    z.object({allowed:z.boolean()}),z.object({sources:z.array(trajectoryAttachmentSource)})),
  workspace:imJsonOperation('/im/v1/agents/:agent_id/workspace/authorize','POST',
    z.object({authorized:z.literal(true),owner_id:text}),z.object({})),
  browser:upgrade('/im/ws/agent-trajectory', z.object({ticket:text,agent_id:text,session_id:text})),
  node:upgrade('/im/ws/node-trajectory', z.object({ticket:text})),
  assets:{route:{method:'GET' as const,url:assetRoute}, base:assetRoute.slice(0,-1)},
};
