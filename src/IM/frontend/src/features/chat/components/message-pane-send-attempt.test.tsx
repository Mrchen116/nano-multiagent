import { testConversation } from "../../../test/chat-records";
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import type { Conversation, Message } from '../chat-types';
import { lookupMessageAttempt } from '../chat-api';
import { MessagePane } from './message-pane';
import { listSendAttempts, prepareSendAttempt, removeSendAttempt } from './send-attempt-store';
import type { ComposerSnapshot } from './composer-draft-store';
import { readComposerSnapshot } from './composer-test-helpers';

vi.mock('../chat-api', () => ({ lookupMessageAttempt: vi.fn() }));
const conversation: Conversation = testConversation('chat', 'Assistant', 'u1');
function pane(extra: Partial<ComponentProps<typeof MessagePane>>) {
  return <MessagePane conversation={conversation} messages={[]} mentionCandidates={[]} selfUserId="u1" onSend={() => {}} {...extra} />;
}

beforeEach(() => { vi.mocked(lookupMessageAttempt).mockReset().mockResolvedValue(null); });

describe('ordinary composer send identity', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('persists before POST on plain HTTP, reuses the immutable key on bubble retry, and gives a new send a new identity', async () => {
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
    const user = userEvent.setup();
    const snapshots: unknown[] = [];
    const onSend = vi.fn(async (..._args: unknown[]) => {
      snapshots.push(await listSendAttempts('u1', 'chat'));
      throw new TypeError('connection lost');
    });
    render(pane({ onSend }));
    await user.type(screen.getByRole('textbox'), 'hello');
    await user.keyboard('{Enter}');
    // 0ms optimistic send clears and unlocks the composer immediately.
    expect(readComposerSnapshot(screen.getByRole('textbox')).draft).toBe('');
    expect(screen.getByRole('textbox')).toHaveAttribute('contenteditable', 'true');
    expect(screen.getByRole('textbox')).not.toHaveAttribute('aria-disabled', 'true');
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    const retryBtn = await screen.findByRole('button', { name: /Retry|重试/i });

    // Even if another tab removed the persisted attempt row, retrying this failed bubble reuses its original key.
    const stored = await listSendAttempts('u1', 'chat');
    expect(stored).toHaveLength(1);
    await removeSendAttempt(stored[0]!);
    await user.click(retryBtn);
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(2));
    const firstKey = onSend.mock.calls[0]![3];
    expect(firstKey).toEqual(expect.any(String));
    expect(onSend.mock.calls[1]![3]).toBe(firstKey);
    expect(snapshots[0]).toEqual([expect.objectContaining({ key: firstKey, text: 'hello' })]);

    // Meanwhile the user can compose and send a brand new message with a distinct key.
    await user.type(screen.getByRole('textbox'), 'hello edited');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(3));
    expect(onSend.mock.calls[2]![3]).not.toBe(firstKey);
    expect(onSend.mock.calls[2]![0]).toBe('hello edited');
  });

  it('restores an unfinished attempt as a failed tail bubble after remount without auto-POST and retries with its original key', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn().mockRejectedValue(new TypeError('response lost'));
    const submitted = { draft: 'persist me', draftMentions: [], pending: [{ url: '/upload/one', file_name: 'one' }], slashDismissed: false, revision: 'submitted' };
    const frozen = await prepareSendAttempt('u1', 'chat', submitted, { text: 'persist me', attachments: submitted.pending });
    render(pane({ onSend }));
    await waitFor(() => expect(lookupMessageAttempt).toHaveBeenCalledWith('chat', frozen.key, expect.anything()));
    expect(onSend).not.toHaveBeenCalled();
    expect(readComposerSnapshot(screen.getByRole('textbox')).draft).toBe('');
    expect(await screen.findByText('persist me')).toBeInTheDocument();
    const retryBtn = await screen.findByRole('button', { name: /Retry|重试/i });
    await user.click(retryBtn);
    await waitFor(() => expect(onSend).toHaveBeenCalledWith(frozen.text, frozen.attachments, undefined, frozen.key));
    expect(onSend.mock.calls[0]).toHaveLength(4);
  });

  it('merges recovered success without disturbing an unrelated composer draft', async () => {
    const submitted = { draft: 'old', draftMentions: [], pending: [], slashDismissed: false, revision: 'old-version' };
    await prepareSendAttempt('u1', 'chat', submitted, { text: 'old', attachments: [] });
    let confirm: (message: Message) => void = () => {};
    vi.mocked(lookupMessageAttempt).mockReturnValue(new Promise(resolve => { confirm = resolve; }));
    const store = new Map<string, ComposerSnapshot>([['chat', { ...submitted, draft: 'new draft', revision: 'new-version' }]]);
    const onRecovered = vi.fn();
    render(pane({ composerStore: store, onRecovered }));
    await waitFor(() => expect(lookupMessageAttempt).toHaveBeenCalled());
    const message = { id: 'original-message', conversation_id: 'chat', content: 'old' } as Message;
    await act(async () => confirm(message));
    await waitFor(() => expect(onRecovered).toHaveBeenCalledWith(message));
    expect(readComposerSnapshot(screen.getByRole('textbox')).draft).toBe('new draft');
    await waitFor(async () => expect(await listSendAttempts('u1', 'chat')).toEqual([]));
  });

  it('keeps a newly pasted image when an older send lookup completes', async () => {
    const submitted = { draft: 'old submission', draftMentions: [], pending: [], slashDismissed: false, revision: 'old-version' };
    await prepareSendAttempt('u1', 'chat', submitted, { text: 'old submission', attachments: [] });
    let confirm!: (message: Message | null) => void;
    vi.mocked(lookupMessageAttempt).mockReturnValue(new Promise(resolve => { confirm = resolve; }));
    const uploadAttachment = vi.fn(() => new Promise<{ url: string }>(() => {}));
    render(pane({ uploadAttachment }));
    await waitFor(() => expect(lookupMessageAttempt).toHaveBeenCalled());
    fireEvent.paste(screen.getByRole('textbox'), { clipboardData: { items: [], files: [new File(['image'], 'new.png', { type: 'image/png' })] } });
    expect(screen.getByRole('img', { name: 'new.png' })).toBeInTheDocument();
    await act(async () => confirm(null));
    expect(screen.getByRole('img', { name: 'new.png' })).toBeInTheDocument();
    expect(readComposerSnapshot(screen.getByRole('textbox')).draft).toBe('');
  });

  it('gives two successfully submitted identical messages distinct keys', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn().mockResolvedValue(undefined);
    render(pane({ onSend }));
    for (let index = 0; index < 2; index++) {
      await user.type(screen.getByRole('textbox'), 'same');
      await user.keyboard('{Enter}');
      await waitFor(() => expect(readComposerSnapshot(screen.getByRole('textbox')).draft).toBe(''));
    }
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(2));
    expect(onSend.mock.calls[0]![3]).toEqual(expect.any(String));
    expect(onSend.mock.calls[1]![3]).not.toBe(onSend.mock.calls[0]![3]);
  });

  it('surfaces a retryable failed bubble without calling onSend when durable storage cannot accept the send', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    const storage = vi.spyOn(indexedDB, 'open').mockImplementation(() => { throw new DOMException('Storage unavailable', 'QuotaExceededError'); });
    try {
      render(pane({ onSend }));
      await user.type(screen.getByRole('textbox'), 'keep this bubble');
      await user.keyboard('{Enter}');
      expect(await screen.findByText('keep this bubble')).toBeInTheDocument();
      expect(await screen.findByRole('button', { name: /Retry|重试/i })).toBeInTheDocument();
      expect(onSend).not.toHaveBeenCalled();
      expect(readComposerSnapshot(screen.getByRole('textbox')).draft).toBe('');
    } finally { storage.mockRestore(); }
  });
});
