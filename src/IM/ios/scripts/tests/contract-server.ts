import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { channel } from 'node:diagnostics_channel';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from '../../../../../apps/im-server/src/gateway.js';
import type { ImContext } from '../../../../../apps/im-server/src/context.js';
import { registerActiveUser } from '../../../../../apps/im-server/tests/helpers/team-fixture.js';
import { ChannelKey } from '../../../../../packages/channels/src/channel-credentials.js';
import { secretAad } from '../../../../../packages/product-contracts/src/node-secrets.js';
import { createServer } from '../../../../../apps/im-server/src/server.js';

const directory = await mkdtemp(join(tmpdir(), 'nano-ios-im-contract-'));
type ImServer = Awaited<ReturnType<typeof createServer>>;
const journey = process.argv.includes('NanoIMJourney');
const credentialJourney = journey && process.argv.some(arg => arg.endsWith('/testNodeCredentialDiscoveryAndRecovery'));
const credentialActions: string[] = [];
const modelMarker = 'synthetic1252';
let plaintextRequests = 0;
const consent: boolean[][] = [];
const saves: number[] = [];
const creations: unknown[] = [];
const switches: unknown[] = [];
const verifications: unknown[] = [];
let searched = false;
const companyRequests: { action: string; media?: string; bytes: Buffer[] }[] = [];
const programResponses = new Set<string>();
const discards = new Set<number>();
let threadWithoutAttachments = false;
const initializing = channel('fastify.initialization');
function observe(message: unknown) {
  const { fastify } = message as { fastify: ImServer };
  if (journey) {
    // Reject the first save before the handler writes anything. Retry goes through real IM.
    fastify.addHook('preHandler', async (request, reply) => {
      if (credentialJourney && JSON.stringify(request.body)?.includes(modelMarker)) plaintextRequests++;
      if (request.method === 'POST' && request.url === '/im/v1/nodes/journey/agents') {
        const {agent_id, main_runtime, signature_mode, execution_mode} = request.body as Record<string, unknown>;
        creations.push({agent_id, main_runtime, signature_mode, execution_mode});
      }
      if (request.method === 'PATCH' && request.url === '/im/v1/me' && !saves.length) {
        return reply.code(503).send({detail: 'test outage'});
      }
    });
    fastify.addHook('onSend', async (request, reply, payload) => {
      if (request.method === 'PATCH' && request.url === '/im/v1/me') saves.push(reply.statusCode);
      if (request.method === 'PATCH' && request.url === '/im/v1/usage/consent') {
        const state = JSON.parse(String(payload));
        consent.push([state.enabled, state.team_enabled]);
      }
      const url = new URL(request.url, 'http://localhost');
      if (url.pathname === '/im/v1/people' && url.searchParams.get('q')?.toLowerCase() === 'taylor') searched = true;
      return payload;
    });
    return;
  }
  fastify.addHook('preParsing', (request, _reply, payload, done) => {
    const action = /^\/im\/v1\/company\/(?:members\/[^/]+\/)?(approve|reject|suspend)$/.exec(request.url)?.[1];
    if (request.method === 'POST' && action) {
      const frame = { action, media: request.headers['content-type'], bytes: [] as Buffer[] };
      companyRequests.push(frame);
      payload.on('data', chunk => frame.bytes.push(Buffer.from(chunk)));
    }
    done(null, payload);
  });
  fastify.addHook('onSend', async (request, reply, payload) => {
    if (request.url.endsWith('/interaction-background/discard')) {
      discards.add(reply.statusCode);
      if (reply.statusCode === 200) assert.equal(typeof JSON.parse(String(payload)).discarded_through, 'string');
      if (reply.statusCode === 204) assert.ok(payload == null || payload === '');
    }
    if (request.method === 'POST' && request.url.endsWith('/messages') && request.body && typeof request.body === 'object'
      && 'thread_root_message_id' in request.body && !('attachments' in request.body) && reply.statusCode < 300) threadWithoutAttachments = true;
    if (request.url !== '/im/v1/auth/login' && request.url !== '/im/v1/auth/register') return payload;
    if (reply.statusCode >= 400) return payload;
    assert.equal(request.headers['x-im-session'], undefined, request.url);
    assert.equal(reply.getHeader('set-cookie'), undefined, request.url);
    const result = JSON.parse(String(payload));
    assert.ok(typeof result.refresh_token === 'string' && result.refresh_token.length > 0, request.url);
    programResponses.add(request.url);
    return payload;
  });
}

let app: ImServer | undefined;
try {
  initializing.subscribe(observe);
  let opening;
  try {
    opening = createServer({ dbPath: join(directory, 'im.db'), uploadDir: join(directory, 'uploads'), publicUrl: 'http://127.0.0.1', jwtSecret: 'ios-contract-test',
      usage: journey ? {receiverUrl: 'http://127.0.0.1:1/im/v1/usage/ingest', allowPrivateHttp: true, token: 'isolated-test'} : undefined });
  } finally {
    initializing.unsubscribe(observe);
  }
  app = await opening;
  const { identity, db, messaging } = app.getDecorator<ImContext>('im');
  const admin = await identity.setupInitialAdmin({username: 'ios-contract-admin', password: 'isolated-contract-password', displayName: 'Contract Admin', teamName: 'iOS Contract Crew', locale: credentialJourney ? 'en' : undefined});
  // A team-visible assistant must not make its owner's internal group public.
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO agent_profiles(agent_id,owner_id,display_name,collaboration_scope,created_at,updated_at)
    VALUES('contract-planner',?,'Planner','team',?,?)`).run(admin.user.owner_id, now, now);
  messaging.agentUser('contract-planner');
  identity.updateTeamSettings(identity.user(admin.user.id)!, {public_application_enabled: true});
  const person = journey && await registerActiveUser(identity, 'taylor', 'isolated-test-password', 'Taylor');
  if (journey) {
    // Discovery, verification and application use a synthetic node behind the real IM.
    const owner = admin.user.owner_id;
    db.prepare(`INSERT INTO nodes(node_id,owner_id,node_name,status,last_heartbeat_at,agent_count,version)
      VALUES('journey',?,'Journey Mac','online',?,0,'2.7.2')`).run(owner, now);
    db.prepare("INSERT INTO node_binding_state(node_id,owner_id,node_epoch) VALUES('journey',?,1)").run(owner);
    const { gateway } = app.im;
    const key = credentialJourney ? await ChannelKey.load(join(directory, 'synthetic-key.pem')) : undefined;
    if (key) {
      const {credential_key_id, credential_algorithm, credential_public_key} = key.registration;
      db.prepare("INSERT INTO node_credential_keys VALUES(?,?,?,?,?,datetime('now'))")
        .run('journey',owner,credential_key_id,credential_algorithm,credential_public_key);
    }
    gateway.nodes.set('journey', {
      node_id: 'journey', owner_id: owner, nodeSecrets: credentialJourney, node_epoch: 1, get lastSeen() { return Date.now(); },
      socket: {readyState: 1, send() {}, close() {}},
    } as Connection);
    Object.assign(gateway, {request: async (_node: string, method: string, args: Record<string, any>) => {
      if (key && method === 'node.secret.challenge') return {connection_id: 'fixture', challenge: crypto.randomUUID()};
      if (key && (method === 'node.setup.request' || method === 'node.setup.sealed')) {
        const status = {revision: 'r1', services: [{provider: 'demo', display_name: 'Demo', source: 'custom',
          protocol: 'openai-responses', base_url: 'https://example.test/v1', credential_stored: true, models: [{id: 'local-model'}]}]};
        if (method === 'node.setup.request') {
          if (args.action === 'confirm_save') {
            credentialActions.push('confirm_save');
            return {...status,revision:'r2',operation:{id:args.operation_id,state:'succeeded'}};
          }
          assert.equal(args.action,'status');
          return status;
        }
        const {input,submission} = args;
        const aad = secretAad('model', {mode:'sealed', node_id:'journey', owner_id:owner, node_epoch:1,
          key_id:key.registration.credential_key_id, public_key:key.registration.credential_public_key,
          connection_id:'fixture',challenge:submission.challenge}, submission.operation_id,input);
        assert.ok(key.openSecret('model',submission.envelope,aad).api_key === modelMarker);
        credentialActions.push(input.action);
        if (input.action === 'discover') return {...status,discovered_models:[{id:'local-model'}]};
        assert.equal(input.action, 'verify_save');
        const operation = credentialActions.length === 2
          ? {id:input.operation_id,state:'failed',error:{code:'auth_failed',message:'Authentication failed'}}
          : {id:input.operation_id,state:'testing',phase:'verified'};
        return {...status,operation};
      }
      if (method === 'node.capabilities.resolve' || method === 'agent.capabilities.resolve') return {capabilities: {
        models: [], tools: [], skills: [],
        // This computer exposes no task tools, so creation must not enable their dependents.
        features: ['task_graph', 'proactive_planning'].map(key => ({key, default_on: false})),
        worker_runtimes: [{runtime: 'codex', enabled: true, available: true, ready_for_main: true,
          resolved_path: null, detail: 'ready', model_probe_status: 'unprobed', default_model: null, models: [], checked_at: now}],
      }};
      if (method === 'node.runtime.verify') {
        verifications.push([args.action, args.main_runtime]);
        return {status: 'verified', ticket: 'journey-ticket'};
      }
      if (method === 'agent.create') assert.deepEqual(args.runtime_verification, {ticket: 'journey-ticket'});
      if (method === 'agent.config.apply') {
        switches.push(args.agent.execution_mode);
        if (switches.length === 1) return {
          status: 'rejected', operation_id: args.operation_id, candidate_fingerprint: args.candidate_fingerprint,
          error_code: 'agent_busy', message: 'Active work',
        };
      }
      if (method === 'agent.create' || method === 'agent.config.apply') return {
        status: 'applied', operation_id: args.operation_id, candidate_fingerprint: args.candidate_fingerprint,
        agent: {...args.agent, workspace_root: join(directory, args.agent.agent_id), workspace_is_default: true},
      };
      return null;
    }});
  }
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  const runner = spawn('xcodebuild', process.argv.slice(2), {
    stdio: 'inherit',
    env: { ...process.env, TEST_RUNNER_NANO_IOS_CONTRACT_ORIGIN: origin, TEST_RUNNER_NANO_IM_BASE_URL: origin,
      ...(credentialJourney && {TEST_RUNNER_NANO_UI_CREDENTIAL_JOURNEY: '1'}),
      ...(person && {TEST_RUNNER_NANO_UI_ORIGIN: origin, TEST_RUNNER_NANO_UI_PERSON_ID: person.user.id,
        TEST_RUNNER_NANO_UI_USERNAME: admin.user.username, TEST_RUNNER_NANO_UI_PASSWORD: 'isolated-contract-password'}) },
  });
  const cancel = () => { runner.kill('SIGTERM'); };
  process.once('SIGTERM', cancel);
  process.once('SIGINT', cancel);
  try {
    const [code, signal] = await once(runner, 'exit');
    assert.equal(code, 0, 'xcodebuild failed' + (signal ? ' with ' + signal : ''));
  } finally {
    process.off('SIGTERM', cancel);
    process.off('SIGINT', cancel);
  }
  if (credentialJourney) {
    assert.equal(plaintextRequests,0);
    assert.deepEqual(credentialActions,['discover','verify_save','verify_save','confirm_save']);
    console.log('Native discovery, verification failure, explicit retry and confirmation passed. IM marker hits: 0.');
  } else if (journey) {
    assert.ok(searched, 'Missing directory query');
    assert.deepEqual(verifications, [['verify', 'codex']]);
    assert.deepEqual(creations, [{agent_id: 'atlas', main_runtime: 'codex', signature_mode: 'auto', execution_mode: 'native'}]);
    assert.equal(db.prepare("SELECT main_runtime FROM agent_profiles WHERE agent_id='atlas'").get()?.main_runtime, 'codex');
    assert.deepEqual(switches, ['super', 'super']);
    assert.equal(db.prepare("SELECT execution_mode FROM agent_profiles WHERE agent_id='atlas'").get()?.execution_mode, 'super');
    assert.deepEqual(saves, [503, 200]);
    assert.equal(identity.user(admin.user.id)?.signature, 'Atlas');
    assert.deepEqual(consent, [[true, true], [false, false]]);
    console.log('NanoIMJourney + IM: search, Codex creation, failed save, retry and owner consent on/off passed');
  } else {
    assert.deepEqual([...programResponses].sort(), ['/im/v1/auth/login', '/im/v1/auth/register']);
    assert.deepEqual([...new Set(companyRequests.map(request => request.action))].sort(), ['approve', 'reject', 'suspend']);
    for (const request of companyRequests) {
      assert.equal(request.media?.split(';')[0], 'application/json', request.action);
      assert.deepEqual(JSON.parse(Buffer.concat(request.bytes).toString('utf8')), {}, request.action);
    }
    assert.deepEqual([...discards].sort(), [200,204]);
    assert.ok(threadWithoutAttachments, 'Thread send did not exercise the optional attachments input');
    console.log('iOS program register/login and team registration/approve/reject/invite recovery/suspend passed on the IM listener.');
  }
} finally {
  try { await app?.close(); }
  finally { await rm(directory, { recursive: true, force: true }); }
}
