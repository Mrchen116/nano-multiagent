import { TEST_AUTH_USER } from '../../test/render-router';
import {afterEach,expect,it,vi} from 'vitest';

afterEach(()=>{document.getElementById('nano-page-bootstrap')?.remove();vi.useRealTimers();});

it('consumes server page reads only once and only for the authenticated document token',async()=>{
  vi.resetModules();
  const element=document.createElement('script');
  element.id='nano-page-bootstrap';element.type='application/json';
  element.textContent=JSON.stringify({session:{access_token:'document-token',user:{...TEST_AUTH_USER,id:'user-a'}},data:{'/saved':{value:'private'}}});
  document.body.append(element);
  const {readPageBootstrap,takePageRead}=await import('./page-bootstrap');
  expect(readPageBootstrap()?.session.user.id).toBe('user-a');
  expect(document.getElementById('nano-page-bootstrap')).toBeNull();
  expect(takePageRead('/saved','other-account-token')).toBeUndefined();
  expect(await takePageRead('/saved','document-token')!.json()).toEqual({value:'private'});
  expect(takePageRead('/saved','document-token')).toBeUndefined();
});

it('expires unconsumed document reads instead of serving them during a later revisit',async()=>{
  vi.resetModules();vi.useFakeTimers();
  const element=document.createElement('script');element.id='nano-page-bootstrap';element.type='application/json';
  element.textContent=JSON.stringify({session:{access_token:'token',user:{...TEST_AUTH_USER,id:'user-a'}},data:{'/saved':{}}});
  document.body.append(element);
  const {readPageBootstrap,takePageRead}=await import('./page-bootstrap');
  readPageBootstrap();vi.advanceTimersByTime(5001);
  expect(takePageRead('/saved','token')).toBeUndefined();
});

it('seeds the selected creation catalog from the signed-in HTML directory without a second request', async () => {
  vi.resetModules();
  const { QueryClient } = await import('@tanstack/react-query');
  const { agentPage, renderBootstrap } = await import('@nano/product-contracts/im-bootstrap');
  const { createNodesQuery, creationStateQuery } = await import('../settings/agents/agent-create-queries');
  const { useAuthStore } = await import('./auth-store');
  const session = { access_token:'directory-token', user:TEST_AUTH_USER };
  const node = {node_id:'mini',node_name:'Studio',owner_id:TEST_AUTH_USER.owner_id,status:'online',last_heartbeat_at:'now',
    agent_count:1,version:'test',relay_enabled:true,reporting_enabled:true,alias:null,last_error:null};
  const catalog = {node_id:'mini',skills:[],tools:[],models:[{name:'model-a',provider:'fixture'}],features:[],fixed_tools:[],
    inherited_approval_rules:null,platform_default_model:'model-a'};
  document.body.insertAdjacentHTML('beforeend', renderBootstrap(agentPage,{session,data:{
    '/im/v1/nodes?include=creation_capabilities':[{...node,creation_capabilities:catalog}],
  }}));
  const fetcher = vi.spyOn(globalThis,'fetch').mockRejectedValue(new Error('unexpected network request'));
  const client = new QueryClient({defaultOptions:{queries:{retry:false}}});
  useAuthStore.getState().setSession(session);
  try {
    expect(await client.fetchQuery(createNodesQuery)).toEqual([node]);
    expect(await client.fetchQuery(creationStateQuery('mini'))).toMatchObject({capabilities:{
      node_id:'mini',node_name:'Studio',platform_default_model:'model-a',model_options:[{name:'model-a'}],
    }});
    expect(fetcher).not.toHaveBeenCalled();
  } finally {
    client.clear();
    useAuthStore.getState().clear();
    fetcher.mockRestore();
  }
});

it.each(['fresh','expired','invalidated'] as const)('uses %s negotiated inbox data only in the authorized inbox reader', async mode => {
  vi.resetModules();
  const { QueryClient } = await import('@tanstack/react-query');
  const { agentPage, renderBootstrap } = await import('@nano/product-contracts/im-bootstrap');
  const { chatInboxMediaType } = await import('@nano/product-contracts/im-chat-http');
  const { useAuthStore } = await import('./auth-store');
  const { readPageBootstrap, takePageRead } = await import('./page-bootstrap');
  const { loadChatInbox, forgetInboxEntry } = await import('../chat/inbox-entry');
  const session = { access_token:'inbox-document-token', user:TEST_AUTH_USER };
  const client = new QueryClient();
  document.body.insertAdjacentHTML('beforeend',renderBootstrap(agentPage,{session,data:{[chatInboxMediaType]:{items:[],recent_pages:[]}}}));
  readPageBootstrap();
  useAuthStore.getState().setSession(session);
  const timer = vi.spyOn(performance,'now').mockReturnValue(mode === 'expired' ? 6000 : 120);
  const fetcher = vi.spyOn(globalThis,'fetch').mockImplementation(async()=>Response.json({items:[],recent_pages:[]}));
  try {
    expect(takePageRead('/im/v1/conversations',session.access_token)).toBeUndefined();
    if (mode === 'invalidated') forgetInboxEntry(client,'removed');
    expect(await client.fetchQuery({queryKey:['chat','conversations'],queryFn:loadChatInbox})).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(mode === 'fresh' ? 0 : 1);
    expect(takePageRead(chatInboxMediaType,session.access_token)).toBeUndefined();
  } finally {
    client.clear(); useAuthStore.getState().clear(); fetcher.mockRestore(); timer.mockRestore();
  }
});
