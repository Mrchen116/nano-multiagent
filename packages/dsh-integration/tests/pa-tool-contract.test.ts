import { crewdenTool, crewdenGuidance, paManagementGuidance } from '@nano/product-contracts/capabilities';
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

it('keeps default PA guidance small and leaves domain workflows to on-demand descriptions', () => {
  // Character ceilings make accidental reinsertion of a playbook visible without a tokenizer dependency.
  expect(crewdenGuidance.length + paManagementGuidance.length).toBeLessThan(1250);
  expect(JSON.stringify(crewdenTool).length).toBeLessThan(1024);
  expect(crewdenTool.description).toContain('domain');
  expect(crewdenGuidance).not.toMatch(/chat\.create_group|channels\.reconnect|events\.pause/);
  expect(crewdenGuidance).toContain('message.send');
  expect(crewdenGuidance).toContain('task.delete');
});
