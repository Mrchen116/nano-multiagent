import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { setLanguage } from '../../i18n';
import { PersonalAgentSettings } from './personal-agent-settings';
import { listConversations } from '../chat/chat-api';
import { PersonalAgentDialog } from './personal-agent-dialog';
import { PersonalAgentCollaboration } from './personal-agent-collaboration';
import * as api from './personal-agent-api';
import type { Conversation } from '../chat/chat-types';
vi.mock('./personal-agent-api');
vi.mock('../chat/chat-api');
const state:api.PersonalAgentState={binding:{binding_id:'pa1',agent_id:'a1',owner_id:'o1',owner_user_id:'u1',node_id:'n1',node_epoch:1,conversation_id:'pa-chat',display_name:'Aster',status:'active'},policy:{revision:4,excluded_conversation_ids:[]}};
const clients:QueryClient[]=[];
function mount(element:React.ReactNode) {
 const client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});clients.push(client);
 return render(<QueryClientProvider client={client}><MemoryRouter>{element}</MemoryRouter></QueryClientProvider>);
}
beforeEach(async()=>{
 vi.resetAllMocks();await act(async()=>setLanguage('en'));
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
 expect(first).toMatchObject({display_name:'Aster',node_id:'n1',collaboration_scope:'team'});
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
 expect(screen.getByRole('button',{name:'Team public'})).toHaveAttribute('aria-pressed','true');
 await userEvent.click(screen.getByRole('button',{name:'Private (you & your assistants)'}));
 expect(screen.getByRole('button',{name:'Private (you & your assistants)'})).toHaveAttribute('aria-pressed','true');
 expect(screen.getByText(/silently observes chats you allow/)).toBeInTheDocument();
 await userEvent.click(screen.getByRole('button',{name:'Create personal assistant'}));
 await waitFor(()=>expect(done).toHaveBeenCalledWith('pa-chat'));
 expect(vi.mocked(api.createPersonalAgent).mock.calls[0][0]).toMatchObject({collaboration_scope:'owner_only'});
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
 mount(<PersonalAgentCollaboration state={state}/>);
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
 mount(<PersonalAgentCollaboration state={state}/>);
 await userEvent.click(await screen.findByRole('button',{name:/Privacy protection/}));
 await userEvent.click(screen.getByRole('button',{name:'Got it'}));
 expect(await screen.findByRole('alert')).toHaveTextContent('Could not save');
 expect(screen.getByRole('button',{name:'Got it'})).toBeEnabled();
 expect(screen.getByRole('heading',{name:'Lin'})).toBeInTheDocument();
});

it('shows a saved owner request awaiting processing and removes it when processing completes',async()=>{
 const view=mount(<PersonalAgentCollaboration state={state} pendingOwnerInput/>);
 expect(screen.getByRole('status')).toHaveTextContent('Message sent. Waiting for your assistant');
 view.unmount();
 mount(<PersonalAgentCollaboration state={state} pendingOwnerInput={false}/>);
 expect(screen.queryByText('Message sent. Waiting for your assistant to receive it…')).not.toBeInTheDocument();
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
