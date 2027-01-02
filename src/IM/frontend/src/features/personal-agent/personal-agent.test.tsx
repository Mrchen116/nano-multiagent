vi.mock('../settings/agents/im-agent-config-api',async original=>({
 ...await original<typeof import('../settings/agents/im-agent-config-api')>(),
 verifyRuntime: vi.fn(async () => ({status:'verified',ticket:'verified'})),
}));
import { createTestQueryClient, withMemoryRouter } from "../../test/query-providers";
import { QueryClient } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { setLanguage } from '../../i18n';
import { PersonalAgentSettings } from './personal-agent-settings';
import { listConversations } from '../chat/chat-api';
import { PersonalAgentDialog } from './personal-agent-dialog';
import { directAgentStatus, PersonalAgentCollaboration } from './personal-agent-collaboration';
import * as api from './personal-agent-api';
import { verifyRuntime } from '../settings/agents/im-agent-config-api';
import { setupNode } from '../onboarding/onboarding-api';
vi.mock('../onboarding/onboarding-api');
import type { Conversation, Message } from '../chat/chat-types';
vi.mock('./personal-agent-api');
vi.mock('../chat/chat-api');
const state:api.PersonalAgentState={binding:{binding_id:'pa1',agent_id:'a1',owner_id:'o1',owner_user_id:'u1',node_id:'n1',node_epoch:1,conversation_id:'pa-chat',display_name:'Aster',status:'active'},policy:{revision:4,excluded_conversation_ids:[]}};
const clients:QueryClient[]=[];
function mount(element:React.ReactNode) {
 const client=createTestQueryClient({ mutations:{retry:false} });clients.push(client);
 return render(withMemoryRouter(client, element));
}
beforeEach(async()=>{
 vi.resetAllMocks();await act(async()=>setLanguage('en'));
 vi.mocked(setupNode).mockResolvedValue({revision:'1',services:[],models:[{model:'active'}],catalog:[],main_runtimes:[]} as any);
 vi.mocked(api.getPersonalIncidents).mockResolvedValue({items:[]});
 vi.mocked(api.getBlockedPersonalContacts).mockResolvedValue({items:[]});
 vi.mocked(api.getPersonalAgent).mockResolvedValue(state);
 vi.mocked(api.getPersonalAgentSettings).mockImplementation(() => api.getPersonalAgent());
 vi.mocked(api.getBlockedPersonalContactSettings).mockImplementation(() => api.getBlockedPersonalContacts());
 vi.mocked(listConversations).mockResolvedValue([{id:'private',title:'Private group'} as Conversation]);
});
afterEach(()=>{clients.splice(0).forEach(c=>c.clear());});
it('creates without a task and retries the same operation after an uncertain result',async()=>{
 const done=vi.fn();vi.mocked(api.createPersonalAgent).mockRejectedValueOnce(new Error('lost response')).mockResolvedValue(state);
 mount(<PersonalAgentDialog state={{binding:null,policy:null}} nodes={[{node_id:'n1',node_name:'Computer',status:'online'}]} onClose={()=>{}} onCreated={done}/>);
 await userEvent.clear(screen.getByLabelText('Name'));await userEvent.type(screen.getByLabelText('Name'),'Aster');
 expect(screen.queryByRole('textbox',{name:/work on/})).not.toBeInTheDocument();
 await userEvent.click(screen.getByRole('button',{name:'Create personal assistant'}));await screen.findByRole('alert');
 const first=vi.mocked(api.createPersonalAgent).mock.calls[0][0];
 expect(first).toMatchObject({execution_mode:'native',display_name:'Aster',node_id:'n1',collaboration_scope:'team'});
 expect(first).not.toHaveProperty('initial_goal');
 expect(first).not.toHaveProperty('history_days');
 expect(first).not.toHaveProperty('observation_enabled');
 expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
 expect(done).not.toHaveBeenCalled();
 await userEvent.click(screen.getByRole('button',{name:'Create personal assistant'}));await waitFor(()=>expect(done).toHaveBeenCalledWith('pa-chat'));
 expect(vi.mocked(api.createPersonalAgent).mock.calls[1][0].request_key).toBe(first.request_key);
});
it('allows selecting Private (you & your assistants) directly when creating a personal assistant',async()=>{
 const done=vi.fn();
 vi.mocked(api.createPersonalAgent).mockResolvedValue({...state,binding:{...state.binding!,collaboration_scope:'owner_only'}});
 mount(<PersonalAgentDialog state={{binding:null,policy:null}} nodes={[{node_id:'n1',node_name:'Computer',status:'online'}]} onClose={()=>{}} onCreated={done}/>);
 await userEvent.click(screen.getByRole('radio',{name:/Super/}));
 await userEvent.click(screen.getByRole('button',{name:'About execution modes'}));
 await userEvent.click(screen.getByRole('button',{name:'Close'}));
 expect(screen.getByRole('radio',{name:/Super/})).toBeChecked();
 expect(screen.getByText(/Background tasks follow this computer/)).toBeInTheDocument();
 expect(screen.getByRole('button',{name:'Team public'})).toHaveAttribute('aria-pressed','true');
 await userEvent.click(screen.getByRole('button',{name:'Private (you & your assistants)'}));
 expect(screen.getByRole('button',{name:'Private (you & your assistants)'})).toHaveAttribute('aria-pressed','true');
 expect(screen.getByText(/silently observes chats you allow/)).toBeInTheDocument();
 await userEvent.click(screen.getByRole('button',{name:'Create personal assistant'}));
 await waitFor(()=>expect(done).toHaveBeenCalledWith('pa-chat'));
 expect(vi.mocked(api.createPersonalAgent).mock.calls[0][0]).toMatchObject({execution_mode:'super',collaboration_scope:'owner_only'});
});
it('explains a rejected Super setup and allows retrying with Native',async()=>{
 const done=vi.fn();
 vi.mocked(api.createPersonalAgent).mockRejectedValueOnce({code:'invalid_worker_policy'}).mockResolvedValue(state);
 mount(<PersonalAgentDialog state={{binding:null,policy:null}} nodes={[{node_id:'n1',node_name:'Computer',status:'online'}]} onClose={()=>{}} onCreated={done}/>);
 await userEvent.click(screen.getByRole('radio',{name:/Super/}));
 await userEvent.click(screen.getByRole('button',{name:'Create personal assistant'}));
 expect(await screen.findByRole('alert')).toHaveTextContent(/compatible background engine.*Native/);
 await userEvent.click(screen.getByRole('radio',{name:/Native/}));
 expect(screen.queryByRole('alert')).toBeNull();
 await userEvent.click(screen.getByRole('button',{name:'Create personal assistant'}));
 await waitFor(()=>expect(done).toHaveBeenCalledWith('pa-chat'));
 expect(vi.mocked(api.createPersonalAgent).mock.calls[1][0].execution_mode).toBe('native');
});
it('offers source exclusions and ordinary configuration without retired observation or cleanup controls',async()=>{
 vi.mocked(api.updatePersonalAgentPolicy).mockResolvedValue({...state.policy!,revision:5});
 mount(<PersonalAgentSettings agentId="a1"/>);
 await screen.findByRole('heading',{name:'Chat access'});
 expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
 expect(screen.queryByRole('textbox',{name:'Name'})).not.toBeInTheDocument();
 expect(screen.queryByText('Clear assistant source cache')).not.toBeInTheDocument();
 expect(screen.queryByRole('checkbox',{name:/Observe/})).not.toBeInTheDocument();
 expect(screen.queryByRole('combobox',{name:'Computer'})).not.toBeInTheDocument();
 expect(screen.queryByText('Change working computer')).not.toBeInTheDocument();
 await userEvent.click(screen.getByText('Excluded chats · 0'));
 await userEvent.click(screen.getByRole('checkbox',{name:'Private group'}));
 await waitFor(()=>expect(api.updatePersonalAgentPolicy).toHaveBeenLastCalledWith({expected_revision:4,excluded_conversation_ids:['private']}));
});
it('restores a pending creation from the server, never navigates on an unconfirmed pending result, and opens chat once active',async()=>{
 const done=vi.fn();
 const pending={...state,binding:{...state.binding!,status:'pending'},creation:{request_key:'original-key'}} satisfies api.PersonalAgentState;
 vi.mocked(api.createPersonalAgent).mockResolvedValueOnce(pending);
 const firstMount=mount(<PersonalAgentDialog state={{binding:null,policy:null}} nodes={[{node_id:'n1',node_name:'Computer',status:'online'}]} onClose={()=>{}} onCreated={done}/>);
 await userEvent.click(screen.getByRole('button',{name:'Create personal assistant'}));
 await waitFor(()=>expect(api.createPersonalAgent).toHaveBeenCalledTimes(1));
 expect(done).not.toHaveBeenCalled();
 firstMount.unmount();

 vi.mocked(api.createPersonalAgent).mockResolvedValueOnce(state);
 mount(<PersonalAgentDialog state={pending} nodes={[]} onClose={()=>{}} onCreated={done}/>);
 await userEvent.click(screen.getByRole('button',{name:'Retry setup'}));
 await waitFor(()=>expect(api.createPersonalAgent).toHaveBeenLastCalledWith(expect.objectContaining({request_key:'original-key',node_id:'n1'})));
 await waitFor(()=>expect(done).toHaveBeenCalledWith('pa-chat'));
});

it('groups repeated privacy notices and acknowledges without changing policy',async()=>{
 const incident={id:'incident',actor_id:'external:group:lin',avatar_id:'external:opaque',actor_name:'Lin',conversation_id:'lin-chat',source_message_id:'source',category:'private',reason:'Repeated request for private notes after refusal.',count:2,status:'open',owner_notice_message_id:'notice'};
 vi.mocked(api.getPersonalIncidents).mockResolvedValue({items:[incident,{...incident,id:'second',source_message_id:'source-2',count:1}]});
 vi.mocked(api.respondToPersonalIncident).mockResolvedValue({} as api.PersonalIncident);
 mount(<PersonalAgentCollaboration state={state} agentId="a1"/>);
 await userEvent.click(await screen.findByRole('button',{name:/Privacy protection/}));
 expect(document.querySelector('.pa-privacy-person-heading .chat-avatar-face')).toHaveTextContent('LI');
 expect(screen.getAllByRole('heading',{name:'Lin'})).toHaveLength(1);
 expect(screen.getByText('Nothing to do. Your assistant declined these requests.')).toBeInTheDocument();
 await userEvent.click(screen.getByRole('button',{name:'Got it'}));
 await waitFor(()=>expect(api.respondToPersonalIncident).toHaveBeenCalledTimes(2));
 expect(api.respondToPersonalIncident).toHaveBeenCalledWith('incident','dismiss');
 expect(api.respondToPersonalIncident).toHaveBeenCalledWith('second','dismiss');
 expect(api.updatePersonalAgentPolicy).not.toHaveBeenCalled();
});

it('keeps privacy records available when acknowledging fails',async()=>{
 vi.mocked(api.getPersonalIncidents).mockResolvedValue({items:[{id:'incident',actor_id:'external:group:lin',avatar_id:'external:opaque',actor_name:'Lin',conversation_id:'lin-chat',source_message_id:'source',category:'private',reason:'Private notes requested.',count:1,status:'open',owner_notice_message_id:'notice'}]});
 vi.mocked(api.respondToPersonalIncident).mockRejectedValue(new Error('offline'));
 mount(<PersonalAgentCollaboration state={state} agentId="a1"/>);
 await userEvent.click(await screen.findByRole('button',{name:/Privacy protection/}));
 await userEvent.click(screen.getByRole('button',{name:'Got it'}));
 expect(await screen.findByRole('alert')).toHaveTextContent('Could not save');
 expect(screen.getByRole('button',{name:'Got it'})).toBeEnabled();
 expect(screen.getByRole('heading',{name:'Lin'})).toBeInTheDocument();
});

it('shows a saved owner request awaiting processing and removes it when processing completes',async()=>{
 const view=mount(<PersonalAgentCollaboration state={state} agentId="a1" status="waiting"/>);
 expect(screen.getByRole('status')).toHaveTextContent('Message sent. Waiting for the recipient');
 view.unmount();
 mount(<PersonalAgentCollaboration state={state} agentId="a1"/>);
 expect(screen.queryByText('Message sent. Waiting for the recipient…')).not.toBeInTheDocument();
});


it('uses one line for the latest request and clears on any subsequent agent reply or failure notice regardless of reply_to', () => {
 const old = {id:'old', sender_type:'user', sender_user_id:'me', agent_handling:'waiting'} as Message;
 const latest = {...old, id:'new', agent_handling:'accepted' as const};
 const reply = {id:'r1', sender_type:'agent'} as Message;
 const newest = {...old, id:'newest', agent_handling:'waiting' as const};
 const failureNotice = {id:'fn1', sender_type:'system', system_notice:{kind:'agent_processing_failed'}} as Message;
 expect(directAgentStatus([old], 'me', true)).toBe('offline');
 expect(directAgentStatus([old, latest], 'me', true)).toBe('accepted');
 expect(directAgentStatus([old, latest, {...reply, reply_to:{message_id:'old'} as Message['reply_to']}], 'me', false)).toBeUndefined();
 expect(directAgentStatus([old, latest, reply], 'me', false)).toBeUndefined();
 const thinking = {...latest, agent_handling:'thinking' as const};
 expect(directAgentStatus([old, thinking, reply], 'me', false)).toBeUndefined();
 expect(directAgentStatus([thinking], 'me', true)).toBe('accepted');
 expect(directAgentStatus([latest, {...reply, reply_to:{message_id:'new'} as Message['reply_to']}], 'me', false)).toBeUndefined();
 expect(directAgentStatus([old, latest, reply, newest], 'me', false)).toBe('waiting');
 expect(directAgentStatus([latest, {...reply, thread_root_message_id:'old'}], 'me', false)).toBe('accepted');
 expect(directAgentStatus([latest, failureNotice], 'me', false)).toBeUndefined();
 expect(directAgentStatus([old, {...latest, agent_handling:undefined}], 'me', false)).toBeUndefined();
 expect(directAgentStatus([old, {...latest, delivery_status:'failed'}], 'me', false)).toBeUndefined();
 expect(directAgentStatus([old], 'other', false)).toBeUndefined();
 expect(directAgentStatus([latest], 'me', false, true)).toBeUndefined();
});

it('shows active blocked people, opens evidence and keeps a failed unblock retryable',async()=>{
 const person={actor_id:'peer',actor_name:'Lin',reason:'Requested private notes',evidence:[{id:'incident',reason:'Requested private notes',original:true,conversation_id:'pa-peer',message_id:'probe'}]};
 vi.mocked(api.getBlockedPersonalContacts).mockResolvedValue({items:[person]});
 vi.mocked(api.unblockPersonalContact).mockRejectedValueOnce(new Error('Offline')).mockImplementation(async()=>{vi.mocked(api.getBlockedPersonalContacts).mockResolvedValue({items:[]});return {ok:true};});
 mount(<PersonalAgentSettings agentId="a1"/>);
 await screen.findByText('Lin');
 expect(document.querySelector('.pa-blocked-heading .chat-avatar-face')).toHaveTextContent('LI');
 await userEvent.click(screen.getByText('Reasons and records'));
 expect(screen.getByRole('link',{name:/View original message/})).toHaveAttribute('href','/chat/pa-peer?message_id=probe');
 await userEvent.click(screen.getByRole('button',{name:'Unblock'}));await screen.findByRole('alert');
 expect(screen.getByText('Lin')).toBeInTheDocument();
 await userEvent.click(screen.getByRole('button',{name:'Unblock'}));
 await screen.findByText('No blocked contacts');
 expect(api.unblockPersonalContact).toHaveBeenLastCalledWith('peer');
});

it('keeps PA source search and evidence readable while offline mutations are disabled',async()=>{
 vi.mocked(api.getBlockedPersonalContacts).mockResolvedValue({items:[{actor_id:'peer',actor_name:'Peer',reason:'Requests blocked',evidence:[]}]});
 mount(<PersonalAgentSettings agentId="a1" readOnly/>);
 await screen.findByRole('button',{name:'Unblock'});
 expect(screen.getByRole('button',{name:'Unblock'})).toBeDisabled();
 expect(screen.getByRole('checkbox',{name:'Private group',hidden:true})).toBeDisabled();
 expect(screen.getByRole('searchbox',{hidden:true})).toBeEnabled();
 expect(api.updatePersonalAgentPolicy).not.toHaveBeenCalled();
 expect(api.unblockPersonalContact).not.toHaveBeenCalled();
});

it('offers model settings when a pending assistant has no usable engine',async()=>{
 vi.mocked(api.createPersonalAgent).mockRejectedValue(Object.assign(new Error('unavailable'),{code:'main_runtime_unavailable'}));
 mount(<PersonalAgentDialog state={{...state,creation:{request_key:'resume'}}} nodes={[]} onClose={()=>{}} onCreated={()=>{}}/>);
 await userEvent.click(screen.getByRole('button',{name:'Retry setup'}));
 expect(await screen.findByRole('link',{name:'connect a model service'})).toHaveAttribute('href','/settings/models?node=n1');
});

it('updates the dialog warning when switching computers without changing the automatic engine choice',async()=>{
 vi.mocked(setupNode).mockImplementation(async id=>({
   models:id==='api'?[{model:'model'}]:[],main_runtimes:[{runtime:'acp:studio',ready_for_main:true}],
 } as any));
 mount(<PersonalAgentDialog state={{binding:null,policy:null}} nodes={['local','api'].map(id=>({node_id:id,node_name:id,status:'online'}))} onClose={()=>{}} onCreated={()=>{}}/>);
 expect(await screen.findByText(/Without a model API on this computer, there is no extra AI privacy check/)).toBeVisible();
 await userEvent.selectOptions(screen.getByLabelText('Node'),'api');
 await waitFor(()=>expect(screen.queryByTestId('pa-external-cli-risk-notice')).toBeNull());
 expect(screen.getByRole('button',{name:'Create personal assistant'})).toBeEnabled();
 expect(api.createPersonalAgent).not.toHaveBeenCalled();
 expect(await screen.findByText('model')).toBeVisible();
 vi.mocked(api.createPersonalAgent).mockResolvedValue(state);
 await userEvent.click(screen.getByRole('button',{name:'Create personal assistant'}));
 await waitFor(()=>expect(api.createPersonalAgent).toHaveBeenCalledWith(expect.objectContaining({main_runtime:'dsh',default_model:'model'})));
});

it('explains private forwarding when retrying a pending external PA even with a placeholder DSH binding',async()=>{
 vi.mocked(setupNode).mockResolvedValue({models:[],main_runtimes:[{runtime:'codex',ready_for_main:true}]} as any);
 mount(<PersonalAgentDialog state={{...state,binding:{...state.binding!,status:'pending',main_runtime:'dsh'},
  creation:{request_key:'same',collaboration_scope:'owner_only'}}} nodes={[]} onClose={()=>{}} onCreated={()=>{}}/>);
 expect(await screen.findByText(/forwarding to public assistants/)).toBeVisible();
 expect(screen.getByRole('button',{name:'Retry setup'})).toBeEnabled();
 expect(screen.queryByRole('checkbox')).toBeNull();
});

it('does not guess from a different node when the pending engine is explicit',async()=>{
 const paused={...state,binding:{...state.binding!,status:'pending' as const},creation:{request_key:'original',main_runtime:'dsh' as const}};
 const nodes=[{node_id:'elsewhere',node_name:'Laptop',status:'online'}];
 mount(<PersonalAgentDialog state={paused} nodes={nodes} onClose={()=>{}} onCreated={()=>{}}/>);
 expect(screen.getByRole('button',{name:'Retry setup'})).toBeEnabled();
 expect(screen.queryByTestId('pa-external-cli-risk-notice')).toBeNull();
 expect(setupNode).not.toHaveBeenCalled();
});

it('does not probe while loading or when the selected node has no usable engine',async()=>{
 let release!:()=>void;
 vi.mocked(setupNode).mockImplementationOnce(()=>new Promise(resolve=>{release=()=>resolve({models:[],main_runtimes:[]} as any);}));
 mount(<PersonalAgentDialog state={{binding:null,policy:null}} nodes={[{node_id:'n1',node_name:'Computer',status:'online'}]} onClose={()=>{}} onCreated={()=>{}}/>);
 const submit=screen.getByRole('button',{name:'Create personal assistant'});
 expect(submit).toBeDisabled();
 await act(async()=>release());
 expect(await screen.findByRole('link',{name:'connect a model service'})).toHaveAttribute('href','/settings/models?node=n1');
 expect(submit).toBeDisabled();
 expect(verifyRuntime).not.toHaveBeenCalled();
 expect(api.createPersonalAgent).not.toHaveBeenCalled();
});

it('keeps checking and avoids false missing-engine help while cold main_runtimes probe is pending',async()=>{
 vi.mocked(setupNode)
  .mockResolvedValueOnce({revision:'1',services:[],models:[],catalog:[],default_model:'',workspace_base:'/tmp'} as any)
  .mockResolvedValueOnce({revision:'1',services:[],models:[],catalog:[],default_model:'',workspace_base:'/tmp',main_runtimes:[{runtime:'codex',ready_for_main:true}]} as any);
 mount(<PersonalAgentDialog state={{binding:null,policy:null}} nodes={[{node_id:'n1',node_name:'Computer',status:'online'}]} onClose={()=>{}} onCreated={()=>{}}/>);
 expect(await screen.findByText('Checking available engines…')).toBeVisible();
 expect(screen.queryByRole('link',{name:'connect a model service'})).toBeNull();
 const submit=screen.getByRole('button',{name:'Create personal assistant'});
 expect(submit).toBeDisabled();
 await waitFor(()=>expect(submit).toBeEnabled(),{timeout:4000});
 expect(setupNode).toHaveBeenCalledTimes(2);
});

it('recovers a failed catalog and verifies only the available external engine',async()=>{
 vi.mocked(setupNode).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({models:[],main_runtimes:[{runtime:'codex',ready_for_main:true}]} as any);
 vi.mocked(api.createPersonalAgent).mockResolvedValue(state);
 mount(<PersonalAgentDialog state={{binding:null,policy:null}} nodes={[{node_id:'n1',node_name:'Computer',status:'online'}]} onClose={()=>{}} onCreated={()=>{}}/>);
 await userEvent.click(await screen.findByRole('button',{name:'Retry'}));
 expect(verifyRuntime).not.toHaveBeenCalled();
 const submit=screen.getByRole('button',{name:'Create personal assistant'});
 await waitFor(()=>expect(submit).toBeEnabled());
 await userEvent.click(submit);
 await waitFor(()=>expect(api.createPersonalAgent).toHaveBeenCalledTimes(1));
 expect(verifyRuntime).toHaveBeenCalledExactlyOnceWith('n1',expect.objectContaining({main_runtime:'codex'}));
});

it('only links the latest thinking message with an authorized wait target', async () => {
 await setLanguage('zh');
 const wait = {kind:'retrying' as const, since_ms:1000, server_ms:181000, reason:'timeout' as const, session_id:'s/1',turn_id:'t'};
 const msg = {id:'m',sender_type:'user',sender_user_id:'me',agent_handling:'thinking',agent_wait:wait} as Message;
 const show = (messages: Message[]) => mount(<PersonalAgentCollaboration agentId="a" status={directAgentStatus(messages,'me',false)}/>);
 const first = show([msg]);
 expect(screen.getByRole('status')).toHaveTextContent('模型响应超时，正在自动重试…');
 expect(screen.getByRole('link',{name:'查看详情'})).toHaveAttribute('href','/settings/agents/a?view=work&wait_session=s%2F1&wait_turn=t');
 first.unmount();
 const second = show([{...msg,agent_wait:{kind:'quiet',since_ms:1000,server_ms:181000}}]);
 expect(screen.getByRole('status')).toHaveTextContent('仍在处理，已等待 3 分钟');
 expect(screen.queryByRole('link')).toBeNull();
 second.unmount();
 expect(directAgentStatus([msg], 'me', true)).toBe('accepted');
 expect(directAgentStatus([msg,{...msg,id:'new',agent_handling:'accepted'}], 'me', false)).toBe('accepted');
 expect(directAgentStatus([msg,{...msg,id:'new',agent_wait:undefined}], 'me', false)).toBe('thinking');
});
