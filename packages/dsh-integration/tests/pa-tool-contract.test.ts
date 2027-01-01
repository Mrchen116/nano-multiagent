import { crewdenTool } from '@nano/product-contracts/capabilities';
import { expect, it, vi } from 'vitest';
import { apply } from '../src/personal-security.js';

it('registers the shared crewden schema only for a personal agent', () => {
  const register = vi.fn();
  const ctx = { tools: { register }, systemPrompt: { section: vi.fn() } } as unknown as Parameters<typeof apply>[0];
  const config = { mode: 'global' } as Parameters<typeof apply>[1];
  const tools = () => register.mock.calls.map(([tool]) => tool).filter(tool => tool.name === 'crewden');

  apply(ctx, config);
  expect(tools()).toHaveLength(0);
  apply(ctx, { ...config, personal: { bindingId: 'b', ownerId: 'owner', conversationId: 'dm', epoch: 1 } });
  expect(tools()).toHaveLength(1);
  expect(tools()[0].parameters).toEqual(crewdenTool.inputSchema);
});
