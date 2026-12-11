import { usageHttp } from './im-usage-http.js';
import { channelHttp, controlHttp, settingsSections } from './im-control-http.js';
import { chatHttp, chatRelayHttp } from './im-chat-http.js';
import { eventHttp } from './im-event-source-http.js';
import { deviceHttp } from './im-device-http.js';
import { identityHttp } from './im-identity-http.js';
import { mediaHttp } from './im-media-http.js';
import { onboardingHttp } from './im-onboarding-http.js';
import { personalHttp } from './im-personal-http.js';
import { nodeUpdateHttp, settingsHttp } from './im-settings-http.js';
import { trajectoryHttp } from './im-trajectory-http.js';
import { taskHttp } from './im-task-http.js';
import { workHttp } from './im-work-http.js';
import { resourceHttp, serviceHttp } from './im-service-http.js';
import { workSyncHttp } from './work-sync.js';

type Route = { method:string; url:string };
export const domains: Record<string, Record<string, Route | {route:Route}>> = {
  usage:usageHttp, events:eventHttp, channels:channelHttp, control:controlHttp, sections:settingsSections, chat:chatHttp, chatRelay:chatRelayHttp, device:deviceHttp,
  identity:identityHttp, media:mediaHttp, onboarding:onboardingHttp, personal:personalHttp,
  trajectory:trajectoryHttp, service:serviceHttp, resources:resourceHttp, settings:settingsHttp, nodeUpdate:nodeUpdateHttp, tasks:taskHttp, work:workHttp, workSync:workSyncHttp,
};
