import { z } from 'zod';
import { imJsonOperation } from './im-json-operation.js';
import type { ImHttpRouteTemplate } from './im-http-routes.js';
import { parseReleaseManifest, type ParseReleaseManifestOptions } from './node-update.js';

const ok = z.object({status:z.literal('ok')});
export {imResourceError as resourceFailure} from './im-http-error.js';
export const resourceHttp = {
  wiki: imJsonOperation('/im/v1/intelligent-ui/api/wiki','GET',z.object({
    photos:z.array(z.string()), lat:z.number().optional(), lng:z.number().optional(),
  })),
  images: imJsonOperation('/im/v1/intelligent-ui/api/image-search','GET',z.object({images:z.array(z.string())})),
  street: imJsonOperation('/im/v1/intelligent-ui/api/street-route','GET',z.object({points:z.array(z.tuple([z.number(),z.number()]))})),
};

function read<const P extends ImHttpRouteTemplate>(url:P) { return {method:'GET' as const,url}; }
function manifest<P extends ImHttpRouteTemplate>(url:P, platform?:string) {
  return { route:read(url), decode(value:unknown, options:ParseReleaseManifestOptions) {
    const result = parseReleaseManifest(value,options);
    return result?.platform === platform ? result : null;
  }};
}

export const serviceHttp = {
  health: imJsonOperation('/health','GET',ok),
  healthz: imJsonOperation('/healthz','GET',ok),
  gateway: imJsonOperation('/im/v1/gateway/identity','GET',z.object({
    owner_id:z.string(), node_id:z.string(), node_epoch:z.number().int(), agents:z.array(z.string()),
  })),
  // Every recognized legacy action requires the caller to switch to device proof.
  bind: imJsonOperation('/im/v1/bind','POST',z.never(),z.discriminatedUnion('action',[
    z.object({action:z.literal('start'),node_id:z.string()}),
    z.object({action:z.literal('confirm'),bind_id:z.string().optional(),bind_token:z.string().optional()}),
  ])),
  script:read('/install.sh'), archiveRedirect:read('/install/nano-node.tgz'),
  downloads:read('/downloads'), artifact:read('/downloads/*'),
  media:read('/media'), mediaAsset:read('/media/*'),
  unix:manifest('/install/manifest.json'),
  windows:manifest('/install/manifest.win32-x64.json','win32-x64'),
  macDesktop:manifest('/install/manifest.desktop-darwin-arm64.json','desktop-darwin-arm64'),
  windowsDesktop:manifest('/install/manifest.desktop-win32-x64.json','desktop-win32-x64'),
  headlessLinuxX64:manifest('/install/manifest.headless-linux-x64.json','headless-linux-x64'),
  headlessLinuxArm64:manifest('/install/manifest.headless-linux-arm64.json','headless-linux-arm64'),
  headlessDarwinArm64:manifest('/install/manifest.headless-darwin-arm64.json','headless-darwin-arm64'),
  headlessDarwinX64:manifest('/install/manifest.headless-darwin-x64.json','headless-darwin-x64'),
  candidate:read('/install/candidates/:id/:manifest'),
};
