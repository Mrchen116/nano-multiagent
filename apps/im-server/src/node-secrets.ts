import type { SecretPolicy } from '@nano/product-contracts/node-secrets';
import { fail, one, type ImContext } from './context.js';
export {sealSecret} from '@nano/product-contracts/node-secret-crypto';

/** Unset keeps already released clients working. A typo must not silently enable plaintext. */
export function nodeSecretPolicy(): SecretPolicy {
  const value = process.env.IM_NODE_SECRET_POLICY ?? 'compatible';
  if (value !== 'compatible' && value !== 'sealed-only') throw new Error('Invalid IM_NODE_SECRET_POLICY');
  return value;
}

export function requireLegacySecrets():void {
  if (nodeSecretPolicy() !== 'compatible') fail(409,{code:'credential_upgrade_required',message:'请刷新页面或更新客户端后再提交凭据。'});
}

export function supportsSealedSecrets(ctx:ImContext,nodeId:string):boolean {
  return ctx.gateway.nodes.get(nodeId)?.nodeSecrets === true;
}

/** Bind the returned challenge to this exact authenticated socket, not a cached node version. */
export async function credentialTarget(ctx:ImContext,nodeId:string,owner:string) {
  const connection = ctx.gateway.nodes.get(nodeId);
  if (!one(ctx.db,'SELECT 1 FROM nodes WHERE node_id=? AND owner_id=? AND revoked_at IS NULL',nodeId,owner))
    fail(404,'node_id not found');
  if (!connection || connection.socket.readyState!==1 || connection.owner_id !== owner || !ctx.gateway.valid(connection)) fail(409,'Node offline');
  if (!connection.nodeSecrets) {
    requireLegacySecrets();
    return {mode:'legacy' as const};
  }
  const key = one(ctx.db,'SELECT public_key,key_id FROM node_credential_keys WHERE owner_id=? AND node_id=?',owner,nodeId);
  if (!key) fail(409,'Node key unavailable');
  const response = await ctx.gateway.request(nodeId,'node.secret.challenge',{});
  if (ctx.gateway.nodes.get(nodeId)!==connection || !ctx.gateway.valid(connection)) fail(409,'Node changed');
  return {mode:'sealed' as const,node_id:nodeId,owner_id:owner,node_epoch:connection.node_epoch,
    public_key:key.public_key,key_id:key.key_id,connection_id:response.connection_id,challenge:response.challenge};
}

/** Count only protocol classes, never request values, node ids or member identities. */
export function observeCredentialTraffic(app:import('fastify').FastifyInstance) {
  nodeSecretPolicy(); // Reject invalid deployment policy before binding the listener.
  const counters=new Map<string,{requests:number;inFlight:number;lastAt:string}>();
  app.addHook('preHandler',async (req,reply)=>{
    const route=req.routeOptions.url;
    if (!route || !req.body || typeof req.body!=='object' || !route.startsWith('/im/v1/')) return;
    const body=req.body as Record<string,unknown>;
    const sealed=route.endsWith('/sealed') || route.endsWith('/sealed-v2') || route.endsWith('-sealed');
    let purpose:string;
    if (route.includes('/nodes/:node_id/setup') && (sealed || body.api_key || body.action==='login')) purpose='model';
    else if (route.includes('/nodes/:node_id/browser') && (sealed || body.action==='pair')) purpose='browser';
    else if (route.includes('/acp-workers/') && (sealed || Array.isArray(body.env_updates) && body.env_updates.length)) purpose='acp';
    else if (route.includes('/channels/wechat/setup')) purpose='wechat';
    else if (route.includes('/channels') && body.credentials) purpose='channel';
    else if (route.includes('/oauth/gmail/start')) purpose='gmail';
    else if (route.includes('/event-sources') && (sealed || body.secret)) purpose='event-source';
    else return;
    const protocol=sealed?'sealed':'legacy';
    const key=purpose+':'+protocol;
    const bucket=counters.get(key) ?? {requests:0,inFlight:0,lastAt:''};
    counters.set(key,bucket);
    bucket.requests++;
    bucket.inFlight++;
    bucket.lastAt=new Date().toISOString();
    reply.raw.once('close',()=>{
      bucket.inFlight--;
      process.stderr.write(JSON.stringify({event:'node_credential_traffic',purpose,protocol,...bucket})+'\n');
    });
  });
}
