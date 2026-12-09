import { onboardingHttp, type SetupInput } from '@nano/product-contracts/im-onboarding-http';
import { sendImJson } from '../auth/auth-fetch';

export type { DesktopInstall, IosInstall, PublicInstallMaterials, WindowsInstall } from '@nano/product-contracts/im-bootstrap';
export type {
  CatalogProvider, DiscoveredModel, ModelProtocol, ModelService, OnboardingAgent, OnboardingNode, OnboardingState,
  ServiceModel, SetupError, SetupInput, SetupStatus,
} from '@nano/product-contracts/im-onboarding-http';

export const getOnboarding = () => sendImJson(onboardingHttp.onboarding.request({}));
export const setupNode = (nodeId: string, body: SetupInput) =>
  sendImJson(onboardingHttp.setup.request({params: {node_id: nodeId}, body}));
