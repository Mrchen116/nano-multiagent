import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeConfiguration } from '../src/configuration.js';
import {
  NodeGuardrailService,
  resolveEffectiveGuardrailReviewer,
  resolveGuardrailStatus,
} from '../src/guardrail-service.js';
import type { ModelConfiguration } from '../src/model-types.js';
import type { AgentConfiguration } from '@nano/product-contracts';
import type { PartitionRuntime } from '../src/runtime-partitions.js';

function makeLlm(overrides: Partial<ModelConfiguration> = {}): ModelConfiguration {
  return {
    default_model: 'gpt-5-mini',
    providers: [
      {
        name: 'openai',
        display_name: 'OpenAI',
        protocol: 'openai-completions',
        base_url: 'https://api.openai.com/v1',
        models: [
          { name: 'gpt-5-mini', id: 'gpt-5-mini', display_name: 'GPT-5 Mini' },
          { name: 'gpt-5-nano', id: 'gpt-5-nano', display_name: 'GPT-5 Nano' },
        ],
      },
    ],
    ...overrides,
  };
}

describe('resolveGuardrailStatus & resolveEffectiveGuardrailReviewer', () => {
  it('follows explicit > default_model > first model > none priority', () => {
    expect(resolveGuardrailStatus(makeLlm({ providers: [], default_model: '' }))).toEqual({
      enabled: false,
      source: 'none',
      model: null,
      model_display_name: null,
    });
    expect(resolveEffectiveGuardrailReviewer(makeLlm({ providers: [], default_model: '' }))).toBeNull();

    expect(resolveGuardrailStatus(makeLlm())).toEqual({
      enabled: true,
      source: 'default_model',
      model: 'gpt-5-mini',
      model_display_name: 'GPT-5 Mini',
    });
    expect(resolveEffectiveGuardrailReviewer(makeLlm())).toEqual({
      provider: 'openai',
      model: 'gpt-5-mini',
    });

    expect(resolveGuardrailStatus(makeLlm({ tool_approval_model: 'gpt-5-nano' }))).toEqual({
      enabled: true,
      source: 'explicit',
      model: 'gpt-5-nano',
      model_display_name: 'GPT-5 Nano',
    });
    expect(resolveEffectiveGuardrailReviewer(makeLlm({ tool_approval_model: 'gpt-5-nano' }))).toEqual({
      provider: 'openai',
      model: 'gpt-5-nano',
    });

    // Missing default_model falls back to first registered model.
    expect(resolveGuardrailStatus(makeLlm({ default_model: 'missing-model' }))).toMatchObject({
      enabled: true,
      source: 'default_model',
      model: 'gpt-5-mini',
    });
  });
});

describe('NodeGuardrailService lifecycle, lazy wake, and deferred reclaim', () => {
  it('never wakes ordinary DSH on zero-API nodes and returns external_cli_self_governed', async () => {
    const startOrdinary = vi.fn();
    const service = new NodeGuardrailService({
      configuration: {
        value: { llm: makeLlm({ providers: [], default_model: '' }), node: { user_id: 'u1' } },
        agentHome: () => '/tmp/agent',
      } as unknown as NodeConfiguration,
      startOrdinary,
      getCliMain: () => undefined,
      findAgent: () => undefined,
      onReclaimIfIdle: async () => {},
    });

    const res = await service.reviewPa({
      agentId: 'pa_cli',
      kind: 'input',
      evidence: { current: { content: 'hi' }, previous: [] },
    });
    expect(res).toEqual({ decision: 'allow', reason: 'external_cli_self_governed' });
    expect(startOrdinary).not.toHaveBeenCalled();
  });

  it('defers reclaimDormantOrdinary while a review is in flight and triggers reclaim once it settles', async () => {
    let resolveReview!: (value: unknown) => void;
    const reviewPromise = new Promise(resolve => {
      resolveReview = resolve;
    });
    const ordinaryRequest = vi.fn(() => reviewPromise);
    const startOrdinary = vi.fn(async () => ({ request: ordinaryRequest }) as unknown as PartitionRuntime);
    const onReclaimIfIdle = vi.fn(async () => {});
    const paAgent: AgentConfiguration = {
      agentId: 'pa_cli',
      displayName: 'PA',
      mainRuntime: 'codex',
      provider: 'codex',
      model: 'gpt-5.4',
      mode: 'global',
      workspace: '/tmp/ws',
      revision: '1',
      personal: { bindingId: 'b1', ownerId: 'u_owner', conversationId: 'c_owner', epoch: 1 },
    };

    const service = new NodeGuardrailService({
      configuration: {
        value: { llm: makeLlm(), node: { user_id: 'u_owner' } },
        agentHome: () => '/tmp/agent',
      } as unknown as NodeConfiguration,
      startOrdinary,
      getCliMain: () => undefined,
      findAgent: () => paAgent,
      onReclaimIfIdle,
    });

    const pending = service.reviewPa({
      agentId: 'pa_cli',
      kind: 'input',
      evidence: { current: { content: 'hello' }, previous: [] },
    });
    await vi.waitFor(() => expect(service.inFlightCount).toBe(1));

    // Reclaim requested while review is in flight MUST be deferred.
    expect(service.requestReclaim()).toBe(false);
    expect(onReclaimIfIdle).not.toHaveBeenCalled();

    resolveReview({ decision: 'allow', reason: 'benign' });
    const verdict = await pending;
    expect(verdict).toEqual({ decision: 'allow', reason: 'benign' });
    expect(service.inFlightCount).toBe(0);
    expect(onReclaimIfIdle).toHaveBeenCalledTimes(1);
    expect(service.requestReclaim()).toBe(true);
  });
});

describe('NodeConfiguration last-API removal with pinned tool_approval_model', () => {
  it('allows removing the very last LLM API even if pinned as tool_approval_model and clears it cleanly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nano-node-guardrail-cfg-'));
    try {
      const cfgPath = join(dir, 'config.yaml');
      writeFileSync(cfgPath, JSON.stringify({
        node: { node_id: 'n1', node_name: 'Mac', user_id: 'u1' },
        im_service: { url: 'http://127.0.0.1:8000', token: 't' },
        llm: makeLlm({ tool_approval_model: 'gpt-5-nano' }),
        gateway: { workspace_base: dir, worker_runtimes: ['dsh', 'codex'], environment: { NANO_OWNER_CONFIG_ROOT: dir } },
        agents: [
          {
            agent_id: 'pa_cli',
            display_name: 'PA',
            workspace_root: join(dir, 'ws'),
            work_mode: 'global',
            main_runtime: 'codex',
            default_model: 'gpt-5.4',
            skills_selection_mode: 'explicit_denylist',
          },
        ],
      }));
      const config = await NodeConfiguration.read(cfgPath);

      expect(config.guardrailStatus()).toMatchObject({ enabled: true, source: 'explicit', model: 'gpt-5-nano' });
      expect(config.runtime(config.value.agents[0]!).guardrailEnabled).toBe(true);

      // Removing only the pinned model while another remains is still rejected.
      await expect(
        config.persistModels(
          {
            default_model: 'gpt-5-mini',
            providers: [
              {
                name: 'openai',
                display_name: 'OpenAI',
                protocol: 'openai-completions',
                base_url: 'https://api.openai.com/v1',
                models: [{ name: 'gpt-5-mini', id: 'gpt-5-mini', display_name: 'GPT-5 Mini' }],
              },
            ],
          },
          config.modelRevision,
        ),
      ).rejects.toThrow(/safety review model/i);

      // Removing the very last provider while explicitly pinned as tool_approval_model is blocked per spec!
      await expect(
        config.persistModels({ default_model: '', providers: [] }, config.modelRevision),
      ).rejects.toThrow(/safety review model/i);

      // Once unpinned (switched back to Auto), removing the very last provider succeeds cleanly!
      await config.persistRuntimeSettings({ tool_approval_model: null });
      await config.persistModels({ default_model: '', providers: [] }, config.modelRevision);
      expect(config.value.llm.tool_approval_model).toBeUndefined();
      expect(config.guardrailStatus()).toEqual({
        enabled: false,
        source: 'none',
        model: null,
        model_display_name: null,
      });
      expect(config.runtime(config.value.agents[0]!).guardrailEnabled).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('normalizes omitted llm section in zero-API config.yaml so external-CLI-only nodes start cleanly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nano-guardrail-no-llm-'));
    try {
      const configPath = join(dir, 'config.yaml');
      writeFileSync(
        configPath,
        [
          'node:',
          '  node_id: zero-api-node',
          'im_service:',
          '  url: http://127.0.0.1:8011',
          '  token: tok',
        ].join('\n'),
      );
      const config = await NodeConfiguration.read(configPath);
      expect(config.value.llm).toEqual({ default_model: '', providers: [] });
      expect(() => config.validateNodeSettings()).not.toThrow();
      expect(config.guardrailStatus()).toEqual({
        enabled: false,
        source: 'none',
        model: null,
        model_display_name: null,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
