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
  useAuthStore.getState().setSession({access_token:'test',user:{id:'usage-user',username:'alex',display_name:'Alex',owner_id:'usage-user',locale:'zh',default_entry_node_id:null,created_at:'2026-12-11T00:00:00Z',membership_status:'active',is_company_admin:true,owned_node_ids:[]}});
  fetchMock.mockReset();globalThis.fetch=fetchMock;
  fetchMock.mockImplementation(async (url,init)=>{
    if(String(url).endsWith('/usage/consent')){
      if(init?.method==='PATCH'){
        if(rejectSave)return Response.json({detail:'unavailable'},{status:503});
        consent={...consent,enabled:JSON.parse(init.body).enabled,generation:'new-generation'};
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
  return <>{usage.choice}<button onClick={usage.confirm}>{usage.sharing ? '同意分享并创建' : '创建个人助手'}</button></>;
}

it('keeps the onboarding selection as a draft until explicit confirmation', async () => {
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
  fireEvent.click(screen.getByText('同意分享并创建'));
  await waitFor(() => expect(patches()).toHaveLength(1));
  expect(JSON.parse(patches()[0][1].body)).toMatchObject({enabled:true,receiver:state.receiver});
});
