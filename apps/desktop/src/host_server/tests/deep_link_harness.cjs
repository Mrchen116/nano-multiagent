
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const scriptSrc = fs.readFileSync(process.argv[2], 'utf8');

function makeEnv(fetchImpl) {
  const elements = new Map();
  const makeEl = (id) => {
    const classes = new Set();
    const listeners = new Map();
    return {
      id,
      style: {},
      textContent: '',
      value: '',
      placeholder: '',
      disabled: false,
      className: '',
      attrs: {},
      children: [],
      focusCount: 0,
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c),
      },
      setAttribute(k, v) { this.attrs[k] = v; },
      appendChild(child) { this.children.push(child); },
      focus() { this.focusCount += 1; },
      addEventListener(ev, fn) {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      async trigger(ev, eventObj = { preventDefault() {} }) {
        for (const fn of listeners.get(ev) || []) {
          await fn(eventObj);
        }
      },
    };
  };
  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, makeEl(id));
    return elements.get(id);
  };
  const winListeners = new Map();
  const nav = [];
  const intervals = [];
  const windowObj = {
    location: {
      replace: (url) => nav.push({ kind: 'replace', url }),
      reload: () => nav.push({ kind: 'reload' }),
    },
    addEventListener(ev, fn) {
      if (!winListeners.has(ev)) winListeners.set(ev, []);
      winListeners.get(ev).push(fn);
    },
    async dispatch(ev, payload) {
      for (const fn of winListeners.get(ev) || []) await fn(payload);
    },
  };
  const ctx = vm.createContext({
    window: windowObj,
    document: {
      getElementById: getEl,
      createElement: () => makeEl('btn'),
    },
    fetch: fetchImpl,
    setInterval: (fn) => { intervals.push(fn); return intervals.length; },
    encodeURIComponent,
    console,
  });
  vm.runInContext(scriptSrc, ctx);
  return { getEl, windowObj, nav, intervals };
}

(async () => {
  // (a) In-flight confirm (`dlBusy`) must block concurrent poll redirect and preserve pairing route.
  let resolveSwitch;
  const switchPromise = new Promise((r) => { resolveSwitch = r; });
  const envA = makeEnv(async (url, opts) => {
    if (url === '/desktop/v1/server' && opts.method === 'PUT') return switchPromise;
    if (url === '/desktop/v1/context') {
      return {
        ok: true,
        json: async () => ({
          seed_ready: true,
          workspace_mode: 'remote',
          solo_startup_state: 'ready',
          im_origin: 'https://team-a.example.com',
          pending_server_switch: null,
          deep_link_error: null,
        }),
      };
    }
    throw new Error('Unexpected fetch ' + url);
  });
  assert.equal(envA.getEl('dl-overlay').classList.contains('open'), true);
  const confirmTask = envA.getEl('dl-confirm-btn').trigger('click');
  await envA.intervals[0](); // Poll fires mid-switch while dlBusy === true.
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(envA.nav, [], 'poll during dlBusy must not steal navigation');
  resolveSwitch({
    ok: true,
    json: async () => ({
      seed_ready: true,
      workspace_mode: 'remote',
      solo_startup_state: 'ready',
      im_origin: 'https://team-a.example.com',
    }),
  });
  await confirmTask;
  assert.deepEqual(envA.nav, [{ kind: 'replace', url: '/pair?kind=node#code=PAIR-9988' }]);

  // (b) Confirming pairing link while seed is unpacking navigates to `/pair?...` once seed finishes.
  let seedDoneB = false;
  const envB = makeEnv(async (url, opts) => {
    if (url === '/desktop/v1/server' && opts.method === 'PUT') {
      return {
        ok: true,
        json: async () => ({
          seed_ready: false,
          workspace_mode: 'remote',
          solo_startup_state: 'starting',
          im_origin: 'https://team-a.example.com',
        }),
      };
    }
    if (url === '/desktop/v1/context') {
      return {
        ok: true,
        json: async () => ({
          seed_ready: seedDoneB,
          workspace_mode: 'remote',
          solo_startup_state: 'ready',
          im_origin: 'https://team-a.example.com',
          pending_server_switch: null,
          deep_link_error: null,
        }),
      };
    }
    throw new Error('Unexpected fetch ' + url);
  });
  await envB.getEl('dl-confirm-btn').trigger('click');
  assert.equal(envB.getEl('dl-overlay').classList.contains('open'), false);
  assert.deepEqual(envB.nav, []);
  seedDoneB = true;
  await envB.intervals[0]();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(envB.nav, [{ kind: 'replace', url: '/pair?kind=node#code=PAIR-9988' }]);

  // (c) Manual team switch while seed is unpacking clears stale pairing route from earlier deep link.
  let seedDoneC = false;
  const envC = makeEnv(async (url, opts) => {
    if (url === '/desktop/v1/server' && opts.method === 'PUT') {
      const parsed = JSON.parse(opts.body);
      return {
        ok: true,
        json: async () => ({
          seed_ready: false,
          workspace_mode: 'remote',
          solo_startup_state: 'starting',
          im_origin: parsed.im_origin,
        }),
      };
    }
    if (url === '/desktop/v1/context') {
      return {
        ok: true,
        json: async () => ({
          seed_ready: seedDoneC,
          workspace_mode: 'remote',
          solo_startup_state: 'ready',
          im_origin: 'https://team-b.example.com',
          pending_server_switch: null,
          deep_link_error: null,
        }),
      };
    }
    throw new Error('Unexpected fetch ' + url);
  });
  await envC.getEl('dl-confirm-btn').trigger('click');
  envC.getEl('team-origin-input').value = 'https://team-b.example.com';
  await envC.getEl('team-form').trigger('submit');
  seedDoneC = true;
  await envC.intervals[0]();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(envC.nav, [{ kind: 'replace', url: '/login' }]);

  // (d) Failed confirm shows #dl-action-err, and switching to deepLinkError clears the stale error banner.
  let ctxStateD = {
    seed_ready: false,
    workspace_mode: 'solo',
    solo_startup_state: 'starting',
    im_origin: 'http://127.0.0.1:18011',
    pending_server_switch: null,
    deep_link_error: '已拦截不安全的明文连接请求（http://public.example.com）。',
  };
  const envD = makeEnv(async (url, opts) => {
    if (url === '/desktop/v1/server' && opts.method === 'PUT') {
      return { ok: false, json: async () => ({ detail: '网络错误' }) };
    }
    if (url === '/desktop/v1/context') {
      return { ok: true, json: async () => ctxStateD };
    }
    throw new Error('Unexpected fetch ' + url);
  });
  await envD.getEl('dl-confirm-btn').trigger('click');
  assert.equal(envD.getEl('dl-action-err').style.display, 'block');
  assert.equal(envD.getEl('dl-action-err').textContent, '网络错误');
  await envD.intervals[0]();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(envD.getEl('dl-card').attrs.role, 'alertdialog');
  assert.equal(envD.getEl('dl-action-err').style.display, 'none');
  assert.equal(envD.getEl('dl-action-err').textContent, '');

  // (e) Opening modal auto-focuses the safe dismiss button once (not on polls) and Escape dismisses it.
  let dismissCallsE = 0;
  const envE = makeEnv(async (url, opts) => {
    if (url === '/desktop/v1/server/pending/dismiss' && opts.method === 'POST') {
      dismissCallsE += 1;
      return { ok: true, json: async () => ({ ok: true }) };
    }
    if (url === '/desktop/v1/context') {
      return {
        ok: true,
        json: async () => ({
          seed_ready: false,
          workspace_mode: 'solo',
          solo_startup_state: 'starting',
          im_origin: 'http://127.0.0.1:18011',
          pending_server_switch: {
            target_origin: 'https://team-a.example.com',
            is_cleartext_http: false,
            pairing_code: 'PAIR-9988',
            pairing_kind: 'node',
          },
          deep_link_error: null,
        }),
      };
    }
    throw new Error('Unexpected fetch ' + url);
  });
  assert.equal(envE.getEl('dl-dismiss-btn').focusCount, 1);
  await envE.intervals[0]();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(envE.getEl('dl-dismiss-btn').focusCount, 1, 'polling must not steal focus');
  await envE.windowObj.dispatch('keydown', { key: 'Escape', preventDefault() {} });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(dismissCallsE, 1);
  assert.equal(envE.getEl('dl-overlay').classList.contains('open'), false);
})().catch((err) => { console.error(err); process.exit(1); });
