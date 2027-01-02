import { expect, it } from 'vitest';
import { onboardingHttp } from '../src/im-onboarding-http.js';
import { nodeCommands } from '../src/node-rpc.js';

it('carries read-only reasoning through ordinary and sealed setup responses only', () => {
  const models = [
    { id: 'pro', reasoning: { kind: 'selectable', levels: ['off', 'low', 'high', 'max'], default: 'high' } },
    { id: 'fixed', reasoning: { kind: 'fixed' } },
    { id: 'legacy' },
  ];
  const status = {
    revision: 'r', default_model: '', workspace_base: '', models: [],
    services: [{ provider: 'deepseek', source: 'deepseek-official', display_name: 'DeepSeek', native: true, credential_stored: true, models }],
    catalog: [{ provider: 'deepseek-official', display_name: 'DeepSeek', models }],
  };
  const setup = nodeCommands['node.setup.request'];
  const sealed = nodeCommands['node.setup.sealed'];
  expect(onboardingHttp.setup.response.parse(setup.result.parse(status))).toEqual(status);
  expect(onboardingHttp.sealedSetup.response.parse(sealed.result.parse(status))).toEqual(status);

  const save = { action: 'verify_save', revision: 'r', operation_id: 'op', models };
  expect(setup.input.parse(save).models).toEqual(models.map(({ id }) => ({ id })));
  expect(sealed.input.shape.input.safeParse(save).success).toBe(false);
  expect(sealed.input.shape.input.safeParse({ ...save, models: [{ id: 'pro' }] }).success).toBe(true);
});
