import {postViewerFrame, viewerHostMessage} from '@nano/product-contracts/window-bridge';
import * as React from 'react';
import * as Cordis from '@deepseek-ai/cordis';
import { createViewerModules, staticModules } from './static-modules.js';
import sessionRemote from '@deepseek-ai/dsh-api-session-controller/remote';
import trajectoryRemote from '@deepseek-ai/dsh-client-ui-trajectory/remote';
import commandsRemote from '@deepseek-ai/dsh-commands/remote';
import subagentRemote from '@deepseek-ai/dsh-subagent/remote';
import { createReadonlyConfigForms } from './config-forms';
import { createReadonlyTransport } from './transport';

const readonly = () => { throw new Error('Read-only trajectory viewer'); };
// Native conversation stores UI preferences through localStorage. An opaque
// sandbox cannot access origin storage, so keep those preferences in this
// iframe's lifetime only without weakening its origin isolation.
const preferences = new Map();
Object.defineProperty(window, 'localStorage', { value: {
  get length() { return preferences.size; },
  key: index => [...preferences.keys()][index] ?? null,
  getItem: key => preferences.get(String(key)) ?? null,
  setItem: (key, value) => { preferences.set(String(key), String(value)); },
  removeItem: key => { preferences.delete(String(key)); },
  clear: () => preferences.clear(),
} });
const status = (state, message) => postViewerFrame(parent, { type: 'viewer-status', state, message });
let dispose = () => {};
const onPageHide = () => dispose();
window.addEventListener('pagehide', onPageHide, { once: true });

function loadScript(url) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = url;
    script.crossOrigin = 'anonymous';
    script.onload = resolve;
    script.onerror = () => reject(new Error('无法加载原生轨迹组件'));
    document.head.append(script);
  });
}

async function loadNativeModules() {
  const manifest = __NANO_TRAJECTORY_MANIFEST__;
  const modules = await createViewerModules(manifest, staticModules, loadScript);
  const load = id => modules.import(`${id.startsWith('@') ? id : '@deepseek-ai/' + id}/client`);
  const exports = await Promise.all([
    'dsh-client-ui-renderer', 'dsh-client-ui-conversation', 'dsh-client-ui-session',
    '@nano/trajectory-ui', 'dsh-client-ui-attachment', 'dsh-client-locale', 'dsh-client-ui-theme',
    'dsh-api-session-controller', 'dsh-client-connection', 'dsh-api-gateway', 'dsh-typert-registry',
  ].map(load));
  performance.mark('nano-trajectory:modules-ready');
  return { manifest, modules, exports };
}

// Static code can load while the parent authenticates and pairs the node.
// No read capability or native RPC exists until start receives its port.
performance.mark('nano-trajectory:boot');
const nativeModules = loadNativeModules();
void nativeModules.catch(() => {}); // Initialization reports component failures.

async function start(init, port) {
  performance.mark('nano-trajectory:initialized');
  const en = init.language === 'en';
  if (init.version !== '0.4.0-rc.2') throw new Error(en ? 'Trajectory viewer version mismatch' : '轨迹组件版本不一致');
  const { manifest, modules, exports } = await nativeModules;
  if (manifest.rev !== init.version) throw new Error(en ? 'Trajectory asset version mismatch' : '轨迹组件资源版本不一致');
  const [renderer, conversation, session, trajectory, attachment, locale, theme, api, connection, gateway, typert] = exports;
  const ctx = new Cordis.Context();
  const transport = createReadonlyTransport(port, {
    initialCatalog: init.initialCatalog,
    onGenerationChanged: () => { status('interrupted', en ? 'Connection updated; recovering…' : '连接已更新，正在恢复…'); ctx.connection.reconnect(); },
    onInterrupted: message => status('interrupted', message),
  });
  let reference;
  let unmount = () => {};
  let disposed = false;
  dispose = () => {
    if (disposed) return;
    disposed = true;
    unmount();
    void ctx.fiber.dispose().finally(() => {
      reference?.release();
      transport.dispose();
    });
  };
  ctx.provide('modules', modules);
  renderer.apply(ctx);
  const forms = createReadonlyConfigForms({ language: init.language, theme: init.theme });
  ctx.provide('configForms', forms);
  await locale.apply(ctx);
  theme.apply(ctx);
  connection.installConnection(ctx, { transport: { rpc: transport.rpc }, location: { hostname: 'readonly-viewer.invalid' } });
  typert.apply(ctx);
  gateway.apply(ctx);
  for (const contribution of [sessionRemote, commandsRemote, subagentRemote, trajectoryRemote]) await ctx.remote.$mount(contribution);
  ctx.provide('fileUpload', { upload: readonly, uploadImage: readonly });
  api.apply(ctx);
  await ctx.sessions.refresh();
  performance.mark('nano-trajectory:catalog-ready');
  // Without the conversation facet DSH follows events but publishes no trajectory rows.
  reference = ctx.sessions.retain(init.sessionId, { source: 'mainView', facets: { conversation: true } });
  await reference.ready;
  const { session: retainedSession, eventSource: retainedEvents } = reference.binding;
  performance.mark('nano-trajectory:first-window-ready');
  // Render the latest window while a previous reading position is restored.
  const historyRestore = (Number.isInteger(init.position?.firstSeq)
    ? retainedSession.loadThrough(init.position.firstSeq) : Promise.resolve()).then(() => null, error => error);
  ctx.effect(() => retainedSession.subscribe(() => {
    if (disposed) return;
    const snapshot = retainedSession.getSnapshot();
    if (snapshot.openState === 'open') status('ready');
    else if (snapshot.openState === 'error') status('interrupted', snapshot.openError?.message ?? (en ? 'Trajectory stream interrupted' : '轨迹读取中断'));
  }), 'nano-trajectory.status');
  session.apply(ctx);
  ctx.provide('uiWorkspace', { openSession: readonly, openWorkspace: readonly });
  conversation.apply(ctx, forms.conversation);
  // Conversation inspects its retained sessions during pagehide. Release the observer after it runs.
  window.removeEventListener('pagehide', onPageHide);
  window.addEventListener('pagehide', onPageHide, { once: true });
  let active = init.active !== false;
  const visibility = event => { if (event.source !== parent) return; const message = viewerHostMessage.safeParse(event.data); if (message.success && message.data.type === 'viewer-visibility') active = message.data.active; };
  window.addEventListener('message', visibility);
  ctx.effect(() => () => window.removeEventListener('message', visibility));
  const navigation = {
    initialRunId: init.targetRunId, parentSessionId: init.parentSessionId,
    isActive: () => active,
    readRuns: async signal => {
      const result = await transport.rpc.call('/api', 'trajectory/runs', { args: { request: { sessionId: init.sessionId } } }, signal);
      if (!result.ok) throw new Error(result.error?.message || (en ? 'Failed to load run details' : '运行信息读取失败'));
      return result.value;
    },
    firstSeq: () => retainedEvents.getSnapshot().entries[0]?.event.seq,
    lastSeq: () => retainedEvents.getSnapshot().entries.at(-1)?.event.seq,
    hasMore: () => retainedSession.getSnapshot().hasMore,
    loadThrough: seq => retainedSession.loadThrough(seq),
    navigate: run => postViewerFrame(parent, { type: 'viewer-navigate', run: { ...run,
      label: run.kind === 'combined' ? (en ? 'Memory & skill review' : '记忆与技能复盘') : run.kind === 'memory' ? (en ? 'Memory consolidation' : '记忆整理') : run.kind === 'skills' ? (en ? 'Skill review' : '技能复盘') : run.label || (en ? 'Subagent execution' : '子 Agent 执行') } }),
  };
  ctx.slots.register({ name: 'root', id: 'nano-trajectory', children: {
    'conversation.view': { kind: 'list', scope: 'session' },
  } }, function Viewer({ renderSlot, SessionProvider }) {
    return <SessionProvider session={reference}>
      {renderSlot('conversation.view', { inspectCall: undefined, viewRequest: null,
        openView() {}, completeViewRequest() {} }, { only: 'trajectory' })}
    </SessionProvider>;
  });
  trajectory.apply(ctx, { navigation: () => navigation });
  // The gallery can preview authorized images without a desktop drag bridge or a shell menu.
  ctx.provide('fileDrag', { actions: { prepare: async () => readonly(), reportFailure() {} } });
  ctx.slots.provideRoot({ props: { useContextMenu: () => ({ getTriggerProps: () => ({}) }) } });
  attachment.apply(ctx);
  unmount = ctx.uiRenderer.mount(document.getElementById('root'));
  performance.mark('nano-trajectory:mounted');
  // Keep only a numeric reading bookmark in the host; history is always read afresh.
  let restoring = Number.isFinite(init.position?.top);
  const publishPosition = event => {
    if (restoring) return;
    const pane = document.querySelector('[data-trajectory-scroll]');
    if (!pane || pane.closest('[hidden]')) return;
    postViewerFrame(parent, { type: 'viewer-position', top: pane.scrollTop,
      rowKey: pane.querySelector('[data-selected="true"]')?.getAttribute('data-trajectory-row-key'),
      detailTab: document.querySelector('[role=tab][aria-selected=true]')?.id,
      firstSeq: retainedEvents.getSnapshot().entries[0]?.event.seq });
  };
  document.addEventListener('scroll', publishPosition, true);
  const afterSelection = () => requestAnimationFrame(publishPosition);
  document.addEventListener('click', afterSelection);
  const cancelRestore = event => {
    if (!restoring || !event.isTrusted) return;
    restoring = false;
    publishPosition();
  };
  for (const type of ['wheel', 'pointerdown', 'touchstart', 'keydown']) document.addEventListener(type, cancelRestore, true);
  let historyReady = false, alive = true;
  const restoreBookmark = () => {
    const pane = document.querySelector('[data-trajectory-scroll]');
    if (!historyReady || !pane?.querySelector('[data-scroll-ready]')) return;
    bookmark.disconnect();
    if (restoring) requestAnimationFrame(() => {
      if (!alive || !restoring) return;
      const row = [...pane.querySelectorAll('[data-trajectory-row-key]')].find(item => item.getAttribute('data-trajectory-row-key') === init.position.rowKey);
      row?.click();
      requestAnimationFrame(() => {
        if (!alive || !restoring) return;
        if (init.position.detailTab) document.getElementById(init.position.detailTab)?.click();
        pane.scrollTop = init.position.top;
        restoring = false;
        pane.dispatchEvent(new Event('scroll'));
      });
      pane.scrollTop = init.position.top;
    });
  };
  const bookmark = new MutationObserver(restoreBookmark);
  bookmark.observe(document.getElementById('root'), { subtree: true, childList: true, attributes: true, attributeFilter: ['data-scroll-ready'] });
  void historyRestore.then(error => {
    if (!alive) return;
    if (error) { restoring = false; status('interrupted', error.message || (en ? 'History load interrupted' : '历史读取中断')); }
    else { historyReady = true; restoreBookmark(); }
  });
  ctx.effect(() => () => { alive = false; bookmark.disconnect(); document.removeEventListener('scroll', publishPosition, true); document.removeEventListener('click', afterSelection); for (const type of ['wheel', 'pointerdown', 'touchstart', 'keydown']) document.removeEventListener(type, cancelRestore, true); });
  const initialSnapshot = retainedSession.getSnapshot();
  if (initialSnapshot.openState === 'error') {
    status('interrupted', initialSnapshot.openError?.message ?? (en ? 'Trajectory stream interrupted' : '轨迹读取中断'));
  } else {
    status('ready');
  }
}

window.addEventListener('message', function initialize(event) {
  if (event.source !== parent || !event.ports[0]) return;
  const message = viewerHostMessage.safeParse(event.data);
  if (!message.success || message.data.type !== 'nano-trajectory-init') return;
  window.removeEventListener('message', initialize);
  const port = event.ports[0];
  start(message.data, port).catch(error => {
    dispose();
    port.close();
    const en = message.data.language === 'en';
    document.getElementById('root').textContent = en ? `Failed to load trajectory: ${error.message}` : `执行轨迹加载失败：${error.message}`;
    status('error', error.message);
  });
});
postViewerFrame(parent, { type: 'nano-trajectory-ready' });
