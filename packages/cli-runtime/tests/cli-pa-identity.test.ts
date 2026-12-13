import { expect, it } from 'vitest';
import { HostMcpGateway, SecretRedactionCore } from '../src/index.js';
import type { ActiveTurnContext } from '../src/mcp/security-gate.js';

function setup() {
  const turn: ActiveTurnContext = {
    turnId: 't', sessionId: 's', conversationId: 'global:pa', inputSource: 'user',
    interactive: true, isExternalEvent: false, hasDirectOwnerRequest: false,
    unattendedFallback: 'deny', ownerRequestRefs: new Set(),
  };
  const sent: Record<string, unknown>[] = [];
  const gateway = new HostMcpGateway({
    agentId: 'pa', sessionId: 's', mode: 'global', personal: true, workspace: '.', agentHome: '.',
    getActiveTurn: () => turn, isToolAllowed: () => true,
    requestHumanApproval: async () => 'rejected', redaction: new SecretRedactionCore(),
    onProductCall: async (method, args) => {
      if (method === 'inbox' || method === 'read_messages') {
        return {
          delivery: args.target === 'watch' ? 'observer' : 'participant',
          messages: [
            { id: 'owner', sender: { type: 'user', is_owner: true } },
            { id: 'peer', sender: { type: 'user', is_owner: false } },
            { id: 'via-pa', pa_agent_id: 'pa', sender: { type: 'user', is_owner: true } },
          ],
        };
      }
      sent.push({ method, ...args });
      return { status: 'sent', message_id: 'receipt' };
    },
  });
  const call = (tool: string, args: Record<string, unknown>) =>
    gateway.dispatchToolCall(tool, args, 'call', new AbortController().signal);
  const represent = (ref: string) => call('send_user_message', { target: 'dest', text: 'Yes', request_ref: ref });
  return { call, sent, turn, represent, gateway };
}

it('keeps assistant delivery separate and strips host-only owner evidence before dispatch', async () => {
  const { call, sent, represent, gateway } = setup();
  const schema = gateway.listHostTools().find(t => t.name === 'send_user_message')!;
  expect(schema.inputSchema.required).toContain('request_ref');
  await call('send_message', { target: 'dest', text: 'Hello' });
  await call('inbox', { action: 'read', target: 'dm' });
  expect((await represent('owner')).isError).toBeFalsy();
  expect(sent).toEqual([
    { method: 'send_message', target: 'dest', text: 'Hello' },
    { method: 'send_user_message', target: 'dest', text: 'Yes' },
  ]);
});

it('never treats a claimed, observed, historical or represented owner as fresh authority', async () => {
  const { call, sent, turn, represent } = setup();
  await call('inbox', { action: 'read', target: 'watch' });
  await call('read_messages', { target: 'dm' });
  expect((await represent('owner')).isError).toBe(true);
  await call('inbox', { action: 'read', target: 'dm' });
  for (const id of ['peer', 'via-pa', '', 'fabricated']) expect((await represent(id)).isError).toBe(true);
  turn.isExternalEvent = true;
  expect((await represent('owner')).isError).toBe(true);
  turn.isExternalEvent = false;
  turn.interactive = false;
  expect((await represent('owner')).isError).toBe(true);
  expect(sent).toEqual([]);
});
