import type { RuntimeClient } from '../../lib/client.js';

/** Submit ordinary text as the test owner. Callers observe acceptance and completion separately. */
export function submitOwnerText(client: RuntimeClient, sessionId: string, inputId: string, text: string) {
  return client.rpc.request('session.submit', {
    sessionId,
    inputId,
    mode: 'followup',
    content: [{ type: 'text', text }],
    source: { kind: 'human', actorId: 'owner', channel: 'test', messageId: inputId },
  });
}
