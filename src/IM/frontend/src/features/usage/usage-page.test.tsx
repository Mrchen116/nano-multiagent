import { render,screen } from '@testing-library/react';
import { beforeEach,expect,it,vi } from 'vitest';
import { createTestQueryClient,withMemoryRouter } from '../../test/query-providers';
import { setLanguage } from '../../i18n';
import { useAuthStore } from '../auth/auth-store';
import { UsagePage } from './usage-page';
const fetchMock=vi.fn();
beforeEach(()=>{setLanguage('zh');fetchMock.mockReset();globalThis.fetch=fetchMock;useAuthStore.getState().setSession({access_token:'t',user:{id:'u',username:'u',display_name:'U',owner_id:'u',locale:'zh',default_entry_node_id:null,created_at:'2026-12-11',owned_node_ids:[],membership_status:'active',team_role:'owner',is_company_admin:true}});});
it('does not request privileged statistics for a member',()=>{
  useAuthStore.getState().replaceUser({...useAuthStore.getState().user!,team_role:'member',is_company_admin:false});
  render(withMemoryRouter(createTestQueryClient(),<UsagePage/>));
  expect(screen.getByText('仅管理员可以查看产品使用统计。')).toBeInTheDocument();expect(fetchMock).not.toHaveBeenCalled();
});
it('shows an unavailable state instead of fabricating zero data',async()=>{
  fetchMock.mockResolvedValue(Response.json({detail:'statistics unavailable'},{status:503}));
  render(withMemoryRouter(createTestQueryClient(),<UsagePage/>));
  await screen.findByText('暂时无法读取统计');expect(screen.queryByText('还没有可展示的统计')).not.toBeInTheDocument();
});
it('distinguishes immature cohorts from zero retention and names observed counts',async()=>{
  fetchMock.mockResolvedValue(Response.json({days:30,subjects:4,devices:5,active_subjects:2,weekly_active:3,downloads:12,
    metrics:{consent_started:4,model_ready:3},retention:[{day:1,eligible:3,retained:0},{day:7,eligible:0,retained:0}],daily:[],
    dimensions:{channels:[],versions:[],platforms:[]},modes:{personal:3,team:1},multi_device_subjects:1,generated_at:'2026-12-11T00:00:00Z'}));
  render(withMemoryRouter(createTestQueryClient(),<UsagePage/>));
  await screen.findByText('观测设备');
  const milestones=screen.getByText('同意后的使用里程碑（账号数）').closest('table')!;
  expect(milestones).not.toHaveTextContent('配置模型');
  expect(screen.getByText('同意后成功配置模型的账号').closest('tr')).toHaveTextContent('3');
  expect(screen.getByText('0% · 0 / 3')).toBeInTheDocument();expect(screen.getByText('— 观察时间不足')).toBeInTheDocument();
});
