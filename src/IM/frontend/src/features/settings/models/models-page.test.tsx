import { setDesktopBootContextForTest } from '../../../desktop/desktop-context';
import {
  DesktopApiError,
  getDesktopNetworkProxy,
  inspectDesktopLocalNode,
  saveDesktopLocalNodeConfig,
  updateDesktopNetworkProxy,
  type DesktopNetworkProxySnapshot,
} from '../../../desktop/desktop-api';
import { createTestQueryClient, withDataRouter } from "../../../test/query-providers";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as nodeSecrets from '../../node-secrets';
import { useAuthStore } from '../../auth/auth-store';
import { TEST_AUTH_USER } from '../../../test/render-router';
import { setLanguage } from '../../../i18n';
import { getOnboarding, setupNode, type SetupStatus } from '../../onboarding/onboarding-api';
import { formatSetupError, ModelServicesPanel } from './model-services-panel';
import { ModelsPage } from './models-page';

vi.mock('../../onboarding/onboarding-api');
vi.mock('../../../desktop/desktop-api', async importOriginal => ({
  ...await importOriginal<typeof import('../../../desktop/desktop-api')>(),
  inspectDesktopLocalNode: vi.fn(),
  saveDesktopLocalNodeConfig: vi.fn(),
  getDesktopNetworkProxy: vi.fn(),
  updateDesktopNetworkProxy: vi.fn(),
}));
afterEach(() => setDesktopBootContextForTest(undefined));
const computer = { node_id: 'computer', node_name: 'Studio computer', alias: null, status: 'online' };
const install = { available: true, origin: 'https://nano.test', command: '', script_url: '' };
const service = { provider: 'custom-team', display_name: 'Team service', native: false, source: 'custom', protocol: 'openai-completions' as const, base_url: 'https://models.test/v1', credential_stored: true, models: [{ name: 'custom-team/shared', id: 'shared', display_name: 'Shared model' }] };
const snapshot: SetupStatus = {
  revision: 'r1', services: [service], models: [{ provider: service.provider, model: 'custom-team/shared' }], default_model: 'custom-team/shared', workspace_base: '/workspaces',
  catalog: [{provider: 'deepseek', display_name: 'DeepSeek', models: [{id: 'deepseek-chat', contextWindow: 128000, maxTokens: 8192, inputModalities: ['text']}]}, {provider: 'openai-codex', display_name: 'Codex subscription', models: [{id: 'codex-model'}]}],
};
const deepSeekReasoning = { kind: 'selectable' as const, levels: ['off', 'low', 'high', 'max'], default: 'high' };
const deepSeekCatalog = {
  provider: 'deepseek-official', display_name: 'deepseek-official',
  models: [{ id: 'v4-pro', reasoning: deepSeekReasoning }, { id: 'auto', reasoning: { kind: 'fixed' as const } }],
};
const oldDeepSeek = {
  provider: 'deepseek', source: 'deepseek-official', native: true, display_name: 'Direct', credential_stored: true,
  models: [{ id: 'v4-pro', reasoning: deepSeekReasoning }],
};
function mount(cache = createTestQueryClient({ queries: { gcTime: 0 } })) {
  const router = createMemoryRouter([{path: '/settings/models', element: <ModelsPage />}], { initialEntries: ['/settings/models'] });
  render(withDataRouter(cache, router));
  return cache;
}
function verifyThenSave(before: SetupStatus, revision: string) {
  vi.mocked(setupNode).mockImplementation(async (_,input) => {
    if (input.action === 'verify_save') return {...before,operation:{id:input.operation_id,state:'testing',phase:'verified'}};
    if (input.action === 'confirm_save') return {...before,revision,operation:{id:input.operation_id,state:'succeeded'}};
    return before;
  });
}
beforeEach(() => {
  vi.resetAllMocks(); localStorage.clear(); setLanguage('en');
  useAuthStore.getState().setSession({access_token: 'test', user: TEST_AUTH_USER});
  vi.mocked(getOnboarding).mockResolvedValue({ nodes: [computer], agents: [], install });
  vi.mocked(setupNode).mockResolvedValue(snapshot);
});
it.each(['unknown', 'sealed', 'legacy'] as const)('keeps key help visible and only warns for legacy connections (%s)', async mode => {
  const protection = vi.spyOn(nodeSecrets, 'useCredentialProtection').mockReturnValue(mode);
  const hint = 'This connection uses an older version. End-to-end encryption will turn on automatically after the upgrade.';
  try {
    mount();
    await userEvent.click(await screen.findByText('Sign in with ChatGPT subscription'));
    expect(Boolean(screen.queryByText(hint))).toBe(mode === 'legacy');
    await userEvent.click(screen.getByRole('button', {name: 'Edit Team service'}));
    const help = screen.getByText(/leave blank to keep it/i);
    expect(help).toBeVisible();
    expect(help.textContent?.includes(hint)).toBe(mode === 'legacy');
    expect(screen.queryByText(/team service can read|checking/i)).toBeNull();
    if (mode !== 'legacy') expect(screen.queryByText(/encrypt/i)).toBeNull();
  } finally {
    cleanup();
    protection.mockRestore();
  }
});

it('shows the configured model count and keeps full IDs available on demand', async () => {
  vi.mocked(setupNode).mockResolvedValue({ ...snapshot, services: [{ ...service, models: [
    ...service.models, { name: 'custom-team/route:second', id: 'route:second' },
  ] }] });
  mount();
  const summary = await screen.findByText('2 models configured');
  expect(screen.getByText(/Choose a model configured on this node in assistant settings/)).toBeVisible();
  expect(screen.getByText('route:second')).not.toBeVisible();
  await userEvent.click(summary);
  expect(screen.getByText('Shared model')).toBeVisible();
  expect(screen.getByText('shared')).toBeVisible();
  expect(screen.getByText('route:second')).toBeVisible();
});
it('edits multiple model capabilities with a stable service ID and preserves a blank saved key', async () => {
  mount();
  await screen.findByRole('heading', {name: 'Team service'});
  await userEvent.click(screen.getByRole('button', {name: 'Edit Team service'}));
  expect(screen.getByLabelText('API Key')).toHaveValue('');
  expect(screen.getByPlaceholderText('Leave blank to keep the saved key')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', {name: '+ Add model'}));
  await userEvent.type(screen.getAllByLabelText('Model ID')[1], 'second');
  await userEvent.click(screen.getAllByText('Model capabilities')[1]);
  await userEvent.type(screen.getAllByLabelText('Context window')[1], '64000');
  await userEvent.click(screen.getAllByLabelText('Supports image input')[1]);
  verifyThenSave(snapshot, 'r2');
  await userEvent.click(screen.getByRole('button', {name: 'Save changes'}));
  await screen.findByText(/Model service saved/);
  const input = vi.mocked(setupNode).mock.calls.find(([, input]) => input.action === 'verify_save')![1];
  expect(input).toMatchObject({provider: 'custom-team', revision: 'r1', models: [{id: 'shared'}, {id: 'second', context_window: 64000, input: ['text', 'image']}]});
  expect(input).not.toHaveProperty('api_key');
  expect(setupNode).toHaveBeenCalledWith('computer',{action:'confirm_save',operation_id:input.operation_id});
});
it('saves a rename without a reply confirmation or another request', async () => {
  mount();
  await userEvent.click(await screen.findByRole('button', { name: 'Edit Team service' }));
  expect(screen.getByText(/Renaming needs no test/)).toHaveTextContent(/small amount of credit/);
  await userEvent.type(screen.getByLabelText('Service name'), ' revised');
  vi.mocked(setupNode).mockImplementation(async (_, input) => ({
    ...snapshot, revision: 'r2', operation: {id: input.operation_id!, state: 'succeeded'},
  }));
  await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(await screen.findByText(/Model service saved/)).toBeInTheDocument();
  expect(vi.mocked(setupNode).mock.calls.map(([, body]) => body.action).filter(action => action !== 'status')).toEqual(['verify_save']);
});
it('asks for a replacement key before checking a service on another origin', async () => {
  mount();
  await userEvent.click(await screen.findByRole('button', {name: 'Edit Team service'}));
  const address = screen.getByLabelText(/API URL/);
  await userEvent.clear(address);
  await userEvent.type(address,'https://new.test/v1');
  await userEvent.click(screen.getByRole('button', {name:'Save changes'}));
  expect(await screen.findByText(/Enter the API key for the new address/)).toBeInTheDocument();
  expect(vi.mocked(setupNode).mock.calls.every(([,input]) => input.action === 'status')).toBe(true);
});

it('shows read-only reasoning on a legacy official service without sending it back or exposing a second direct connection', async () => {
  const saved = { ...snapshot, services: [oldDeepSeek], catalog: [deepSeekCatalog] };
  verifyThenSave(saved, 'r2');
  mount();
  await userEvent.click(await screen.findByText('1 model configured'));
  const summary = /Off \/ Low \/ High \(default\) \/ Maximum/;
  expect(screen.getByText(summary)).toBeVisible();
  expect(screen.getByText(/\/effort/)).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Edit Direct' }));
  expect(screen.getByRole('combobox', { name: 'Provider' })).toHaveTextContent('DeepSeek');
  expect(screen.queryByText('Advanced settings')).toBeNull();
  await userEvent.click(screen.getByText('Model capabilities'));
  expect(screen.getByText(summary)).toBeVisible();
  expect(screen.getByText(/\/effort/)).toBeVisible();
  expect(screen.queryByRole('checkbox', { name: 'Reasoning levels' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await screen.findByText(/Model service saved/);
  const sent = vi.mocked(setupNode).mock.calls.find(([, input]) => input.action === 'verify_save')![1];
  expect(sent).toMatchObject({ provider: 'deepseek', source: 'deepseek-official' });
  expect(sent.models).toEqual([{ id: 'v4-pro' }]);
  await userEvent.click(screen.getByRole('button', { name: '+ Add service' }));
  expect(screen.getByRole('button', { name: 'Built-in provider' })).toBeDisabled();
});

it('shows native capabilities and a retained reply limit without submitting read-only fields', async () => {
  const facts = {...deepSeekCatalog.models[0]!,contextWindow:1048576,maxTokens:256000,inputModalities:['text' as const]};
  const model = {...oldDeepSeek.models[0]!,context_window:1048576,max_tokens:512,input:['text' as const],legacy_capabilities:true};
  const saved = {...snapshot,services:[{...oldDeepSeek,models:[model]}],catalog:[{...deepSeekCatalog,models:[facts]}]};
  verifyThenSave(saved,'r2');
  mount();
  expect(await screen.findByText(/inactive for some models/)).toBeVisible();
  await userEvent.click(await screen.findByRole('button',{name:'Edit Direct'}));
  await userEvent.click(screen.getByText('Model capabilities'));
  expect(screen.queryByRole('spinbutton')).toBeNull();
  expect(screen.queryByRole('checkbox',{name:'Supports image input'})).toBeNull();
  expect(screen.getByText('1,048,576')).toBeVisible();
  expect(screen.getByText('256,000')).toBeVisible();
  expect(screen.getByText('512')).toBeVisible();
  expect(screen.getByText('Text only')).toBeVisible();
  expect(screen.getByText(/previous context or input settings/i)).toBeVisible();
  await userEvent.click(screen.getByRole('button',{name:'Save changes'}));
  await screen.findByText(/Model service saved/);
  expect(vi.mocked(setupNode).mock.calls.find(([,input]) => input.action==='verify_save')![1].models).toEqual([{id:'v4-pro'}]);
});

it.each(['rename', 'edit', 'restore'] as const)('submits only the intended official reply limit change (%s)', async mode => {
  const facts = { ...deepSeekCatalog.models[0]!, maxTokens: 256000, inputModalities: ['text' as const] };
  const model = { ...oldDeepSeek.models[0]!, max_tokens: 512, reply_limit: 512, legacy_reasoning: true };
  const saved: SetupStatus = { ...snapshot, supports_reply_limit: true, services: [{ ...oldDeepSeek, models: [model] }],
    catalog: [{ ...deepSeekCatalog, models: [facts] }] };
  vi.mocked(setupNode).mockImplementation(async (_, input) => input.action === 'verify_save'
    ? { ...saved, revision: 'r2', operation: { id: input.operation_id, state: 'succeeded' } } : saved);
  mount();
  await userEvent.click(await screen.findByText('1 model configured'));
  expect(screen.getByText(/Previous reasoning levels now follow the current model catalog/)).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Edit Direct' }));
  await userEvent.click(screen.getByText('Model capabilities'));
  expect(screen.getByText('256,000')).toBeVisible();
  const limit = screen.getByRole('spinbutton', { name: 'Reply limit (tokens)' });
  expect(limit).toHaveValue(512);
  expect(screen.queryByText('Saved reply limit')).toBeNull();
  if (mode === 'rename') await userEvent.type(screen.getByLabelText('Service name'), ' renamed');
  if (mode === 'edit') {
    await userEvent.clear(limit);
    await userEvent.type(limit, '1024');
  }
  if (mode === 'restore') {
    await userEvent.click(screen.getByRole('button', { name: 'Restore default' }));
    expect(limit).toHaveValue(null);
  }
  await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await screen.findByText(/Model service saved/);
  const writes = vi.mocked(setupNode).mock.calls.map(([, input]) => input).filter(input => input.action !== 'status');
  expect(writes).toHaveLength(1);
  expect(writes[0]?.models).toEqual([{ id: 'v4-pro', ...(mode !== 'rename' && { reply_limit: mode === 'edit' ? 1024 : null }) }]);
});

it('keeps an actual reply limit editable without catalog facts and never moves it to another ID', async () => {
  const model = { ...oldDeepSeek.models[0]!, reply_limit: 512 };
  const saved: SetupStatus = { ...snapshot, supports_reply_limit: true, services: [{ ...oldDeepSeek, models: [model] }],
    catalog: [{ ...deepSeekCatalog, models: [] }] };
  verifyThenSave(saved, 'r2');
  mount();
  await userEvent.click(await screen.findByRole('button', { name: 'Edit Direct' }));
  await userEvent.click(screen.getByText('Model capabilities'));
  expect(screen.getAllByText('Unavailable')).toHaveLength(3);
  const limit = screen.getByRole('spinbutton', { name: 'Reply limit (tokens)' });
  expect(limit).toHaveValue(512);
  await userEvent.clear(limit);
  await userEvent.type(limit, '1024');
  await userEvent.type(screen.getByLabelText('Model ID'), '-other ');
  expect(limit).toHaveValue(null);
  await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await screen.findByText(/Model service saved/);
  expect(vi.mocked(setupNode).mock.calls.find(([, input]) => input.action === 'verify_save')![1].models).toEqual([{ id:'v4-pro-other' }]);
});

it.each([true, undefined] as const)('never infers a reply limit from a missing catalog entry (support %s)', async supports_reply_limit => {
  const model = { ...oldDeepSeek.models[0]!, max_tokens: 256000 };
  vi.mocked(setupNode).mockResolvedValue({ ...snapshot, supports_reply_limit, services: [{ ...oldDeepSeek, models: [model] }],
    catalog: [{ ...deepSeekCatalog, models: [] }] });
  mount();
  await userEvent.click(await screen.findByRole('button', { name:'Edit Direct' }));
  await userEvent.click(screen.getByText('Model capabilities'));
  expect(screen.queryByText('Saved reply limit')).toBeNull();
  expect(screen.queryByText('256,000')).toBeNull();
  if (supports_reply_limit) expect(screen.getByRole('spinbutton')).toHaveValue(null);
  else expect(screen.queryByRole('spinbutton')).toBeNull();
});

it('does not infer unsupported reasoning when an old node omits the field', async () => {
  const legacy={...oldDeepSeek,source:'deepseek',models:[{id:'deepseek-chat'}]};
  vi.mocked(setupNode).mockResolvedValue({...snapshot,services:[legacy]}); mount();
  await userEvent.click(await screen.findByText('1 model configured'));
  expect(screen.getByText(/Level information unavailable/)).toBeVisible();
  await userEvent.click(screen.getByRole('button',{name:'Edit Direct'}));
  await userEvent.click(screen.getByText('Model capabilities'));
  expect(screen.queryByText(/No adjustable levels/)).toBeNull();
  expect(screen.getByText(/Level information unavailable/)).toBeVisible();
  expect(screen.getByRole('spinbutton',{name:'Maximum output tokens'})).toBeEnabled();
});

it('keeps the old DeepSeek proxy editable and separates its models from the official catalog', async () => {
  const proxy = { ...oldDeepSeek, source: 'deepseek', display_name: 'Proxy', base_url: 'https://proxy.example/v1', models: [{ id: 'v4-pro' }] };
  vi.mocked(setupNode).mockResolvedValue({ ...snapshot, services: [proxy], catalog: [deepSeekCatalog] });
  mount();
  await userEvent.click(await screen.findByRole('button', { name: 'Edit Proxy' }));
  expect(screen.getByLabelText(/API URL override/)).toHaveValue(proxy.base_url);
  await userEvent.click(screen.getByText('Model capabilities'));
  expect(screen.queryByText(/\/effort/)).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await userEvent.click(screen.getByRole('button', { name: '+ Add service' }));
  expect(screen.getByRole('combobox', { name: 'Provider' })).toHaveTextContent('DeepSeek');
  expect(screen.queryByText('Advanced settings')).toBeNull();
  await userEvent.click(screen.getByText('Model capabilities'));
  expect(screen.getByText(/High \(default\)/)).toBeVisible();
  await userEvent.clear(screen.getByLabelText('Model ID'));
  await userEvent.type(screen.getByLabelText('Model ID'), 'auto');
  expect(screen.getByText(/Fixed \(managed by the model\)/)).toBeVisible();
  await userEvent.type(screen.getByLabelText('Model ID'), '-manual');
  expect(screen.getByText(/Level information unavailable/)).toBeVisible();
  expect(screen.queryByText(/No adjustable levels/)).toBeNull();
  expect(screen.queryByText(/\/effort/)).toBeNull();
});

it('shows the same Chinese reasoning levels as assistant settings and preserves service overrides', async () => {
  setLanguage('zh');
  vi.mocked(setupNode).mockResolvedValue({
    ...snapshot, services: [oldDeepSeek],
    catalog: [{ ...deepSeekCatalog, models: [{ id: 'v4-pro', reasoning: { kind: 'fixed' } }] }],
  });
  mount();
  await userEvent.click(await screen.findByRole('button', { name: '编辑 Direct' }));
  await userEvent.click(screen.getByText('模型能力'));
  expect(screen.getByText(/关闭 \/ 低 \/ 高（默认） \/ 最高/)).toBeVisible();
  expect(screen.getByText(/助手设置.*\/effort/)).toBeVisible();
});

it('takes built-in API choices from the catalog and keeps subscription login separate', async () => {
  mount();
  await userEvent.click(await screen.findByRole('button', {name: '+ Add service'}));
  const provider = screen.getByRole('combobox', {name: 'Provider'});
  expect(provider).toHaveTextContent('DeepSeek');
  await userEvent.click(provider);
  expect(screen.queryByRole('option', {name: 'Codex subscription'})).toBeNull();
  await userEvent.keyboard('{Escape}');
  expect(screen.getByLabelText('Model ID')).toHaveValue('deepseek-chat');
  await userEvent.click(screen.getByText('Model capabilities'));
  expect(screen.getByLabelText('Context window')).toHaveValue(128000);
  expect(screen.getByLabelText('Maximum output tokens')).toHaveValue(8192);
  expect(screen.getByText('Sign in with ChatGPT subscription')).toBeInTheDocument();
});
it('identifies a denied model and keeps the draft editable without blaming credentials', async () => {
  mount();
  await userEvent.click(await screen.findByRole('button', { name: 'Edit Team service' }));
  await userEvent.clear(screen.getByLabelText('Model ID'));
  await userEvent.type(screen.getByLabelText('Model ID'), 'gpt-6.3-astra');
  vi.mocked(setupNode).mockImplementation(async (_,input) => ({...snapshot, operation: {id: input.operation_id!, state: 'failed',
    error: {code: 'access_denied', http_status: 403, failed_model: 'gpt-6.3-astra', message: 'raw'}}}));
  await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(/gpt-6.3-astra.*403/);
  expect(alert).not.toHaveTextContent(/API key|authentication|raw/i);
  expect(screen.getByLabelText('Model ID')).toHaveValue('gpt-6.3-astra');
  expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled();
});

it('compares conflicts explicitly before reapplying the untouched draft at the newer revision', async () => {
  mount();
  await userEvent.click(await screen.findByRole('button', {name: 'Edit Team service'}));
  await userEvent.clear(screen.getByLabelText('Service name'));
  await userEvent.type(screen.getByLabelText('Service name'), 'My draft');
  const latest = {...snapshot, revision: 'r2', services: [{...service, display_name: 'Remote name'}]};
  vi.mocked(setupNode).mockImplementation(async (_, input) => input.action === 'verify_save' ? {...latest, error: {code: 'conflict', message: 'Configuration changed'}} : latest);
  await userEvent.click(screen.getByRole('button', {name: 'Save changes'}));
  expect(await screen.findByText('Review the latest configuration')).toBeInTheDocument();
  expect(screen.getByLabelText('Service name')).toHaveValue('My draft');
  expect(screen.getByRole('button', {name: 'Save changes'})).toBeDisabled();
  await userEvent.click(screen.getByRole('button', {name: 'Compare latest configuration'}));
  await screen.findByText(/Remote name/);
  await userEvent.click(screen.getByRole('button', {name: 'Reapply my changes after review'}));
  expect(vi.mocked(setupNode).mock.calls.filter(([, input]) => input.action === 'verify_save')).toHaveLength(1);
  verifyThenSave(latest, 'r3');
  await userEvent.click(screen.getByRole('button', {name: 'Save changes'}));
  await waitFor(() => expect(setupNode).toHaveBeenCalledWith('computer', expect.objectContaining({action: 'verify_save', revision: 'r2', display_name: 'My draft'})));
});
it('keeps offline drafts and asks for a review after recovery instead of silently refreshing their revision', async () => {
  const cache = mount();
  await userEvent.click(await screen.findByRole('button', {name: 'Edit Team service'}));
  await userEvent.type(screen.getByLabelText('API Key'), 'write-only-secret');
  vi.mocked(getOnboarding).mockResolvedValue({ nodes: [{...computer, status: 'offline'}], agents: [], install });
  await act(() => cache.invalidateQueries({queryKey: ['onboarding']}));
  await screen.findByText('Node unavailable');
  expect(screen.getByLabelText('API Key')).toHaveValue('write-only-secret');
  expect(screen.getByRole('button', {name: 'Save changes'})).toBeDisabled();
  expect(Array.from({length: localStorage.length}, (_, i) => localStorage.getItem(localStorage.key(i)!)).join(' ')).not.toContain('write-only-secret');
  vi.mocked(getOnboarding).mockResolvedValue({nodes: [computer], agents: [], install});
  await act(() => cache.invalidateQueries({queryKey: ['onboarding']}));
  await userEvent.click(await screen.findByRole('button', {name: 'Compare latest configuration'}));
  await userEvent.click(await screen.findByRole('button', {name: 'Use node configuration'}));
  expect(screen.getByLabelText('API Key')).toHaveValue('');
  expect(screen.getByLabelText('Service name')).toHaveValue('Team service');
});
it('keeps a replacement ID editable and links to the assistant still using the original model', async () => {
  mount();
  await userEvent.click(await screen.findByRole('button', { name: 'Edit Team service' }));
  await userEvent.clear(screen.getByLabelText('Model ID'));
  await userEvent.type(screen.getByLabelText('Model ID'), 'gpt-6.3-astra');
  vi.mocked(setupNode).mockResolvedValue({...snapshot, error: {code: 'in_use', message: 'Change the model first',
    dependencies: [{agent_id: 'research', display_name: 'Research assistant'}]}});
  await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  const alert = await screen.findByRole('alert');
  expect(within(alert).getByRole('link', { name: 'Research assistant' })).toHaveAttribute('href', '/settings/agents/research');
  expect(screen.getByLabelText('Model ID')).toHaveValue('gpt-6.3-astra');
  expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled();
});

it('links to the assistant that needs an effort change without asking to remove its model', async () => {
  mount();
  await userEvent.click(await screen.findByRole('button', { name: 'Edit Team service' }));
  vi.mocked(setupNode).mockResolvedValue({...snapshot, error: {code: 'reasoning_effort_in_use', message: 'raw',
    dependencies: [{agent_id: 'research', display_name: 'Research assistant'}]}});
  await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(/reasoning effort/i);
  expect(alert).not.toHaveTextContent(/choose another model/i);
  expect(within(alert).getByRole('link', { name: 'Research assistant' })).toHaveAttribute('href', '/settings/agents/research');
});

it('shows dependency names without removing a service and waits for confirmation', async () => {
  mount();
  await userEvent.click(await screen.findByRole('button', {name: 'Remove Team service'}));
  expect(vi.mocked(setupNode).mock.calls.every(([, input]) => input.action === 'status')).toBe(true);
  vi.mocked(setupNode).mockResolvedValue({...snapshot, error: {code: 'in_use', message: 'Models are in use', dependencies: [{agent_id: 'research', display_name: 'Research assistant'}]}});
  await userEvent.click(screen.getByRole('button', {name: 'Confirm removal'}));
  expect(await screen.findByRole('link', {name: 'Research assistant'})).toHaveAttribute('href', '/settings/agents/research');
  expect(screen.getByRole('heading', {name: 'Team service'})).toBeInTheDocument();
});
it('cancels only this operation and discards late verification before a new explicit exception', async () => {
  const cache = mount();
  await userEvent.click(await screen.findByRole('button', {name: 'Edit Team service'}));
  let operationID = '';
  vi.mocked(setupNode).mockImplementation(async (_,input) => {
    if (input.action === 'verify_save') operationID = input.operation_id;
    return {...snapshot, operation:{id:operationID,state:input.action === 'cancel' ? 'cancelled' : 'testing'}};
  });
  await userEvent.click(screen.getByRole('button', {name: 'Save changes'}));
  await userEvent.click(await screen.findByRole('button', {name: 'Cancel verification'}));
  expect(setupNode).toHaveBeenCalledWith('computer',{action:'cancel',operation_id:operationID});
  expect(await screen.findByText(/Verification cancelled without saving/)).toBeInTheDocument();
  vi.mocked(setupNode).mockResolvedValueOnce({...snapshot,operation:{id:operationID,state:'testing',phase:'verified'}});
  await act(() => cache.invalidateQueries({queryKey: ['node-setup']}));
  expect(vi.mocked(setupNode).mock.calls.some(([,body]) => body.action==='confirm_save')).toBe(false);
  vi.mocked(setupNode).mockResolvedValueOnce(snapshot);
  await act(() => cache.invalidateQueries({queryKey: ['node-setup']}));
  await userEvent.click(screen.getByRole('button', {name: /Models/}));
  await userEvent.click(screen.getByRole('button', {name: '+ Add service'}));
  await userEvent.click(screen.getByRole('button', { name: 'Custom API' }));
  await userEvent.type(screen.getByLabelText('Service name'), 'Local');
  await userEvent.type(screen.getByLabelText(/API URL/), 'http://localhost:3322/v1');
  await userEvent.type(screen.getByLabelText('Model ID'), 'example');
  vi.mocked(setupNode).mockImplementation(async (_,input) => {
    if (input.action === 'verify_save') operationID = input.operation_id;
    return {...snapshot, operation:input.action === 'confirm_save' ? {id:operationID,state:'succeeded',unverified:true}
      : {id:operationID,state:'testing',phase:'unverified'}};
  });
  await userEvent.click(screen.getByRole('button', {name: 'Test and save'}));
  await userEvent.click(await screen.findByRole('button', {name:'Save anyway'}));
  expect(await screen.findByText(/Saved without verifying replies/)).toBeInTheDocument();
  expect(setupNode).toHaveBeenCalledWith('computer',{action:'confirm_save',operation_id:operationID,allow_unverified:true});
});
it('offers a connection guide for missing or offline computers without reporting an empty model configuration', async () => {
  vi.mocked(getOnboarding).mockResolvedValue({nodes: [], agents: [], install});
  mount();
  expect(await screen.findByRole('link', {name: 'Connect node →'})).toHaveAttribute('href', '/onboarding');
  expect(screen.queryByText('No model services yet')).not.toBeInTheDocument();
});


it('updates the visible name and capabilities when another catalog model is selected', async () => {
  vi.mocked(setupNode).mockResolvedValue({...snapshot, catalog: [{provider: 'deepseek', display_name: 'DeepSeek', models: [...snapshot.catalog[0].models, {id: 'different-model', name: 'Different model', contextWindow: 256000, maxTokens: 16384, inputModalities: ['text', 'image']}]}]});
  mount();
  await userEvent.click(await screen.findByRole('button', {name: '+ Add service'}));
  await userEvent.clear(screen.getByLabelText('Model ID'));
  await userEvent.type(screen.getByLabelText('Model ID'), 'different-model');
  expect(screen.getByLabelText('Model display name')).toHaveValue('Different model');
  await userEvent.click(screen.getByText('Model capabilities'));
  expect(screen.getByLabelText('Context window')).toHaveValue(256000);
  expect(screen.getByLabelText('Maximum output tokens')).toHaveValue(16384);
  expect(screen.getByLabelText('Supports image input')).toBeChecked();
});

it('drops the previous catalog defaults from both the editor and the save request for a manual ID', async () => {
  const vision: SetupStatus['catalog'][number]['models'][number] = { id: 'vision-pro', name: 'Vision Pro', contextWindow: 256000, maxTokens: 16384, inputModalities: ['text', 'image'] };
  vi.mocked(setupNode).mockResolvedValue({ ...snapshot, catalog: [{ ...snapshot.catalog[0], models: [...snapshot.catalog[0].models, vision] }] });
  mount();
  await userEvent.click(await screen.findByRole('button', { name: '+ Add service' }));
  await userEvent.click(screen.getByRole('button', { name: 'Toggle catalog models' }));
  await userEvent.click(screen.getByRole('option', { name: /Vision Pro/ }));
  await userEvent.click(screen.getByText('Model capabilities'));
  expect(screen.getByLabelText('Model display name')).toHaveValue('Vision Pro');
  expect(screen.getByLabelText('Supports image input')).toBeChecked();

  await userEvent.clear(screen.getByLabelText('Model ID'));
  await userEvent.type(screen.getByLabelText('Model ID'), 'text-mini');
  await userEvent.keyboard('{Escape}');
  expect(screen.getByLabelText('Model display name')).toHaveValue('');
  expect(screen.getByLabelText('Context window')).toHaveValue(null);
  expect(screen.getByLabelText('Maximum output tokens')).toHaveValue(null);
  expect(screen.getByLabelText('Supports image input')).not.toBeChecked();

  verifyThenSave(snapshot, 'r2');
  await userEvent.click(screen.getByRole('button', { name: 'Test and save' }));
  await screen.findByText(/Model service saved/);
  const save = vi.mocked(setupNode).mock.calls.find(([, input]) => input.action === 'verify_save');
  expect(save?.[1].models).toEqual([{ id: 'text-mini' }]);
});

it('restores the defaults when explicitly choosing the same model again', async () => {
  mount();
  await userEvent.click(await screen.findByRole('button', { name: '+ Add service' }));
  await userEvent.type(screen.getByLabelText('Model display name'), 'Override');
  await userEvent.click(screen.getByRole('button', { name: 'Toggle catalog models' }));
  await userEvent.click(screen.getByRole('option', { name: /deepseek-chat/ }));
  expect(screen.getByLabelText('Model display name')).toHaveValue('');
});

it('keeps explicit overrides when a manual ID passes through a different catalog model', async () => {
  vi.mocked(setupNode).mockResolvedValue({ ...snapshot, catalog: [{
    ...snapshot.catalog[0], models: [...snapshot.catalog[0].models, {
      id: 'vision', name: 'Vision', contextWindow: 64000, maxTokens: 4096, inputModalities: ['text', 'image'],
    }],
  }] });
  mount();
  await userEvent.click(await screen.findByRole('button', { name: '+ Add service' }));
  await userEvent.type(screen.getByLabelText('Model display name'), 'Team model');
  await userEvent.click(screen.getByText('Model capabilities'));
  await userEvent.clear(screen.getByLabelText('Context window'));
  await userEvent.type(screen.getByLabelText('Context window'), '64000');
  await userEvent.click(screen.getByLabelText('Supports image input'));
  await userEvent.clear(screen.getByLabelText('Model ID'));
  await userEvent.type(screen.getByLabelText('Model ID'), 'vision-private');
  expect(screen.getByLabelText('Model display name')).toHaveValue('Team model');
  expect(screen.getByLabelText('Context window')).toHaveValue(64000);
  expect(screen.getByLabelText('Maximum output tokens')).toHaveValue(null);
  expect(screen.getByLabelText('Supports image input')).toBeChecked();
});

it('keeps the open model editor and unsaved draft mounted when background computer polling fails and later recovers', async () => {
  const cache = mount();
  await userEvent.click(await screen.findByRole('button', {name: 'Edit Team service'}));
  await userEvent.clear(screen.getByLabelText('Service name'));
  await userEvent.type(screen.getByLabelText('Service name'), 'Unsaved Draft');
  await userEvent.type(screen.getByLabelText('API Key'), 'sk-unsaved-secret');

  vi.mocked(getOnboarding).mockRejectedValue(new Error('network offline'));
  await act(() => cache.invalidateQueries({queryKey: ['onboarding']}));

  expect(await screen.findByRole('status')).toHaveTextContent(/Could not refresh node status/);
  expect(screen.queryByText('Could not load your computers.')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Service name')).toHaveValue('Unsaved Draft');
  expect(screen.getByLabelText('API Key')).toHaveValue('sk-unsaved-secret');

  vi.mocked(getOnboarding).mockResolvedValue({ nodes: [computer], agents: [], install });
  await act(() => cache.invalidateQueries({queryKey: ['onboarding']}));

  await waitFor(() => expect(screen.queryByText(/Could not refresh node status/)).not.toBeInTheDocument());
  expect(screen.getByLabelText('Service name')).toHaveValue('Unsaved Draft');
  expect(screen.getByLabelText('API Key')).toHaveValue('sk-unsaved-secret');
});

it('switches base URL placeholder by protocol, warns on Anthropic trailing /v1, allows keyless Gemini, and edits custom reasoning levels', async () => {
  mount();
  await userEvent.click(await screen.findByRole('button', { name: '+ Add service' }));
  await userEvent.click(screen.getByRole('button', { name: 'Custom API' }));

  const urlInput = screen.getByLabelText(/API URL/);
  const protocolSelect = screen.getByRole('combobox', { name: 'Protocol' });
  expect(urlInput).toHaveAttribute('placeholder', 'https://api.example.com/v1');

  await userEvent.click(protocolSelect);
  await userEvent.click(await screen.findByRole('option', { name: 'Anthropic Messages' }));
  expect(urlInput).toHaveAttribute('placeholder', 'https://api.example.com');
  await userEvent.type(urlInput, 'https://claude.nanoim.win/v1');
  expect(screen.getByText(/omit the trailing \/v1/i)).toBeInTheDocument();

  await userEvent.click(protocolSelect);
  await userEvent.click(await screen.findByRole('option', { name: 'Gemini API' }));
  expect(urlInput).toHaveAttribute('placeholder', 'https://api.example.com/v1beta');
  expect(screen.queryByText(/Gemini API requires an API key/i)).toBeNull();

  await userEvent.type(screen.getByLabelText('Service name'), 'Gemini Custom');
  await userEvent.type(screen.getByLabelText('Model ID'), 'gemini-2.5-pro');
  await userEvent.click(screen.getByText('Model capabilities'));
  await userEvent.click(screen.getByLabelText('Reasoning levels'));
  expect(screen.getByText(/supports minimal, low, medium, and high/i)).toBeInTheDocument();

  // Submitting Gemini without API key succeeds like other custom protocols and sends Gemini 4 fixed levels.
  verifyThenSave(snapshot, 'r2');
  await userEvent.click(screen.getByRole('button', { name: 'Test and save' }));
  await screen.findByText(/Model service saved/);
  const saveCall = vi.mocked(setupNode).mock.calls.find(([, input]) => input.action === 'verify_save')![1];
  expect(saveCall).toMatchObject({
    protocol: 'google-generative-ai',
    models: [{
      id: 'gemini-2.5-pro',
      reasoning_efforts: { minimal: 'minimal', low: 'low', medium: 'medium', high: 'high' },
    }],
  });
  expect(saveCall).not.toHaveProperty('api_key');
});

it('fetches available models via independent read-only discover, filters, preserves unlisted manual models, and handles errors', async () => {
  mount();
  await userEvent.click(await screen.findByRole('button', { name: 'Edit Team service' }));

  // Upstream failure shows inline error and keeps draft editable.
  vi.mocked(setupNode).mockResolvedValueOnce({
    ...snapshot,
    error: { code: 'auth_failed', message: 'Auth failed', http_status: 401 },
  });
  await userEvent.click(screen.getByRole('button', { name: 'Fetch available models' }));
  expect(await screen.findByText(/HTTP 401/)).toBeInTheDocument();

  expect(within(screen.getByRole('alert')).queryByRole('button')).toBeNull();
  vi.mocked(setupNode).mockResolvedValueOnce({...snapshot, error: {code:'network_unreachable',message:'offline'}});
  await userEvent.click(screen.getByRole('button', { name: 'Fetch available models' }));
  const errorAction = within(screen.getByRole('alert')).getByRole('button', {name: 'Configure network proxy'});
  await userEvent.click(errorAction);
  expect(await screen.findByRole('dialog')).toHaveTextContent('Studio computer');
  expect(inspectDesktopLocalNode).not.toHaveBeenCalled();
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(errorAction).toHaveFocus());

  // Successful discover opens modal, preserves unlisted manual model ("shared"), and adopts newly checked model.
  vi.mocked(setupNode).mockResolvedValueOnce({
    ...snapshot,
    discovered_models: [
      { id: 'upstream-alpha', name: 'Alpha', context_window: 128000 },
      { id: 'upstream-beta', name: 'Beta' },
    ],
  });
  await userEvent.click(screen.getByRole('button', { name: 'Fetch available models' }));
  expect(await screen.findByRole('dialog', { name: 'Choose available models' })).toBeInTheDocument();

  await userEvent.type(screen.getByLabelText('Search models'), 'alpha');
  expect(screen.queryByText('upstream-beta')).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Select shown (1)' }));
  await userEvent.click(screen.getByRole('button', { name: 'Update list' }));

  const modelInputs = screen.getAllByLabelText('Model ID');
  expect(modelInputs.map(el => (el as HTMLInputElement).value)).toEqual(['shared', 'upstream-alpha']);

  const text = (zh: string, en: string) => en;
  expect(formatSetupError({ code: 'anthropic_base_url_v1', message: 'x', http_status: 401 }, text)).toContain('/v1');
  expect(formatSetupError({ code: 'model_not_found', message: 'x', failed_model: 'claude-x', http_status: 404 }, text)).toContain('claude-x');
  expect(formatSetupError({ code: 'verification_timeout', message: 'x', failed_model: 'model-b', http_status: 408 }, text)).toMatch(/model-b.*408/);
  expect(formatSetupError({ code: 'quota_or_rate_limited', message: 'x', http_status: 429 }, text)).toContain('429');
  expect(formatSetupError({ code: 'discovery_unsupported', message: 'x' }, text)).toMatch(/manually/i);
});

it('removes the first Gemini level without changing the remaining API values', async () => {
  vi.mocked(setupNode).mockResolvedValue({
    ...snapshot,
    services: [{
      ...service, protocol: 'google-generative-ai',
      models: [{ name: 'custom-team/shared', id: 'shared',
        reasoning_efforts: { low: 'low', medium: 'medium', high: 'high' } }],
    }],
  });
  mount();
  await userEvent.click(await screen.findByRole('button', { name: 'Edit Team service' }));
  await userEvent.click(screen.getByText('Model capabilities'));
  await userEvent.click(screen.getByRole('button', { name: 'Remove level low' }));
  expect(screen.getByLabelText('medium API value')).toHaveValue('medium');
  expect(screen.getByLabelText('high API value')).toHaveValue('high');
  verifyThenSave(snapshot, 'r2');
  await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await screen.findByText(/Model service saved/);
  const request = vi.mocked(setupNode).mock.calls.find(([, input]) => input.action === 'verify_save')![1];
  expect(request.models?.[0]?.reasoning_efforts).toEqual({ medium: 'medium', high: 'high' });
});

it('keeps Model capabilities open while clearing and typing custom reasoning API values, and sends reasoning_efforts: null when toggled off', async () => {
  vi.mocked(setupNode).mockResolvedValue({
    ...snapshot,
    services: [{
      ...service,
      models: [{
        name: 'custom-team/shared',
        id: 'shared',
        display_name: 'Shared model',
        reasoning_efforts: { off: null, low: 'low', high: 'high' },
      }],
    }],
  });
  mount();
  await userEvent.click(await screen.findByRole('button', { name: 'Edit Team service' }));
  const summary = screen.getByText('Model capabilities');
  const toggle = summary.closest('button')!;
  await userEvent.click(summary);
  expect(toggle).toHaveAttribute('aria-expanded', 'true');

  // Clearing a non-off API value triggers inline error, then typing a custom value must NOT collapse capabilities.
  const lowInput = screen.getByLabelText('low API value');
  await userEvent.clear(lowInput);
  expect(screen.getByRole('alert')).toHaveTextContent(/non-empty API value/i);
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await userEvent.type(lowInput, 'budget_low');
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect(lowInput).toHaveValue('budget_low');

  // Toggling reasoning levels off sends explicit reasoning_efforts: null on save.
  await userEvent.click(screen.getByLabelText('Reasoning levels'));
  verifyThenSave(snapshot, 'r2');
  await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await screen.findByText(/Model service saved/);
  const saveCall = vi.mocked(setupNode).mock.calls.find(([, input]) => input.action === 'verify_save')![1];
  expect(saveCall.models?.[0]?.reasoning_efforts).toBeNull();
});

const defaultProxySnapshot: DesktopNetworkProxySnapshot = {
  revision: 1,
  mode: 'system',
  manual: { url: '', no_proxy: 'localhost,127.0.0.1,::1', has_password: false },
  system_observed: {
    enabled: false, http_url: null, https_url: null, socks_url: null,
    bypass_list: '', pac_detected: false, active_origin: null, has_saved_password: false,
  },
  effective: { route: 'direct', display_url: null, protocol: null },
  auth_required: null,
};

const managed = {
  ownership: 'managed_online' as const, node_id: computer.node_id, node_name: computer.node_name,
  owner_id: TEST_AUTH_USER.owner_id, desktop_managed: true, running: true, active_tasks: 0,
  worker_runtimes: ['dsh' as const], tool_approval_model: null, environment: [],
  proxy: {enabled:false, url:'', no_proxy:'localhost'},
};
async function desktopEditor() {
  setDesktopBootContextForTest({platform:'win32-x64', imOrigin:'https://im.test', contextEpoch:1, workspaceMode:'solo'});
  const cache = mount();
  await userEvent.click(await screen.findByRole('button', {name:'Edit Team service'}));
  await userEvent.click(screen.getByRole('button', {name:'Configure network proxy'}));
  return cache;
}

it('shows read-only guidance and preserves the edit when the selected computer is not this local node', async () => {
  vi.mocked(inspectDesktopLocalNode).mockResolvedValue({...managed, node_id:'other'});
  await desktopEditor();
  const dialog = await screen.findByRole('dialog');
  expect(dialog).toHaveTextContent(/On “Studio computer”/i);
  expect(screen.queryByTestId('desktop-network-proxy-editor')).toBeNull();
  expect(updateDesktopNetworkProxy).not.toHaveBeenCalled();
  await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', {name:'Back'}));
  await waitFor(() => expect(screen.getByRole('button', {name:'Configure network proxy'})).toHaveFocus());
  expect(screen.getByLabelText('API URL')).toHaveValue(service.base_url);
});

it('validates manual URL, hot-applies via unified network proxy endpoint without waiting or restarting, and preserves model draft', async () => {
  vi.mocked(inspectDesktopLocalNode).mockResolvedValue(managed);
  vi.mocked(getDesktopNetworkProxy).mockResolvedValue(defaultProxySnapshot);
  vi.mocked(updateDesktopNetworkProxy).mockResolvedValue({
    ...defaultProxySnapshot,
    revision: 2,
    mode: 'manual',
    manual: { url: 'socks5://127.0.0.1:7891', no_proxy: 'localhost,127.0.0.1,::1', has_password: false },
    effective: { route: 'manual_proxy', display_url: 'socks5://127.0.0.1:7891', protocol: 'socks5' },
  });
  await desktopEditor();
  await userEvent.click(await screen.findByTestId('desktop-proxy-mode-manual'));
  const url = screen.getByLabelText('Proxy URL');
  await userEvent.type(url, 'http://localhost:7890/bad-path');
  await userEvent.click(screen.getByTestId('desktop-network-proxy-save-btn'));
  expect(updateDesktopNetworkProxy).not.toHaveBeenCalled();
  expect(screen.getByTestId('desktop-network-proxy-save-error')).toHaveTextContent(/valid http:\/\/, https:\/\/, or socks5:\/\//i);
  await userEvent.clear(url);
  await userEvent.type(url, 'socks5://127.0.0.1:7891');
  await userEvent.click(screen.getByTestId('desktop-network-proxy-save-btn'));
  await waitFor(() => expect(updateDesktopNetworkProxy).toHaveBeenCalledWith(expect.objectContaining({
    expected_revision: 1,
    mode: 'manual',
    manual: expect.objectContaining({ url: 'socks5://127.0.0.1:7891' }),
  })));
  expect(saveDesktopLocalNodeConfig).not.toHaveBeenCalled();
  // Closes immediately with hot-apply notice — no "Waiting for the node" reconnect state!
  await screen.findByText(/applied immediately/i);
  expect(screen.queryByText(/Waiting for the node/i)).toBeNull();
  expect(screen.getByRole('button', {name:'Save changes'})).toBeEnabled();
  expect(screen.getByLabelText('API Key')).toHaveValue('');
  expect(screen.getByLabelText('Model ID')).toHaveValue('shared');
});

it('lets a new user configure manual proxy in onboarding right-column pane and hot-apply even with active tasks', async () => {
  setDesktopBootContextForTest({platform:'win32-x64', imOrigin:'https://im.test', contextEpoch:1, workspaceMode:'solo'});
  vi.mocked(inspectDesktopLocalNode).mockResolvedValue({...managed, active_tasks:1});
  vi.mocked(getDesktopNetworkProxy).mockResolvedValue(defaultProxySnapshot);
  vi.mocked(updateDesktopNetworkProxy).mockResolvedValue({
    ...defaultProxySnapshot,
    revision: 2,
    mode: 'manual',
    manual: { url: 'http://localhost:7890', no_proxy: 'localhost,127.0.0.1,::1', has_password: false },
    effective: { route: 'manual_proxy', display_url: 'http://localhost:7890', protocol: 'http' },
  });
  vi.mocked(setupNode).mockResolvedValue({...snapshot,services:[],models:[],default_model:''});
  const shell = document.createElement('section');
  document.body.appendChild(shell);
  const router = createMemoryRouter([{path:'/', element:<ModelServicesPanel initialAdd node={computer} proxyContainer={shell} />}]);
  const view = render(withDataRouter(createTestQueryClient(), router), {container:shell});
  await userEvent.click(await screen.findByRole('button', {name:'Configure network proxy'}));
  const dialog = await within(shell).findByRole('dialog');
  await userEvent.click(await within(dialog).findByTestId('desktop-proxy-mode-manual'));
  const address = await within(dialog).findByLabelText('Proxy URL');
  expect(address).toBeEnabled();
  expect(dialog).not.toHaveTextContent(/NO_PROXY/i);
  expect(dialog.querySelector('details')).not.toHaveAttribute('open');
  await userEvent.type(address, 'http://localhost:7890');
  await userEvent.click(shell);
  expect(within(shell).getByLabelText('Proxy URL')).toHaveValue('http://localhost:7890');
  await userEvent.click(within(dialog).getByRole('button', {name:'Save and return'}));
  // No restart confirmation prompt even though active_tasks === 1!
  await waitFor(() => expect(updateDesktopNetworkProxy).toHaveBeenCalledWith(expect.objectContaining({
    mode: 'manual',
    manual: expect.objectContaining({ url: 'http://localhost:7890' }),
  })));
  expect(saveDesktopLocalNodeConfig).not.toHaveBeenCalled();
  view.unmount();
});

it('auto-splits pasted authenticated proxy URLs in ModelProxyDialog, enforces conflict protection, and supports write-only password clearing', async () => {
  vi.mocked(inspectDesktopLocalNode).mockResolvedValue(managed);
  vi.mocked(getDesktopNetworkProxy).mockResolvedValue(defaultProxySnapshot);
  vi.mocked(updateDesktopNetworkProxy).mockResolvedValue({
    ...defaultProxySnapshot,
    revision: 2,
    mode: 'manual',
    manual: { url: 'http://proxyhk.huawei.com:8080', no_proxy: 'localhost,127.0.0.1,::1', username: 'w00123', has_password: true },
    effective: { route: 'manual_proxy', display_url: 'http://proxyhk.huawei.com:8080', protocol: 'http' },
  });
  await desktopEditor();
  await userEvent.click(await screen.findByTestId('desktop-proxy-mode-manual'));

  // 1. Direct paste auto-splits into clean URL, username, and masked password.
  const urlInput = screen.getByLabelText('Proxy URL') as HTMLInputElement;
  const userInput = screen.getByLabelText('Proxy username (optional)') as HTMLInputElement;
  const passInput = screen.getByLabelText('Proxy password (optional)') as HTMLInputElement;
  fireEvent.paste(urlInput, {
    clipboardData: {
      getData: () => 'http://w00123:P@ss:123@proxyhk.huawei.com:8080',
    },
  });
  expect(urlInput).toHaveValue('http://proxyhk.huawei.com:8080');
  expect(userInput).toHaveValue('w00123');
  expect(passInput).toHaveValue('P@ss:123');
  expect(passInput.type).toBe('password');
  expect(screen.getByText(/Automatically split/i)).toBeInTheDocument();

  // 2. Conflicting embedded URL credentials while separate fields are filled is blocked without clobbering drafts.
  await userEvent.clear(urlInput);
  await userEvent.type(urlInput, 'http://bob:other@proxyhk.huawei.com:8080');
  await userEvent.click(screen.getByTestId('desktop-network-proxy-save-btn'));
  expect(updateDesktopNetworkProxy).not.toHaveBeenCalled();
  expect(screen.getByTestId('desktop-network-proxy-save-error')).toHaveTextContent(/Conflicting or invalid proxy credentials/i);
  expect(userInput).toHaveValue('w00123');
  expect(passInput).toHaveValue('P@ss:123');

  // 3. Fix URL to clean origin and save -> sends raw credentials to unified proxy API.
  await userEvent.clear(urlInput);
  await userEvent.type(urlInput, 'http://proxyhk.huawei.com:8080');
  await userEvent.click(screen.getByTestId('desktop-network-proxy-save-btn'));
  await waitFor(() => expect(updateDesktopNetworkProxy).toHaveBeenCalledWith(expect.objectContaining({
    expected_revision: 1,
    mode: 'manual',
    manual: {
      url: 'http://proxyhk.huawei.com:8080',
      no_proxy: 'localhost,127.0.0.1,::1',
      username: 'w00123',
      password: 'P@ss:123',
    },
  })));
});

it('never echoes saved password when reopening ModelProxyDialog and handles optimistic revision conflicts', async () => {
  const authedSnapshot: DesktopNetworkProxySnapshot = {
    ...defaultProxySnapshot,
    revision: 4,
    mode: 'manual',
    manual: {
      url: 'http://proxyhk.huawei.com:8080',
      no_proxy: 'localhost,127.0.0.1,::1',
      username: 'w00123',
      has_password: true,
    },
    effective: { route: 'manual_proxy', display_url: 'http://proxyhk.huawei.com:8080', protocol: 'http' },
  };
  vi.mocked(inspectDesktopLocalNode).mockResolvedValue(managed);
  vi.mocked(getDesktopNetworkProxy).mockResolvedValue(authedSnapshot);
  vi.mocked(updateDesktopNetworkProxy).mockRejectedValueOnce(
    new DesktopApiError(409, 'Network proxy settings changed in another window. Reload and retry.', 'proxy_conflict'),
  );
  await desktopEditor();

  expect(await screen.findByLabelText('Proxy URL')).toHaveValue('http://proxyhk.huawei.com:8080');
  expect(screen.getByLabelText('Proxy username (optional)')).toHaveValue('w00123');
  expect(screen.getByLabelText('Proxy password (optional)')).toHaveValue('');
  expect(screen.getByTestId('desktop-proxy-password-status')).toHaveTextContent(/Saved password/i);

  // Clicking Clear saved password enables Save, and server 409 revision_conflict surfaces clear reload alert.
  await userEvent.click(screen.getByRole('button', { name: 'Clear saved password' }));
  await userEvent.click(screen.getByTestId('desktop-network-proxy-save-btn'));
  expect(await screen.findByTestId('desktop-network-proxy-save-error')).toHaveTextContent(/updated elsewhere/i);
});

it('localizes invalid setup errors in zh, scrolls non-proxy errors into view, and places errors above catalog_error', async () => {
  setLanguage('zh');
  const zhText = (zh: string) => zh;
  expect(formatSetupError({ code: 'invalid', message: 'Enter an API key for this service' }, zhText)).toBe('请为此服务填写 API Key。');
  expect(formatSetupError({ code: 'invalid', message: 'Enter an API base URL' }, zhText)).toBe('请输入 API 地址。');

  const scrollIntoView = vi.fn();
  const originalScroll = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = scrollIntoView;
  try {
    const emptyWithCatalogError: SetupStatus = {
      ...snapshot,
      services: [],
      models: [],
      default_model: '',
      catalog_error: 'The service catalog is unavailable. Retry or use a custom API.',
    };
    vi.mocked(setupNode).mockImplementation(async (_, input) => {
      if (input.action === 'verify_save') {
        return {
          ...emptyWithCatalogError,
          operation: {
            id: input.operation_id,
            state: 'failed',
            error: { code: 'connection_failed', message: 'Connection failed' },
          },
        };
      }
      return emptyWithCatalogError;
    });
    const cache = createTestQueryClient({ queries: { gcTime: 0 } });
    const router = createMemoryRouter([{ path: '/onboarding', element: <ModelServicesPanel node={computer} initialAdd /> }], { initialEntries: ['/onboarding'] });
    render(withDataRouter(cache, router));

    expect(await screen.findByText(/免密服务可留空。/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '验证并继续' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/连接验证失败/);
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' }));

    const catalogBanner = screen.getByRole('status');
    expect(catalogBanner).toHaveTextContent(/服务商目录暂不可用/);
    expect(alert.compareDocumentPosition(catalogBanner) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  } finally {
    Element.prototype.scrollIntoView = originalScroll;
  }
});

it('clears subscription feedback on API tab switch and before client validation in save()', async () => {
  setLanguage('zh');
  const firstRunStatus: SetupStatus = {
    revision: 'r1',
    default_model: '',
    workspace_base: '/w',
    models: [],
    services: [],
    catalog: [
      { provider: 'openai', display_name: 'OpenAI', models: [{ id: 'gpt-5', name: 'GPT-5' }] },
      { provider: 'openai-codex', display_name: 'ChatGPT', models: [{ id: 'gpt-5.4', name: 'GPT-5.4' }] },
    ],
  };
  let currentStatus = firstRunStatus;
  vi.mocked(setupNode).mockImplementation(async (_nodeId, input) => {
    if (input.action === 'login') {
      currentStatus = {
        ...firstRunStatus,
        operation: { id: 'op-login', state: 'failed', error: { code: 'unavailable', message: 'oauth failed' } },
      };
      return currentStatus;
    }
    return currentStatus;
  });

  const router1 = createMemoryRouter([{ path: '/', element: <ModelServicesPanel node={computer} initialAdd /> }], { initialEntries: ['/'] });
  const firstRender = render(withDataRouter(createTestQueryClient({ queries: { gcTime: 0 } }), router1));
  await screen.findByRole('button', { name: '使用 ChatGPT 订阅' });
  await userEvent.click(screen.getByRole('button', { name: '使用 ChatGPT 订阅' }));
  await userEvent.click(screen.getByRole('button', { name: '登录 ChatGPT 账号' }));
  expect(await screen.findByRole('alert')).toBeInTheDocument();

  // Switching back to API service tab clears stale subscription error/feedback.
  await userEvent.click(screen.getByRole('button', { name: '使用 API 服务' }));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();

  // Trigger an explicit client validation error (switch provider to custom with empty model ID) and confirm it renders inside the API form.
  await userEvent.click(screen.getByRole('combobox', { name: '服务商' }));
  await userEvent.click(screen.getByRole('option', { name: /自定义 API/ }));
  fireEvent.submit(document.querySelector('form.model-editor')!);
  expect(await screen.findByRole('alert')).toHaveTextContent('至少填写一个模型 ID');
  firstRender.unmount();

  // Non-first-connection: a failed subscription login followed by an invalid API form submission must render the validation alert in the API form (not inside the subscription section).
  let nonFirstStatus = snapshot;
  vi.mocked(setupNode).mockImplementation(async (_nodeId, input) => {
    if (input.action === 'login') {
      nonFirstStatus = {
        ...snapshot,
        operation: { id: 'op-login-2', state: 'failed', error: { code: 'unavailable', message: 'oauth failed' } },
      };
      return nonFirstStatus;
    }
    return nonFirstStatus;
  });
  const router2 = createMemoryRouter([{ path: '/', element: <ModelServicesPanel node={computer} heading="模型" /> }], { initialEntries: ['/'] });
  render(withDataRouter(createTestQueryClient({ queries: { gcTime: 0 } }), router2));
  await screen.findByText('Team service');
  await userEvent.click(screen.getByRole('button', { name: /添加服务/ }));
  await userEvent.click(screen.getByRole('button', { name: '自定义 API' }));
  await userEvent.click(screen.getByText('登录 ChatGPT 订阅'));
  await userEvent.click(screen.getByRole('button', { name: '登录 ChatGPT 账号' }));
  expect(await screen.findByRole('alert')).toBeInTheDocument();

  // Submit the invalid custom API form (blank model ID): save() must clear subscriptionFeedback before early validation return.
  const editorForm = document.querySelector('form.model-editor') as HTMLFormElement;
  fireEvent.submit(editorForm);
  expect(await within(editorForm).findByRole('alert')).toHaveTextContent('至少填写一个模型 ID');
});

it('ignores stale async discover responses after closing the editor or switching away from custom source', async () => {
  setLanguage('zh');
  let resolveDiscover1!: (value: SetupStatus) => void;
  let resolveDiscover2!: (value: SetupStatus) => void;
  let discoverCalls = 0;
  vi.mocked(setupNode).mockImplementation(async (_nodeId, input) => {
    if (input.action === 'discover') {
      discoverCalls += 1;
      return new Promise<SetupStatus>(resolve => {
        if (discoverCalls === 1) resolveDiscover1 = resolve;
        else resolveDiscover2 = resolve;
      });
    }
    return snapshot;
  });

  const router = createMemoryRouter([{ path: '/', element: <ModelServicesPanel node={computer} heading="模型" /> }], { initialEntries: ['/'] });
  render(withDataRouter(createTestQueryClient({ queries: { gcTime: 0 } }), router));
  await screen.findByText('Team service');

  // 1. Close editor while discover is in flight.
  await userEvent.click(screen.getByRole('button', { name: '编辑 Team service' }));
  await userEvent.click(screen.getByRole('button', { name: '获取可用模型' }));
  await userEvent.click(screen.getByRole('button', { name: '取消' }));
  resolveDiscover1({
    ...snapshot,
    discovered_models: [{ id: 'late-model-1', name: 'Late Model 1' }],
  });
  await Promise.resolve();
  await Promise.resolve();
  expect(screen.queryByText('late-model-1')).not.toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

  // 2. Switch draft.source away from custom to a catalog provider while discover is in flight.
  await userEvent.click(screen.getByRole('button', { name: /添加服务/ }));
  await userEvent.click(screen.getByRole('button', { name: '自定义 API' }));
  await userEvent.type(screen.getByLabelText('API 地址'), 'http://10.0.2.2:18082/v1');
  await userEvent.click(screen.getByRole('button', { name: '获取可用模型' }));
  await userEvent.click(screen.getByRole('button', { name: '内置服务商' }));
  resolveDiscover2({
    ...snapshot,
    discovered_models: [{ id: 'late-model-2', name: 'Late Model 2' }],
  });
  await Promise.resolve();
  await Promise.resolve();
  expect(screen.queryByText('late-model-2')).not.toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it('defaults to an online node and distinguishes duplicate node names with status and short node ID suffix', async () => {
  setLanguage('zh');
  const offlineDup = { node_id: 'node-2026-aaa111', node_name: 'MacBook Pro', alias: null, status: 'offline' };
  const onlineDup = { node_id: 'node-2026-bbb222', node_name: 'MacBook Pro', alias: null, status: 'online' };
  vi.mocked(getOnboarding).mockResolvedValue({ nodes: [offlineDup, onlineDup], agents: [], install });
  mount();

  const trigger = await screen.findByRole('combobox', { name: '选择节点' });
  expect(trigger).toHaveTextContent('MacBook Pro · 在线 (bbb222)');
  expect(setupNode).toHaveBeenCalledWith('node-2026-bbb222', { action: 'status' });

  await userEvent.click(trigger);
  expect(screen.getByRole('option', { name: 'MacBook Pro · 离线 (aaa111)' })).toBeInTheDocument();
  expect(screen.getByRole('option', { name: 'MacBook Pro · 在线 (bbb222)' })).toBeInTheDocument();

  // Explicit user selection of an offline node must stick instead of snapping back to the online node.
  await userEvent.click(screen.getByRole('option', { name: 'MacBook Pro · 离线 (aaa111)' }));
  expect(screen.getByRole('combobox', { name: '选择节点' })).toHaveTextContent('MacBook Pro · 离线 (aaa111)');
  expect(await screen.findByText('节点暂时无法连接')).toBeInTheDocument();
});

it('keeps the edited node mounted when it temporarily goes offline while another node is online', async () => {
  const nodeA = { node_id: 'node-a', node_name: 'Workstation A', alias: null, status: 'online' };
  const nodeB = { node_id: 'node-b', node_name: 'Workstation B', alias: null, status: 'online' };
  vi.mocked(getOnboarding).mockResolvedValue({ nodes: [nodeA, nodeB], agents: [], install });
  const cache = mount();

  await userEvent.click(await screen.findByRole('button', { name: 'Edit Team service' }));
  await userEvent.clear(screen.getByLabelText('Service name'));
  await userEvent.type(screen.getByLabelText('Service name'), 'Mid-edit draft');

  vi.mocked(getOnboarding).mockResolvedValue({
    nodes: [{ ...nodeA, status: 'offline' }, nodeB],
    agents: [],
    install,
  });
  await act(() => cache.invalidateQueries({ queryKey: ['onboarding'] }));

  expect(await screen.findByText('Node unavailable')).toBeInTheDocument();
  expect(screen.getByLabelText('Service name')).toHaveValue('Mid-edit draft');
});

it('shows timeout/unconfirmed review copy instead of misleading conflict copy when save fails over the network', async () => {
  mount();
  await userEvent.click(await screen.findByRole('button', { name: 'Edit Team service' }));
  await userEvent.clear(screen.getByLabelText('Service name'));
  await userEvent.type(screen.getByLabelText('Service name'), 'Timeout draft');

  vi.mocked(setupNode).mockImplementation(async (_, input) => {
    if (input.action === 'verify_save') {
      throw new Error('Request timed out');
    }
    return snapshot;
  });

  await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));

  expect(await screen.findByText(/Request timed out or disconnected — save unconfirmed/i)).toBeInTheDocument();
  expect(screen.getByText(/We could not confirm whether the previous save took effect/i)).toBeInTheDocument();
  expect(screen.queryByText(/Another page may have changed this configuration/i)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Compare latest configuration' })).toBeInTheDocument();
});

it('distinguishes online node status timeout from offline node and allows retrying status load', async () => {
  vi.mocked(setupNode).mockRejectedValueOnce(
    Object.assign(new Error('POST /im/v1/nodes/computer/setup failed: 504 (node response timeout)'), { status: 504 }),
  );
  mount();

  expect(await screen.findByText('Model status request timed out')).toBeInTheDocument();
  expect(screen.getByText(/This node is online, but reading its model status timed out/i)).toBeInTheDocument();
  expect(screen.queryByText('Node unavailable')).not.toBeInTheDocument();
  expect(screen.queryByText(/Open Crewden on this node/i)).not.toBeInTheDocument();

  vi.mocked(setupNode).mockResolvedValueOnce(snapshot);
  await userEvent.click(screen.getByRole('button', { name: 'Retry loading status' }));
  expect(await screen.findByRole('heading', { name: 'Team service' })).toBeInTheDocument();
});

const sharedSnapshot = {
  ...snapshot, usage_revision:'u1', services:[{...service,models:[{...service.models[0]!,usage:[
    {agent_id:'a',display_name:'My assistant',role:'main'},
    {agent_id:'a',display_name:'My assistant',role:'worker_allowed'},
    {agent_id:'',display_name:'',role:'system:approval'},
  ]}]}],
};
it('shows a deduplicated impact before updating an in-use ID and retains the draft on failure',async()=>{
  vi.mocked(setupNode).mockResolvedValue(sharedSnapshot);
  mount();
  await userEvent.click(await screen.findByRole('button',{name:'Edit Team service'}));
  fireEvent.change(screen.getByLabelText('Model ID'),{target:{value:'next'}});
  const preview = screen.getByText('shared → next').closest('summary')!;
  expect(preview).toHaveTextContent('1 assistant');
  await userEvent.click(preview);
  expect(screen.getByText('My assistant · Primary')).toBeVisible();
  expect(screen.getByText('Safety review')).toBeVisible();
  vi.mocked(setupNode).mockResolvedValue({...sharedSnapshot,error:{code:'access_denied',message:'denied',http_status:403}});
  await userEvent.click(screen.getByRole('button',{name:'Save changes'}));
  expect(await screen.findByText(/HTTP 403/)).toBeVisible();
  expect(screen.getByLabelText('Model ID')).toHaveValue('next');
  expect(setupNode).toHaveBeenCalledWith('computer',expect.objectContaining({
    action:'verify_save',usage_revision:'u1',models:[expect.objectContaining({id:'next',original_name:'custom-team/shared'})],
  }));
  await userEvent.click(screen.getByRole('button',{name:'Keep original and add a copy'}));
  expect(screen.queryByText('shared → next')).not.toBeInTheDocument();
  verifyThenSave(sharedSnapshot,'r2');
  await userEvent.click(screen.getByRole('button',{name:'Save changes'}));
  await screen.findByText(/Model service saved/);
  const saved = vi.mocked(setupNode).mock.calls.slice().reverse().find(([,body])=>body.action==='verify_save')![1];
  expect(saved.models).toMatchObject([{id:'shared',original_name:'custom-team/shared'},{id:'next'}]);
  expect(saved.models?.[1]).not.toHaveProperty('original_name');
});
it('requires a separate retained target for each occupied model before removing a service',async()=>{
  const current = sharedSnapshot.services[0]!.models[0]!;
  const before = {...snapshot,usage_revision:'u2',services:[
    {...service,models:[current,{...current,id:'second',name:'two'}]},
    {...service,provider:'other',display_name:'Other',models:[{id:'shared',name:'replacement'}]},
  ]};
  vi.mocked(setupNode).mockResolvedValue(before);
  mount();
  await userEvent.click(await screen.findByRole('button',{name:'Remove Team service'}));
  const submit=screen.getByRole('button',{name:'Confirm removal'});
  await userEvent.selectOptions(screen.getByLabelText('Replace shared'),'replacement');
  expect(submit).toBeDisabled();
  await userEvent.selectOptions(screen.getByLabelText('Replace second'),'replacement');
  expect(submit).toBeEnabled();
  await userEvent.click(submit);
  await waitFor(()=>expect(setupNode).toHaveBeenCalledWith('computer',expect.objectContaining({
    action:'remove',usage_revision:'u2',replacements:[{from:'custom-team/shared',to:'replacement'},{from:'two',to:'replacement'}],
  })));
});

it('lists current usage and previews connection or capability changes without flagging label edits',async()=>{
  vi.mocked(setupNode).mockResolvedValue(sharedSnapshot);
  mount();
  await userEvent.click(await screen.findByText('1 model configured'));
  await userEvent.click(screen.getByText('1 assistant'));
  expect(screen.getByText('My assistant · Allowed in background')).toBeVisible();
  await userEvent.click(screen.getByRole('button',{name:'Edit Team service'}));
  fireEvent.change(screen.getByLabelText('Service name'),{target:{value:'New label'}});
  expect(screen.queryByText('Changes on save')).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('API Key'),{target:{value:'changed'}});
  expect(screen.getByText('shared → Update connection')).toBeVisible();
  fireEvent.change(screen.getByLabelText('API Key'),{target:{value:''}});
  await userEvent.click(screen.getByText('Model capabilities'));
  fireEvent.change(screen.getByLabelText('Context window'),{target:{value:'32000'}});
  expect(screen.getByText('shared → Update capabilities')).toBeVisible();
});
