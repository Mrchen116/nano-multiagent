import {useIsMutating, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useSyncExternalStore} from 'react';
import {desktopUsageEvent, getDesktopUsagePreference, setDesktopUsagePreference} from '../../desktop/desktop-api';
import {getDesktopBootContext} from '../../desktop/desktop-context';
import {pauseUsage, startActiveUsageReporter, subscribeUsagePause, usagePaused} from './usage-api';

const key = ['desktop-usage-preference'];
type Preference = Awaited<ReturnType<typeof getDesktopUsagePreference>>;
type EventKind = Parameters<typeof desktopUsageEvent>[0]['kind'];

/** The host owns one preference across workspaces. Never infer it from IM consent. */
export function useInstallation(enabled=true) {
  const cache = useQueryClient();
  const epoch = getDesktopBootContext()?.contextEpoch;
  const query = useQuery({queryKey:key, queryFn:getDesktopUsagePreference, enabled:enabled&&epoch!==undefined,
    networkMode:'always', retry:false, staleTime:30_000, refetchInterval:60_000});
  // A failed host write must pause all crews, even when a refetch still reads "accepted".
  const scope = 'crewden-installation:'+query.data?.receiver;
  const paused = useSyncExternalStore(subscribeUsagePause,()=>!!query.data?.available&&usagePaused(scope),()=>true);
  const mutation = useMutation({
    mutationKey:key, networkMode:'always',
    mutationFn:async(enabled:boolean)=>{
      if(!enabled)pauseUsage(scope,true);
      const receiver=query.data!.receiver;
      const saved=await setDesktopUsagePreference({enabled,receiver,context_epoch:epoch!});
      if(saved.suspended||saved.receiver!==receiver||saved.decision!==(enabled?'accepted':'declined'))
        throw Error('Installation preference unconfirmed');
      // Structural sharing may replace the response object. Keep the exact
      // cached identity so a later withdrawal still invalidates this action.
      const confirmed=cache.setQueryData<Preference>(key,saved);
      pauseUsage(scope,false);
      return confirmed;
    },
    onError:()=>void query.refetch(),
  });
  const pending = useIsMutating({mutationKey:key})>0;
  const preference = query.isSuccess ? query.data : undefined;
  const accepted = Boolean(epoch!==undefined && preference?.available && preference.decision==='accepted' && !preference.suspended && !pending && !paused);
  function report(kind:EventKind, value:Preference|undefined=preference) {
    if(epoch===undefined || usagePaused(scope) || value?.decision!=='accepted' || value.suspended || !value.available ||
        cache.getQueryData(key)!==value || cache.isMutating({mutationKey:key}))return;
    void desktopUsageEvent({kind,context_epoch:epoch}).catch(()=>{});
  }
  return {query, mutation, pending, preference, paused, accepted, report};
}

/** A successful authenticated entry and foreground interaction are distinct observations. */
export function useInstallationActivity(online:boolean, scope:string) {
  const {accepted, report, preference} = useInstallation();
  useEffect(()=>{
    if(!online || !accepted)return;
    report('entered');
    return startActiveUsageReporter(()=>report('active'));
  },[online, accepted, scope, preference]);
}
