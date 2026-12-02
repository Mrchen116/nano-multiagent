#!/usr/bin/env node
/**
 * Isolated development/acceptance launcher for feat-854 authentication flows.
 * Starts a local loopback Mock OAuth provider + in-memory capture Mailer alongside IM.
 * Never used in production (`IM_PUBLIC_MODE=1` / `main.js public-server`).
 */
import http from 'node:http';
import { writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { createServer } from '../lib/server.js';

const { values } = parseArgs({
  options: {
    mode: { type: 'string', default: 'full' }, // full | invite | closed | minimal
    port: { type: 'string', default: '0' },
    'mock-oauth-port': { type: 'string', default: '0' },
    db: { type: 'string', default: '/tmp/crewden-auth-e2e.sqlite3' },
    'pid-file': { type: 'string' },
    'jwt-secret': { type: 'string', default: 'isolated-e2e-secret-at-least-32-chars-long' },
    'frontend-dist': { type: 'string' },
  },
});

const mode = values.mode ?? 'full';
if (!['full', 'invite', 'closed', 'minimal'].includes(mode)) {
  throw new Error(`unsupported --mode: ${mode}`);
}

const capturedMail = [];
const oauthCodes = new Map();
let persona = {
  provider: 'google',
  provider_user_id: 'mock_google_1',
  email: 'alice@example.com',
  email_verified: true,
  name: 'Alice Mock',
  login: 'alice_mock',
  cancel: false,
  missing_email: false,
};

function readJson(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      try {
        resolveBody(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

const mockServer = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (req.method === 'GET' && url.pathname === '/__mock_oauth/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, mode }));
    return;
  }
  if (req.method === 'POST' && url.pathname === '/__mock_oauth/persona') {
    const patch = await readJson(req);
    persona = { ...persona, ...patch };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, persona }));
    return;
  }
  if (req.method === 'GET' && url.pathname === '/__test_mail/messages') {
    const email = url.searchParams.get('email')?.trim().toLowerCase();
    const list = email ? capturedMail.filter(m => m.to.toLowerCase() === email) : capturedMail;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ messages: list }));
    return;
  }
  if (req.method === 'DELETE' && url.pathname === '/__test_mail/messages') {
    capturedMail.length = 0;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  const authMatch = /^\/authorize\/(google|github)$/.exec(url.pathname);
  if (req.method === 'GET' && authMatch) {
    const provider = authMatch[1];
    const state = url.searchParams.get('state') ?? '';
    const redirectUri = url.searchParams.get('redirect_uri') ?? '';
    if (!redirectUri) {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('missing redirect_uri');
      return;
    }
    const target = new URL(redirectUri);
    target.searchParams.set('state', state);
    if (persona.cancel) {
      target.searchParams.set('error', 'access_denied');
    } else {
      const code = `mock_${provider}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      oauthCodes.set(code, {
        provider,
        providerUserId: persona.provider_user_id || `mock_${provider}_1`,
        email: persona.missing_email ? null : (persona.email ?? null),
        emailVerified: persona.missing_email ? false : Boolean(persona.email_verified),
        displayName: persona.name ?? null,
        usernameHint: provider === 'github' ? (persona.login ?? null) : (persona.email?.split('@')[0] ?? null),
      });
      target.searchParams.set('code', code);
    }
    res.writeHead(302, { Location: target.toString() });
    res.end();
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ detail: 'not found' }));
});

await new Promise((resolveListen) => mockServer.listen(Number(values['mock-oauth-port'] ?? 0), '127.0.0.1', resolveListen));
const mockAddr = mockServer.address();
const mockPort = typeof mockAddr === 'object' && mockAddr ? mockAddr.port : 0;

const imPort = Number(values.port ?? 0);
const tempPublicUrl = `http://127.0.0.1:${imPort || 18011}`;
const enableOAuth = mode !== 'minimal';
const enableEmail = mode !== 'minimal';

const oauthClient = {
  enabledProviders() {
    return enableOAuth ? ['google', 'github'] : [];
  },
  createAuthorizationUrl(provider, state) {
    const callback = `${publicUrl.replace(/\/$/, '')}/im/v1/auth/oauth/${provider}/callback`;
    const u = new URL(`http://127.0.0.1:${mockPort}/authorize/${provider}`);
    u.searchParams.set('state', state);
    u.searchParams.set('redirect_uri', callback);
    return u.toString();
  },
  async exchangeProfile(provider, code) {
    const profile = oauthCodes.get(code);
    oauthCodes.delete(code);
    if (!profile || profile.provider !== provider) throw new Error('invalid mock oauth code');
    return profile;
  },
};

const mailer = enableEmail
  ? {
      async send(message) {
        capturedMail.push({ ...message, sent_at: new Date().toISOString() });
      },
    }
  : null;

let publicUrl = tempPublicUrl;
const dbPath = resolve(values.db);
mkdirSync(dirname(dbPath), { recursive: true });

const app = await createServer({
  dbPath,
  publicUrl,
  jwtSecret: values['jwt-secret'],
  frontendDistDir: values['frontend-dist'] ? resolve(values['frontend-dist']) : undefined,
  authConfig: {
    registrationMode: mode === 'invite' ? 'invite' : mode === 'closed' ? 'closed' : 'open',
    mailerProvider: 'none',
    oauth: {},
  },
  mailer,
  oauthClient,
});

await app.listen({ host: '127.0.0.1', port: imPort });
const imAddr = app.server.address();
const boundImPort = typeof imAddr === 'object' && imAddr ? imAddr.port : imPort;
publicUrl = `http://127.0.0.1:${boundImPort}`;
app.im.publicUrl = publicUrl;

if (values['pid-file']) {
  const pidPath = resolve(values['pid-file']);
  mkdirSync(dirname(pidPath), { recursive: true });
  writeFileSync(pidPath, `${process.pid}\n`, 'utf8');
}

console.log(JSON.stringify({
  ok: true,
  pid: process.pid,
  mode,
  im_url: publicUrl,
  mock_oauth_url: `http://127.0.0.1:${mockPort}`,
  db_path: dbPath,
}));

const shutdown = async () => {
  try { await app.close(); } catch {}
  try { await new Promise(r => mockServer.close(() => r())); } catch {}
  if (values['pid-file']) {
    try { rmSync(resolve(values['pid-file']), { force: true }); } catch {}
  }
  process.exit(0);
};
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
