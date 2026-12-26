import {setDesktopBootContextForTest} from '../../desktop/desktop-context';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { withMemoryRouter, createTestQueryClient } from '../../test/query-providers';
import { useAuthStore } from '../auth/auth-store';
import { setLanguage } from '../../i18n';
import { UsageConsentCard, useUsageActivity, useOnboardingUsage } from './usage-consent';
import { startActiveUsageReporter, getUsageConsent, reportUsage, pauseUsage, usageScope } from './usage-api';

const state = {enabled:false,available:true,receiver:'https://stats.example.test/im/v1/usage/ingest',policy_version:'1',retention_days:90,scope:'current_server_account',generation:'',suspended:false};
let consent = {...state};
let rejectSave = false;
const fetchMock=vi.fn();
beforeEach(()=>{ localStorage.clear();setLanguage('zh');consent={...state};rejectSave=false;
  useAuthStore.getState().setSession({access_token:'test',user:{id:'usage-user',username:'alex',display_name:'Alex',owner_id:'usage-user',locale:'zh',default_entry_node_id:null,created_at:'2026-12-11T00:00:00Z',membership_status:'active',team_role:'owner',is_company_admin:true,owned_node_ids:[]}});
  fetchMock.mockReset();globalThis.fetch=fetchMock;
  fetchMock.mockImplementation(async (url,init)=>{
    if(String(url).endsWith('/usage/consent')){
      if(init?.method==='PATCH'){
        if(rejectSave)return Response.json({detail:'unavailable'},{status:503});
        const {enabled}=JSON.parse(init.body);
        consent={...consent,enabled,generation:enabled?'new-generation':''};
        if('team_enabled' in consent)Object.assign(consent,{team_enabled:enabled});
      }
      return Response.json(consent);
    }
    return Response.json({status:'ok'});
  });
});
afterEach(()=>vi.useRealTimers());
function Host(){useUsageActivity();return <><UsageConsentCard/><button>继续</button></>}
it('does not create an identity or collect until explicit consent; skipping stays available',async()=>{
  render(withMemoryRouter(createTestQueryClient(),<Host/>));
  await screen.findByRole('checkbox',{name:'帮助改进 Crewden'});
  expect(screen.getByRole('checkbox')).not.toBeChecked();
  await waitFor(()=>expect(screen.getByRole('checkbox')).toBeEnabled());
  fireEvent.pointerDown(document);fireEvent.click(screen.getByRole('button',{name:'继续'}));
  expect(fetchMock.mock.calls.some(([url])=>String(url).endsWith('/usage/activity'))).toBe(false);
  expect(Object.keys(localStorage).some(k=>k.includes('usage-device'))).toBe(false);
  fireEvent.click(screen.getByRole('checkbox'));
  await waitFor(()=>expect(screen.getByRole('checkbox')).toBeChecked());
  expect(fetchMock.mock.calls.some(([,init])=>init?.method==='PATCH'&&JSON.parse(init.body).enabled)).toBe(true);
});
it('pauses immediately on withdrawal and never reports save success after a failure',async()=>{
  consent={...state,enabled:true,generation:'old'};
  render(withMemoryRouter(createTestQueryClient(),<Host/>));
  await waitFor(()=>expect(screen.getByRole('checkbox')).toBeChecked());
  rejectSave=true;fireEvent.click(screen.getByRole('checkbox'));
  await screen.findByText(/此客户端已暂停发送，但关闭设置未确认保存/);
  expect(screen.getByRole('checkbox')).not.toBeChecked();
  expect(screen.getByRole('button',{name:'继续'})).toBeEnabled();
  rejectSave=false;fireEvent.click(screen.getByRole('button',{name:'重试'}));
  await screen.findByText('已关闭');
});
it('only reports recent visible activity, caps rate and does not add sleep time',()=>{
  vi.useFakeTimers();let visible=true;vi.spyOn(document,'visibilityState','get').mockImplementation(()=>visible?'visible':'hidden');
  const report=vi.fn();const stop=startActiveUsageReporter(report);
  act(()=>vi.advanceTimersByTime(90_000));expect(report).not.toHaveBeenCalled();
  fireEvent.pointerDown(document);act(()=>vi.advanceTimersByTime(15_000));expect(report).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(document);act(()=>vi.advanceTimersByTime(15_000));expect(report).toHaveBeenCalledTimes(1);
  visible=false;act(()=>vi.advanceTimersByTime(120_000));expect(report).toHaveBeenCalledTimes(1);
  visible=true;act(()=>vi.advanceTimersByTime(120_000));expect(report).toHaveBeenCalledTimes(1);
  stop();vi.restoreAllMocks();
});

it('ignores telemetry authentication failures without refreshing or clearing the session',async()=>{
  fetchMock.mockResolvedValue(Response.json({detail:'unauthorized'},{status:401}));
  await expect(getUsageConsent()).rejects.toThrow();
  const scope=usageScope('usage-user');pauseUsage(scope,false);
  await reportUsage(scope,{...state,enabled:true,generation:'current',policy_version:'1',retention_days:90,scope:'current_server_account'},'active');
  expect(useAuthStore.getState().accessToken).toBe('test');
  expect(fetchMock.mock.calls.some(([url])=>String(url).includes('/auth/refresh'))).toBe(false);
});

it('keeps a pending withdrawal visible after remount instead of implying the server is off',async()=>{
  consent={...state,enabled:true,generation:'still-on'};
  pauseUsage(usageScope('usage-user'),true);
  render(withMemoryRouter(createTestQueryClient(),<Host/>));
  await screen.findByText(/此客户端已暂停发送，但关闭设置未确认保存/);
  expect(screen.getByRole('checkbox')).not.toBeChecked();
});

it('reports consented activity on LAN HTTP where randomUUID is unavailable',async()=>{
 const saved=crypto.randomUUID;Object.defineProperty(crypto,'randomUUID',{configurable:true,value:undefined});
 try{pauseUsage(usageScope('usage-user'),false);await reportUsage(usageScope('usage-user'),{...state,enabled:true,generation:'lan-generation',policy_version:'1',retention_days:90,scope:'current_server_account'},'active');
 expect(fetchMock.mock.calls.some(([url])=>String(url).endsWith('/usage/activity'))).toBe(true);
 }finally{Object.defineProperty(crypto,'randomUUID',{configurable:true,value:saved});}
});

function Creation() {
  const usage = useOnboardingUsage(true);
  return <>{usage.choice}<button onClick={usage.confirm}>创建个人助手</button></>;
}

it('keeps the onboarding selection as a draft until assistant creation', async () => {
  pauseUsage(usageScope('usage-user'), false);
  render(withMemoryRouter(createTestQueryClient(), <Creation/>));
  const choice = await screen.findByRole('checkbox', {name: '帮助改进 Crewden'});
  expect(choice).toBeChecked();
  fireEvent.click(screen.getByText('了解详情'));
  expect(screen.getByText(/stats.example.test/)).toBeVisible();
  fireEvent.click(choice);
  fireEvent.click(screen.getByText('创建个人助手'));
  const patches = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'PATCH');
  expect(patches()).toHaveLength(0);
  fireEvent.click(choice);
  expect(patches()).toHaveLength(0);
  fireEvent.click(screen.getByText('创建个人助手'));
  await waitFor(() => expect(patches()).toHaveLength(1));
  expect(JSON.parse(patches()[0][1].body)).toMatchObject({enabled:true,receiver:state.receiver});
});


const preferencePath = '/desktop/v1/usage/preference';
const installation = {available:true, receiver:'https://app.example.test/im/v1/usage/ingest', decision:'undecided', suspended:false};
function desktop(solo=false) {
  setDesktopBootContextForTest({imOrigin:'https://team.example', contextEpoch:7, platform:'win32-x64', workspaceMode:solo?'solo':'remote'});
  const server = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (url, init) => {
    if (url === preferencePath) {
      if (init.method === 'POST') {
        const {enabled} = JSON.parse(init.body);
        return Response.json({...installation, decision: enabled ? 'accepted' : 'declined', suspended:rejectSave});
      }
      return Response.json(installation);
    }
    return server(url, init);
  });
}
afterEach(()=>setDesktopBootContextForTest(undefined));

it.each([true,false])('stores the submitted desktop draft (%s) once without authorizing the current IM',async enabled=>{
  desktop();
  const cache=createTestQueryClient();
  const view=render(withMemoryRouter(cache,<Creation/>));
  const checkbox=await screen.findByRole('checkbox');
  expect(checkbox).toBeChecked();
  fireEvent.click(screen.getByText('了解详情'));
  expect(screen.getByText(/app.example.test/)).toBeVisible();
  if(!enabled)fireEvent.click(checkbox);
  const posts=()=>fetchMock.mock.calls.filter(([,init])=>init?.method==='POST');
  expect(posts()).toHaveLength(0);
  fireEvent.click(screen.getByText('创建个人助手'));
  await waitFor(()=>expect(posts()).toHaveLength(1));
  expect(posts()[0][0]).toBe(preferencePath);
  expect(JSON.parse(posts()[0][1].body)).toEqual({enabled,receiver:installation.receiver,context_epoch:7});
  expect(fetchMock.mock.calls.some(([,init])=>init?.method==='PATCH')).toBe(false);
  view.unmount();
  render(withMemoryRouter(cache,<Creation/>));
  expect(screen.queryByRole('checkbox')).toBeNull();
});

it('shows the owner notice before a single selection and retries an incomplete desktop save',async()=>{
  desktop(true);
  Object.assign(consent,{receiver:installation.receiver,team_enabled:false,team_suspended:false});
  render(withMemoryRouter(createTestQueryClient(),<UsageConsentCard/>));
  await waitFor(()=>expect(screen.getByRole('checkbox')).toBeEnabled());
  const box=screen.getByRole('checkbox',{name:'帮助改进 Crewden'});
  expect(screen.getAllByRole('checkbox')).toHaveLength(1);
  expect(screen.getByText(/成员人数.*不含名单.*不会替成员/)).toBeVisible();
  expect(screen.queryByText(/90 天/)).toBeNull();
  fireEvent.click(screen.getByText('了解详情'));
  expect(screen.getByText(/90 天/)).toBeVisible();
  const save=fetchMock.getMockImplementation()!;
  let failIm=true;
  fetchMock.mockImplementation((url,init)=>failIm&&init?.method==='PATCH'?Promise.resolve(Response.json({},{status:503})):save(url,init));
  fireEvent.click(box);
  await screen.findByRole('alert');
  expect(screen.queryByText('已开启')).toBeNull();
  failIm=false;
  fireEvent.click(screen.getByText('重试'));
  await screen.findByText('已开启');
  expect(box).toBeChecked();
  const patches=fetchMock.mock.calls.filter(([,init])=>init?.method==='PATCH');
  expect(patches).toHaveLength(2);
  expect(JSON.parse(patches[1][1].body)).toEqual({enabled:true,receiver:installation.receiver,policy_version:'1'});
  expect(patches[1][1].headers.get('x-crewden-usage-installation')).toBe('1');
  expect(consent).toMatchObject({enabled:true,team_enabled:true});
  fireEvent.click(box);
  await screen.findByText('已关闭');
  expect(consent).toMatchObject({enabled:false,team_enabled:false});
});

it('never expands a prior personal grant by rendering or by onboarding',async()=>{
  Object.assign(consent,{enabled:true,team_enabled:false});
  render(withMemoryRouter(createTestQueryClient(),<><UsageConsentCard/><Creation/></>));
  await waitFor(()=>expect(screen.getByRole('checkbox')).toBeChecked());
  expect(screen.getByText(/尚未包含团队/)).toBeVisible();
  fireEvent.click(screen.getByText('创建个人助手'));
  expect(fetchMock.mock.calls.some(([,init])=>init?.method==='PATCH')).toBe(false);
});

it('does not offer team reporting to an invited administrator and gates summary link on summary_available',async()=>{
  useAuthStore.setState({user:{...useAuthStore.getState().user!,team_role:'admin'}});
  Object.assign(consent,{summary_available:false});
  const view=render(withMemoryRouter(createTestQueryClient(),<UsageConsentCard/>));
  await waitFor(()=>expect(screen.getByRole('checkbox')).toBeEnabled());
  expect(screen.queryByText(/成员人数/)).toBeNull();
  expect(screen.queryByText(/产品使用统计/)).toBeNull();
  view.unmount();

  Object.assign(consent,{summary_available:true});
  render(withMemoryRouter(createTestQueryClient(),<UsageConsentCard/>));
  await waitFor(()=>expect(screen.getByRole('checkbox')).toBeEnabled());
  expect(screen.getByText(/产品使用统计/)).toBeVisible();
});

it('limits a mismatched owner receiver to this installation',async()=>{
  desktop();
  Object.assign(consent,{team_enabled:false});
  render(withMemoryRouter(createTestQueryClient(),<Creation/>));
  expect(await screen.findByText(/接收方不同/)).toBeVisible();
  fireEvent.click(screen.getByText('创建个人助手'));
  await waitFor(()=>expect(fetchMock.mock.calls.some(([url,init])=>url===preferencePath&&init.method==='POST')).toBe(true));
  expect(fetchMock.mock.calls.some(([,init])=>init?.method==='PATCH')).toBe(false);
});

it('only reports to the host after acceptance, with the current session and epoch',async()=>{
  desktop();
  render(withMemoryRouter(createTestQueryClient(),<Host/>));
  await waitFor(()=>expect(screen.getByRole('checkbox')).toBeEnabled());
  const box=screen.getByRole('checkbox',{name:'帮助改进 Crewden'});
  const events=()=>fetchMock.mock.calls.filter(([url])=>url==='/desktop/v1/usage/event').map(([,init])=>{
    expect(init.headers.get('Authorization')).toBe('Bearer test');
    return JSON.parse(init.body);
  });
  expect(events()).toEqual([]);
  fireEvent.click(box);
  await screen.findByText('已开启');
  fireEvent.click(screen.getByText('有帮助'));
  await waitFor(()=>expect(events()).toEqual([{kind:'entered',context_epoch:7},{kind:'feedback_helpful',context_epoch:7}]));
  fireEvent.click(box);
  await screen.findByText('已关闭');
  expect(screen.queryByText('遇到问题')).toBeNull();
  expect(fetchMock.mock.calls.some(([url])=>String(url).endsWith('/usage/activity'))).toBe(false);
});

it('retains independent withdrawal for a previous account grant on desktop',async()=>{
  desktop();
  consent={...state,enabled:true,generation:'prior'};
  render(withMemoryRouter(createTestQueryClient(),<UsageConsentCard/>));
  await waitFor(()=>expect(screen.getByRole('checkbox')).toBeChecked());
  const account=screen.getByRole('checkbox',{name:'帮助改进 Crewden'});
  fireEvent.click(account);
  await screen.findByText('已关闭');
  expect(account).not.toBeChecked();
  expect(fetchMock.mock.calls.some(([,init])=>init?.method==='PATCH'&&!JSON.parse(init.body).enabled)).toBe(true);
});

it('keeps installation events paused across a failed host withdrawal, refetch and remount',async()=>{
  desktop(true);
  pauseUsage(usageScope('usage-user'),false);
  Object.assign(consent,{receiver:installation.receiver,team_enabled:true,team_suspended:false,enabled:true});
  const server=fetchMock.getMockImplementation()!;
  let disconnected=true;
  fetchMock.mockImplementation((url,init)=>{
    if(url===preferencePath&&disconnected){
      if(init.method==='POST')return Promise.reject(Error('disconnected'));
      return Promise.resolve(Response.json({...installation,decision:'accepted'}));
    }
    return server(url,init);
  });
  const events=()=>fetchMock.mock.calls.filter(([url])=>url==='/desktop/v1/usage/event');
  const view=render(withMemoryRouter(createTestQueryClient(),<Host/>));
  await waitFor(()=>expect(events()).toHaveLength(1));
  fireEvent.click(screen.getByRole('checkbox'));
  await screen.findByText(/尚未确认这台电脑已关闭/);
  expect(consent).toMatchObject({enabled:false,team_enabled:false});
  view.unmount();
  render(withMemoryRouter(createTestQueryClient(),<Host/>));
  await screen.findByText(/尚未确认这台电脑已关闭/);
  expect(screen.getByRole('checkbox')).not.toBeChecked();
  expect(events()).toHaveLength(1);
  disconnected=false;
  fireEvent.click(screen.getByText('重试'));
  await screen.findByText('已关闭');
  expect(events()).toHaveLength(1);
  fireEvent.click(screen.getByRole('checkbox'));
  await waitFor(()=>expect(events()).toHaveLength(2));
});

it.each([true,false])('reports the installation milestone only after the same action confirms consent (%s)',async enabled=>{
  desktop(true);
  Object.assign(consent,{receiver:installation.receiver,team_enabled:false,team_suspended:false});
  function Connect(){
    const usage=useOnboardingUsage(false,true);
    return <>{usage.choice}<button onClick={()=>usage.milestone('model_ready')()}>验证并继续</button></>;
  }
  const cache=createTestQueryClient();
  render(withMemoryRouter(cache,<Connect/>));
  const checkbox=await screen.findByRole('checkbox');
  if(!enabled)fireEvent.click(checkbox);
  const events=()=>fetchMock.mock.calls.filter(([url])=>url==='/desktop/v1/usage/event').map(([,init])=>JSON.parse(init.body));
  expect(events()).toEqual([]);
  fireEvent.click(screen.getByText('验证并继续'));
  await waitFor(()=>expect(cache.isMutating()).toBe(0));
  expect(events()).toEqual(enabled?[{kind:'model_ready',context_epoch:7}]:[]);
});
