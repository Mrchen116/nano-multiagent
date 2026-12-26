import { render,screen } from '@testing-library/react';
import { beforeEach,expect,it,vi } from 'vitest';
import { createTestQueryClient,withMemoryRouter } from '../../test/query-providers';
import { setLanguage } from '../../i18n';
import { useAuthStore } from '../auth/auth-store';
import { UsagePage } from './usage-page';

const fetchMock=vi.fn();
const CONSENT_ENABLED={enabled:false,available:true,receiver:'https://stats.example.test/im/v1/usage/ingest',policy_version:'1',retention_days:90,scope:'current_server_account',generation:'',suspended:false,summary_available:true};

function mockConsentAndSummary(summaryResponse:()=>Response, summaryAvailable=true){
  fetchMock.mockImplementation(async (url)=>{
    if(String(url).endsWith('/usage/consent'))return Response.json({...CONSENT_ENABLED,summary_available:summaryAvailable});
    return summaryResponse();
  });
}

beforeEach(()=>{setLanguage('zh');fetchMock.mockReset();globalThis.fetch=fetchMock;useAuthStore.getState().setSession({access_token:'t',user:{id:'u',username:'u',display_name:'U',owner_id:'u',locale:'zh',default_entry_node_id:null,created_at:'2026-12-11',owned_node_ids:[],membership_status:'active',team_role:'owner',is_company_admin:true}});});
it('does not request privileged statistics for a member',()=>{
  useAuthStore.getState().replaceUser({...useAuthStore.getState().user!,team_role:'member',is_company_admin:false});
  render(withMemoryRouter(createTestQueryClient(),<UsagePage/>));
  expect(screen.getByText('仅管理员可以查看产品使用统计。')).toBeInTheDocument();expect(fetchMock).not.toHaveBeenCalled();
});
it('shows a clear notice and skips summary fetch when the server has not enabled centralized telemetry ingest',async()=>{
  mockConsentAndSummary(()=>Response.json({detail:'should not be called'},{status:503}),false);
  render(withMemoryRouter(createTestQueryClient(),<UsagePage/>));
  await screen.findByTestId('usage-summary-unavailable');
  expect(fetchMock.mock.calls.some(([url])=>String(url).includes('/usage/summary'))).toBe(false);
});
it('shows an error alert with retry when checking statistics availability fails',async()=>{
  fetchMock.mockResolvedValue(Response.json({detail:'service unavailable'},{status:503}));
  render(withMemoryRouter(createTestQueryClient(),<UsagePage/>));
  const alert=await screen.findByTestId('usage-consent-error');
  expect(alert).toHaveTextContent('暂时无法检查统计服务状态');
  expect(screen.queryByText('正在读取统计…')).not.toBeInTheDocument();
  expect(screen.getByRole('button',{name:'重试'})).toBeInTheDocument();
});
it('shows an unavailable state instead of fabricating zero data',async()=>{
  mockConsentAndSummary(()=>Response.json({detail:'statistics unavailable'},{status:503}),true);
  render(withMemoryRouter(createTestQueryClient(),<UsagePage/>));
  await screen.findByText('暂时无法读取统计');expect(screen.queryByText('还没有可展示的统计')).not.toBeInTheDocument();
});
it('distinguishes immature cohorts from zero retention and names observed counts',async()=>{
  mockConsentAndSummary(()=>Response.json({days:30,subjects:4,devices:5,active_subjects:2,weekly_active:3,downloads:12,
    metrics:{consent_started:4,model_ready:3},retention:[{day:1,eligible:3,retained:0},{day:7,eligible:0,retained:0}],daily:[],
    dimensions:{channels:[],versions:[],platforms:[]},modes:{personal:3,team:1},multi_device_subjects:1,generated_at:'2026-12-11T00:00:00Z'}));
  render(withMemoryRouter(createTestQueryClient(),<UsagePage/>));
  await screen.findByText('观测设备');
  const milestones=screen.getByText('同意后的使用里程碑（主体数）').closest('table')!;
  expect(milestones).not.toHaveTextContent('配置模型');
  expect(screen.getByText('同意后成功配置模型的主体').closest('tr')).toHaveTextContent('3');
  expect(screen.getByText('0% · 0 / 3')).toBeInTheDocument();expect(screen.getByText('— 观察时间不足')).toBeInTheDocument();
});
it('counts only initially solo crews for conversion and separates installations from accounts',async()=>{
  mockConsentAndSummary(()=>Response.json({days:30,subjects:0,devices:0,active_subjects:0,weekly_active:0,downloads:0,
    metrics:{},retention:[],daily:[],dimensions:{channels:[],versions:[],platforms:[]},modes:{personal:0,team:0},multi_device_subjects:0,generated_at:'2026-12-11T00:00:00Z',
    installations:[{current:1,cumulative:2,active_7d:1,uses_local:true,switches:4,active_minutes:10,feedback_helpful:0,feedback_problem:0,model_ready:1,assistant_ready:1}],
    teams:[[1,1],[1,3],[4,10]].map(([initial,peak])=>({initial,peak,members:initial,pending:0,new_members:0,invites:0,invite_joins:0,agents:1,nodes:1,dau:0,wau:0})),
  }));
  render(withMemoryRouter(createTestQueryClient(),<UsagePage/>));
  await screen.findByText('每台电脑加入了多少个团队');
  expect(screen.getByText('1 个团队').closest('tr')).toHaveTextContent('1 / 0 / 1');
  expect(screen.getByText('达到 3 人').closest('tr')).toHaveTextContent('1 / 2 · 50.0%');
  expect(screen.getByText('达到 10 人').closest('tr')).toHaveTextContent('0 / 2 · 0.0%');
  expect(screen.queryByText('还没有可展示的统计')).toBeNull();
});
