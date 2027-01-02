import * as React from 'react';
import * as Jsx from 'react/jsx-runtime';
import * as Dom from 'react-dom';
import * as DomClient from 'react-dom/client';
import * as Cordis from '@deepseek-ai/cordis';
import * as Store from '@deepseek-ai/dsh-client-store';
import * as Zod from 'zod';

export const staticModules = {
  'react': React, 'react/jsx-runtime': Jsx, 'react-dom': Dom, 'react-dom/client': DomClient,
  '@deepseek-ai/cordis': Cordis, '@deepseek-ai/dsh-client-store': Store,
  'zod': Zod,
};

/**
 * Boot the public browser loader with one registration bundle per package.
 *
 * @param manifest - Versioned module graph embedded in the viewer.
 * @param singletons - Shared libraries for this iframe.
 * @param loadScript - Execute an unchanged registration bundle at a static URL.
 * @returns The module system that owns the plugin factories and their styles.
 */
export async function createViewerModules(manifest, singletons, loadScript) {
  const base = new URL('./', location.href);
  const target = { mode: 'queue', pendingQueue: [], load(registration) { this.pendingQueue.push(registration); } };
  window.__ModuleLoader__ = target;
  const entries = manifest.modules.map(entry => ({ ...entry, url: new URL(entry.url, base).href }));
  const bootstrapId = '@deepseek-ai/dsh-client-modules';
  const loadBundle = url => loadScript(url.replace('/plugins/??', '/plugins/').replace('&rev=', '?rev='));
  await loadBundle(entries.find(entry => entry.id === bootstrapId).url);
  const registration = target.pendingQueue.shift();
  const bootstrap = registration.factory(id => singletons[id]);
  const batches = entries.map(({ id, url, rev }) => ({
    phase: id === bootstrapId ? 'bootstrap' : 'application', url, rev, entries: [id],
  }));
  return bootstrap.createClientModuleSystem(target, { id: registration.id, exports: bootstrap }, {
    boot: { rev: manifest.rev, entries, batches },
    staticModules: Object.entries(singletons).map(([id, value]) => ({ id, factory: () => value })),
    loadBundle,
  });
}
