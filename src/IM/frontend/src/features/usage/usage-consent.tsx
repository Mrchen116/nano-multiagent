import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import { getCurrentLanguage, useTranslation } from '../../i18n';
import { accountEnabled, isTeamAdmin, useAuthStore } from '../auth/auth-store';
import { getUsageConsent, pauseUsage, reportUsage, setUsageConsent, startActiveUsageReporter, subscribeUsagePause, usagePaused, usageQueryKey, usageScope } from './usage-api';
import {getDesktopBootContext,isDesktopClient,isDesktopSoloMode} from '../../desktop/desktop-context';
import {useInstallation, useInstallationActivity} from './installation';
import './usage.css';

export function useUsageConsent(enabled=true){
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

function text(zh:string,en:string){return getCurrentLanguage()==='zh'?zh:en;}

/** Share one user decision, while keeping installation and authenticated IM writes scoped. */
function useChoice(enabled=true){
  const {scope,query,paused,online}=useUsageConsent(enabled);
  const user=useAuthStore(s=>s.user);
  const installation=useInstallation(enabled);
  const cache=useQueryClient();
  const desktop=isDesktopClient();
  const epoch=getDesktopBootContext()?.contextEpoch;
  const consent=query.data;
  const preference=installation.preference;
  const local=desktop&&!!preference?.available;
  const owner=consent?.team_enabled!==undefined&&user?.team_role==='owner';
  const mismatch=local&&!!consent?.available&&preference.receiver!==consent.receiver;
  const includeTeam=owner&&!mismatch;
  const receiver=local?preference.receiver:consent?.receiver;
  const key=JSON.stringify([scope,epoch,receiver,consent?.receiver,consent?.policy_version,owner]);
  const retryKey=['usage-retry',key];
  const {data:retry}=useQuery<boolean|null>({queryKey:retryKey,enabled:false,initialData:null});
  const hasAccount=!!(consent?.enabled||consent?.team_enabled);
  const stopping=installation.paused||retry===false||consent?.suspended||consent?.team_suspended||(paused&&hasAccount);
  const checked=!stopping&&(hasAccount||installation.accepted);
  const loadError=query.isError||(desktop&&installation.query.isError);
  const ready=online&&query.isSuccess&&(!desktop||installation.query.isSuccess);
  const available=ready&&(local||!!consent?.available);
  const mutation=useMutation({networkMode:'always',retry:false,mutationFn:(action:()=>Promise<typeof preference>)=>action()});

  function save(value:boolean){
    const current=()=>scope===usageScope(useAuthStore.getState().user?.id??'signed-out')
      &&epoch===getDesktopBootContext()?.contextEpoch&&accountEnabled(useAuthStore.getState().user);
    const updateIM=!!consent?.available&&(!local||includeTeam||(!value&&(hasAccount||stopping||retry===true)));
    if(!value&&updateIM)pauseUsage(scope,true);
    return mutation.mutateAsync(async()=>{
      const saveIM=async()=>{
        if(!updateIM||!consent)return;
        if(!current())throw Error('Usage context changed');
        const result=await setUsageConsent(consent,value,local&&isDesktopSoloMode());
        if(!current()||result.receiver!==consent.receiver||result.suspended||result.team_suspended||
          result.enabled!==value||(owner&&result.team_enabled!==value))throw Error('Usage preference unconfirmed');
        cache.setQueryData(usageQueryKey(scope),result);
        pauseUsage(scope,!value);
      };
      const saveHost=async()=>{
        if(!local)return;
        return installation.mutation.mutateAsync(value);
      };
      try{
        if(!current())throw Error('Usage context changed');
        let saved;
        if(value){
          // An owner grant on the managed IM must bind to the newly saved installation.
          saved=await saveHost();
          await saveIM();
        }else{
          const results=await Promise.allSettled([saveHost(),saveIM()]);
          if(results.some(r=>r.status==='rejected'))throw Error('Withdrawal unconfirmed');
        }
        cache.setQueryData(retryKey,null);
        return saved;
      }catch{
        cache.setQueryData(retryKey,value);
        if(current())void query.refetch();
        return undefined;
      }
    });
  }
  const pending=mutation.isPending||installation.pending;
  const retryValue=retry??(stopping||preference?.suspended?false:null);
  const refetch=()=>{void query.refetch();if(desktop)void installation.query.refetch();};
  return {key,scope,user,consent,preference,installation,local,receiver,includeTeam,owner,mismatch,checked,
    available,pending,loadError,refetch,retryValue,save,hasAccount,paused,success:mutation.isSuccess};
}

function Choice({state,checked,disabled,onChange,onboarding=false}:{
  state:ReturnType<typeof useChoice>;checked:boolean;disabled:boolean;onChange:(value:boolean)=>void;onboarding?:boolean;
}){
  const [open,setOpen]=useState(false);
  const {owner,includeTeam,consent,local,receiver,hasAccount,mismatch}=state;
  const personalOnly=includeTeam&&state.checked&&!consent?.team_enabled;
  return <div className={'usage-preference'+(onboarding?' onboarding-usage':'')}>
    <label className="usage-choice">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={e=>onChange(e.target.checked)}/>
      {text('帮助改进 Crewden','Help improve Crewden')}
    </label>
    {receiver&&<button type="button" className="usage-about" aria-expanded={open} onClick={()=>setOpen(!open)}>
      {open?text('收起','Close'):text('了解详情','Learn more')}
    </button>}
    {includeTeam&&<div className="usage-notice">
      {personalOnly
        ?text('尚未包含团队汇总。重新开启会分享成员人数等匿名汇总，不含名单，也不会替成员开启个人统计。','Crew totals are off. Turning this off and back on will include anonymous member counts, without names or opting anyone else in.')
        :text('也会分享你创建的团队的成员人数等匿名汇总，不含名单，也不会替成员开启个人统计。','Includes anonymous totals such as member counts for your own crew. No member list or opt-in on anyone else’s behalf.')}
    </div>}
    {mismatch&&(owner||hasAccount)&&<div className="usage-notice">
      {text('接收方不同，开启时只分享这台电脑的使用情况。','Recipients differ. Turning this on only covers this computer.')}
      {hasAccount&&text('关闭时会一并撤回当前账号的授权。','Turning it off also withdraws consent for this account.')}
    </div>}
    {open&&receiver&&<div className="usage-disclosure">
      {local&&text('这台电脑上的所有团队共用此选择。分享加入和活跃的团队数、切换次数、前台活跃时长和反馈。','Applies across crews on this computer. Shares joined and active crew counts, switches, foreground time and feedback. ')}
      {text('分享使用次数、时长、功能类别和运行结果，不含聊天、文件内容或密钥。','Shares usage counts, duration, feature categories and outcomes, excluding chats, file contents and credentials. ')}
      {includeTeam&&text('团队汇总还包括邀请、待审批人数、助手和节点数。活跃人数只统计已同意的成员。','Crew totals also include invitations, pending requests, assistants and nodes. Only consenting members count toward activity.')}
      <div>{text('接收方：','Recipient: ')}{receiver}</div>
      {mismatch&&hasAccount&&<div>{text('当前账号接收方：','Account recipient: ')}{consent?.receiver}</div>}
      {text('保留 90 天。关闭会清除待发送数据，已发送的数据到期删除。','Kept for 90 days. Turning off clears pending data. Received data expires at the end of the retention period.')}
    </div>}
  </div>;
}

export function UsageConsentCard(){
  useTranslation();
  const state=useChoice();
  const {scope,user,consent,installation,checked,pending,loadError,available,retryValue}=state;
  const [feedback,setFeedback]=useState(false);
  useEffect(()=>setFeedback(false),[scope,checked]);
  return <section className="settings-card settings-section usage-consent" aria-label={text('隐私与使用统计','Privacy and usage data')}>
    <header><h2>{text('隐私与使用统计','Privacy and usage data')}</h2></header>
    <div className="settings-section-content">
      <Choice key={state.key} state={state} checked={checked} disabled={!available||pending} onChange={state.save}/>
      {pending?<p role="status">{text('正在保存…','Saving…')}</p>:
       loadError?<p role="alert">{text('暂时无法读取统计设置。你可以照常使用。','Cannot load settings. You can keep working.')} <button type="button" className="settings-link" onClick={state.refetch}>{text('重试','Retry')}</button></p>:
       retryValue!==null?<p role="alert">
         {retryValue?text('未能确认全部设置已保存。','Could not confirm all settings were saved.'):
           installation.paused?text('当前页面已暂停采集。尚未确认这台电脑已关闭统计，请重试。','Collection is paused on this page. Withdrawal on this computer is unconfirmed. Please retry.'):
           text('此客户端已暂停发送，但关闭设置未确认保存。','Reporting is paused here. Withdrawal is unconfirmed.')}
         <button type="button" className="settings-link" disabled={!available} onClick={()=>state.save(retryValue)}>{text('重试','Retry')}</button>
       </p>:!state.receiver&&consent?<p className="usage-note">{text('尚未配置统计接收方，使用统计保持关闭。','No recipient configured. Reporting stays off.')}</p>:
       state.success&&<p role="status">{checked?text('已开启','Enabled'):text('已关闭','Disabled')}</p>}
      {checked&&retryValue===null&&<div className="usage-feedback"><span>{text('这款产品对你有帮助吗？','Has Crewden been helpful?')}</span>{feedback?<span role="status">{text('谢谢反馈','Thank you')}</span>:<>{(['feedback_helpful','feedback_problem'] as const).map(kind=>
        <button key={kind} type="button" className="im-btn im-btn-muted" onClick={()=>{
          if(installation.accepted)installation.report(kind);else if(consent)void reportUsage(scope,consent,kind);
          setFeedback(true);
        }}>{kind==='feedback_helpful'?text('有帮助','Helpful'):text('遇到问题','Had a problem')}</button>)}</>}</div>}
      {isTeamAdmin(user)&&consent?.summary_available===true&&<Link className="settings-link" to="/settings/usage">{text('产品使用统计 →','Product usage statistics →')}</Link>}
    </div>
  </section>;
}

/** A preselection stays a draft until the visible action is submitted. */
export function useOnboardingUsage(creating:boolean, desktopStep=false, busy=false) {
  const desktop=isDesktopClient();
  const state=useChoice(creating||desktopStep);
  const {key,installation,preference,local,available,hasAccount,paused,pending,retryValue}=state;
  const [declined,setDeclined]=useState<string>();
  const [submitted,setSubmitted]=useState<string>();
  const visible=available&&!hasAccount&&!paused&&!pending&&retryValue===null&&submitted!==key&&
    (desktop?local&&(creating||desktopStep)&&preference?.decision==='undecided':creating);
  const sharing=declined!==key;
  const choice=visible&&<Choice key={key} state={state} checked={sharing} disabled={busy} onboarding
    onChange={value=>setDeclined(value?undefined:key)}/>;
  function confirm(){
    if(!visible||(!local&&!sharing))return;
    setSubmitted(key);
    return state.save(sharing);
  }
  function milestone(kind:'model_ready'|'assistant_ready'){
    const saving=confirm();
    return ()=>{
      if(saving)void saving.then(saved=>{if(saved)installation.report(kind,saved);});
      else if(installation.accepted)installation.report(kind);
    };
  }
  return {choice,confirm,milestone};
}
