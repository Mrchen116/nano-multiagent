import {existsSync} from 'node:fs';
import {prepareProfile, RuntimeClient} from '../lib/client.js';
import {registerNoopTaskHosts} from './helpers/noop-task-hosts.js';
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, join} from 'node:path';
import {Context} from '@deepseek-ai/cordis';
import {Loader} from '@deepseek-ai/cordis-plugin-loader';
import {PluginPackages} from '@deepseek-ai/dsh-app-boot';
import {expect, it, vi} from 'vitest';
import {WorkspaceExtensions} from '../lib/workspace-tools.js';

it('refreshes once at attach and keeps watching an unchanged package table', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'owner-'));
  const dir = join(workspace, '.nanoassistant', 'plugins');
  const ctx = new Context();
  const replace = vi.spyOn(PluginPackages.prototype, 'replace');
  const refreshPlugin = vi.fn(async () => {});
  const changes = new Map<string, () => Promise<void>>();
  const patch = join(dir, 'cordis.patch.yml');
  try {
    await mkdir(dir, {recursive: true});
    await writeFile(join(dir, 'package.json'), JSON.stringify({name:'owner', private:true,
      dsh:{profile:{bundles:[]}}, nano:{agentContextDefaultInitialized:true}}));
    await writeFile(patch, JSON.stringify([{insert:[{id:'sample', name:'sample', disabled:true}]}]));
    await ctx.plugin(Loader).await();
    ctx.provide('profileContext', {});
    ctx.provide('tools', {register() {}, schemas: () => []});
    ctx.provide('hmr', {
      runExclusive: (run: () => Promise<void>) => run(),
      async watchConfig(path: string, refresh: () => Promise<void>) {
        changes.set(basename(path), refresh);
        await refresh(); // DSH signals existing files during registration.
        return async () => {};
      },
    });
    const extensions = new WorkspaceExtensions(ctx, () => {}, refreshPlugin);
    await extensions.attach(ctx, {agentId:'a', workspace, revision:'1', provider:'test', model:'test'});
    expect([refreshPlugin.mock.calls.length, replace.mock.calls.length]).toEqual([1, 0]);
    await changes.get('cordis.patch.yml')!();
    expect(refreshPlugin).toHaveBeenCalledTimes(2);
    expect(replace).not.toHaveBeenCalled();
  } finally {
    replace.mockRestore();
    await ctx.fiber.dispose();
    await rm(workspace, {recursive:true, force:true});
  }
});

it('hot-loads a workspace patch into an existing session without changing package routes', async () => {
  const home = await mkdtemp(join(tmpdir(), 'owner-hmr-'));
  const workspace = join(home, 'workspace');
  const dir = join(workspace, '.nanoassistant', 'plugins');
  const plugin = join(workspace, 'probe.mjs');
  const marker = join(workspace, 'loaded');
  let client: RuntimeClient | undefined;
  try {
    await mkdir(dir, {recursive:true});
    await writeFile(plugin, `import {writeFileSync} from 'node:fs';
      export function apply() { writeFileSync(${JSON.stringify(marker)}, 'loaded'); }`);
    await prepareProfile(home, []);
    client = new RuntimeClient({home, cwd:home});
    registerNoopTaskHosts(client);
    const agent = {agentId:'a', workspace, revision:'1', provider:'deepseek-official', model:'deepseek-flash', toolAllowlist:[]};
    await client.rpc.request('initialize', {protocol:1, agents:[agent], bindings:[]});
    await client.rpc.request('session.ensure', {sessionId:'owner', agentId:'a', revision:'1', ownerId:'owner', cwd:workspace});
    expect(existsSync(marker)).toBe(false);
    await writeFile(join(dir, 'cordis.patch.yml'), JSON.stringify([{insert:[{id:'probe', name:plugin}]}]));
    await expect.poll(() => existsSync(marker), {timeout:10_000}).toBe(true);
  } finally {
    await client?.shutdown();
    await rm(home, {recursive:true, force:true});
  }
}, 30_000);
