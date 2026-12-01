import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareProfile, RuntimeClient } from '../../lib/client.js';

type LaunchOptions = Partial<Omit<ConstructorParameters<typeof RuntimeClient>[0], 'home'>>;

/** An isolated DSH home. The test owns the active client and decides how it must exit. */
export async function nativeRuntimeHome(prefix: string) {
  const home = await mkdtemp(join(tmpdir(), prefix));
  return {
    home,
    startClient(options: LaunchOptions = {}) {
      return new RuntimeClient({ home, cwd: home, ...options });
    },
    async installTestPlugin(id: string, file: string, source: string) {
      const name = join(home, file);
      await writeFile(name, source);
      await prepareProfile(home, [{ insert: [{ id, name }] }]);
    },
    async removeHome(client: RuntimeClient | undefined, exit: 'shutdown' | 'SIGKILL') {
      if (exit === 'shutdown') {
        await client?.shutdown();
      } else if (client) {
        client.process.kill('SIGKILL');
        await client.exited;
      }
      await rm(home, { recursive: true, force: true });
    },
  };
}
