import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { UsageMetric } from '@nano/product-contracts/im-usage-http';
import { getCurrentLanguage, useTranslation } from '../../i18n';
import { isTeamAdmin, useAuthStore } from '../auth/auth-store';
import { getUsageSummary, usageScope } from './usage-api';
import './usage.css';

/** Show observed cohorts and execution metrics without presenting samples as the whole user base. */
export function UsagePage(){
  useTranslation();const zh=getCurrentLanguage()==='zh';const text=(a:string,b:string)=>zh?a:b;
  const user=useAuthStore(s=>s.user);const admin=isTeamAdmin(user);
  const [days,setDays]=useState('30');const [channel,setChannel]=useState('');const [version,setVersion]=useState('');const [platform,setPlatform]=useState('');
  const query=useQuery({queryKey:['usage-summary',usageScope(user?.id??''),days,channel,version,platform],enabled:admin,retry:false,
    queryFn:({signal})=>getUsageSummary({days,...(channel?{channel}:{}),...(version?{version}:{}),...(platform?{platform}:{})},signal)});
  const data=query.data;
  const n=(value:number|undefined)=>value===undefined?'—':new Intl.NumberFormat(zh?'zh-CN':'en-US').format(value);
  const metric=(name:UsageMetric)=>data?.metrics[name];
  const tile=(title:string,value:string,note:string)=><div className="usage-metric"><span>{title}</span><strong>{value}</strong><small>{note}</small></div>;
  const table=(rows:[string,string][],heading=text('项目','Metric'))=><table><thead><tr><th>{heading}</th><th>{text('数量','Count')}</th></tr></thead><tbody>{rows.map(([label,value])=><tr key={label}><td>{label}</td><td>{value}</td></tr>)}</tbody></table>;
  const average=(total:UsageMetric,samples:UsageMetric)=>metric(samples)?`${((metric(total)??0)/metric(samples)!/1000).toFixed(1)} s`:'—';
  return <main className="usage-page"><Link to="/settings/account">{text('← 账号设置','← Account settings')}</Link><h1>{text('产品使用统计','Product usage statistics')}</h1>
    {!admin?<p role="alert">{text('仅管理员可以查看产品使用统计。','Only administrators can view product statistics.')}</p>:<>
      <p>{text('仅代表同意后成功上报的使用，不代表全部用户。日期按 UTC 统计；— 表示未观测。平台和版本来自活动客户端或执行节点。','Only usage reported after consent is represented, not all users. Dates use UTC; — means unobserved. Platform and version identify the active client or execution node.')}</p>
      <div className="usage-filters"><label>{text('时间范围','Period')}<select value={days} onChange={e=>setDays(e.target.value)}><option value="30">{text('最近 30 天','Last 30 days')}</option><option value="90">{text('最近 90 天','Last 90 days')}</option></select></label>
      {([[text('发行渠道','Channel'),channel,setChannel,data?.dimensions.channels??[]],[text('版本','Version'),version,setVersion,data?.dimensions.versions??[]],[text('平台','Platform'),platform,setPlatform,data?.dimensions.platforms??[]]] as const).map(([label,value,set,options])=><label key={label}>{label}<select value={value} onChange={e=>set(e.target.value)}><option value="">{text('全部','All')}</option>{[...new Set([...options,...(value?[value]:[])])].map(o=><option key={o} value={o}>{o}</option>)}</select></label>)}
      </div>
      {query.isPending&&<p role="status">{text('正在读取统计…','Loading statistics…')}</p>}
      {query.isError?<section className="usage-section" role="alert"><h2>{text('暂时无法读取统计','Statistics are unavailable')}</h2><p>{text('这不影响正常使用。稍后重试即可。','This does not affect normal use. Please retry later.')}</p><button className="im-btn im-btn-muted" onClick={()=>void query.refetch()}>{text('重试','Retry')}</button></section>:data&&<>
        {!data.subjects&&!data.downloads?<section className="usage-section"><h2>{text('还没有可展示的统计','No statistics yet')}</h2><p>{text('用户明确同意并成功上报后，这里会开始显示数据。未上报不代表未使用。','Data appears after users consent and reporting succeeds. No report does not mean no use.')}</p></section>:<>
          <section className="usage-section"><h2>{text('用起来了吗','Getting started')}</h2><div className="usage-metrics">{tile(text('安装包下载请求','Installer requests'),n(data.downloads),text('含重复请求，不等于人数','Includes repeats; not a people count'))}{tile(text('观测设备','Observed devices'),n(data.devices),text('同意后观测，非真人去重','Observed after consent; not unique people'))}{tile(text('观测主体','Observed subjects'),n(data.subjects),text('当前服务器账号，跨服务不归并','Server accounts, not merged across servers'))}</div>
          {table([['consent_started',text('同意统计','Consented')],['assistant_ready',text('助手就绪','Assistant ready')],['request_started',text('首次发起请求','First request')],['first_success',text('首次成功使用','First observed success')]].map(([key,label])=>[label,n(metric(key as UsageMetric))]),text('同意后的使用里程碑（账号数）','Usage milestones after consent (accounts)'))}
          <p className="usage-footnote">{text('各项独立计数。仅统计同意后发生的行为，不回溯之前的设置。','Counts are independent. Earlier setup steps are not backfilled.')}</p></section>
          <section className="usage-section"><h2>{text('留下来了吗','Returning to the product')}</h2><div className="usage-metrics">{tile(text('日活跃主体','Daily active subjects'),n(data.active_subjects),text('有前台用户活动','Foreground user activity'))}{tile(text('周活跃主体','Weekly active subjects'),n(data.weekly_active),text('不含仅后台执行','Excludes background-only execution'))}{tile(text('前台活跃分钟','Foreground active minutes'),n(metric('active_minutes')),text('按活动时间桶去重','Deduplicated activity time buckets'))}</div>
          {table(data.retention.map(r=>[text(`第 ${r.day} 日留存`,`Day ${r.day} retention`),r.eligible?`${(100*r.retained/r.eligible).toFixed(0)}% · ${n(r.retained)} / ${n(r.eligible)}`:text('— 观察时间不足','— Not yet mature')]),text('留存（仅成熟样本）','Retention (mature cohorts only)'))}
          {table([[text('单人团队活跃账号','Active solo accounts'),n(data.modes.personal)],[text('协作团队活跃账号','Active collaborative accounts'),n(data.modes.team)],[text('多设备主体','Multi-device subjects'),n(data.multi_device_subjects)]])}
          <p className="usage-footnote">{text('模式可以重叠，不表示跨服务器的真人转化。','Modes may overlap; these are not cross-server person conversions.')}</p></section>
          <section className="usage-section"><h2>{text('该改哪里','Where to improve')}</h2><div className="usage-columns"><div>{table([[text('人的请求','Human requests'),n(metric('requests'))],[text('助手执行完成','Completed execution turns'),n(metric('runs_completed'))],[text('助手执行失败','Failed execution turns'),n(metric('runs_failed'))],[text('用户取消','Cancelled turns'),n(metric('runs_cancelled'))],[text('子 Agent 执行','Worker executions'),n(metric('worker_runs'))],[text('平均首次响应','Mean first response'),average('first_response_ms','first_response_samples')],[text('平均执行时长','Mean execution duration'),average('duration_ms','duration_samples')]])}</div><div>{table([[text('当前普通 Agent','Current agents'),n(metric('agents_current'))],[text('当前个人助手','Current personal assistants'),n(metric('pa_current'))],[text('新建 Agent','Agents created'),n(metric('agents_created'))],[text('Agent 活跃天数','Agent active days'),n(metric('agents_used'))],[text('有帮助反馈','Helpful feedback'),n(metric('feedback_helpful'))],[text('问题反馈','Problem feedback'),n(metric('feedback_problem'))]])}</div></div>
          {table([[text('同意后成功配置模型的账号','Accounts configuring a model after consent'),n(metric('model_ready'))]])}
          <div className="usage-columns"><div>{table((['files','browser','schedule','memory','skills','delegation','other'] as const).map((key,i)=>[[text('文件','Files'),text('浏览器','Browser'),text('定时任务','Schedules'),text('记忆','Memory'),text('技能','Skills'),text('委派','Delegation'),text('其他','Other')][i],n(metric(key))]),text('助手使用的能力','Capabilities used by assistants'))}</div><div>{table((['api','subscription','openai','anthropic','google','custom','dsh','codex','claude','antigravity'] as const).map(key=>[key,n(metric(key))]),text('接入与执行方式','Providers and runtimes'))}</div></div>
          {table([[text('网络异常','Network failures'),n(metric('error_network'))],[text('认证异常','Authentication failures'),n(metric('error_auth'))],[text('额度或限流','Quota or rate limits'),n(metric('error_limit'))],[text('其他运行异常','Other failures'),n(metric('error_other'))]])}
          <p className="usage-footnote">{text('自动调用不等于用户主动偏好；执行完成不等于满意。人的请求、助手轮次与子执行分别统计，不相加。','Automatic calls are not explicit preferences; completion is not satisfaction. Human requests, execution turns and worker executions are separate measures.')}</p></section>
        </>}
      </>}
    </>}
  </main>;
}
