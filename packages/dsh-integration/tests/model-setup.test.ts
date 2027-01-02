import { submitOwnerText } from './helpers/native-session.js';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import type { AuthorizationRequest } from '@deepseek-ai/dsh-authorization';
import { classifyModelError, NativeModelSetup } from '../src/model-setup.js';
import { prepareProfile, RpcError, RuntimeClient } from '../lib/client.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';

it('configures a real empty DSH through settings and credentials, probes native HTTP and restores routes after failure and cold restart', async () => {
  const calls: { url?: string; authorization?: string }[] = [];
  let lastMessages = '', lastModel = '';
  let hang = false;
  let transientCalls = 0;
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    lastMessages = JSON.stringify(body.messages);
    lastModel = body.model;
    calls.push({ url: req.url, authorization: req.headers.authorization });
    if (hang) return;
    if (body.model === 'transient' && ++transientCalls === 1) { res.writeHead(503, { 'content-type': 'application/json' }); res.end(JSON.stringify({error:{message:'temporary unavailable'}})); return; }
    if (body.model === 'failure') { res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'sensitive-upstream-body', type: 'authentication_error' } })); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const delta of [{ content: 'READY' }, {}]) res.write(`data: ${JSON.stringify({ id: 'probe', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: delta.content ? null : 'stop' }] })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const home = await mkdtemp(join(tmpdir(), 'nano-native-setup-'));
  let client: RuntimeClient | undefined;
  const baseURL = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
  const providers = { 'nano-fixture': { api: 'openai-completions', baseURL, models: [{ id: 'test' }], retryPolicy: { mode: 'normal', maxRetries: 0 } } };
  try {
    await prepareProfile(home, [{ id: 'llm-pi-ai', config: { providers: {} } }]);
    const start = async (routes: unknown) => {
      client = new RuntimeClient({ home, cwd: home });
      registerNoopTaskHosts(client);
      await client.rpc.request('initialize', { protocol: 1, agents: [], bindings: [], providers: routes });
    };
    await start({});
    const catalog = await client!.rpc.request('model.setup.catalog', {}) as { provider: string; models: {id: string}[] }[];
    expect(catalog.find(item => item.provider === 'openai-codex')?.models.map(model => model.id)).toEqual(expect.arrayContaining(['gpt-6.2-sol', 'gpt-6.2-astra']));
    expect(await client!.rpc.request('model.setup.test', { id: 'setup', providers, provider: 'nano-fixture', model: 'test', api_key: 'local-fixture-secret' })).toEqual({});
    expect(await client!.rpc.request('update.prepare', { operationId: 'model-transaction' })).toEqual({ ready: false });
    await client!.rpc.request('model.setup.finish', { commit: true });
    expect(calls.at(-1)).toEqual({ url: '/v1/chat/completions', authorization: 'Bearer local-fixture-secret' });
    const beforeVerification = calls.length;
    expect(await client!.rpc.request('model.setup.verify', {operationId:'probe',deadlineAt:Date.now()+5000,provider:'nano-fixture',model:'test'})).toEqual({});
    expect(calls.slice(beforeVerification)).toEqual([{url:'/v1/chat/completions',authorization:'Bearer local-fixture-secret'}]);
    const saved = await client!.rpc.request('model.setup.credential', {provider: 'nano-fixture'});
    expect(saved).toEqual({record: {kind: 'api-key', key: 'local-fixture-secret'}});
    await client!.rpc.request('model.setup.stage', {id: 'edit', providers, provider: 'nano-fixture', api_key: 'rotated-fixture-secret'});
    expect(await client!.rpc.request('model.setup.credential', {provider: 'nano-fixture'})).toEqual({record: {kind: 'api-key', key: 'rotated-fixture-secret'}});
    await client!.rpc.request('model.setup.finish', {commit: false});
    expect(await client!.rpc.request('model.setup.credential', {provider: 'nano-fixture'})).toEqual(saved);

    const transient = { ...providers, 'nano-transient': { ...providers['nano-fixture'], models: [{id:'transient'}], retryPolicy: {mode:'normal',maxRetries:1,backoff:{initialDelayMs:1,maxDelayMs:1,jitterRatio:0}} } };
    expect(await client!.rpc.request('model.setup.test', {id:'transient', providers:transient, provider:'nano-transient', model:'transient', api_key:'fixture'})).toEqual({});
    expect(transientCalls).toBe(2);
    await client!.rpc.request('model.setup.finish', {commit:false});

    const failed = { ...providers, 'nano-failure': { ...providers['nano-fixture'], models: [{ id: 'failure' }] } };
    await expect(client!.rpc.request('model.setup.test', { id: 'failure', providers: failed, provider: 'nano-failure', model: 'failure', api_key: 'bad-secret' })).rejects.toThrow('Model connection verification failed');
    // The failed route was removed, so another attempt at the same new route is admitted.
    await expect(client!.rpc.request('model.setup.test', { id: 'failure2', providers: failed, provider: 'nano-failure', model: 'failure', api_key: 'bad-secret' })).rejects.toThrow('Model connection verification failed');
    await client!.shutdown(); client = undefined;
    await start(providers);
    await client!.rpc.request('configuration.apply', { agentId: 'test-agent', revision: '1', provider: 'nano-fixture', model: 'test', workspace: home, features: { intelligent_ui: false, task_graph: false, memory_curation: false, skill_creation: false } });
    const binding = { sessionId: 'setup-persisted', agentId: 'test-agent', revision: '1', ownerId: 'owner', cwd: home };
    await client!.rpc.request('session.ensure', binding);
    hang = true;
    const started = calls.length;
    const notice='runtime-recovery:idle:once';
    await expect(client!.rpc.request('session.submit',{sessionId:binding.sessionId,inputId:notice,mode:'inject',onlyIfIdle:true,
      source:{kind:'system',channel:'runtime-recovery',actorId:binding.agentId,messageId:notice},
      content:[{type:'text',text:'The user manually restarted you while you were idle.'}]}))
      .resolves.toMatchObject({accepted:true,durable:true});
    expect(calls).toHaveLength(started);
    expect(await client!.rpc.request('session.handoff.snapshot',{...binding,idleOnly:true})).toMatchObject({busy:false});
    // First turn also contains runtime context and a skill catalog. Neither is another task.
    await client!.rpc.request('session.submit',{sessionId:binding.sessionId,inputId:'stalled',mode:'steer',onlyIfIdle:true,
      source:{kind:'system',channel:'inbox',actorId:binding.agentId,messageId:'stalled'},
      content:[{type:'text',text:'Reply when available'}]});
    await expect.poll(() => calls.length).toBeGreaterThan(started);
    expect(lastMessages).toContain('The user manually restarted you while you were idle.');
    expect(await client!.rpc.request('update.prepare',{operationId:'models:busy'})).toEqual({ready:false});
    const handoff = {...binding,recover:true,restart:true,deadlineAt:Date.now()+4000};
    expect(await client!.rpc.request('session.handoff.snapshot',{...handoff,idleOnly:true})).toMatchObject({busy:true});
    expect(await client!.rpc.request('session.handoff.snapshot',{...handoff,deadlineAt:Date.now()-1})).toMatchObject({busy:true});
    expect(await client!.rpc.request('session.status',{sessionId:binding.sessionId})).toMatchObject({status:'running'});
    expect(await client!.rpc.request('session.handoff.snapshot',handoff)).toMatchObject({busy:false,interruptedTurn:{turn:1,channel:'inbox'}});
    expect(await client!.rpc.request('session.handoff.snapshot',handoff)).not.toHaveProperty('interruptedTurn');
    expect(await client!.rpc.request('session.status',{sessionId:binding.sessionId})).toMatchObject({status:'idle'});
    await client!.rpc.request('session.submit',{sessionId:binding.sessionId,inputId:'background',mode:'followup',
      source:{kind:'system',channel:'schedule',actorId:binding.agentId,messageId:'background'},
      content:[{type:'text',text:'A long scheduled operation'}]});
    await expect.poll(() => calls.length).toBeGreaterThan(started+1);
    expect(await client!.rpc.request('session.handoff.snapshot',{...handoff,restart:false,deadlineAt:Date.now()+5000})).toMatchObject({busy:true});
    expect(await client!.rpc.request('session.status',{sessionId:binding.sessionId})).toMatchObject({status:'running'});
    expect(await client!.rpc.request('session.handoff.snapshot',{...handoff,restart:true,deadlineAt:Date.now()+5000}))
      .toMatchObject({busy:false,interruptedTurn:{turn:2,channel:'schedule'}});
    hang = false;
    await submitOwnerText(client!, binding.sessionId, 'message', 'Reply READY');
    await expect.poll(async () => (await client!.rpc.request('session.lookup', { sessionId: binding.sessionId, inputId: 'message' }) as { terminal?: unknown }).terminal).toBeTruthy();
    expect(calls.at(-1)?.authorization).toBe('Bearer local-fixture-secret');
    await client!.rpc.request('model.setup.stage', {id: 'edit-commit', providers, provider: 'nano-fixture', api_key: 'rotated-fixture-secret'});
    await client!.rpc.request('model.setup.finish', {commit: true});
    await submitOwnerText(client!, binding.sessionId, 'after-edit', 'Reply READY again');
    await expect.poll(async () => (await client!.rpc.request('session.lookup', {sessionId: binding.sessionId, inputId: 'after-edit'}) as {terminal?: unknown}).terminal).toBeTruthy();
    expect(calls.at(-1)?.authorization).toBe('Bearer rotated-fixture-secret');
    expect(lastModel).toBe('test');
    const hold = {operationId:'models:rename'};
    await expect.poll(() => client!.rpc.request('update.prepare',hold)).toEqual({ready:true});
    const renamed = {'nano-fixture':{...providers['nano-fixture'],models:[{id:'next'}]}};
    await client!.rpc.request('model.setup.stage',{id:'rename',providers:renamed,provider:'nano-fixture',api_key:'rotated-fixture-secret'});
    const route = {agentId:binding.agentId,revision:'1',provider:'nano-fixture',model:'next'};
    await client!.rpc.request('model.setup.routes',{routes:[route],registeredDshModels:[]});
    await client!.rpc.request('model.setup.finish',{commit:true});
    await client!.rpc.request('update.release',hold);
    await submitOwnerText(client!,binding.sessionId,'after-rename','Reply READY after renaming');
    await expect.poll(async () => (await client!.rpc.request('session.lookup',{sessionId:binding.sessionId,inputId:'after-rename'}) as {terminal?:unknown}).terminal).toBeTruthy();
    expect(lastModel).toBe('next');
    expect(lastMessages).toContain('Reply READY after renaming');
    await client!.rpc.request('model.setup.stage', {id: 'remove', providers: {}, provider: 'nano-fixture'});
    expect(await client!.rpc.request('model.setup.credential', {provider: 'nano-fixture'})).toEqual({record: null});
    await client!.rpc.request('model.setup.finish', {commit: false});
    expect(await client!.rpc.request('model.setup.credential', {provider: 'nano-fixture'})).toEqual({record: {kind: 'api-key', key: 'rotated-fixture-secret'}});

    await client!.shutdown(); client = undefined;
  } finally {
    if (client) { client.process.kill('SIGKILL'); await client.exited; }
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  }
}, 30_000);

it('chooses only device-code OAuth, exposes notices and cancels without installing a route', async () => {
  const handlers = new Map<string, (value: unknown) => unknown>();
  const notices: unknown[] = [];
  const maps: unknown[] = [];
  let selected: string | undefined;
  let updated!: (provider: string) => void;
  const ctx = {
    effect: () => {},
    on: (event: string, handler: typeof updated) => { if (event === 'llm/models-updated') updated = handler; },
    settings: { mutate: async (_ns: string, ops: unknown) => { maps.push(ops); } },
    llm: { discoverModels: async () => [{ id: 'catalog-model' }] },
    authorization: { begin: async (request: AuthorizationRequest) => {
      expect(request.method).toBe('oauth');
      selected = await request.interaction.prompt({ kind: 'select', message: 'Method', options: [{ id: 'browser', label: 'Browser' }, { id: 'device_code', label: 'Device' }] });
      request.interaction.notify({ message: 'Authorize', code: 'TEST-CODE', url: 'https://issuer.test/device' });
      await new Promise<void>(resolve => request.signal!.addEventListener('abort', () => resolve(), { once: true }));
      return { status: 'cancelled' };
    } },
  } as unknown as Context;
  const setup = new NativeModelSetup(ctx, { handle: (method, handler) => { handlers.set(method, handler); return () => {}; }, notify: (_method, value) => { notices.push(value); } });
  await setup.apply({'deepseek-official':{models:[{id:'deepseek-flash'}]}});
  maps.length = 0;
  const task = handlers.get('model.setup.test')!({ id: 'oauth', providers: { 'openai-codex': {} }, provider: 'openai-codex', model: 'gpt-6.2-astra', login: true });
  await expect.poll(() => selected).toBe('device_code');
  expect(notices).toContainEqual({ id: 'oauth', state: 'waiting', message: 'Authorize', code: 'TEST-CODE', url: 'https://issuer.test/device' });
  updated('deepseek-official');
  handlers.get('model.setup.cancel')!({});
  expect(await task).toEqual({ cancelled: true });
  expect(notices).toContainEqual({provider:'deepseek-official'});
  expect(maps).toEqual([[{ op: 'set', path: ['providers'], value: {} }]]);
});

it('classifies upstream verification and discovery errors into closed-set diagnostics without leaking raw text', () => {
  expect(classifyModelError({ code: 'DISCOVERY_UNSUPPORTED', message: 'secret' }, { operation: 'discover' }))
    .toEqual({ diagnostic_code: 'discovery_unsupported' });

  expect(classifyModelError(
    { code: 'AUTH', message: '401 <html><title>401 Authorization Required</title>nginx Private console</html>' },
    { operation: 'test', protocol: 'anthropic-messages', baseURL: 'https://claude.nanoim.win/v1', model: 'claude-opus' },
  )).toEqual({ diagnostic_code: 'anthropic_base_url_v1', http_status: 401, failed_model: 'claude-opus' });

  expect(classifyModelError(
    { code: 'PI_AI_ERROR', message: '404 Not Found' },
    { operation: 'test', protocol: 'anthropic-messages', baseURL: 'https://claude.nanoim.win/v1/', model: 'claude-opus' },
  )).toEqual({ diagnostic_code: 'anthropic_base_url_v1', http_status: 404, failed_model: 'claude-opus' });

  expect(classifyModelError(
    { code: 'INVALID_REQUEST', message: '400 {"error":{"code":"model_not_found","message":"The model claude-missing does not exist"}}' },
    { operation: 'test', protocol: 'openai-completions', baseURL: 'https://api.example/v1', model: 'claude-missing' },
  )).toEqual({ diagnostic_code: 'model_not_found', http_status: 400, failed_model: 'claude-missing' });

  expect(classifyModelError(
    { code: 'AUTH', message: '401 Incorrect API key sk-secret-12345' },
    { operation: 'test', protocol: 'openai-completions', baseURL: 'https://api.example/v1', model: 'gpt-x' },
  )).toEqual({ diagnostic_code: 'auth_failed', http_status: 401, failed_model: 'gpt-x' });

  expect(classifyModelError(
    { code: 'AUTH', message: '403 Forbidden private body' },
    { operation: 'test', model: 'kimi-k2' },
  )).toEqual({ diagnostic_code: 'access_denied', http_status: 403, failed_model: 'kimi-k2' });

  expect(classifyModelError(
    { code: 'DISCOVERY_FAILED', message: 'Endpoint answered 404 Not Found with secret body' },
    { operation: 'discover', protocol: 'openai-completions', baseURL: 'https://api.example/v1' },
  )).toEqual({ diagnostic_code: 'endpoint_not_found', http_status: 404 });

  expect(classifyModelError(
    { code: 'QUOTA', message: '429 quota exceeded for tenant-xyz' },
    { operation: 'test', protocol: 'openai-completions', baseURL: 'https://api.example/v1' },
  )).toEqual({ diagnostic_code: 'quota_or_rate_limited', http_status: 429 });

  expect(classifyModelError(
    { code: 'ACCOUNT_QUOTA', message: 'account balance exhausted' },
    { operation: 'test', protocol: 'openai-completions', baseURL: 'https://api.example/v1' },
  )).toEqual({ diagnostic_code: 'quota_or_rate_limited' });

  expect(classifyModelError(
    { code: 'SERVER', message: '503 upstream overloaded' },
    { operation: 'test', protocol: 'openai-completions', baseURL: 'https://api.example/v1' },
  )).toEqual({ diagnostic_code: 'upstream_server_error', http_status: 503 });

  expect(classifyModelError(
    { code: 'TIMEOUT', message: 'Request timed out' },
    { operation: 'test', protocol: 'openai-completions', baseURL: 'https://api.example/v1' },
  )).toEqual({ diagnostic_code: 'verification_timeout' });

  expect(classifyModelError(
    { code: 'TRANSPORT', message: 'could not reach host ECONNREFUSED' },
    { operation: 'discover', protocol: 'openai-completions', baseURL: 'http://127.0.0.1:9/v1' },
  )).toEqual({ diagnostic_code: 'network_unreachable' });

  expect(classifyModelError(
    { code: 'EMPTY_RESPONSE', message: 'Model did not return text' },
    { operation: 'test', protocol: 'openai-completions', baseURL: 'https://api.example/v1', model: 'm1' },
  )).toEqual({ diagnostic_code: 'empty_response', failed_model: 'm1' });

  expect(classifyModelError(
    new Error('some unexpected raw upstream payload sk-secret'),
    { operation: 'test', protocol: 'openai-completions', baseURL: 'https://api.example/v1', model: 'm1' },
  )).toEqual({ diagnostic_code: 'connection_failed', failed_model: 'm1' });

  // RpcError whitelists only scalar diagnostic fields and strips arbitrary keys.
  const sanitized = new RpcError(-32000, 'failed', {
    diagnostic_code: 'auth_failed',
    http_status: 401,
    failed_model: 'm1',
    // @ts-expect-error verifying runtime strip of non-whitelisted fields
    raw_body: 'sk-secret-leak',
  });
  expect(sanitized.data).toEqual({ diagnostic_code: 'auth_failed', http_status: 401, failed_model: 'm1' });
  expect(JSON.stringify(sanitized.data)).not.toContain('sk-secret-leak');
});

it('discovers upstream models, returns redacted RpcError diagnostics on probe failure, resolves reasoning metadata and rejects unsupported reasoningEffort on configuration.apply', async () => {
  const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      if (req.headers.authorization !== 'Bearer discover-secret') {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'secret-bearer-mismatch' } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'gpt-discovered-1' }, { id: 'gpt-discovered-2' }] }));
      return;
    }
    if (req.method === 'POST' && req.url?.startsWith('/v1/v1/messages')) {
      res.writeHead(401, { 'content-type': 'text/html' });
      res.end('<html><head><title>401 Authorization Required</title></head><body><h1>nginx</h1></body></html>');
      return;
    }
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    if (body.model === 'missing-model') {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'model_not_found', message: 'The model missing-model does not exist (secret-tenant)' } }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const delta of [{ content: 'READY' }, {}]) {
      res.write(`data: ${JSON.stringify({ id: 'probe', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: delta.content ? null : 'stop' }] })}\n\n`);
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const home = await mkdtemp(join(tmpdir(), 'nano-dsh-feat910-'));
  let client: RuntimeClient | undefined;
  try {
    await prepareProfile(home, [{ id: 'llm-pi-ai', config: { providers: {} } }]);
    client = new RuntimeClient({ home, cwd: home });
    registerNoopTaskHosts(client);
    await client.rpc.request('initialize', { protocol: 1, agents: [], bindings: [], providers: {} });

    const discovered = await client.rpc.request('model.setup.discover', {
      base_url: `http://127.0.0.1:${port}/v1`,
      protocol: 'openai-completions',
      api_key: 'discover-secret',
    }) as { models: { id: string }[] };
    expect(discovered.models.map(m => m.id)).toEqual(['gpt-discovered-1', 'gpt-discovered-2']);

    // Discovery auth failure surfaces redacted RpcError.data without upstream body.
    let discoverErr: unknown;
    try {
      await client.rpc.request('model.setup.discover', {
        base_url: `http://127.0.0.1:${port}/v1`,
        protocol: 'openai-completions',
        api_key: 'wrong',
      });
    } catch (err) { discoverErr = err; }
    expect(discoverErr).toBeInstanceOf(RpcError);
    expect((discoverErr as RpcError).data).toMatchObject({ diagnostic_code: 'auth_failed', http_status: 401 });
    expect((discoverErr as Error).message).not.toContain('secret-bearer-mismatch');

    // Anthropic /v1 HTML 401 maps to anthropic_base_url_v1 without leaking nginx HTML.
    let anthropicErr: unknown;
    try {
      await client.rpc.request('model.setup.test', {
        id: 'anth-v1',
        providers: {
          'anth-bad': {
            api: 'anthropic-messages',
            baseURL: `http://127.0.0.1:${port}/v1`,
            models: [{ id: 'claude-test' }],
            retryPolicy: { mode: 'normal', maxRetries: 0 },
          },
        },
        provider: 'anth-bad',
        model: 'claude-test',
        api_key: 'anth-key',
      });
    } catch (err) { anthropicErr = err; }
    expect(anthropicErr).toBeInstanceOf(RpcError);
    expect((anthropicErr as RpcError).data).toEqual({
      diagnostic_code: 'anthropic_base_url_v1',
      http_status: 401,
      failed_model: 'claude-test',
    });
    expect((anthropicErr as Error).message).not.toContain('nginx');

    // Model not found maps to model_not_found with failed_model and no raw upstream body.
    let missingErr: unknown;
    try {
      await client.rpc.request('model.setup.test', {
        id: 'missing-1',
        providers: {
          'openai-missing': {
            api: 'openai-completions',
            baseURL: `http://127.0.0.1:${port}/v1`,
            models: [{ id: 'missing-model' }],
            retryPolicy: { mode: 'normal', maxRetries: 0 },
          },
        },
        provider: 'openai-missing',
        model: 'missing-model',
        api_key: 'ok-key',
      });
    } catch (err) { missingErr = err; }
    expect(missingErr).toBeInstanceOf(RpcError);
    expect((missingErr as RpcError).data).toEqual({
      diagnostic_code: 'model_not_found',
      http_status: 404,
      failed_model: 'missing-model',
    });
    expect((missingErr as Error).message).not.toContain('secret-tenant');

    // Successful custom model with reasoningEfforts resolves reasoning metadata and validates configuration.apply.
    const providersWithReasoning = {
      'custom-r': {
        api: 'openai-completions',
        baseURL: `http://127.0.0.1:${port}/v1`,
        models: [{ id: 'reasoner', reasoningEfforts: { off: null, low: 'low', high: 'high' } }],
        retryPolicy: { mode: 'normal', maxRetries: 0 },
      },
    };
    const tested = await client.rpc.request('model.setup.test', {
      id: 'reason-ok',
      providers: providersWithReasoning,
      provider: 'custom-r',
      model: 'reasoner',
      api_key: 'ok-key',
    }) as { resolved_models?: { id: string; reasoning?: { default?: string; levels: string[] } }[] };
    expect(tested.resolved_models).toEqual([
      expect.objectContaining({
        id: 'reasoner',
        reasoning: expect.objectContaining({ levels: expect.arrayContaining(['off', 'low', 'high']) }),
      }),
    ]);
    await client.rpc.request('model.setup.finish', { commit: true });

    // Apply valid configuration first, then check configuration.catalog exposes model_reasoning.
    await client.rpc.request('configuration.apply', {
      agentId: 'test-agent',
      revision: '1',
      provider: 'custom-r',
      model: 'reasoner',
      reasoningEffort: 'high',
      workspace: home,
      features: { intelligent_ui: false, task_graph: false, memory_curation: false, skill_creation: false },
    });
    const catalogResp = await client.rpc.request('configuration.catalog', {
      cwd: home,
      agentId: 'test-agent',
    }) as { model_reasoning?: Record<string, { default?: string; levels: string[] }> };
    expect(catalogResp.model_reasoning?.['custom-r\u0000reasoner']?.levels).toEqual(expect.arrayContaining(['off', 'low', 'high']));

    // configuration.apply rejects an unsupported reasoningEffort instead of silently overriding.
    await expect(client.rpc.request('configuration.apply', {
      agentId: 'test-agent',
      revision: '2',
      provider: 'custom-r',
      model: 'reasoner',
      reasoningEffort: 'xhigh',
      workspace: home,
      features: { intelligent_ui: false, task_graph: false, memory_curation: false, skill_creation: false },
    })).rejects.toThrow(/Unsupported reasoning effort/);

    await client.shutdown(); client = undefined;
  } finally {
    if (client) { client.process.kill('SIGKILL'); await client.exited; }
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  }
}, 30_000);
