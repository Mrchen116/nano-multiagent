import { createReplyKey, credentialTarget, submission } from '../node-secrets';
import { onboardingHttp, type SetupInput } from '@nano/product-contracts/im-onboarding-http';
import { sendImJson } from '../auth/auth-fetch';

export type { DesktopInstall, IosInstall, PublicInstallMaterials, WindowsInstall } from '@nano/product-contracts/im-bootstrap';
export type {
  CatalogProvider, DiscoveredModel, ModelProtocol, ModelService, OnboardingAgent, OnboardingNode, OnboardingState,
  ServiceModel, SetupError, SetupInput, SetupStatus,
} from '@nano/product-contracts/im-onboarding-http';

export const getOnboarding = () => sendImJson(onboardingHttp.onboarding.request({}));
/** Keep status-only reads cheap. A pending protected login requests its details separately. */
export async function setupNode(nodeId: string, body: SetupInput) {
  const params = {node_id:nodeId};
  const legacy = () => sendImJson(onboardingHttp.setup.request({params,body}));
  if (!body.api_key && body.action!=='login') {
    const result = await legacy();
    if (body.action!=='status' || !result.protected_login) return result;
  }
  const target=await credentialTarget(nodeId,'model');
  if (!target) {
    if (body.action==='status') throw new Error('Login protection unavailable');
    return legacy();
  }
  const {api_key,...fields}=body;
  const input=onboardingHttp.sealedSetup.bodySchema.shape.input.parse(fields);
  const reply=body.action==='login' || body.action==='status' ? createReplyKey() : null;
  const sealed=submission(target,'model',input,reply ? {reply_key:reply.publicKey} : {api_key:api_key!},input.operation_id);
  const result=await sendImJson(onboardingHttp.sealedSetup.request({params,body:{input,submission:sealed}}));
  if (reply && result.reply_envelope && result.operation) {
    const {code,url,message}=reply.open('model-reply',result.reply_envelope,{
      operation_id:sealed.operation_id,node_id:nodeId,id:result.operation.id,
    });
    result.operation={...result.operation,code,url,message};
    delete result.reply_envelope;
  }
  return result;
}
