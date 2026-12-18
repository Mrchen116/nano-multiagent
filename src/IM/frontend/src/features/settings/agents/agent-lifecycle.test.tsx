import { createTestQueryClient, withQueryClient } from "../../../test/query-providers";
import { QueryClient, useQuery } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { AgentLifecycleAction, AgentLifecycleChatNotice, AgentLifecycleStatus, useAgentLifecycle, useDirectoryLifecycleRefresh } from './agent-lifecycle';
import { setLanguage } from '../../../i18n';
import { useAuthStore } from '../../auth/auth-store';

import type { UserStreamSubscriber } from '../../../realtime/user-stream';
const subscribers = vi.hoisted(() => new Set<UserStreamSubscriber>());
vi.mock('../../../realtime/user-stream', () => ({
  subscribeUserStream: (subscriber: UserStreamSubscriber) => {
    subscribers.add(subscriber);
    return () => subscribers.delete(subscriber);
  }
}));
const snapshot = (desired = 'enabled', observed = desired, revision = 1) => ({ agent_id:'a', desired, observed, revision, disabled_through_revision:0, actor_user_id:null, request_id:null, requested_at:'now', process_instance_id:null, confirmed_at:null, error_code:null, applied_revision: observed === desired ? revision : 0, error_detail: observed === 'stop_unconfirmed' ? 'Cleanup timed out' : null });
function Surface({ owner = true, online = false }) {
  const lifecycle = useAgentLifecycle('a');
  return <><input aria-label="Draft" defaultValue="Unsaved name" /><AgentLifecycleAction lifecycle={lifecycle} canManage={owner} online={online} /><AgentLifecycleStatus lifecycle={lifecycle} online={online} /></>;
}
function mount(owner = true, online = false) {
  setLanguage('en');
  useAuthStore.setState({ user: { id: 'u' } as never });
  const client = createTestQueryClient();
  render(withQueryClient(client, <Surface owner={owner} online={online} />));
  return client;
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it('explains that chat retains messages without processing them while stopping',async()=>{
  setLanguage('en');vi.stubGlobal('fetch',vi.fn(async()=>Response.json(snapshot('disabled','stopping',2))));
  render(withQueryClient(new QueryClient(), <AgentLifecycleChatNotice agentId="a" name="Assistant" />));
  await screen.findByText('Assistant · Disabling');
  await screen.findByText('New messages are kept, and this Agent is not processing them while stopping.');
  expect(screen.queryByRole('button')).toBeNull();
});
it('requires lightweight confirmation before stopping, supports cancel/Escape focus return, and stops while offline without saving a draft', async () => {
  let state = snapshot();
  const fetch = vi.fn(async (_url, init) => {
    if (init?.method === 'PUT') state = snapshot('disabled', 'stopping', 2);
    return Response.json(state);
  });
  vi.stubGlobal('fetch', fetch); mount();
  const trigger = await screen.findByRole('button', { name: 'Disable Agent' });
  await userEvent.click(trigger);
  expect(screen.getByRole('dialog')).toBeVisible();
  expect(fetch.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(0);

  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(trigger).toHaveFocus();
  expect(fetch.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(0);

  await userEvent.click(trigger);
  expect(screen.getByRole('dialog')).toBeVisible();
  await userEvent.keyboard('{Escape}');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(trigger).toHaveFocus();

  await userEvent.click(trigger);
  await userEvent.click(screen.getByRole('button', { name: 'Confirm disable' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  await screen.findByText('The node is offline. Disabling will continue when it reconnects.');
  expect(screen.getByRole('button', { name: 'Disabling…' })).toBeDisabled();
  expect(screen.queryByText('Disabled')).toBeNull();
  expect(screen.getByLabelText('Draft')).toHaveValue('Unsaved name');
  expect(fetch.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1);
});
it('retries only stopping and never enables an unconfirmed stop', async () => {
  const fetch = vi.fn(async (_url, init) => Response.json(snapshot('disabled', init?.method === 'POST' ? 'stopping' : 'stop_unconfirmed', 2)));
  vi.stubGlobal('fetch', fetch); mount(true, true);
  await screen.findByText('Disabling did not finish.');
  expect(screen.queryByText('Stop unconfirmed')).toBeNull();
  expect(screen.queryByText('Cleanup timed out')).toBeNull();
  await userEvent.click(await screen.findByRole('button', { name: 'Retry disabling' }));
  await waitFor(() => expect(fetch.mock.calls.some(([url, init]) => String(url).endsWith('/lifecycle/retry') && init?.method === 'POST')).toBe(true));
  expect(fetch.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
});
it('rereads a disable conflict and resubmits the same intent at the latest revision', async () => {
  let reads = 0, writes = 0;
  const fetch = vi.fn(async (_url, init) => {
    if (init?.method === 'PUT') { writes++; return writes === 1 ? Response.json({detail:'revision_conflict'}, {status:409}) : Response.json(snapshot('disabled', 'stopping', 4)); }
    return Response.json(snapshot('enabled', 'enabled', ++reads === 1 ? 1 : 3));
  });
  vi.stubGlobal('fetch', fetch); mount();
  await userEvent.click(await screen.findByRole('button', { name: 'Disable Agent' }));
  await userEvent.click(screen.getByRole('button', { name: 'Confirm disable' }));
  await waitFor(() => expect(writes).toBe(2));
  const bodies = fetch.mock.calls.filter(([,init]) => init?.method === 'PUT').map(([,init]) => JSON.parse(init.body));
  expect(bodies.map(b => [b.enabled, b.expected_revision])).toEqual([[false,1],[false,3]]);
  expect(bodies[0].request_id).toBe(bodies[1].request_id);
});
it('refreshes an enable conflict without resubmitting and shows nonowners only status', async () => {
  let writes = 0;
  vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
    if (init?.method === 'PUT') { writes++; return Response.json({detail:'revision_conflict'}, {status:409}); }
    return Response.json(snapshot('disabled', 'disabled', 2));
  }));
  mount(); await userEvent.click(await screen.findByRole('button', {name:'Enable Agent'}));
  await screen.findByRole('alert'); expect(writes).toBe(1);
  cleanup(); mount(false);
  await screen.findByText('Disabled'); expect(screen.queryByRole('button')).toBeNull();
});


it('updates the mounted directory through a burst of reports and reads it once on recovery', async () => {
  useAuthStore.setState({user:{id:'u'} as never});
  const client = new QueryClient();
  const list = [{agent_id:'a',lifecycle_disabled:false}];
  const read = vi.fn(async () => list);
  function Directory() {
    const query = useQuery({queryKey:['contacts','u','agents'],queryFn:read,initialData:list,staleTime:Infinity});
    useDirectoryLifecycleRefresh(query.refetch);
    return <output>{query.data[0].lifecycle_disabled ? 'Disabled' : 'Enabled'}</output>;
  }
  render(withQueryClient(client, <Directory />));
  act(() => {
    for (const subscriber of subscribers) {
      for (let i=0; i<50; i++) subscriber.onEvent({eventType:'agent.lifecycle.changed',payload:snapshot('disabled','disabled',2)});
    }
  });
  await screen.findByText('Disabled');
  expect(read).not.toHaveBeenCalled();
  await act(async () => {
    for (const subscriber of subscribers) await subscriber.onRecovery?.();
  });
  await screen.findByText('Enabled');
  expect(read).toHaveBeenCalledTimes(1);
});

it('updates the directory immediately after a successful enable without a socket event', async () => {
  vi.stubGlobal('fetch', vi.fn(async (_url, init) => Response.json(init?.method === 'PUT' ? snapshot('enabled','enabling',3) : snapshot('disabled','disabled',2))));
  const client = mount();
  const key = ['contacts','u','agents'];
  client.setQueryData(key,[{agent_id:'a',display_name:'Assistant',lifecycle_disabled:true}]);
  await userEvent.click(await screen.findByRole('button',{name:'Enable Agent'}));
  await waitFor(() => expect(client.getQueryData(key)).toEqual([{agent_id:'a',display_name:'Assistant',lifecycle_disabled:false,lifecycle_stopping:false}]));
});

it('keeps a confirmed directory badge when the same stop request returns its earlier stopping receipt', async () => {
  let finishStop!: (response:Response) => void;
  vi.stubGlobal('fetch',vi.fn(async (_url, init) => init?.method === 'PUT'
    ? new Promise<Response>(resolve => { finishStop=resolve; })
    : Response.json(snapshot())));
  const client=mount();
  const key=['contacts','u','agents'];
  client.setQueryData(key,[{agent_id:'a',lifecycle_disabled:false}]);
  await userEvent.click(await screen.findByRole('button',{name:'Disable Agent'}));
  await userEvent.click(screen.getByRole('button',{name:'Confirm disable'}));
  // The open directory already applied the node's confirmation.
  client.setQueryData(key,[{agent_id:'a',lifecycle_disabled:true}]);
  finishStop(Response.json(snapshot('disabled','stopping',2)));
  await screen.findByText('The node is offline. Disabling will continue when it reconnects.');
  expect(client.getQueryData(key)).toEqual([{agent_id:'a',lifecycle_disabled:true}]);
});

it('keeps confirmed lifecycle snapshot and work activity when an earlier same-revision stopping HTTP receipt resolves after WS confirmation', async () => {
  let finishStop!: (response:Response) => void;
  vi.stubGlobal('fetch',vi.fn(async (_url, init) => init?.method === 'PUT'
    ? new Promise<Response>(resolve => { finishStop=resolve; })
    : Response.json(snapshot())));
  const client=mount(true);
  const workKey=['chat-work-activity','a'];
  client.setQueryData(workKey,{agent_id:'a',lifecycle_disabled:false,lifecycle_stopping:false});
  await userEvent.click(await screen.findByRole('button',{name:'Disable Agent'}));
  await userEvent.click(screen.getByRole('button',{name:'Confirm disable'}));
  // Gateway confirmation arrives via WS refetch before PUT response resolves.
  client.setQueryData(['agent-lifecycle','u','a'],{...snapshot('disabled','disabled',2),applied_revision:2,confirmed_at:'2026-04-20T00:00:02Z'});
  client.setQueryData(workKey,{agent_id:'a',lifecycle_disabled:true,lifecycle_stopping:false});
  finishStop(Response.json({...snapshot('disabled','stopping',2),applied_revision:1,confirmed_at:null}));
  await waitFor(() => expect(screen.getByRole('button',{name:'Enable Agent'})).toBeEnabled());
  expect(client.getQueryData(workKey)).toEqual({agent_id:'a',lifecycle_disabled:true,lifecycle_stopping:false});
});

it('stops background lifecycle polling when the agent returns 404', async () => {
  vi.useFakeTimers();
  try {
    const fetch = vi.fn(async () => Response.json({detail:'agent_not_found'}, {status:404}));
    vi.stubGlobal('fetch', fetch);
    mount(false);
    await act(async () => { await Promise.resolve(); });
    expect(fetch).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(9000); });
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it('closes an open disable popover unconditionally when switching to another enabled agent', async () => {
  setLanguage('en');
  useAuthStore.setState({ user: { id: 'u' } as never });
  const client = createTestQueryClient();
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    const id = String(url).includes('/b/') ? 'b' : 'a';
    return Response.json({ ...snapshot('enabled', 'enabled', 1), agent_id: id });
  }));
  function Switchable({ agentId, name }: { agentId: string; name: string }) {
    const lifecycle = useAgentLifecycle(agentId);
    return <AgentLifecycleAction lifecycle={lifecycle} canManage online name={name} />;
  }
  const view = render(withQueryClient(client, <Switchable agentId="a" name="Alpha" />));
  await userEvent.click(await screen.findByRole('button', { name: 'Disable Agent Alpha' }));
  expect(screen.getByRole('dialog')).toHaveTextContent('Disable Alpha?');
  view.rerender(withQueryClient(client, <Switchable agentId="b" name="Beta" />));
  await screen.findByRole('button', { name: 'Disable Agent Beta' });
  expect(screen.queryByRole('dialog')).toBeNull();
});
