import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { UsageConsent } from '@nano/product-contracts/im-usage-http';
import { Link } from 'react-router-dom';
import { getCurrentLanguage, useTranslation } from '../../i18n';
import { accountEnabled, isTeamAdmin, useAuthStore } from '../auth/auth-store';
import { getUsageConsent, pauseUsage, reportUsage, setUsageConsent, startActiveUsageReporter, subscribeUsagePause, usagePaused, usageQueryKey, usageScope } from './usage-api';
import {isDesktopClient} from '../../desktop/desktop-context';
import {useInstallation, useInstallationActivity} from './installation';
import './usage.css';

function useUsageConsent(enabled=true){
  const userId=useAuthStore(s=>s.user?.id);
  const online=useAuthStore(s=>Boolean(s.accessToken)&&accountEnabled(s.user));
  const scope=usageScope(userId??'signed-out');
  const query=useQuery({queryKey:usageQueryKey(scope),queryFn:({signal})=>getUsageConsent(signal),enabled:enabled&&Boolean(userId)&&online,
    staleTime:30_000,refetchInterval:60_000,refetchIntervalInBackground:false,retry:false});
  const paused=useSyncExternalStore(subscribeUsagePause,()=>usagePaused(scope),()=>true);
  return {scope,query,paused,online};
}

/** Mount once in the authenticated shell; reporting never participates in business actions. */
export function useUsageActivity(){
  const {scope,query,paused,online}=useUsageConsent();
  useInstallationActivity(online,scope);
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
  const desktop=isDesktopClient();
  const installation=useInstallation();
  const team=useMutation({
    mutationFn:(enabled:boolean)=>setUsageConsent(consent!,enabled,'team'),
    onSuccess:value=>cache.setQueryData(usageQueryKey(scope),value),
  });
  const [desired,setDesired]=useState<boolean|null>(null);const [feedback,setFeedback]=useState(false);
  const mutation=useMutation({mutationFn:async(input:{enabled:boolean;consent:UsageConsent;scope:string})=>setUsageConsent(input.consent,input.enabled),
    onSuccess:(value,input)=>{pauseUsage(input.scope,!value.enabled);cache.setQueryData(usageQueryKey(input.scope),value);
      if(input.scope===usageScope(useAuthStore.getState().user?.id??'signed-out'))setDesired(null);}});
  const save=(enabled:boolean)=>{if(!consent)return;setDesired(enabled);if(!enabled)pauseUsage(scope,true);mutation.mutate({enabled,consent,scope});};
  useEffect(()=>{setDesired(null);setFeedback(false);mutation.reset();team.reset();},[scope]);
  const checked=Boolean(consent?.enabled&&!consent.suspended&&!paused);
  const unsavedOff=(mutation.isError&&desired===false)||Boolean(consent?.suspended)||(paused&&Boolean(consent?.enabled));
  return <section className="settings-card settings-section usage-consent" aria-label={text('隐私与使用统计','Privacy and usage data')}>
    <header><h2>{text('隐私与使用统计','Privacy and usage data')}</h2></header>
    <div className="settings-section-content">
      {desktop&&<InstallationSetting installation={installation}/>}
      {(!desktop||consent?.enabled||consent?.suspended||!mutation.isIdle)&&<div className="usage-preference">
        <label className="usage-choice"><input type="checkbox" checked={checked} disabled={!consent?.available||mutation.isPending||team.isPending} onChange={e=>save(e.target.checked)}/>{desktop?text('当前团队的个人使用统计','Personal usage in this crew'):text('帮助改进 Crewden','Help improve Crewden')}</label>
        {consent?.available && <UsageDetails consent={consent}/>}
      </div>}
      {!desktop&&!consent?.available&&!query.isPending&&!query.isError&&<p className="usage-note">{text('当前服务尚未配置统计接收方，使用统计保持关闭。','This server has no statistics recipient configured. Reporting stays off.')}</p>}
      {query.isError&&<p className="usage-note">{text('暂时无法读取统计设置。你可以照常使用。','Statistics settings are unavailable. You can keep working.')} <button type="button" className="settings-link" aria-label={text('重新读取统计设置','Reload statistics settings')} onClick={()=>void query.refetch()}>{text('重试','Retry')}</button></p>}
      {mutation.isPending&&<p role="status">{text('正在保存…','Saving…')}</p>}
      {unsavedOff&&<p role="alert">{consent?.suspended?text('本次已暂停，但关闭设置未保存。请重试，保存成功后再重启应用。','Paused for this session, but turning off was not saved. Retry and save before restarting.'):text('此客户端已暂停发送，但关闭设置未确认保存。请重试，保存成功后再重启应用。','This client has stopped sending, but saving the off setting is unconfirmed. Retry and save before restarting.')} <button type="button" onClick={()=>save(false)} disabled={mutation.isPending}>{text('重试','Retry')}</button></p>}
      {mutation.isError&&desired===true&&<p role="alert">{text('未能保存，统计仍未开启。','Could not save. Reporting remains off.')} <button type="button" onClick={()=>save(true)}>{text('重试','Retry')}</button></p>}
      {mutation.isSuccess&&!unsavedOff&&<p role="status">{checked?text('已开启','Enabled'):text('已关闭','Disabled')}</p>}
      {consent?.available&&consent.team_enabled!==undefined&&<>
        <div className="usage-preference">
          <label className="usage-choice"><input type="checkbox" checked={consent.team_enabled&&!consent.team_suspended}
            disabled={!consent.available||team.isPending||mutation.isPending} onChange={e=>team.mutate(e.target.checked)}/>
            {text('团队汇总统计','Crew statistics')}</label>
          {consent.available&&<UsageDetails consent={consent} kind="team"/>}
        </div>
        {team.isPending?<p role="status">{text('正在保存…','Saving…')}</p>:
          (team.isError||consent.team_suspended)&&<p role="alert">{text('团队统计设置未保存。','Crew preference was not saved.')} <button type="button" onClick={()=>team.mutate(team.variables??false)}>{text('重试','Retry')}</button></p>}
      </>}
      {(desktop?installation.accepted:checked)&&<div className="usage-feedback"><span>{text('这款产品对你有帮助吗？','Has Crewden been helpful?')}</span>{feedback?<span role="status">{text('谢谢反馈','Thank you')}</span>:<><button type="button" className="im-btn im-btn-muted" onClick={()=>{if(desktop)installation.report('feedback_helpful');else if(consent)void reportUsage(scope,consent,'feedback_helpful');setFeedback(true);}}>{text('有帮助','Helpful')}</button><button type="button" className="im-btn im-btn-muted" onClick={()=>{if(desktop)installation.report('feedback_problem');else if(consent)void reportUsage(scope,consent,'feedback_problem');setFeedback(true);}}>{text('遇到问题','Had a problem')}</button></>}</div>}
      {isTeamAdmin(user)&&<Link className="settings-link" to="/settings/usage">{text('产品使用统计 →','Product usage statistics →')}</Link>}
    </div>
  </section>;
}

function InstallationSetting({installation}:{installation:ReturnType<typeof useInstallation>}) {
  const text=(zh:string,en:string)=>getCurrentLanguage()==='zh'?zh:en;
  const {query, preference, accepted, pending, mutation}=installation;
  const failed=mutation.isError||preference?.suspended;
  return <>
    <div className="usage-preference">
      <label className="usage-choice"><input type="checkbox" checked={accepted||Boolean(pending&&preference?.decision==='accepted')}
        disabled={!preference?.available||pending} onChange={e=>mutation.mutate(e.target.checked)}/>
        {text('这台电脑上的使用统计','Usage on this computer')}</label>
      {preference?.available&&<UsageDetails consent={preference} kind="installation"/>}
    </div>
    {query.isError?<p role="alert">{text('无法读取本机设置。','Unable to read settings on this computer.')} <button type="button" onClick={()=>void query.refetch()}>{text('重试','Retry')}</button></p>:
      preference&&!preference.available?<p>{text('此版本未配置本机统计接收方。','No recipient configured for this installation.')}</p>:
      pending?<p role="status">{text('正在保存…','Saving…')}</p>:
      failed?<p role="alert">{preference?.suspended?text('本次已暂停，但本机设置未保存。请在重启前重试。','Paused for this session. Retry saving before restarting.'):text('本机设置未确认保存。','Could not confirm saving on this computer.')} <button type="button" onClick={()=>mutation.mutate(mutation.variables??false)}>{text('重试','Retry')}</button></p>:
      mutation.isSuccess&&<p role="status">{accepted?text('本机统计已开启','Enabled on this computer'):text('本机统计已关闭','Disabled on this computer')}</p>}
  </>;
}

function UsageDetails({consent,kind='account'}: {consent: Pick<UsageConsent,'receiver'>;kind?:'installation'|'team'|'account'}) {
  const zh = getCurrentLanguage() === 'zh';
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="usage-about" aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? (zh ? '收起' : 'Close') : (zh ? '了解详情' : 'Learn more')}
    </button>
    {open && <div className="usage-disclosure">
      {kind==='installation' ? (zh ? '同一系统账号下的所有团队共用此选择。分享已加入和活跃的团队数量、切换次数、前台活跃时长、反馈，以及本机个人助手和 Agent 的使用类别、次数与运行结果。不含团队名称、聊天、文件内容或密钥。' : 'Applies across crews for this OS user. Shares joined and active crew counts, switches, foreground time, feedback and local assistant and agent usage categories, counts and outcomes. Excludes crew names, chats, file contents and credentials.') :
        kind==='team' ? (zh ? '分享成员和待审批人数、邀请、助手和节点数量。活跃人数只统计已同意的成员，不会替成员开启个人统计。' : 'Shares member, pending, invite, agent and node counts. Active counts include only consenting members. Personal choices stay independent.') :
        zh ? '仅分享使用次数、时长、功能类别和运行结果，不含聊天、文件内容或密钥。' : 'Shares counts, duration, feature categories and outcomes. Excludes chats, file contents and credentials.'}
      <div>{zh ? '接收方：' : 'Recipient: '}{consent.receiver}</div>
      {zh ? '数据保留 90 天。可随时在账号设置关闭并清除待发送数据。' : 'Kept for 90 days. Turn off in account settings to clear unsent data.'}
    </div>}
  </>;
}

/** Only submit the visible draft. Desktop never grants consent to the current IM. */
export function useOnboardingUsage(creating:boolean, desktopStep=false, busy=false) {
  const desktop=isDesktopClient();
  const {scope, query, paused, online}=useUsageConsent(!desktop);
  const installation=useInstallation(creating||desktopStep);
  const cache=useQueryClient();
  const [declined,setDeclined]=useState<string>();
  const [submitted,setSubmitted]=useState<string>();
  const consent=query.data;
  const preference=installation.preference;
  const target=desktop?preference:consent;
  const key=JSON.stringify(desktop?['installation',preference?.receiver]:[scope,consent?.receiver,consent?.policy_version]);
  const visible=online && target?.available && !target.suspended && submitted!==key && (desktop
    ? (creating||desktopStep)&&preference?.decision==='undecided'&&!installation.pending
    : creating&&query.isSuccess&&!consent?.enabled&&!paused);
  const sharing=declined!==key;
  const zh=getCurrentLanguage()==='zh';
  const choice=visible&&<div className="usage-preference onboarding-usage">
    <label className="usage-choice">
      <input type="checkbox" checked={sharing} disabled={busy} onChange={e=>setDeclined(e.target.checked?undefined:key)}/>
      {zh?'帮助改进 Crewden':'Help improve Crewden'}
    </label>
    <UsageDetails consent={target} kind={desktop?'installation':'account'}/>
  </div>;
  function confirm() {
    if(!visible)return;
    if(desktop) {
      setSubmitted(key);
      return installation.mutation.mutateAsync(sharing).catch(()=>undefined);
    }
    if(!sharing||!consent||usagePaused(scope))return;
    setSubmitted(key);
    void setUsageConsent(consent,true).then(saved=>{
      if(!usagePaused(scope))cache.setQueryData(usageQueryKey(scope),saved);
    }).catch(()=>{ /* Assistant creation continues with reporting off. */ });
  }
  function milestone(kind:'model_ready'|'assistant_ready') {
    const saving=confirm();
    return ()=>{
      if(saving)void saving.then(saved=>{if(saved)installation.report(kind,saved);});
      else if(installation.accepted)installation.report(kind);
    };
  }
  return {choice,confirm,milestone};
}
