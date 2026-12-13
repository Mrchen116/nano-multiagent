import { randomUuid } from '../../random-uuid';
import { usageHttp, usageExtendedAccept, normalizeUsageVersion, type UsageActivity, type UsageConsent } from '@nano/product-contracts/im-usage-http';
import { fetchImHttp } from '@nano/product-contracts/im-http-wire';
import { desktopScopedKey, getDesktopBootContext } from '../../desktop/desktop-context';
import { useAuthStore } from '../auth/auth-store';
import { withBase } from '../auth/auth-api';
import { sendImJson } from '../auth/auth-fetch';

const pauseEvent='crewden-usage-paused';
const memoryPaused = new Set<string>();
export const usageScope = (userId:string) => desktopScopedKey(`nano-usage:${userId}`);
export const usageQueryKey = (scope:string) => ['usage-consent',scope] as const;
export function usagePaused(scope:string):boolean {
  if(memoryPaused.has(scope))return true;
  try{return localStorage.getItem(`${scope}:paused`)==='1';}catch{return true;}
}
/** Pause this browser immediately; a failed remote save must not resume collection. */
export function pauseUsage(scope:string, paused:boolean):void {
  if(paused)memoryPaused.add(scope);else memoryPaused.delete(scope);
  try{
    if(paused)localStorage.setItem(`${scope}:paused`,'1');else localStorage.removeItem(`${scope}:paused`);
    if(paused)for(const key of Object.keys(localStorage))if(key.startsWith(`${scope}:usage-device:`))localStorage.removeItem(key);
  }catch{/* Statistics cannot make storage failures a business failure. */}
  window.dispatchEvent(new Event(pauseEvent));
}
export function subscribeUsagePause(listener:()=>void){
  window.addEventListener(pauseEvent,listener);window.addEventListener('storage',listener);
  return ()=>{window.removeEventListener(pauseEvent,listener);window.removeEventListener('storage',listener);};
}

/** Background statistics use existing credentials without changing the login lifecycle. */
async function backgroundUsage<T>(request:{path:string;init:RequestInit;decode(value:unknown):T}, signal?:AbortSignal):Promise<T>{
  const token=useAuthStore.getState().accessToken;
  if(!token)throw new Error('Usage reporting unavailable');
  const headers=new Headers(request.init.headers);headers.set('Accept',usageExtendedAccept);headers.set('Authorization',`Bearer ${token}`);
  const timeout=AbortSignal.timeout(3000);
  const response=await fetchImHttp(withBase(request.path),{...request.init,headers,priority:'low',cache:'no-store',signal:signal?AbortSignal.any([signal,timeout]):timeout},request.path);
  if(!response.ok)throw new Error('Usage reporting unavailable');
  return request.decode(await response.json());
}
export const getUsageConsent=(signal?:AbortSignal)=>backgroundUsage(usageHttp.consent.request({}),signal);
export function setUsageConsent(consent:UsageConsent,enabled:boolean,linkInstallation=false){
  const request=usageHttp.setConsent.request({body:{enabled,receiver:consent.receiver,policy_version:consent.policy_version}});
  if(linkInstallation&&enabled){
    const headers=new Headers(request.init.headers);
    headers.set('x-crewden-usage-installation','1');
    request.init.headers=headers;
  }
  return backgroundUsage(request);
}
export const getUsageSummary=(filters:{days:string;channel?:string;version?:string;platform?:string},signal?:AbortSignal)=>{
  const request=usageHttp.summary.request({query:filters});
  const headers=new Headers(request.init.headers);
  headers.set('Accept',usageExtendedAccept);
  return sendImJson({...request,init:{...request.init,headers}},signal);
};

/** Create a random device identity only after consent, then send a bounded best-effort activity. */
export async function reportUsage(scope:string,consent:UsageConsent,kind:UsageActivity['kind'],signal?:AbortSignal):Promise<void>{
  if(!consent.enabled||!consent.available||consent.suspended||!consent.generation||usagePaused(scope))return;
  try{
    const key=`${scope}:usage-device:${consent.generation}`;
    let id=localStorage.getItem(key);
    if(!id){id=randomUuid();localStorage.setItem(key,id);}
    const boot=getDesktopBootContext();
    const rawVersion=boot?.appVersion;
    const version=normalizeUsageVersion(rawVersion);
    await backgroundUsage(usageHttp.activity.request({body:{kind,client_id:id,generation:consent.generation,
      platform:boot?.platform==='darwin-arm64'?'macos':boot?.platform==='win32-x64'?'windows':'web',version}}),signal);
  }catch{/* Missing storage, stale consent and network errors only lose statistics. */}
}

/** Observe only recent foreground interactions; idle or suspended time is never accumulated. */
export function startActiveUsageReporter(report:()=>void):()=>void{
  let interactedAt=Number.NEGATIVE_INFINITY,lastReport=Number.NEGATIVE_INFINITY;
  const interaction=()=>{if(document.visibilityState==='visible')interactedAt=Date.now();};
  const visibility=()=>{interactedAt=Number.NEGATIVE_INFINITY;};
  const events=['pointerdown','keydown','scroll'] as const;
  for(const name of events)document.addEventListener(name,interaction,{passive:true});
  document.addEventListener('visibilitychange',visibility);
  const timer=window.setInterval(()=>{
    const now=Date.now();
    if(document.visibilityState==='visible'&&now-interactedAt<60_000&&now-lastReport>=60_000){lastReport=now;report();}
  },15_000);
  return ()=>{window.clearInterval(timer);for(const name of events)document.removeEventListener(name,interaction);document.removeEventListener('visibilitychange',visibility);};
}
