import { describe, expect, it } from 'vitest';
import { productEventCluesGuidance } from '@nano/product-contracts/capabilities';
import { buildCliMainSystemPrompt } from '../src/runtime/prompt-builder.js';

describe('External CLI PA productEventCluesGuidance parity', () => {
  it('injects always-on productEventCluesGuidance into PA prompt even when crewden is excluded', async () => {
    const built = await buildCliMainSystemPrompt({
      config: {
        agentId: 'pa-cli',
        mainRuntime: 'codex',
        provider: 'codex',
        model: 'gpt-5',
        workspace: '/tmp/ws',
        mode: 'global',
        revision: '1',
        personal: { bindingId: 'b1', ownerId: 'owner-1', conversationId: 'dm-1', epoch: 1 },
      },
      runtime: 'codex',
      agentHome: '/tmp/home-nonexistent',
      enabledTools: ['inbox', 'send_message'],
      ownerRef: 'u_owner1',
    });
    expect(built.prompt).toContain(productEventCluesGuidance);
  });

  it('does not inject productEventCluesGuidance into ordinary non-PA agents', async () => {
    const built = await buildCliMainSystemPrompt({
      config: {
        agentId: 'ordinary-cli',
        mainRuntime: 'codex',
        provider: 'codex',
        model: 'gpt-5',
        workspace: '/tmp/ws',
        mode: 'global',
        revision: '1',
      },
      runtime: 'codex',
      agentHome: '/tmp/home-nonexistent',
      enabledTools: ['inbox', 'send_message'],
      ownerRef: 'u_owner1',
    });
    expect(built.prompt).not.toContain('<product-event-clues>');
  });
});
