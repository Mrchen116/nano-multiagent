import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import './interactive-card';
import { InteractionSubmissionError } from './submission-error';
import { readComposerSnapshot, setComposerText } from '../components/composer-test-helpers';
import { MessagePane } from '../components/message-pane';
import { readInteractionDraft, saveInteractionDraft } from '../chat-api';
import { resetInteractionBackground } from '../interaction-background';
import type { Conversation, Message } from '../chat-types';
vi.mock('../chat-api', () => ({readInteractionDraft:vi.fn(),saveInteractionDraft:vi.fn()}));
const conversation={id:'chat',title:'Planner',type:'direct',direct_kind:'agent',participants:[{type:'agent',id:'a1',display_name:'Planner'}],participant_ids:['a1'],can_write:true} as Conversation;
const card={id:'card',conversation_id:'chat',sender:{type:'agent',id:'a1',display_name:'Planner'},sender_user_id:'a1',sender_type:'agent',content:'',attachments:[],created_at:'2026-10-19T08:00:00Z',delivery_status:'completed',permission_requests:[],interactive:{format:'openui',catalog_version:'nano-iui-1',source:`$body = "周六见"
root = Col([form])
form = Form([TextArea($body, "消息草稿", "编辑草稿"), Button("继续修改", @SendToChat("继续修改"))])`}} as Message;
function getChatComposer(): HTMLElement {
 const form = document.querySelector<HTMLFormElement>('.chat-pane-composer');
 if (!form) throw new Error('Expected .chat-pane-composer form');
 return within(form).getByRole('textbox');
}
beforeEach(()=>{
 // Draft handles, failures and watermarks are module state shared by every card/composer.
 resetInteractionBackground();
 vi.mocked(readInteractionDraft).mockResolvedValue({draft_revision:0,state:{},submission_message_id:null});
 vi.mocked(saveInteractionDraft).mockResolvedValue({draft_revision:1,state:{},submission_message_id:null});
});
describe('interactive choices and handwritten requests',()=>{
 it('keeps owner-observed collaboration cards readable without editable fields or submission',async()=>{
  const send=vi.fn();
  render(<MessagePane conversation={{...conversation,direct_kind:'agent-agent',can_write:false,is_observer:true}} messages={[card]} selfUserId="u1" mentionCandidates={[]} onSend={send}/>);
  const draft=await screen.findByPlaceholderText('编辑草稿');
  expect(draft).toBeDisabled();
  const submit=screen.getByRole('button',{name:'继续修改'});
  expect(submit).toBeDisabled();
  fireEvent.click(submit);
  expect(send).not.toHaveBeenCalled();
  expect(saveInteractionDraft).not.toHaveBeenCalled();
  expect(document.querySelector('.chat-pane-composer')).toBeNull();
 });
 it('shows readable choices and an explicit queued status until delivery resumes',()=>{
  const reply={...card,id:'reply',interactive:undefined,sender:{type:'user',id:'u1'},sender_user_id:'u1',sender_type:'user',content:'',delivery_status:'pending',interaction_reply:{source_message_id:'card',source_summary:'行程',agent_id:'a1',state:{},fields:[{name:'mode',label:'方式',value:'bike',display_value:'骑行'}]}} as Message;
  const view=render(<MessagePane conversation={conversation} messages={[reply]} selfUserId="u1" mentionCandidates={[]} onSend={vi.fn()}/>);
  expect(screen.getByText('骑行')).toBeInTheDocument();
  expect(screen.queryByText('bike')).not.toBeInTheDocument();
  expect(screen.getByText(/已保存，等待 Agent 处理|Saved, waiting for Agent/)).toBeInTheDocument();
  view.rerender(<MessagePane conversation={conversation} messages={[{...reply,delivery_status:'running'}]} selfUserId="u1" mentionCandidates={[]} onSend={vi.fn()}/>);
  expect(screen.queryByText(/已保存，等待 Agent 处理|Saved, waiting for Agent/)).not.toBeInTheDocument();
 });
 it('saves the edited card first and sends private-chat text without a client-chosen background',async()=>{
  const send=vi.fn().mockResolvedValue(undefined);
  render(<MessagePane conversation={conversation} messages={[card]} selfUserId="u1" mentionCandidates={[]} onSend={send}/>);
  const field=await screen.findByPlaceholderText('编辑草稿', {}, {timeout:5000});
  // The lazy renderer mounts the field before its initial state is hydrated.
  await waitFor(()=>expect(field).toHaveValue('周六见'));
  fireEvent.change(field,{target:{value:'私聊新草稿'}});
  const composer=getChatComposer();
  setComposerText(composer,'先别发送，帮我解释');fireEvent.submit(composer.closest('form')!);
  // The centre derives and freezes the background, so the wire call carries content and
  // attachments only — never a "which cards to attach" decision from this client.
  await waitFor(()=>expect(send).toHaveBeenCalledWith('先别发送，帮我解释',[],undefined,expect.any(String)));
  expect(send.mock.calls[0]).toHaveLength(4);
  // Sending inside the debounce window still persists the edit first, which is what lets
  // the centre carry it.
  expect(saveInteractionDraft).toHaveBeenCalledWith('chat','card',expect.any(Number),expect.objectContaining({'$body':'私聊新草稿'}));
  expect(screen.queryByText(/将附带当前选择|Current choices will be attached|草稿已保存|Draft saved/)).not.toBeInTheDocument();
  await waitFor(()=>expect(readComposerSnapshot(composer).draft).toBe(''));
  setComposerText(composer,'你好，换个话题');fireEvent.submit(composer.closest('form')!);
  await waitFor(()=>expect(send).toHaveBeenCalledTimes(2));
  expect(send.mock.calls[1]).toHaveLength(4);
 });
 it('sends group text without a background and without waiting for card drafts',async()=>{
  // A group message carries nothing, so a card edit that cannot save must not block chat.
  vi.mocked(saveInteractionDraft).mockRejectedValue(new Error('offline'));
  const send=vi.fn().mockResolvedValue(undefined);
  render(<MessagePane conversation={{...conversation,type:'group'}} messages={[card]} selfUserId="u1" mentionCandidates={[]} onSend={send}/>);
  fireEvent.change(await screen.findByPlaceholderText('编辑草稿'),{target:{value:'群内私人草稿'}});
  const composer=getChatComposer();
  setComposerText(composer,'解释一下');fireEvent.submit(composer.closest('form')!);
  await waitFor(()=>expect(send).toHaveBeenCalledWith('解释一下',[],undefined,expect.any(String)));
  expect(send.mock.calls[0]).toHaveLength(4);
  // No composer-level block either: here a failed card save has nothing to carry.
  expect(document.querySelector('.draft-failure')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'继续修改'}));
  await waitFor(()=>expect(send).toHaveBeenLastCalledWith('',[],expect.objectContaining({event:expect.objectContaining({message:'继续修改'}),state:expect.objectContaining({'$body':'群内私人草稿'})}),expect.any(String)));
 });
 it('leaves typed input untouched when the card button is used',async()=>{
  const send=vi.fn().mockResolvedValue(undefined);
  render(<MessagePane conversation={conversation} messages={[card]} selfUserId="u1" mentionCandidates={[]} onSend={send}/>);
  const button=await screen.findByRole('button',{name:'继续修改'});
  const composer=getChatComposer();
  setComposerText(composer,'这是还没发出的补充');
  fireEvent.click(button);
  await waitFor(()=>expect(send).toHaveBeenCalledWith('',[],expect.objectContaining({event:expect.objectContaining({message:'继续修改'})}),expect.any(String)));
  expect(readComposerSnapshot(composer).draft).toBe('这是还没发出的补充');
 });
});

it('retries an unconfirmed send verbatim even after the card changed, because the identity is content plus attachments',async()=>{
 const send=vi.fn().mockRejectedValueOnce(new Error('network')).mockRejectedValueOnce(new Error('network')).mockResolvedValue(undefined);
 render(<MessagePane conversation={conversation} messages={[card]} selfUserId="u1" mentionCandidates={[]} onSend={send}/>);
 const field=await screen.findByPlaceholderText('编辑草稿');
 fireEvent.change(field,{target:{value:'第一版草稿'}});
 const composer=getChatComposer();
 setComposerText(composer,'解释现在的选择');
 fireEvent.submit(composer.closest('form')!);
 expect(readComposerSnapshot(composer).draft).toBe('');
 expect(composer).not.toHaveAttribute('aria-disabled','true');
 expect(composer).toHaveAttribute('contenteditable','true');
 const retry = await screen.findByRole('button',{name:/Retry|重试/i});
 fireEvent.click(retry);
 await waitFor(()=>expect(send).toHaveBeenCalledTimes(2));
 expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
 expect(send.mock.calls[0][3]).toEqual(expect.any(String));
 const retryAgain = await screen.findByRole('button',{name:/Retry|重试/i});
 fireEvent.change(field,{target:{value:'继续在本地探索'}});
 fireEvent.click(retryAgain);
 await waitFor(()=>expect(send).toHaveBeenCalledTimes(3));
 // A card edit no longer mints a new identity: the same content and attachments keep the
 // frozen key, so the retry cannot turn "carried" into "not carried".
 expect(send.mock.calls[2]).toEqual(send.mock.calls[0]);
 expect(field).toHaveValue('继续在本地探索');
});

it('saves every edited card in the conversation before the single send it belongs to',async()=>{
 const log:string[]=[];
 vi.mocked(saveInteractionDraft).mockImplementation(async (_cid,mid,revision) => {
  log.push(`save:${mid}:${revision}`); return {draft_revision: revision+1, state:{}, submission_message_id: null};
 });
 const send=vi.fn().mockImplementation(async (...args:unknown[])=>{log.push(`send:${String(args[0])}`);});
 const second={...card,id:'other-card',content:'另一个草稿',interactive:{...card.interactive!,source:card.interactive!.source.replace('编辑草稿','另一份草稿')}};
 render(<MessagePane conversation={conversation} messages={[card,second]} selfUserId="u1" mentionCandidates={[]} onSend={send}/>);
 const first=await screen.findByPlaceholderText('编辑草稿');const other=await screen.findByPlaceholderText('另一份草稿');
 fireEvent.change(other,{target:{value:'第二张的修改'}});
 fireEvent.change(first,{target:{value:'第一张的修改'}});
 // 500ms 防抖窗口内直接发送：flush 必须先把两张卡都落库，再发这一条。
 const composer=getChatComposer();
 setComposerText(composer,'对比这两份草稿');fireEvent.submit(composer.closest('form')!);
 await waitFor(()=>expect(send).toHaveBeenCalledTimes(1));
 expect(send.mock.calls[0]).toHaveLength(4);
 expect(log.filter(entry=>entry.startsWith('save:')).sort()).toEqual(['save:card:0','save:other-card:0']);
 expect(log.at(-1)).toBe('send:对比这两份草稿');
 // Only one message is sent: the two edits travel as one derived background, not as two
 // client-tracked selections.
 expect(send).toHaveBeenCalledTimes(1);
});
