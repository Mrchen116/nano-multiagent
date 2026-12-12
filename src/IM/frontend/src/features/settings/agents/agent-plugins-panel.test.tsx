import { createTestQueryClient, withQueryClient } from "../../../test/query-providers";
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { setLanguage } from '../../../i18n';
const api=vi.hoisted(()=>({listAgentPlugins:vi.fn(),manageAgentPlugin:vi.fn()}));
vi.mock('./im-agent-config-api',()=>({...api,getAgentSettingsSection:async()=>({source:'current',captured_at:null,error:null,data:await api.listAgentPlugins()})}));
import { AgentPluginsPanel } from './agent-plugins-panel';

const entry={name:'report-style',display_name:'Report style',description:'Format expense reports',version:'1.0.0',enabled:true,state:'enabled',rows:[],removable:true,diagnostics:[]};
const view={workspace:'/workspace',entries:[entry]};
function mount(client = createTestQueryClient({ mutations:{retry:false} })){
  return {client, ...render(withQueryClient(client, <AgentPluginsPanel agentId="a"/>))};
}
beforeEach(()=>{setLanguage('en');vi.resetAllMocks();api.listAgentPlugins.mockResolvedValue(view);});
it('invalidates agent detail and capabilities caches on immediate apply and after pending settles', async()=>{
  const client = createTestQueryClient({ mutations:{retry:false} });
  const spy = vi.spyOn(client, 'invalidateQueries');
  api.manageAgentPlugin.mockResolvedValueOnce({...view,entries:[{...entry,enabled:false,state:'disabled'}]});
  mount(client);
  const toggle=await screen.findByRole('switch',{name:'Report style'});
  await userEvent.click(toggle);
  await waitFor(()=>expect(spy).toHaveBeenCalledWith({queryKey:['settings','agents','a','detail-state']}));
  expect(spy).toHaveBeenCalledWith({queryKey:['agent-capabilities']});

  spy.mockClear();
  const pendingView={...view,pending:{action:'set_bundle',target:'report-style',enabled:false,phase:'waiting' as const}};
  api.manageAgentPlugin.mockImplementationOnce(async()=>{api.listAgentPlugins.mockResolvedValue(pendingView);return pendingView;});
  await userEvent.click(await screen.findByRole('switch',{name:'Report style'}));
  await waitFor(()=>expect(screen.getByRole('status')).toHaveTextContent(/Waiting/i));
  expect(spy).not.toHaveBeenCalledWith({queryKey:['settings','agents','a','detail-state']});

  api.listAgentPlugins.mockResolvedValue({...view,entries:[{...entry,enabled:false,state:'disabled'}]});
  await userEvent.click(screen.getByRole('button',{name:'Refresh plugins'}));
  await waitFor(()=>expect(spy).toHaveBeenCalledWith({queryKey:['settings','agents','a','detail-state']}));
});
it('lists zero-tool plugins and retains actual state while a switch waits', async()=>{
  api.manageAgentPlugin.mockImplementation(async()=>{const pending={...view,pending:{action:'set_bundle',target:'report-style',enabled:false,phase:'waiting'}}; api.listAgentPlugins.mockResolvedValue(pending); return pending;});
  mount();
  const toggle=await screen.findByRole('switch',{name:'Report style'});
  expect(toggle).toHaveAttribute('aria-checked','true');
  await userEvent.click(toggle);
  await waitFor(()=>expect(toggle).toBeDisabled());
  expect(toggle).toHaveAttribute('aria-checked','true');
  expect(screen.getByRole('status')).toHaveTextContent(/Waiting/i);
  expect(api.manageAgentPlugin).toHaveBeenCalledWith('a',{action:'set_bundle',target:'report-style',enabled:false});
});
it('requires inline confirmation for uninstall and keeps errors distinct from empty', async()=>{
  api.manageAgentPlugin.mockRejectedValue(new Error('Node disconnected'));
  mount(); await screen.findByText('Report style');
  await userEvent.click(screen.getByText('Plugin details'));
  await userEvent.click(screen.getByRole('button',{name:'Uninstall'}));
  expect(api.manageAgentPlugin).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button',{name:'Confirm uninstall'}));
  expect(await screen.findByRole('alert')).toHaveTextContent('Node disconnected');
  expect(screen.getByText('Report style')).toBeVisible();
});
it('shows an unavailable read with refresh instead of an empty collection', async()=>{
  api.listAgentPlugins.mockRejectedValue(new Error('Offline'));
  mount(); expect(await screen.findByRole('alert')).toHaveTextContent(/unable|unavailable/i);
  expect(screen.getByRole('button',{name:'Refresh plugins'})).toBeEnabled();
  expect(screen.queryByText('No plugins yet')).not.toBeInTheDocument();
});

it('explains the built-in context plugin in Chinese and keeps its technical identity for management', async () => {
  setLanguage('zh');
  const plugin = {...entry, name: 'dsh-agent-context', display_name: 'dsh-agent-context', description: 'Session-scoped notes', removable: false};
  api.listAgentPlugins.mockResolvedValue({...view, entries: [plugin]});
  api.manageAgentPlugin.mockResolvedValue({...view, entries: []});
  mount();
  const toggle = await screen.findByRole('switch', {name: '长对话接续'});
  expect(screen.getByText(/回查原始消息/)).toBeVisible();
  expect(screen.getByText(plugin.name)).not.toBeVisible();
  expect(screen.getByText('v1.0.0')).not.toBeVisible();
  await userEvent.click(screen.getByText('插件详情'));
  expect(screen.getByText(plugin.name)).toBeVisible();
  expect(screen.getByText(plugin.description)).toBeVisible();
  expect(screen.getByText('v1.0.0')).toBeVisible();
  await userEvent.click(toggle);
  expect(api.manageAgentPlugin).toHaveBeenCalledWith('a', {action:'set_bundle', target:plugin.name, enabled:false});
  setLanguage('en');
});
