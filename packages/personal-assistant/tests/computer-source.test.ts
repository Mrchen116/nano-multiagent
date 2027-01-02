import { expect, it } from 'vitest';
import { InboxStore } from '../src/inbox.js';
import type { RelayInput } from '@nano/product-contracts';

it('admits the addressed owner and verified owner PA on non-PA Global Inbox reads while rejecting peer PAs, unverified agents, and PA self-echo', () => {
  const inbox = new InboxStore(':memory:');
  try {
    for (const [id, sender, addressed, represents] of [
      ['a', 'owner', true, undefined],
      ['b', 'peer', true, undefined],
      ['c', 'owner', false, undefined],
      ['pa', 'assistant', true, { id: 'owner', name: 'Owner' }],
      ['peer-pa', 'peer-assistant', true, { id: 'peer', name: 'Peer' }],
      ['spoof-pa', 'spoof-assistant', true, undefined],
    ] as const) {
      const isAgent = id === 'pa' || id === 'peer-pa' || id === 'spoof-pa';
      const input: RelayInput = {
        relay_task_id: id,
        agent_id: 'E',
        conversation_id: 'group',
        idempotency_key: id,
        metadata: { conversation_type: 'group', explicit_mentioned_agent_ids: addressed ? ['E'] : [] },
        message: {
          id,
          content: id === 'pa' ? '把剪贴板里的配置整理一下' : '把我刚复制的内容整理一下',
          sender_user_id: sender,
          sender_type: isAgent ? 'agent' : 'user',
          ...(isAgent ? { sender: { display_name: 'Personal Agent', ...(represents ? { represents } : {}) } } : {}),
          attachments: [],
        },
      };
      inbox.acceptRelay(input, true);
    }
    const page = inbox.read('E', 'root', 'read', { target: 'group' });
    const source = (id: string, personal = false) => inbox.computerRequest('E', 'owner', 'root', 'read', id, personal);
    expect(source('a')).toBeUndefined();
    inbox.commitRead('root', 'read', [{ type: 'text', text: JSON.stringify(page) }], false, 1);
    expect(source('a')).toEqual({
      id: 'a',
      text: '把我刚复制的内容整理一下',
      ownerContext: '把我刚复制的内容整理一下\n把剪贴板里的配置整理一下',
    });
    expect(source('b')).toBeUndefined();
    expect(source('c')).toBeUndefined();
    expect(source('pa')).toEqual({
      id: 'pa',
      text: '把剪贴板里的配置整理一下',
      ownerContext: '把我刚复制的内容整理一下\n把剪贴板里的配置整理一下',
    });
    expect(source('pa', true)).toBeUndefined();
    expect(source('peer-pa')).toBeUndefined();
    expect(source('spoof-pa')).toBeUndefined();
    expect(inbox.claimComputerClipboard('owner', 'a')).toBe(true);
    expect(inbox.claimComputerClipboard('owner', 'a')).toBe(false);
    expect(inbox.claimComputerClipboard('owner', 'pa')).toBe(true);
    expect(inbox.claimComputerClipboard('owner', 'pa')).toBe(false);

    // Multi-turn owner history is scoped to the exact same target and fenced by afterReads
    inbox.acceptRelay(
      {
        relay_task_id: 'other-chat-1',
        agent_id: 'E',
        conversation_id: 'other-dm',
        idempotency_key: 'other-chat-1',
        metadata: { conversation_type: 'direct', explicit_mentioned_agent_ids: [] },
        message: {
          id: 'other-chat-1',
          content: '看看「草稿 B」窗口',
          sender_user_id: 'owner',
          sender_type: 'user',
          attachments: [],
        },
      },
      true,
    );
    const otherPage = inbox.read('E', 'root', 'read-other', { target: 'other-dm' });
    inbox.commitRead('root', 'read-other', [{ type: 'text', text: JSON.stringify(otherPage) }], false, 2);

    inbox.acceptRelay(
      {
        relay_task_id: 'd',
        agent_id: 'E',
        conversation_id: 'group',
        idempotency_key: 'd',
        metadata: { conversation_type: 'group', explicit_mentioned_agent_ids: ['E'] },
        message: {
          id: 'd',
          content: '截个图发给我',
          sender_user_id: 'owner',
          sender_type: 'user',
          attachments: [],
        },
      },
      true,
    );
    const page2 = inbox.read('E', 'root', 'read-2', { target: 'group' });
    inbox.commitRead('root', 'read-2', [{ type: 'text', text: JSON.stringify(page2) }], false, 3);

    expect(inbox.computerRequest('E', 'owner', 'root', 'read-2', 'd', false)).toEqual({
      id: 'd',
      text: '截个图发给我',
      ownerContext: '把我刚复制的内容整理一下\n把剪贴板里的配置整理一下\n截个图发给我',
    });
    expect(inbox.computerRequest('E', 'owner', 'root', 'read-2', 'd', false, ['read-2'])).toEqual({
      id: 'd',
      text: '截个图发给我',
    });
  } finally {
    inbox.close();
  }
});

it('projects computer operations to Work without private input or result content', async () => {
  const { toolPresentation } = await import('../src/presentation.js');
  const call = {
    type: 'tool/call',
    seq: 1,
    time: 10,
    data: {
      name: 'computer_use',
      callId: 'call',
      arguments: JSON.stringify({ surface: 'desktop', action: 'type', input: { text: 'PRIVATE_INPUT' } }),
    },
  };
  const end = {
    type: 'tool/result',
    seq: 2,
    time: 20,
    data: { message: { toolCallId: 'call', content: [{ type: 'text', text: 'PRIVATE_RESULT' }] } },
  };
  const invalid = { ...call, data: { ...call.data, arguments: 'null' } };
  expect(toolPresentation(invalid, [invalid])?.input.action).toBe('operation');
  for (const event of [call, end]) {
    const projected = toolPresentation(event, [call, end]);
    expect(projected).toMatchObject({ name: 'computer_use', input: { surface: 'desktop', action: 'type' } });
    expect(JSON.stringify(projected)).not.toContain('PRIVATE_');
  }

  const listCall = {
    type: 'tool/call',
    seq: 3,
    time: 30,
    data: {
      name: 'computer_use',
      callId: 'list-call',
      arguments: JSON.stringify({ surface: 'desktop', action: 'list_windows', input: { app: 'PRIVATE_APP' } }),
    },
  };
  const failedFromContent = {
    type: 'tool/result',
    seq: 4,
    time: 45,
    data: {
      message: {
        toolCallId: 'list-call',
        isError: true,
        content: [{ type: 'text', text: 'Accessibility permission is required to list windows\nsecond line' }],
      },
    },
  };
  const projectedFail = toolPresentation(failedFromContent, [listCall, failedFromContent]);
  expect(projectedFail).toMatchObject({
    name: 'computer_use',
    status: 'failed',
    input: { surface: 'desktop', action: 'list_windows' },
    output: 'desktop list_windows (failed: accessibility_permission_required)',
    duration_ms: 15,
  });
  expect(JSON.stringify(projectedFail)).not.toContain('PRIVATE_APP');

  const deniedResult = {
    type: 'tool/result',
    seq: 5,
    time: 50,
    data: {
      error: { name: 'NanoApprovalDenied', message: 'Owner denied foreground takeover on https://bank.example/transfer?token=SECRET_TOK' },
      message: { toolCallId: 'list-call', isError: true, content: [] },
    },
  };
  const projectedDenied = toolPresentation(deniedResult, [listCall, deniedResult]);
  expect(projectedDenied).toMatchObject({
    status: 'failed',
    reason: 'denied',
    output: 'desktop list_windows (failed: approval_denied)',
  });
  expect(JSON.stringify(projectedDenied)).not.toContain('SECRET_TOK');
  expect(JSON.stringify(projectedDenied)).not.toContain('bank.example');

  // Sensitive Playwright URLs, form values, guardrail free text, and echoed restricted key inputs must never leak to Work.
  const browserCall = {
    type: 'tool/call',
    seq: 6,
    time: 60,
    data: {
      name: 'computer_use',
      callId: 'browser-call',
      arguments: JSON.stringify({ surface: 'browser', action: 'click', input: { ref: 'e12' } }),
    },
  };
  const playwrightLeak = {
    type: 'tool/result',
    seq: 7,
    time: 70,
    data: {
      message: {
        toolCallId: 'browser-call',
        isError: true,
        content: [{ type: 'text', text: 'locator.click: Target closed on https://mail.corp/inbox?session=SECRET_COOKIE while filling SSN=123-45-6789' }],
      },
    },
  };
  const projectedPlaywright = toolPresentation(playwrightLeak, [browserCall, playwrightLeak]);
  expect(projectedPlaywright).toMatchObject({
    status: 'failed',
    output: 'browser click (failed: backend_error)',
  });
  expect(JSON.stringify(projectedPlaywright)).not.toMatch(/SECRET_COOKIE|123-45-6789|mail\.corp/);

  const gateLeak = {
    type: 'tool/result',
    seq: 8,
    time: 80,
    data: {
      message: {
        toolCallId: 'browser-call',
        isError: true,
        content: [{ type: 'text', text: '[host-security-gate:denied] computer_use(browser:click) blocked by safety review: page mentions PRIVATE_SALARY_999' }],
      },
    },
  };
  const projectedGate = toolPresentation(gateLeak, [browserCall, gateLeak]);
  expect(projectedGate).toMatchObject({
    status: 'failed',
    output: 'browser click (failed: approval_denied)',
  });
  expect(JSON.stringify(projectedGate)).not.toContain('PRIVATE_SALARY_999');

  const restrictedKeyLeak = {
    type: 'tool/result',
    seq: 9,
    time: 90,
    data: {
      message: {
        toolCallId: 'list-call',
        isError: true,
        content: [{ type: 'text', text: 'Unsupported or restricted key "MY_SECRET_PASS_42". Use describe for permitted desktop keys.' }],
      },
    },
  };
  const projectedKey = toolPresentation(restrictedKeyLeak, [listCall, restrictedKeyLeak]);
  expect(projectedKey).toMatchObject({
    status: 'failed',
    output: 'desktop list_windows (failed: action_not_permitted)',
  });
  expect(JSON.stringify(projectedKey)).not.toContain('MY_SECRET_PASS_42');
});
