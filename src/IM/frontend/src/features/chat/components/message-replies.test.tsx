import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import '../../../i18n';
import type { Conversation, Message } from '../chat-types';
import { readComposerSnapshot, setComposerText } from './composer-test-helpers';
import { MessagePane } from './message-pane';
const conversation={id:'reply-chat',title:'Assistant',type:'direct',participants:[],participant_ids:[],created_at:'2026-01-01T00:00:00Z',is_pinned:false,is_muted:false,unread_count:0} as unknown as Conversation;
const original:Message={id:'original',conversation_id:conversation.id,sender:{type:'agent',id:'a',display_name:'Assistant'},sender_type:'agent',sender_user_id:'agent-user',content:'第二点：先验证再交付',attachments:[],created_at:'2026-01-01T00:00:00Z',delivery_status:'completed',permission_requests:[]};

it('clears the quoted reply at 0ms on send, preserves it on the failed optimistic bubble, and retries with the same key and reply target',async()=>{
  const onSend=vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
  render(<MemoryRouter><MessagePane conversation={conversation} messages={[original]} mentionCandidates={[]} onSend={onSend}/></MemoryRouter>);
  fireEvent.click(screen.getByTestId('message-reply-original'));
  expect(screen.getByTestId('composer-reply')).toHaveTextContent(original.content);
  const input=screen.getByRole('textbox');setComposerText(input,'展开这个');
  fireEvent.click(screen.getByRole('button',{name:'Send'}));
  expect(readComposerSnapshot(input).draft).toBe('');
  expect(screen.queryByTestId('composer-reply')).toBeNull();
  await waitFor(()=>expect(onSend).toHaveBeenCalledTimes(1));
  const retryBtn = await screen.findByRole('button',{name:/Retry|重试/i});
  fireEvent.click(retryBtn);
  await waitFor(()=>expect(onSend).toHaveBeenCalledTimes(2));
  expect(onSend.mock.calls[0][4]).toBe('original');expect(onSend.mock.calls[1][4]).toBe('original');expect(onSend.mock.calls[1][3]).toBe(onSend.mock.calls[0][3]);
});

it('offers attachment replies and cancellation, renders quotes, and excludes running and read-only messages',()=>{
  const attachment={...original,id:'file',content:'',attachments:[{url:'/file',file_name:'计划.pdf',content_type:'application/pdf'}]};
  const quote={message_id:original.id,sender:original.sender,content:original.content,attachments:[]};
  const {rerender}=render(<MemoryRouter><MessagePane conversation={conversation} messages={[attachment,{...original,id:'reply',reply_to:quote}]} mentionCandidates={[]} onSend={()=>{}}/></MemoryRouter>);
  fireEvent.click(screen.getByTestId('message-reply-file'));expect(screen.getByTestId('composer-reply')).toHaveTextContent('计划.pdf');
  fireEvent.click(screen.getByRole('button',{name:'Cancel reply'}));expect(screen.queryByTestId('composer-reply')).toBeNull();
  expect(screen.getByRole('link',{name:'View original message'})).toHaveAttribute('href',`/chat/${conversation.id}?message_id=original`);
  rerender(<MemoryRouter><MessagePane conversation={{...conversation,can_write:false}} messages={[original,{...original,id:'running',delivery_status:'running'}]} mentionCandidates={[]} onSend={()=>{}}/></MemoryRouter>);
  expect(screen.queryByTestId('message-reply-original')).toBeNull();expect(screen.queryByTestId('message-reply-running')).toBeNull();
});

it('flattens Markdown formatting and resolves mentions into plain single-line quote previews', () => {
  const convWithParticipants = {
    ...conversation,
    participants: [{ type: 'user', id: 'u-lin', user_id: 'u-lin', display_name: 'Lin Xia' }],
  } as unknown as Conversation;
  const markdownOriginal: Message = {
    ...original,
    id: 'md-orig',
    content: '### 方案\n- 复用 **PA 设置页** 和 `api_key`，参考 [设计稿](/tasks/tg_1)\n请 <mention type="user" target_id="u-lin"/> 确认',
  };
  const replyWithMarkdownQuote: Message = {
    ...original,
    id: 'md-reply',
    content: '好的',
    reply_to: {
      message_id: markdownOriginal.id,
      sender: { type: 'agent', id: 'zen', display_name: '禅' },
      content: markdownOriginal.content,
      attachments: [],
    },
  };
  const { container } = render(
    <MemoryRouter>
      <MessagePane
        conversation={convWithParticipants}
        messages={[markdownOriginal, replyWithMarkdownQuote]}
        mentionCandidates={[]}
        onSend={() => {}}
      />
    </MemoryRouter>,
  );

  const quoteLink = container.querySelector('.chat-message-quote')!;
  expect(quoteLink).not.toBeNull();
  // Only the sender header should be a <strong>; quoted Markdown must not inject nested <strong> elements.
  expect(quoteLink.querySelectorAll('strong')).toHaveLength(1);
  expect(quoteLink.querySelector(':scope > strong')).toHaveTextContent('禅');
  expect(quoteLink.querySelector(':scope > span')).toHaveTextContent(
    '方案 复用 PA 设置页 和 api_key，参考 设计稿 请 @Lin Xia 确认',
  );

  fireEvent.click(screen.getByTestId('message-reply-md-orig'));
  const composerReply = screen.getByTestId('composer-reply');
  expect(composerReply.querySelectorAll('strong')).toHaveLength(1);
  expect(composerReply.querySelector(':scope > div > span')).toHaveTextContent(
    '方案 复用 PA 设置页 和 api_key，参考 设计稿 请 @Lin Xia 确认',
  );
});

it('jumps to the quoted message with a temporary highlight that clears automatically', () => {
  vi.useFakeTimers();
  try {
    const quote = { message_id: original.id, sender: original.sender, content: original.content, attachments: [] };
    const { container } = render(
      <MemoryRouter>
        <MessagePane
          conversation={conversation}
          messages={[original, { ...original, id: 'reply', content: '收到', reply_to: quote }]}
          mentionCandidates={[]}
          onSend={() => {}}
        />
      </MemoryRouter>,
    );

    const originalNode = document.getElementById(`chat-message-${original.id}`)!;
    const scrollIntoView = vi.fn();
    originalNode.scrollIntoView = scrollIntoView;

    fireEvent.click(container.querySelector('.chat-message-quote')!);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' });
    expect(originalNode).toHaveClass('im-work-message-target');

    vi.advanceTimersByTime(1799);
    expect(originalNode).toHaveClass('im-work-message-target');

    vi.advanceTimersByTime(1);
    expect(originalNode).not.toHaveClass('im-work-message-target');
  } finally {
    vi.useRealTimers();
  }
});

it('keeps right-aligned persisted and optimistic quoted user bubbles on the definite-width selector chain without matching ordinary user replies', async () => {
  const quote = { message_id: original.id, sender: original.sender, content: original.content, attachments: [] };
  const selfSender = { type: 'user' as const, id: 'u-self', display_name: 'J' };
  const quotedSelfReply: Message = {
    ...original,
    id: 'self-quoted-short',
    sender: selfSender,
    sender_type: 'user',
    sender_user_id: 'u-self',
    content: '好',
    reply_to: quote,
  };
  const plainSelfReply: Message = {
    ...original,
    id: 'self-plain-short',
    sender: selfSender,
    sender_type: 'user',
    sender_user_id: 'u-self',
    content: '好',
  };
  const onSend = vi.fn().mockRejectedValue(new Error('offline'));
  const { container } = render(
    <MemoryRouter>
      <MessagePane
        conversation={conversation}
        messages={[original, quotedSelfReply, plainSelfReply]}
        selfUserId="u-self"
        mentionCandidates={[]}
        onSend={onSend}
      />
    </MemoryRouter>,
  );

  // Persisted quoted user reply must match the exact direct-child DOM chain targeted by global.css.
  const quotedRow = container.querySelector('#chat-message-self-quoted-short');
  expect(quotedRow).toHaveClass('chat-bubble--user');
  expect(quotedRow?.querySelector(':scope > .chat-bubble-column > .chat-bubble-card > .chat-message-quote')).not.toBeNull();

  // Persisted ordinary short user reply must stay outside the quoted selector so its bubble keeps shrink-to-fit sizing.
  const plainRow = container.querySelector('#chat-message-self-plain-short');
  expect(plainRow).toHaveClass('chat-bubble--user');
  expect(plainRow?.querySelector(':scope > .chat-bubble-column > .chat-bubble-card > .chat-message-quote')).toBeNull();

  // Optimistic quoted vs plain short user replies must match their respective DOM hierarchies.
  fireEvent.click(screen.getByTestId('message-reply-original'));
  const input = screen.getByRole('textbox');
  setComposerText(input, '嗯');
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));

  setComposerText(input, '哦');
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(onSend).toHaveBeenCalledTimes(2));

  const optimisticRows = Array.from(container.querySelectorAll('.chat-bubble--user.chat-bubble--optimistic'));
  expect(optimisticRows).toHaveLength(2);
  const optimisticQuoted = optimisticRows.find((el) => el.textContent?.includes('嗯'));
  const optimisticPlain = optimisticRows.find((el) => el.textContent?.includes('哦'));
  expect(optimisticQuoted?.querySelector(':scope > .chat-bubble-column > .chat-optimistic-bubble-row > .chat-bubble-card > .chat-message-quote')).not.toBeNull();
  expect(optimisticPlain?.querySelector(':scope > .chat-bubble-column > .chat-optimistic-bubble-row > .chat-bubble-card > .chat-message-quote')).toBeNull();

  const cssPath = resolve(dirname(fileURLToPath(import.meta.url)), '../../../styles/global.css');
  const css = readFileSync(cssPath, 'utf8');
  expect(css).toMatch(/\.chat-bubble--user:has\(>\s*\.chat-bubble-column\s*>\s*\.chat-bubble-card\s*>\s*\.chat-message-quote\)/);
  expect(css).toMatch(/\.chat-bubble--user:has\(>\s*\.chat-bubble-column\s*>\s*\.chat-optimistic-bubble-row\s*>\s*\.chat-bubble-card\s*>\s*\.chat-message-quote\)/);
  expect(css).toMatch(/\.chat-optimistic-bubble-row:has\(>\s*\.chat-bubble-card\s*>\s*\.chat-message-quote\)\s*\{\s*width:\s*100%;/);
  expect(css).toMatch(/\.chat-bubble-card:has\(>\s*\.chat-message-quote\)\s*\{\s*min-width:\s*min\(100%,\s*15rem\);/);
  expect(css).toMatch(/\.chat-optimistic-bubble-row\s*>\s*\.chat-bubble-card:has\(>\s*\.chat-message-quote\)\s*\{\s*min-width:\s*min\(calc\(100%\s*-\s*28px\),\s*15rem\);/);
});
