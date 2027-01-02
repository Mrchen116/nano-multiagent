import { createTestQueryClient, withDataRouter } from '../../../test/query-providers';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../../i18n';
import { TEST_AUTH_USER } from '../../../test/render-router';
import { useAuthStore } from '../../auth/auth-store';
import { getOnboarding, setupNode, type SetupStatus } from '../../onboarding/onboarding-api';
import { resolveProviderBrand } from '../shared/brand-logo';
import { humanizeModelLabel } from './humanize-model-label';
import { ModelsPage } from './models-page';

vi.mock('../../onboarding/onboarding-api');

const node = { node_id: 'mac-1', node_name: 'MacBook Pro', alias: null, status: 'online' };
const install = { available: true, origin: 'https://nano.test', command: '', script_url: '' };

const multiModelStatus: SetupStatus = {
  revision: 'rev-1',
  default_model: 'anthropic:claude-sonnet-4-5',
  workspace_base: '/workspaces',
  models: [
    { provider: 'anthropic', model: 'anthropic:claude-sonnet-4-5' },
    { provider: 'anthropic', model: 'anthropic:claude-opus-4-5' },
    { provider: 'anthropic', model: 'anthropic:claude-haiku-4-5' },
  ],
  guardrail: {
    enabled: true,
    source: 'default_model',
    model: 'codexOAuth:gpt-6-luna',
    model_display_name: null,
  },
  services: [
    {
      provider: 'anthropic',
      display_name: 'Anthropic',
      native: false,
      source: 'custom',
      protocol: 'anthropic-messages',
      base_url: 'https://api.anthropic.com',
      credential_stored: true,
      models: [
        { id: 'claude-sonnet-4-5', display_name: 'Claude Sonnet 4.5', input: ['text', 'image'] },
        { id: 'claude-opus-4-5', display_name: 'Claude Opus 4.5', input: ['text', 'image'] },
        { id: 'claude-haiku-4-5', display_name: 'Claude Haiku 4.5', input: ['text'] },
      ],
    },
  ],
  catalog: [
    { provider: 'openai', display_name: 'OpenAI', models: [{ id: 'gpt-5', name: 'GPT-5' }] },
    { provider: 'openai-codex', display_name: 'ChatGPT', models: [{ id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' }] },
  ],
};

function mountModelsPage() {
  const cache = createTestQueryClient({ queries: { gcTime: 0 } });
  const router = createMemoryRouter([{ path: '/settings/models', element: <ModelsPage /> }], {
    initialEntries: ['/settings/models'],
  });
  return render(withDataRouter(cache, router));
}

describe('consumer models UX (feat-1202)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    setLanguage('zh');
    useAuthStore.getState().setSession({ access_token: 'tok', user: TEST_AUTH_USER });
    vi.mocked(getOnboarding).mockResolvedValue({ nodes: [node], agents: [], install });
    vi.mocked(setupNode).mockResolvedValue(multiModelStatus);
  });

  it('humanizes internal routing prefixes while preserving Ollama/OpenRouter model tags', () => {
    expect(humanizeModelLabel('codexOAuth:gpt-6-luna')).toBe('gpt-6-luna');
    expect(humanizeModelLabel('nano-e0d3ee43-9b16-4600-baa4-41b7e096da9b/deepseek:deepseek-v4-flash')).toBe(
      'deepseek-v4-flash',
    );
    expect(humanizeModelLabel('anthropic:claude-sonnet-4-5')).toBe('claude-sonnet-4-5');
    expect(humanizeModelLabel('qwen2.5:7b')).toBe('qwen2.5:7b');
    expect(humanizeModelLabel('llama3:8b')).toBe('llama3:8b');
    expect(humanizeModelLabel('mistral:latest')).toBe('mistral:latest');
    expect(humanizeModelLabel('deepseek-r1:free')).toBe('deepseek-r1:free');
  });

  it('renders humanized guardrail model, model preview chips, and zero native <details> on the list view', async () => {
    const { container } = mountModelsPage();
    expect(await screen.findByRole('heading', { name: 'Anthropic' })).toBeInTheDocument();

    expect(screen.getByText(/gpt-6-luna/)).toBeVisible();
    expect(container.textContent).not.toContain('codexOAuth:gpt-6-luna');
    expect(container.querySelectorAll('details')).toHaveLength(0);

    // Preview chips are visible before expanding the full inventory.
    expect(screen.getByTestId('model-service-preview-chips')).toHaveTextContent('Claude Sonnet 4.5');
  });

  it('collapses saved multi-model rows by default, expands single row with stable row keys, and auto-expands newly added rows', async () => {
    const user = userEvent.setup();
    const { container } = mountModelsPage();
    await user.click(await screen.findByRole('button', { name: '编辑 Anthropic' }));

    expect(container.querySelectorAll('details')).toHaveLength(0);
    // Editing an existing saved service hides the list-level ChatGPT subscription card.
    expect(screen.queryByText('登录 ChatGPT 订阅')).not.toBeInTheDocument();
    const rows = screen.getAllByTestId('model-compact-row');
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.getAttribute('data-expanded'))).toEqual(['false', 'false', 'false']);

    // Expand the 2nd row (Claude Opus 4.5): all tuning fields are immediately visible in 1 click.
    await user.click(within(rows[1]!).getByTestId('model-compact-toggle'));
    expect(rows[1]).toHaveAttribute('data-expanded', 'true');
    expect(within(rows[1]!).getByLabelText('模型 ID')).toBeVisible();
    expect(within(rows[1]!).getByLabelText('上下文窗口')).toBeVisible();

    // Removing the 1st row keeps Claude Opus 4.5 expanded via stable row key instead of shifting index.
    await user.click(within(rows[0]!).getByRole('button', { name: /移除模型/ }));
    const afterRemove = screen.getAllByTestId('model-compact-row');
    expect(afterRemove).toHaveLength(2);
    expect(afterRemove[0]).toHaveAttribute('data-expanded', 'true');
    expect(within(afterRemove[0]!).getByLabelText('模型 ID')).toHaveValue('claude-opus-4-5');
    expect(afterRemove[1]).toHaveAttribute('data-expanded', 'false');

    // Clicking "+ 添加模型" appends a blank row, auto-expands it without a dead "收起" button, and focuses its Model ID input.
    await user.click(screen.getByRole('button', { name: '＋ 添加模型' }));
    const afterAdd = screen.getAllByTestId('model-compact-row');
    expect(afterAdd).toHaveLength(3);
    expect(afterAdd[2]).toHaveAttribute('data-expanded', 'true');
    expect(within(afterAdd[2]!).queryByTestId('model-compact-toggle')).toBeNull();
    const newIdInput = within(afterAdd[2]!).getByLabelText('模型 ID');
    expect(newIdInput).toBeVisible();
    expect(newIdInput).toHaveFocus();
  });

  it('portals ModelIdCombobox menu to document.body (escaping container overflow), sorts dated snapshots below primary models, and disables already-added models', async () => {
    const user = userEvent.setup();
    vi.mocked(setupNode).mockResolvedValue({
      ...multiModelStatus,
      services: [],
      catalog: [
        {
          provider: 'openai',
          display_name: 'OpenAI',
          models: [
            { id: 'chat-latest', name: 'Chat Latest' },
            { id: 'gpt-4o-2024-08-06', name: 'GPT-4o (2024-08-06)' },
            { id: 'gpt-5.4', name: 'GPT-5.4' },
            { id: 'gpt-4.1', name: 'GPT-4.1' },
          ],
        },
      ],
    });

    const { container } = mountModelsPage();
    await user.click(await screen.findByRole('button', { name: '＋ 添加服务' }));
    await user.click(await screen.findByRole('button', { name: '＋ 添加模型' }));

    // New row opens its combobox menu in document.body portal (outside .model-compact-list container!)
    const menu = await screen.findByTestId('model-id-combobox-menu');
    expect(document.body.contains(menu)).toBe(true);
    expect(container.contains(menu)).toBe(false);

    // Primary models (gpt-5.4, gpt-4.1) appear BEFORE dated snapshot (gpt-4o-2024-08-06), and already-added chat-latest is disabled at the end with "已添加"
    const options = within(menu).getAllByRole('option');
    expect(options.map((el) => el.querySelector('.model-combobox-option-id')?.textContent)).toEqual([
      'gpt-5.4',
      'gpt-4.1',
      'gpt-4o-2024-08-06',
      'chat-latest',
    ]);
    expect(options[3]).toBeDisabled();
    expect(options[3]).toHaveTextContent('已添加');

    await user.click(options[0]!);
    const rows = screen.getAllByTestId('model-compact-row');
    expect(within(rows[1]!).getByLabelText('模型 ID')).toHaveValue('gpt-5.4');
    // Once filled, the collapse button becomes available
    // Escape closes the combobox; clicking the already-focused input reopens it; Tabbing away dismisses it
    const modelIdInput = within(rows[1]!).getByLabelText('模型 ID');
    await user.click(modelIdInput);
    expect(screen.getByTestId('model-id-combobox-menu')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('model-id-combobox-menu')).toBeNull();
    await user.click(modelIdInput);
    expect(screen.getByTestId('model-id-combobox-menu')).toBeInTheDocument();
    await user.tab();
    expect(screen.queryByTestId('model-id-combobox-menu')).toBeNull();
  });

  it('maps extended built-in DSH providers to authentic official vector logos', () => {
    const cases: Array<[string, string]> = [
      ['ant-ling', 'bailing'],
      ['nvidia', 'nvidia'],
      ['meta', 'llama'],
      ['baseten', 'baseten'],
      ['cerebras', 'cerebras'],
      ['cloudflare-workers-ai', 'cloudflare-workers-ai'],
      ['cloudflare-ai-gateway', 'cloudflare-workers-ai'],
      ['fireworks', 'fireworks-ai'],
      ['huggingface', 'huggingface'],
      ['vercel-ai-gateway', 'vercel'],
      ['xiaomi', 'xiaomi'],
      ['xiaomi-token-plan-cn', 'xiaomi'],
    ];
    for (const [providerId, expectedSvgKey] of cases) {
      expect(resolveProviderBrand(providerId)?.svgKey).toBe(expectedSvgKey);
    }
    expect(resolveProviderBrand('radius')).toBeNull();
  });

  it('highlights both conflicting rows and places validation error inside sticky footer on duplicate model ID (A2)', async () => {
    const user = userEvent.setup();
    const { container } = mountModelsPage();
    await user.click(await screen.findByRole('button', { name: '编辑 Anthropic' }));

    const rows = screen.getAllByTestId('model-compact-row');
    await user.click(within(rows[0]!).getByTestId('model-compact-toggle'));
    const firstIdInput = within(rows[0]!).getByLabelText('模型 ID');
    await user.clear(firstIdInput);
    await user.type(firstIdInput, 'claude-opus-4-5');

    await user.click(screen.getByRole('button', { name: '保存修改' }));

    const updatedRows = screen.getAllByTestId('model-compact-row');
    expect(updatedRows[0]).toHaveAttribute('data-invalid', 'true');
    expect(updatedRows[1]).toHaveAttribute('data-invalid', 'true');
    expect(updatedRows[1]).toHaveAttribute('data-expanded', 'true');
    expect(screen.getAllByTestId('model-row-id-error')).toHaveLength(2);

    // Form-level alert lives inside the sticky .model-footer so it is never obscured by it.
    const footer = container.querySelector('.model-footer');
    expect(footer).not.toBeNull();
    expect(within(footer as HTMLElement).getByTestId('model-form-error')).toHaveTextContent(/不能重复/);
  });

  it('guards unsaved edits on back/cancel while letting clean edits close immediately without persisting secrets (A4)', async () => {
    const user = userEvent.setup();
    mountModelsPage();
    await user.click(await screen.findByRole('button', { name: '编辑 Anthropic' }));

    // Clean close returns immediately without confirmation modal.
    await user.click(screen.getByRole('button', { name: /← 模型/ }));
    expect(await screen.findByRole('button', { name: '编辑 Anthropic' })).toBeInTheDocument();

    // Dirty close prompts confirmation; keeping editing preserves value; confirming exits.
    await user.click(screen.getByRole('button', { name: '编辑 Anthropic' }));
    const nameInput = screen.getByLabelText('服务名称');
    await user.clear(nameInput);
    await user.type(nameInput, '项目专用模型');
    const keyInput = screen.getByLabelText('API Key');
    await user.type(keyInput, 'sk-secret-temp-value');

    await user.click(screen.getByRole('button', { name: /← 模型/ }));
    expect(screen.getByRole('dialog')).toHaveTextContent('未保存，是否确认退出？');
    await user.click(screen.getByRole('button', { name: '继续编辑' }));
    expect(screen.getByLabelText('服务名称')).toHaveValue('项目专用模型');
    expect(localStorage.getItem('sk-secret-temp-value')).toBeNull();
    expect(JSON.stringify(localStorage)).not.toContain('sk-secret-temp-value');
    expect(JSON.stringify(sessionStorage)).not.toContain('sk-secret-temp-value');

    await user.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('未保存，是否确认退出？');
    await user.click(screen.getByRole('button', { name: '确认退出' }));
    expect(await screen.findByRole('button', { name: '编辑 Anthropic' })).toBeInTheDocument();
  });

  it('preserves exact-matched or hand-typed model ID on Enter and honors explicit arrow-key navigation (A1)', async () => {
    const user = userEvent.setup();
    vi.mocked(setupNode).mockResolvedValue({
      ...multiModelStatus,
      services: [],
      catalog: [
        {
          provider: 'openai',
          display_name: 'OpenAI',
          models: [
            { id: 'chat-latest', name: 'Chat Latest' },
            { id: 'gpt-4', name: 'GPT-4' },
            { id: 'gpt-4.1', name: 'GPT-4.1' },
            { id: 'gpt-5.4', name: 'GPT-5.4' },
          ],
        },
      ],
    });

    mountModelsPage();
    await user.click(await screen.findByRole('button', { name: '＋ 添加服务' }));
    const idInput = screen.getByLabelText('模型 ID');
    const nameInput = screen.getByLabelText('模型显示名称');

    // 1. Exact typed ID + Enter keeps gpt-4.1 instead of switching to first row chat-latest.
    await user.clear(idInput);
    await user.type(idInput, 'gpt-4.1');
    expect(screen.getByTestId('model-id-combobox-menu')).toBeInTheDocument();
    await user.keyboard('{Enter}');
    expect(idInput).toHaveValue('gpt-4.1');
    expect(nameInput).toHaveValue('GPT-4.1');
    expect(screen.queryByTestId('model-id-combobox-menu')).toBeNull();

    // 2. Pasting exact ID + Enter also preserves it.
    await user.click(idInput);
    await user.clear(idInput);
    await user.paste('gpt-4.1');
    await user.keyboard('{Enter}');
    expect(idInput).toHaveValue('gpt-4.1');
    expect(nameInput).toHaveValue('GPT-4.1');

    // 3. Explicit ArrowDown from exact match moves to next option (gpt-5.4) and Enter accepts it.
    await user.click(idInput);
    await user.keyboard('{ArrowDown}{Enter}');
    expect(idInput).toHaveValue('gpt-5.4');
    expect(nameInput).toHaveValue('GPT-5.4');

    // 4. Unmatched custom ID + Enter keeps the hand-typed ID intact and closes the popover.
    await user.click(idInput);
    await user.clear(idInput);
    await user.type(idInput, 'custom-finetune-v1');
    await user.keyboard('{Enter}');
    expect(idInput).toHaveValue('custom-finetune-v1');
    expect(screen.queryByTestId('model-id-combobox-menu')).toBeNull();
  });
});
