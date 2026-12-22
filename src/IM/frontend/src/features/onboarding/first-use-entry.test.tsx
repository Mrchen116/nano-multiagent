import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { appRoutes } from '../../app/router';
import { setDesktopBootContextForTest } from '../../desktop/desktop-context';
import { setLanguage } from '../../i18n';
import { renderRouter, TEST_AUTH_USER } from '../../test/render-router';
import { FirstUseWelcome } from './first-use-welcome';

vi.mock('../../realtime/user-stream', async importOriginal => ({
  ...await importOriginal<typeof import('../../realtime/user-stream')>(),
  subscribeUserStream: vi.fn(() => () => undefined),
}));

beforeEach(() => {
  localStorage.clear(); setLanguage('en');
  vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
    const url = String(input);
    if (url.endsWith('/im/v1/personal-agent')) return Response.json({binding:null,policy:null});
    if (url.endsWith('/im/v1/onboarding')) return Response.json({nodes:[],agents:[],install:{available:false,origin:'https://example.test',command:'install',script_url:'https://example.test/install.sh'}});
    if (url.includes('/im/v1/contacts')) return Response.json({items:[],next_cursor:null});
    if (url.endsWith('/im/v1/conversations')) return Response.json({items:[]});
    if (url.split("?")[0].endsWith('/im/v1/nodes') || url.endsWith('/im/v1/agents')) return Response.json([]);
    return new Response(null,{status:404});
  });
});
afterEach(() => { setDesktopBootContextForTest(undefined); vi.restoreAllMocks(); });

it('explains the product before sign-in, with a local demo that cannot execute a task', async () => {
  renderRouter({routes:appRoutes,initialEntries:['/'],auth:null});
  expect(screen.getByRole('heading',{level:1})).toHaveTextContent('Link every teammate’s Mac & PC into one real AI team');
  expect(screen.getAllByRole('link',{name:'Blog'})[0]).toHaveAttribute('href','/blog');
  expect(screen.getByTestId('hero-multi-machine-stage')).toHaveAttribute('data-mode','team');
  expect(screen.getByTestId('collab-status-chip')).toHaveTextContent('Ready for sign-off');
  await userEvent.click(screen.getByTestId('collab-approve-btn'));
  expect(screen.getByTestId('collab-status-chip')).toHaveTextContent('Shipped');
  await userEvent.click(screen.getByTestId('collab-reset-btn'));
  expect(screen.getByTestId('collab-status-chip')).toHaveTextContent('Ready for sign-off');
  await userEvent.click(screen.getByTestId('showcase-tab-memory'));
  const prompt2Btn = screen.getByTestId('memory-prompt-q2');
  await userEvent.click(prompt2Btn);
  expect(prompt2Btn).toHaveAttribute('aria-pressed','true');
  expect(screen.getByTestId('memory-recall-result')).toHaveTextContent('tenantId');
  await userEvent.click(screen.getByTestId('showcase-tab-relay'));
  const stop3Btn = screen.getByTestId('relay-stop-t3');
  await userEvent.click(stop3Btn);
  expect(stop3Btn).toHaveAttribute('aria-pressed','true');
  expect(screen.getByTestId('relay-machine-proof')).toHaveTextContent('PR #142');
  expect(screen.getByRole('heading',{name:/Connect your first machine in 3 quick steps/})).toBeInTheDocument();
  expect(fetch).not.toHaveBeenCalled();
  expect(screen.getAllByRole('link',{name:/Join crew/})[0]).toHaveAttribute('href','/join');
  screen.getByRole('combobox',{name:'Language'}).focus();
  await userEvent.keyboard('{ArrowDown}');
  await userEvent.click(screen.getByRole('option',{name:'简体中文'}));
  expect(screen.getByRole('heading',{level:1})).toHaveTextContent(/连起每个人的电脑，\s*让 AI 像一支真团队干活。/);
  expect(screen.getByTestId('relay-stop-t3')).toHaveAttribute('aria-pressed','true');
  await userEvent.click(screen.getByTestId('showcase-tab-memory'));
  expect(screen.getByTestId('memory-prompt-q2')).toHaveAttribute('aria-pressed','true');
});

it('keeps protected chat behind sign-in', async () => {
  renderRouter({routes:appRoutes,initialEntries:['/chat'],auth:null});
  expect(await screen.findByRole('button',{name:'Sign in'})).toBeInTheDocument();
  expect(screen.queryByRole('heading',{name:'Your personal assistant starts here.'})).not.toBeInTheDocument();
});

it('gives a returning empty single-member crew owner a setup route, not a disabled creation dialog', async () => {
  renderRouter({routes:appRoutes,initialEntries:['/'],auth:{...TEST_AUTH_USER,membership_status: "active",team_role:"owner",team:{name:"My Crew",active_member_count:1,invite_enabled:false,public_application_enabled:false,pending_request_count:0},owned_node_ids:[]}});
  const next=await screen.findByRole('link',{name:/Connect your first node/},{timeout:5000});
  expect(screen.queryByText('Select a conversation')).not.toBeInTheDocument();
  expect(screen.queryByText('Generate skill')).not.toBeInTheDocument();
  await userEvent.click(next);
  await userEvent.click(await screen.findByRole('button', {name:'Set up my assistant'}));
  expect(await screen.findByRole('heading',{name:'Connect your node'})).toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('link',{name:/Continue later, open your crew/}));
  await waitFor(()=>expect(screen.getByRole('heading',{name:'Your personal assistant starts here.'})).toBeInTheDocument());
});

it('keeps ConversationSidebar visible for an active team member with zero chats and no bound PA', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
    const url = String(input);
    if (url.endsWith('/im/v1/personal-agent')) return Response.json({binding:null,policy:null});
    if (url.includes('/im/v1/contacts')) return Response.json({
      items:[{user_id:'u-lin',kind:'human',display_name:'Lin Xia',username:'linxia'}],
      next_cursor:null
    });
    if (url.endsWith('/im/v1/conversations')) return Response.json({items:[]});
    if (url.split("?")[0].endsWith('/im/v1/nodes') || url.endsWith('/im/v1/agents')) return Response.json([]);
    return new Response(null,{status:404});
  });
  renderRouter({routes:appRoutes,initialEntries:['/chat'],auth:{...TEST_AUTH_USER,membership_status:'active',owned_node_ids:[]}});
  expect(await screen.findByRole('searchbox',{},{timeout:5000})).toBeVisible();
  expect(screen.queryByRole('heading',{name:'Your personal assistant starts here.'})).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('tab',{name:'People'}));
  expect(await screen.findByRole('button',{name:/Lin Xia/})).toBeVisible();
});

it('treats an unconfirmed pending PA binding as setup recovery in Chat instead of opening a nonexistent conversation', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
    const url = String(input);
    if (url.endsWith('/im/v1/personal-agent')) {
      return Response.json({
        binding: {
          binding_id: 'b-pending',
          agent_id: 'pa_pending',
          owner_id: 'o1',
          owner_user_id: TEST_AUTH_USER.id,
          node_id: 'n1',
          node_epoch: 1,
          conversation_id: 'c_missing_pa',
          display_name: 'Kugou',
          status: 'pending',
        },
        policy: { revision: 1, excluded_conversation_ids: [] },
        creation: { request_key: 'rk-pending', collaboration_scope: 'team' },
      });
    }
    if (url.includes('/im/v1/contacts')) return Response.json({ items: [], next_cursor: null });
    if (url.endsWith('/im/v1/conversations')) return Response.json({ items: [] });
    if (url.split("?")[0].endsWith('/im/v1/nodes')) return Response.json([{ node_id: 'n1', node_name: 'Workstation', status: 'online' }]);
    if (url.endsWith('/im/v1/agents')) return Response.json([]);
    return new Response(null, { status: 404 });
  });

  renderRouter({
    routes: appRoutes,
    initialEntries: ['/chat'],
    auth: { ...TEST_AUTH_USER, membership_status: 'active', owned_node_ids: ['n1'] },
  });

  const pinned = await screen.findByRole('button', { name: /Kugou/ });
  expect(pinned).toHaveTextContent('Continue assistant setup');
  expect(screen.getByRole('link', {name: /Continue assistant setup/})).toHaveAttribute('href', '/onboarding');
  expect(screen.queryByRole('button', { name: /plan my study time/i })).not.toBeInTheDocument();

  await userEvent.click(pinned);
  expect(await screen.findByRole('dialog', { name: 'Personal assistant' })).toHaveTextContent('Your assistant is not ready; its setup is saved.');
  expect(screen.queryByText('Conversation unavailable')).not.toBeInTheDocument();
  const detailCalls = vi.mocked(fetch).mock.calls.map(([u]) => String(u)).filter(u => u.includes('/im/v1/conversations/c_missing_pa'));
  expect(detailCalls).toEqual([]);
});


it('keeps incoming applications reachable for a single-member owner without a PA', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
    const url = String(input);
    if (url.endsWith('/im/v1/personal-agent')) return Response.json({binding:null,policy:null});
    if (url.includes('/im/v1/contacts')) return Response.json({items:[],next_cursor:null});
    if (url.endsWith('/im/v1/conversations')) return Response.json({items:[]});
    if (url.split('?')[0].endsWith('/im/v1/nodes') || url.endsWith('/im/v1/agents')) return Response.json([]);
    return new Response(null,{status:404});
  });
  renderRouter({routes:appRoutes,initialEntries:['/chat'],auth:{...TEST_AUTH_USER,team_role:'owner',owned_node_ids:[],team:{name:'Crew',active_member_count:1,invite_enabled:false,public_application_enabled:false,pending_request_count:1}}});
  expect(await screen.findByRole('button',{name:'1 applications to join the crew'})).toBeVisible();
  expect(screen.queryByRole('heading',{name:'Your personal assistant starts here.'})).not.toBeInTheDocument();
});

it('shows remote team copy instead of local crew copy on FirstUseWelcome when connected to a remote team', async () => {
  setLanguage('zh');
  renderRouter({
    routes: appRoutes,
    initialEntries: ['/'],
    auth: {
      ...TEST_AUTH_USER,
      membership_status: 'active',
      team_role: 'owner',
      team: {
        name: 'Alpha 研发团队',
        active_member_count: 1,
        invite_enabled: false,
        public_application_enabled: false,
        pending_request_count: 0,
      },
      owned_node_ids: [],
    },
  });
  expect(await screen.findByText('欢迎来到 Alpha 研发团队')).toBeInTheDocument();
  expect(screen.getByText('账号已创建，团队已就绪')).toBeInTheDocument();
  expect(screen.queryByText(/本机团队/)).not.toBeInTheDocument();
});

it('keeps local crew copy on FirstUseWelcome in Desktop solo mode', async () => {
  setLanguage('zh');
  setDesktopBootContextForTest({
    imOrigin: 'http://127.0.0.1:18011',
    contextEpoch: 1,
    platform: 'win32-x64',
    workspaceMode: 'solo',
    storageKey: 'solo://local',
  });
  renderRouter({
    routes: [{ path: '/welcome', element: <FirstUseWelcome onNewChat={() => undefined} /> }],
    initialEntries: ['/welcome'],
    auth: {
      ...TEST_AUTH_USER,
      membership_status: 'active',
      team_role: 'owner',
      team: {
        name: '我的本机团队',
        active_member_count: 1,
        invite_enabled: false,
        public_application_enabled: false,
        pending_request_count: 0,
      },
      owned_node_ids: [],
    },
  });
  expect(await screen.findByText('欢迎来到你的本机团队')).toBeInTheDocument();
  expect(screen.getByText('账号已创建，本机团队已就绪')).toBeInTheDocument();
});

it('prefers an online node on FirstUseWelcome when the stored preferredNode is offline', async () => {
  localStorage.setItem(
    `nano-onboarding:${TEST_AUTH_USER.id}`,
    JSON.stringify({ nodeId: 'node-old-offline' }),
  );
  vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
    const url = String(input);
    if (url.endsWith('/im/v1/onboarding')) {
      return Response.json({
        nodes: [
          { node_id: 'node-old-offline', node_name: 'Old Mac', alias: null, status: 'offline' },
          { node_id: 'node-new-online', node_name: 'Fresh Mac', alias: null, status: 'online' },
        ],
        agents: [],
        install: { available: false, origin: 'https://example.test', command: 'install', script_url: 'https://example.test/install.sh' },
      });
    }
    if (url.endsWith('/im/v1/nodes/node-new-online/setup')) {
      return Response.json({
        revision: 'r1',
        default_model: 'openai/gpt-5',
        models: [{ provider: 'openai', model: 'openai/gpt-5' }],
        services: [],
        catalog: [],
      });
    }
    return new Response(null, { status: 404 });
  });

  renderRouter({
    routes: [{ path: '/welcome', element: <FirstUseWelcome onNewChat={() => undefined} /> }],
    initialEntries: ['/welcome'],
    auth: { ...TEST_AUTH_USER, membership_status: 'active', owned_node_ids: ['node-old-offline', 'node-new-online'] },
  });

  expect(await screen.findByText('Fresh Mac')).toBeInTheDocument();
  expect(screen.queryByText('Old Mac')).not.toBeInTheDocument();
});
