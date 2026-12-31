import {createServer} from 'node:http';
import {mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {expect, it, vi} from 'vitest';
import {probeModels} from '../src/model-probe.js';

it('uses isolated real DSH for all candidate models and removes its private home after success, denial and cancellation', async () => {
  const calls: {model: string; key?: string}[] = [];
  let probeBundles: string[] | undefined;
  let hanging = false;
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw); calls.push({model: body.model, key: req.headers.authorization});
    const name = (await homes()).find(home => !before.includes(home));
    if (name) {
      const manifest = await readFile(join(tmpdir(), name, 'profiles', 'nano', 'package.json'), 'utf8');
      probeBundles = JSON.parse(manifest).dsh.profile.bundles;
    }
    if (hanging) return;
    if (body.model === 'temporary') {
      res.writeHead(503, {'content-type': 'application/json'});
      res.end(JSON.stringify({error:{message:'busy'}}));
      return;
    }
    if (body.model === 'kimi-k2') {
      res.writeHead(403, {'content-type': 'application/json'});
      res.end(JSON.stringify({error:{message:'sensitive-body'}}));
      return;
    }
    res.writeHead(200, {'content-type': 'text/event-stream'});
    res.write(`data: ${JSON.stringify({id: 'probe', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{index: 0, delta: {content: 'READY'}, finish_reason: null}]})}\n\n`);
    res.end(`data: ${JSON.stringify({id: 'probe', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{index: 0, delta: {}, finish_reason: 'stop'}]})}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  // Other validation stacks use the same temporary-home prefix. Count only the processes started here.
  const isolatedTmp = await mkdtemp(join(tmpdir(), 'nano-verifier-homes-'));
  vi.stubEnv(process.platform === 'win32' ? 'TEMP' : 'TMPDIR', isolatedTmp);
  const homes = async () => (await readdir(tmpdir())).filter(name => name.startsWith('nano-model-probe-')).sort();
  const before = await homes();
  const candidate = {provider: 'test-service', providers: {'test-service': {api: 'openai-completions', baseURL: `http://127.0.0.1:${(server.address() as {port: number}).port}/v1`, models: [{id: 'one'}, {id: 'two'}], retryPolicy: {mode: 'normal', maxRetries: 0}}}, models: ['one', 'two'], api_key: 'probe-key'};
  try {
    await probeModels(candidate, new AbortController().signal);
    expect(calls).toEqual([{model: 'one', key: 'Bearer probe-key'}, {model: 'two', key: 'Bearer probe-key'}]);
    // A model-only probe must start without booting the node's full Agent bundles.
    expect(probeBundles).not.toContain('@deepseek-ai/dsh-base');
    expect(probeBundles).not.toContain('@nano/dsh-integration');
    expect(await homes()).toEqual(before);
    const failure = await probeModels({...candidate, models:['kimi-k2'], providers: {
      'test-service': {...candidate.providers['test-service'], models:[{id:'kimi-k2'}]},
    }}, new AbortController().signal).catch(error => error);
    expect(failure).toMatchObject({code:'access_denied', failed_model:'kimi-k2', http_status:403});
    expect(failure.message).toContain('kimi-k2');
    expect(failure.message).not.toMatch(/sensitive-body|probe-key|authentication/i);
    await expect(probeModels({...candidate, models:['temporary','two'], providers: {
      'test-service': {...candidate.providers['test-service'], models:[{id:'temporary'},{id:'two'}], retryPolicy:{mode:'normal',maxRetries:2}},
    }}, new AbortController().signal)).rejects.toMatchObject({http_status:503});
    expect(calls.slice(3).map(call=>call.model)).toEqual(['temporary']);
    hanging = true;
    const abort = new AbortController();
    const cancelled = probeModels(candidate, abort.signal).then(() => undefined, error => error);
    try {await expect.poll(() => calls.length, {timeout: 10_000}).toBe(5);}
    finally {abort.abort();}
    expect(await cancelled).toBeInstanceOf(Error);
    expect(await homes()).toEqual(before);
  } finally {
    vi.unstubAllEnvs();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(isolatedTmp, {recursive: true, force: true});
  }
}, 30_000);

it('reports a local verifier startup failure separately from invalid model credentials', async () => {
  vi.stubEnv('NODE_OPTIONS', '--require=missing-nano-model-probe-test-fixture');
  try {
    await expect(probeModels({provider: 'test-service', providers: {}, models: ['one'], api_key: 'test-secret'}, new AbortController().signal))
      .rejects.toMatchObject({code: 'verifier_unavailable'});
  } finally {
    vi.unstubAllEnvs();
  }
});

it('classifies an unavailable private temporary directory as a local verifier failure', async () => {
  const missing = join(tmpdir(), 'absent-verifier-parent-' + process.pid, 'temp');
  vi.stubEnv(process.platform === 'win32' ? 'TEMP' : 'TMPDIR', missing);
  try {
    await expect(probeModels({provider: 'test-service', providers: {}, models: ['one']}, new AbortController().signal))
      .rejects.toMatchObject({code: 'verifier_unavailable'});
  } finally {
    vi.unstubAllEnvs();
  }
});

it('retains the verifier error if the operating system cannot spawn Node', async () => {
  const originalExe = process.execPath;
  process.execPath = join(tmpdir(), 'missing-verifier-node-' + process.pid);
  try {
    await expect(probeModels({provider: 'test-service', providers: {}, models: ['one']}, new AbortController().signal))
      .rejects.toMatchObject({code: 'verifier_unavailable'});
  } finally {
    process.execPath = originalExe;
  }
});

it.each(['success', 'preparation timeout', 'stream timeout'])('separates credential preparation and stream deadlines: %s', async outcome => {
  const fixture = await mkdtemp(join(tmpdir(), 'probe-phase-'));
  const preload = join(fixture, 'pause-credential-write.cjs');
  const preparing = join(fixture, 'preparing');
  const release = join(fixture, 'release');
  await writeFile(preload, `
    const fs = require('node:fs');
    const {basename} = require('node:path');
    const rename = fs.promises.rename;
    fs.promises.rename = async (from, to) => {
      if (basename(String(to)) === '.credentials.yaml') {
        fs.writeFileSync(${JSON.stringify(preparing)}, '');
        while (!fs.existsSync(${JSON.stringify(release)})) await new Promise(done => setTimeout(done, 10));
      }
      return rename(from, to);
    };
    require('node:module').syncBuiltinESMExports();
  `);
  const headersSent = Promise.withResolvers<void>();
  const sendBody = Promise.withResolvers<void>();
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const {model} = JSON.parse(raw);
    res.writeHead(200, {'content-type': 'text/event-stream'}).flushHeaders();
    if (model === 'two') {
      headersSent.resolve();
      await sendBody.promise;
    }
    const chunk = {id: 'fixture', object: 'chat.completion.chunk', created: 1, model};
    for (const choice of [{delta: {content:'READY'}, finish_reason:null}, {delta:{}, finish_reason:'stop'}]) {
      res.write('data: ' + JSON.stringify({...chunk, choices:[{index:0, ...choice}]}) + '\n\n');
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const abort = new AbortController();
  let probe: Promise<unknown> | undefined;
  try {
    vi.stubEnv('NODE_OPTIONS', '--require=' + JSON.stringify(preload));
    // Advance only the parent watchdog: native DSH, credential I/O, and SSE remain real.
    vi.useFakeTimers({toFake:['setTimeout', 'clearTimeout']});
    probe = probeModels({provider:'probe', providers:{probe:{api:'openai-completions',
      baseURL:`http://127.0.0.1:${(server.address() as {port:number}).port}/v1`, models:[{id:'one'}, {id:'two'}]}},
      models:['one', 'two'], api_key:'fixture-key'}, abort.signal).catch(error => error);
    await vi.waitFor(() => expect(existsSync(preparing)).toBe(true), {timeout:10000});
    if (outcome === 'preparation timeout') {
      vi.advanceTimersByTime(120_000);
      expect(await probe).toMatchObject({code:'verifier_prepare_timeout'});
      return;
    }
    vi.advanceTimersByTime(20_000);
    await writeFile(release, '');
    await headersSent.promise;
    vi.advanceTimersByTime(outcome === 'stream timeout' ? 120_000 : 105_000);
    sendBody.resolve();
    if (outcome === 'stream timeout') expect(await probe).toMatchObject({code:'verification_timeout', failed_model:'two'});
    else expect(await probe).toEqual({});
  } finally {
    sendBody.resolve(); abort.abort(); await probe;
    vi.useRealTimers(); vi.unstubAllEnvs();
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(fixture, {force:true, recursive:true});
  }
}, 20_000);

it('probes the official Messages route and returns newly listed model capabilities through the isolated runtime', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'nano-deepseek-probe-'));
  const preload = join(fixture, 'loopback.cjs');
  const provider = 'deepseek-official';
  const ids = ['deepseek-v4-pro', 'deepseek-flash', 'future-small', 'future-large'];
  const requests: Array<{ path?: string; key?: string | string[]; body?: any }> = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const part of req) raw += part;
    const body = raw ? JSON.parse(raw) : undefined;
    requests.push({ path: req.url, key: req.headers['x-api-key'], body });
    if (req.url === '/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [...ids, 'unselected'].map(id => ({
        id, name: 'Listed ' + id, context_window: 320000, max_output_tokens: 64000,
        client_requirements: { 'deepseek-harness': { min_version: '0.3.0' } },
        input_modalities: ['text', 'image'], api_capabilities: { anthropic_messages: {} },
      })) }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const event of [
      { type: 'message_start', message: { id: 'probe', type: 'message', role: 'assistant', model: body.model, content: [], usage: { input_tokens: 1, output_tokens: 0 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'READY' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
      { type: 'message_stop' },
    ]) res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n');
    res.end();
  });
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    // DSH follows /models only on the official origin. Redirect every request inside this child to loopback.
    await writeFile(preload, `
      const localFetch = globalThis.fetch;
      globalThis.fetch = (input, init) => {
        const url = new URL(input);
        if (url.origin !== 'https://api.deepseek.com') throw new Error('Unexpected probe origin');
        return localFetch('http://127.0.0.1:${(server.address() as { port: number }).port}' + url.pathname, init);
      };
    `);
    vi.stubEnv('NODE_OPTIONS', '--require=' + JSON.stringify(preload));
    vi.stubEnv('DEEPSEEK_BASE_URL', undefined);
    vi.stubEnv('DEEPSEEK_API_KEY', undefined);
    const result = await probeModels({
      provider, providers: { [provider]: { models: ids.map(id => ({ id })) } },
      api_key: 'synthetic-api-key', models: ids,
      reasoning_efforts: { [ids[1]!]: 'off', [ids[2]!]: 'low', [ids[3]!]: 'max' },
    }, new AbortController().signal);
    expect(requests.map(item => item.path)).toEqual(['/models', ...ids.map(() => '/anthropic/v1/messages')]);
    expect(requests.every(item => item.key === 'synthetic-api-key')).toBe(true);
    expect(requests.slice(1).map(({ body }) => [body.model, body.thinking.type, body.output_config?.effort])).toEqual([
      [ids[0], 'enabled', 'high'], [ids[1], 'disabled', undefined], [ids[2], 'enabled', 'low'], [ids[3], 'enabled', 'max'],
    ]);
    const reasoning = { default: 'high', levels: ['off', 'low', 'high', 'max'] };
    expect(result.resolved_models).toEqual(ids.map(id => ({ id, reasoning })));
    expect(result.deepseek_models?.find(item => item.id === 'unselected')).toMatchObject({
      name: 'Listed unselected', contextWindow: 320000, maxTokens: 64000, inputModalities: ['text', 'image'], reasoning,
    });
    expect(JSON.stringify(result)).not.toContain('synthetic-api-key');
  } finally {
    vi.unstubAllEnvs();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(fixture, { recursive: true, force: true });
  }
}, 30_000);

it('serializes the displayed built-in Anthropic default and an explicit effort through pi-ai', async () => {
  const {beginAnthropicReply} = await import('../../../scripts/fixtures/anthropic-test-wire.mjs');
  const {defaultReasoning, providerProfiles} = await import('../src/providers.js');
  const requests: any[] = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    requests.push(body);
    const response = beginAnthropicReply(res, 'probe-'+requests.length, {model:body.model});
    response.text('READY');
    response.finish('end_turn', 4);
  });
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const id = 'claude-sonnet-4-6';
    const model = {name:'builtin-sonnet',id};
    const provider = {name:'anthropic',native:true,models:[model], base_url:'http://127.0.0.1:'+(server.address() as {port:number}).port};
    const {providers} = providerProfiles({default_model:model.name,providers:[provider]});
    const configured = defaultReasoning(model, provider);
    expect(configured).toBe('off');
    for (const effort of [configured!, 'high']) {
      await probeModels({provider:provider.name,providers,api_key:'loopback-only',models:[id],
        reasoning_efforts:{[id]:effort}},new AbortController().signal);
    }
    expect(requests.map(body=>body.model)).toEqual([id,id]);
    expect(requests[0].thinking?.type ?? 'disabled').toBe('disabled');
    expect(requests[0].output_config?.effort).toBeUndefined();
    expect(requests[1].thinking.type).toBe('adaptive');
    expect(requests[1].output_config.effort).toBe('high');
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(()=>resolve()));
  }
}, 30000);
