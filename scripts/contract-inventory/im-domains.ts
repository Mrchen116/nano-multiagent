import { channelHttp, controlHttp, settingsSections } from '../../packages/product-contracts/src/im-control-http.js';
import { chatHttp, chatRelayHttp } from '../../packages/product-contracts/src/im-chat-http.js';
import { deviceHttp } from '../../packages/product-contracts/src/im-device-http.js';
import { identityHttp } from '../../packages/product-contracts/src/im-identity-http.js';
import { mediaHttp } from '../../packages/product-contracts/src/im-media-http.js';
import { onboardingHttp } from '../../packages/product-contracts/src/im-onboarding-http.js';
import { personalHttp } from '../../packages/product-contracts/src/im-personal-http.js';
import { nodeUpdateHttp, settingsHttp } from '../../packages/product-contracts/src/im-settings-http.js';
import { trajectoryHttp } from '../../packages/product-contracts/src/im-trajectory-http.js';
import { taskHttp } from '../../packages/product-contracts/src/im-task-http.js';
import { workHttp } from '../../packages/product-contracts/src/im-work-http.js';
import { resourceHttp, serviceHttp } from '../../packages/product-contracts/src/im-service-http.js';
import { workSyncHttp } from '../../packages/product-contracts/src/work-sync.js';
import type { ImRequest } from './im-routes.js';

type Route = { method:string; url:string };
export const domains: Record<string, Record<string, Route | {route:Route}>> = {
  channels:channelHttp, control:controlHttp, sections:settingsSections, chat:chatHttp, chatRelay:chatRelayHttp, device:deviceHttp,
  identity:identityHttp, media:mediaHttp, onboarding:onboardingHttp, personal:personalHttp,
  trajectory:trajectoryHttp, service:serviceHttp, resources:resourceHttp, settings:settingsHttp, nodeUpdate:nodeUpdateHttp, tasks:taskHttp, work:workHttp, workSync:workSyncHttp,
};

/** Compare actual non-derived routes with independently owned operations, including streams and public files. */
export function compareImDomains(routes: readonly ImRequest[]) {
  const owners = new Map<string,string[]>();
  for (const [domain, operations] of Object.entries(domains)) {
    for (const [name, operation] of Object.entries(operations)) {
      const route = 'route' in operation ? operation.route : operation;
      const key = route.method + ' ' + route.url;
      owners.set(key,[...(owners.get(key) ?? []), domain + '.' + name]);
    }
  }
  const mounted = new Set(routes.map(route => route.method + ' ' + route.path));
  const application = [...mounted].filter(key => !key.startsWith('HEAD ') && key !== 'OPTIONS /*');
  return {
    operations:application.length, mapped:application.filter(key => owners.has(key)).length,
    missing:application.filter(key => !owners.has(key)).sort(),
    unmounted:[...owners.keys()].filter(key => !mounted.has(key)).sort(),
  };
}
