import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { UsageConsent } from '@nano/product-contracts/im-usage-http';
import { Link } from 'react-router-dom';
import { getCurrentLanguage, useTranslation } from '../../i18n';
import { useAuthStore } from '../auth/auth-store';
import { getUsageConsent, pauseUsage, reportUsage, setUsageConsent, startActiveUsageReporter, subscribeUsagePause, usagePaused, usageQueryKey, usageScope } from './usage-api';
import './usage.css';

function useUsageConsent(){
  const userId=useAuthStore(s=>s.user?.id);
  const online=useAuthStore(s=>Boolean(s.accessToken));
  const scope=usageScope(userId??'signed-out');
  const query=useQuery({queryKey:usageQueryKey(scope),queryFn:({signal})=>getUsageConsent(signal),enabled:Boolean(userId)&&online,
    staleTime:30_000,refetchInterval:60_000,refetchIntervalInBackground:false,retry:false});
  const paused=useSyncExternalStore(subscribeUsagePause,()=>usagePaused(scope),()=>true);
  return {scope,query,paused,online};
}

/** Mount once in the authenticated shell; reporting never participates in business actions. */
export function useUsageActivity(){
  const {scope,query,paused,online}=useUsageConsent();
  const consent=query.data;
  const allowed=online&&query.isSuccess&&!query.isError&&!paused&&consent?.enabled&&consent.available&&!consent.suspended;
  useEffect(()=>{
    if(!allowed||!consent)return;
    const controller=new AbortController();
    const stop=startActiveUsageReporter(()=>{void reportUsage(scope,consent,'active',controller.signal);});
    return ()=>{stop();controller.abort();};
  },[scope,allowed,consent?.generation,consent?.receiver]);
}

/** Let users decide independently of onboarding and see whether the preference was saved. */
export function UsageConsentCard(){
  useTranslation();const zh=getCurrentLanguage()==='zh';const text=(a:string,b:string)=>zh?a:b;
  const {scope,query,paused}=useUsageConsent();const cache=useQueryClient();
  const user=useAuthStore(s=>s.user);const consent=query.data;
  const [desired,setDesired]=useState<boolean|null>(null);const [feedback,setFeedback]=useState(false);
  const mutation=useMutation({mutationFn:async(input:{enabled:boolean;consent:UsageConsent;scope:string})=>setUsageConsent(input.consent,input.enabled),
    onSuccess:(value,input)=>{pauseUsage(input.scope,!value.enabled);cache.setQueryData(usageQueryKey(input.scope),value);
      if(input.scope===usageScope(useAuthStore.getState().user?.id??'signed-out'))setDesired(null);}});
  const save=(enabled:boolean)=>{if(!consent)return;setDesired(enabled);if(!enabled)pauseUsage(scope,true);mutation.mutate({enabled,consent,scope});};
  useEffect(()=>{setDesired(null);setFeedback(false);mutation.reset();},[scope]);
  const checked=Boolean(consent?.enabled&&!consent.suspended&&!paused);
  const unsavedOff=(mutation.isError&&desired===false)||Boolean(consent?.suspended)||(paused&&Boolean(consent?.enabled));
  return <section className="settings-card settings-section usage-consent" aria-label={text('隐私与使用统计','Privacy and usage data')}>
    <header><h2>{text('隐私与使用统计','Privacy and usage data')}</h2></header>
    <div className="settings-section-content">
      <div className="usage-preference">
        <label className="usage-choice"><input type="checkbox" checked={checked} disabled={!consent?.available||mutation.isPending} onChange={e=>save(e.target.checked)}/>{text('帮助改进 Crewden','Help improve Crewden')}</label>
        {consent?.available && <UsageDetails consent={consent}/>}
      </div>
      {!consent?.available&&!query.isPending&&!query.isError&&<p className="usage-note">{text('当前服务尚未配置统计接收方，使用统计保持关闭。','This server has no statistics recipient configured. Reporting stays off.')}</p>}
      {query.isError&&<p className="usage-note">{text('暂时无法读取统计设置。你可以照常使用。','Statistics settings are unavailable. You can keep working.')} <button type="button" className="settings-link" aria-label={text('重新读取统计设置','Reload statistics settings')} onClick={()=>void query.refetch()}>{text('重试','Retry')}</button></p>}
      {mutation.isPending&&<p role="status">{text('正在保存…','Saving…')}</p>}
      {unsavedOff&&<p role="alert">{consent?.suspended?text('本次已暂停，但关闭设置未保存。请重试，保存成功后再重启应用。','Paused for this session, but turning off was not saved. Retry and save before restarting.'):text('此客户端已暂停发送，但关闭设置未确认保存。请重试，保存成功后再重启应用。','This client has stopped sending, but saving the off setting is unconfirmed. Retry and save before restarting.')} <button type="button" onClick={()=>save(false)} disabled={mutation.isPending}>{text('重试','Retry')}</button></p>}
      {mutation.isError&&desired===true&&<p role="alert">{text('未能保存，统计仍未开启。','Could not save. Reporting remains off.')} <button type="button" onClick={()=>save(true)}>{text('重试','Retry')}</button></p>}
      {mutation.isSuccess&&!unsavedOff&&<p role="status">{checked?text('已开启','Enabled'):text('已关闭','Disabled')}</p>}
      {checked&&<div className="usage-feedback"><span>{text('这款产品对你有帮助吗？','Has Crewden been helpful?')}</span>{feedback?<span role="status">{text('谢谢反馈','Thank you')}</span>:<><button type="button" className="im-btn im-btn-muted" onClick={()=>{if(consent)void reportUsage(scope,consent,'feedback_helpful');setFeedback(true);}}>{text('有帮助','Helpful')}</button><button type="button" className="im-btn im-btn-muted" onClick={()=>{if(consent)void reportUsage(scope,consent,'feedback_problem');setFeedback(true);}}>{text('遇到问题','Had a problem')}</button></>}</div>}
      {user?.is_company_admin&&user.membership_status==='active'&&<Link className="settings-link" to="/settings/usage">{text('产品使用统计 →','Product usage statistics →')}</Link>}
    </div>
  </section>;
}

function UsageDetails({consent}: {consent: UsageConsent}) {
  const zh = getCurrentLanguage() === 'zh';
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="usage-about" aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? (zh ? '收起' : 'Close') : (zh ? '了解详情' : 'Learn more')}
    </button>
    {open && <div className="usage-disclosure">
      {zh ? '仅分享使用次数、时长、功能类别和运行结果，不含聊天、文件内容或密钥。' : 'Shares counts, duration, feature categories and outcomes. Excludes chats, file contents and credentials.'}
      <div>{zh ? '接收方：' : 'Recipient: '}{consent.receiver}</div>
      {zh ? '数据保留 90 天。可随时在账号设置关闭并清除待发送数据。' : 'Kept for 90 days. Turn off in account settings to clear unsent data.'}
    </div>}
  </>;
}

/** A preselected draft never changes the saved preference until the labelled action is pressed. */
export function useOnboardingUsage(creating: boolean) {
  const {scope, query, paused, online} = useUsageConsent();
  const cache = useQueryClient();
  const [declined, setDeclined] = useState<string>();
  const [submitted, setSubmitted] = useState<string>();
  const consent = query.data;
  const key = JSON.stringify([scope, consent?.receiver, consent?.policy_version]);
  const visible = creating && online && query.isSuccess && consent?.available && !consent.enabled
    && !consent.suspended && !paused && submitted !== key;
  const sharing = Boolean(visible && declined !== key);
  const zh = getCurrentLanguage() === 'zh';
  const choice = visible && <div className="usage-preference onboarding-usage">
    <label className="usage-choice">
      <input type="checkbox" checked={sharing} onChange={e => setDeclined(e.target.checked ? undefined : key)} />
      {zh ? '分享使用统计，帮助改进 Crewden' : 'Share usage data to improve Crewden'}
    </label>
    <UsageDetails consent={consent} />
  </div>;
  function confirm() {
    if (!sharing || !consent || usagePaused(scope)) return;
    setSubmitted(key);
    void setUsageConsent(consent, true).then(saved => {
      if (!usagePaused(scope)) cache.setQueryData(usageQueryKey(scope), saved);
    }).catch(() => { /* Assistant creation continues with reporting off. */ });
  }
  return {choice, sharing, confirm};
}
