import { channel } from 'node:diagnostics_channel';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { imHttpRoutes } from '@nano/product-contracts/im-http-routes';
import { createServer } from '../../apps/im-server/src/server.js';

const profiles = {
  default: { downloads: false, release: false, solo: false },
  downloads: { downloads: true, release: false, solo: false },
  release: { downloads: false, release: true, solo: false },
  published: { downloads: true, release: true, solo: false },
  solo: { downloads: false, release: false, solo: true },
} as const;

type Profile = keyof typeof profiles;
type ImServer = Awaited<ReturnType<typeof createServer>>;

export interface ImRequest {
  method: Extract<Parameters<ImServer['hasRoute']>[0]['method'], string>;
  path: string;
}

interface MountedRoute extends ImRequest {
  websocket: boolean;
  profiles: Profile[];
}

/** Compare declarations with the running router in both directions for each deployment mode. */
export function compareImRoutes(routes: readonly MountedRoute[]) {
  const declared = new Set<string>();
  const mounted = new Set<string>();
  for (const [profile, flags] of Object.entries(profiles)) {
    for (const [path, route] of Object.entries(imHttpRoutes)) {
      if ('requires' in route && !flags[route.requires]) continue;
      for (const method of route.methods) {
        const upgrade = method === 'GET' && 'websocket' in route;
        declared.add(profile + ' ' + method + ' ' + path + (upgrade ? ' [ws]' : ''));
      }
    }
  }
  for (const route of routes) {
    for (const profile of route.profiles) {
      mounted.add(profile + ' ' + route.method + ' ' + route.path + (route.websocket ? ' [ws]' : ''));
    }
  }
  return {
    missingFromServer: [...declared].filter(key => !mounted.has(key)).sort(),
    missingFromContract: [...mounted].filter(key => !declared.has(key)).sort(),
  };
}

/** Observe the IM factory under each supported combination of conditional route groups. */
export async function inventoryImRoutes(requests: readonly ImRequest[] = []) {
  const routes = new Map<string, MountedRoute>();
  const probes = requests.map(request => ({ ...request, profiles: [] as Profile[] }));
  const initialization = channel('fastify.initialization');
  const directory = await mkdtemp(join(tmpdir(), 'nano-contract-routes-'));
  try {
    for (const profile of Object.keys(profiles) as Profile[]) {
      const flags = profiles[profile];
      const capture = (message: unknown) => {
        const { fastify } = message as { fastify: ImServer };
        fastify.addHook('onRoute', options => {
          for (const method of [options.method].flat()) {
            const key = method + ' ' + options.url;
            const row: MountedRoute = routes.get(key) ?? {
              method, path: options.url, websocket: false, profiles: [],
            };
            row.websocket ||= method === 'GET' && Boolean(options.websocket || options.wsHandler);
            if (!row.profiles.includes(profile)) row.profiles.push(profile);
            routes.set(key, row);
          }
        });
      };
      // Fastify publishes initialization synchronously, before the first plugin is registered.
      // Keep the subscription local to this factory invocation, including in parallel test runs.
      initialization.subscribe(capture);
      let opening;
      try {
        opening = createServer({
          publicUrl: 'http://127.0.0.1',
          // Route registration needs an isolated schema per profile, without persisting five empty databases.
          dbPath: ':memory:',
          uploadDir: join(directory, 'uploads'),
          downloadDir: flags.downloads ? directory : '',
          releaseBaseUrl: flags.release ? 'https://publisher.invalid' : '',
          nodeReleaseDir: directory,
          ...(flags.solo ? { soloMode: true, soloBootstrapSecret: 'a'.repeat(64) } : {}),
        });
      } finally {
        initialization.unsubscribe(capture);
      }
      const app = await opening;
      try {
        for (const request of probes) {
          if (app.findRoute({ method: request.method, url: request.path })) request.profiles.push(profile);
        }
        for (const row of routes.values()) {
          if (row.profiles.includes(profile) && !app.hasRoute({ method: row.method, url: row.path })) {
            throw new Error(`Route observed but unavailable: ${profile} ${row.method} ${row.path}`);
          }
        }
      } finally {
        await app.close();
      }
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  return {
    routes: [...routes.values()].sort((a, b) => a.path.localeCompare(b.path, 'en') || a.method.localeCompare(b.method, 'en')),
    probes,
  };
}
