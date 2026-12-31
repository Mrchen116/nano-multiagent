import {secretEnvelopeSchema} from './node-secrets.js';
import {z} from 'zod';
import {imJsonOperation} from './im-json-operation.js';
import {nodeCommands} from './node-rpc.js';

const text = z.string();
const feishu = z.object({app_id:text}).strict();
const wechat = z.object({bot_id:text, owner_user_id:text, base_url:text}).strict();
const configuration = z.union([feishu,wechat]);
const failure = z.object({code:text,message:text}).nullable();
const observed = z.object({
  observed_revision:z.int(), connection_state:text, diagnostics_state:text.nullish(), status_code:text.nullish(),
  status_message:text.nullish(), status_updated_at:text, status_stale:z.boolean().optional(),
  checks:z.array(z.object({check_id:text,state:z.enum(['satisfied','missing','unknown']),effect:text,remediation:text,
    required:z.object({accepted_scope_sets:z.array(z.array(text)),recommended_scopes:z.array(text)})})).optional(),
});
const commonChannel = z.object({
  channel_id:text, enabled:z.boolean(),
  secret_configured:z.boolean(), credential_revision:z.int().positive().optional(), channel_revision:z.int(), sync_state:z.enum(['pending','applied','failed']),
  apply_error:failure, observed:observed.nullable(), updated_at:text,
});
const channel = z.discriminatedUnion('provider', [
  commonChannel.extend({provider:z.literal('feishu'),config:feishu}),
  commonChannel.extend({provider:z.literal('wechat'),config:wechat}),
]);
const removal = z.object({
  resource_type:z.literal('removal'), channel_id:text, provider:z.enum(['feishu','wechat']),
  display_config:z.union([z.object({app_id_suffix:text}),z.object({bot_id_suffix:text,owner_user_id_suffix:text})]),
  deletion_manifest_revision:z.int(), apply_state:z.enum(['pending','failed']), apply_error:failure, created_at:text,
});
const credentials = z.discriminatedUnion('mode',[
  z.object({mode:z.literal('keep')}).strict(), z.object({mode:z.literal('replace'),app_secret:text}).strict(),
]);
export const channelForm = z.object({config:configuration,credentials});
const create = channelForm.extend({provider:text,enabled:z.boolean().optional()});
const edit = channelForm.extend({channel_revision:z.int(),enabled:z.boolean()});
export type CreateAgentChannelInput = z.input<typeof create>;
export type UpdateAgentChannelInput = z.input<typeof edit>;
const setupRPC = nodeCommands['node.wechat.setup.request'];
const [start,status,verify,cancel] = setupRPC.input.options;
export const wechatInput = z.discriminatedUnion('action',[
  start.omit({agent_id:true}).extend({channel_revision:z.int().optional()}),
  status.omit({agent_id:true}), verify.omit({agent_id:true}), cancel.omit({agent_id:true}),
]);
// The gateway's binding carries credentials. The HTTP projection may return only the committed public channel.
const setupResult = setupRPC.result.omit({binding:true}).extend({
  request_id:text.optional(), channel:channel.optional(), error_message:text.optional(),
}).strict();
const sealedCredentials = z.object({mode:z.literal('sealed'), channel_id:text.min(1), key_id:text.min(1),
  credential_revision:z.int().positive(), envelope:secretEnvelopeSchema}).strict();
const sealedForm = z.object({config:feishu,credentials:sealedCredentials}).strict();
const sealedRPC = nodeCommands['node.wechat.setup.sealed.request'];
const [secureStart,secureStatus,secureVerify,secureCancel] = sealedRPC.input.options;
const internal = {agent_id:true,owner_id:true,node_id:true} as const;
const sealedWechat = z.discriminatedUnion('action',[
  secureStart.omit(internal).extend({channel_revision:z.int().positive().optional()}).strict(),
  secureStatus.omit(internal).strict(),secureVerify.omit(internal).strict(),secureCancel.omit(internal).strict(),
]);
const sealedResult = sealedRPC.result.omit({binding:true,request_id:true,node_id:true}).extend({channel:channel.optional()});
const agent = '/im/v1/agents/:agent_id';
const channels = '/im/v1/agents/:agent_id/channels';
const empty = z.object({});
const remove = imJsonOperation(`${channels}/:channel_id`,'DELETE',removal);
export const channelHttp = {
  list:imJsonOperation(channels,'GET',z.array(z.union([channel,removal]))),
  create:imJsonOperation(channels,'POST',channel,create),
  edit:imJsonOperation(`${channels}/:channel_id`,'PATCH',channel,edit),
  remove:{...remove, request(agentId:string, channelId:string, channelRevision:number) {
    return remove.request({params:{agent_id:agentId,channel_id:channelId},
      query:{channel_revision:String(channelRevision)}});
  }},
  reconnect:imJsonOperation(`${channels}/:channel_id/actions/reconnect`,'POST',channel,empty),
  retryRemoval:imJsonOperation(`${agent}/channel-removals/:channel_id/actions/retry`,'POST',removal,empty),
  sealedCreate:imJsonOperation(`${channels}/sealed`,'POST',channel,sealedForm.extend({provider:z.literal('feishu'),enabled:z.boolean().optional()})),
  sealedEdit:imJsonOperation(`${channels}/:channel_id/sealed`,'PATCH',channel,sealedForm.extend({channel_revision:z.int().positive(),enabled:z.boolean()})),
  pendingWechat:imJsonOperation(`${channels}/wechat/setup/sealed`,'GET',z.object({
    setup_id:text,channel_id:text,credential_revision:z.int().positive(),editing_channel_id:text.optional(),channel_revision:z.int().positive().optional(),
  }).nullable()),
  sealedWechat:imJsonOperation(`${channels}/wechat/setup/sealed`,'POST',sealedResult,sealedWechat),
  wechat:imJsonOperation(`${channels}/wechat/setup`,'POST',setupResult,wechatInput),
};
export type WeChatChannelSetupInput = z.input<typeof wechatInput>;
export type WeChatChannelSetupResponse = z.output<typeof setupResult>;
