import {z} from 'zod';
import {EVENT_DELIVERY_MODES, EVENT_SOURCE_TYPES, eventProposal, eventSourceRecentItem, eventSourceView} from './event-sources.js';
import {imJsonOperation} from './im-json-operation.js';

const agent = '/im/v1/agents/:agent_id/event-sources';
const source = `${agent}/:source_id`;
const proposal = '/im/v1/event-source-proposals/:proposal_id';
const text = z.string();
const empty = z.object({});
const optionalToken = {webhook_token:text.optional()};
const fields = z.object({display_name:text,enabled:z.boolean().optional(),config:z.record(text,z.unknown()).optional(),secret:z.record(text,text).optional()});
const saved = z.object({source:eventSourceView});

export const eventHttp = {
  list: imJsonOperation(agent, 'GET', z.object({agent_id:text,node_id:text,node_online:z.boolean(),
    capabilities:z.object({gmail_oauth_configured:z.boolean(),event_source_poll_v1:z.boolean().optional()}).optional(),sources:z.array(eventSourceView)})),
  create: imJsonOperation(agent, 'POST', saved.extend(optionalToken), fields.extend({source_type:z.enum(EVENT_SOURCE_TYPES)})),
  update: imJsonOperation(source, 'PUT', saved, fields.partial().extend({secret_mode:z.enum(['keep','replace']).optional(),expected_revision:z.int().optional()})),
  remove: imJsonOperation(source, 'DELETE', z.object({deleted:z.literal(true),source_id:text})),
  rotate: imJsonOperation(`${source}/rotate-token`, 'POST', saved.extend({webhook_token:text}), empty),
  retry: imJsonOperation(`${source}/retry`, 'POST', z.object({ok:z.boolean(),error:text.optional()}), empty),
  recent: imJsonOperation(`${source}/recent`, 'GET', z.object({source_id:text,events:z.array(eventSourceRecentItem)})),
  oauthStart: imJsonOperation(`${source}/oauth/gmail/start`, 'POST', z.object({authorize_url:text,state:text}), empty),
  confirm: imJsonOperation(`${proposal}/confirm`, 'POST', z.object({proposal:eventProposal,source:eventSourceView.optional(),
    ...optionalToken,oauth_start_url:text.optional(),oauth_not_configured:z.boolean().optional()}), empty),
  cancel: imJsonOperation(`${proposal}/cancel`, 'POST', z.object({proposal:eventProposal}), empty),
  webhook: imJsonOperation('/hooks/events/:source_id', 'POST', z.object({status:z.enum(['accepted','deduped']),
    delivery_id:text,external_event_id:text,delivery_mode:z.enum(EVENT_DELIVERY_MODES)}),
    z.object({title:text,summary:text.optional(),event_id:text.optional(),occurred_at:text.optional(),delivery:z.enum(EVENT_DELIVERY_MODES).optional(),payload:z.unknown().optional()})),
  callback: {method:'GET',url:'/oauth/gmail/callback'} as const,
};
