import { channel } from 'node:diagnostics_channel';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { matchImHttpRoute } from '@nano/product-contracts/im-http-routes';
import { createServer } from '../src/server.js';
import { expect, it } from 'vitest';
import { compareImRoutes, inventoryImRoutes } from '../../../scripts/contract-inventory/im-routes.js';

it('discovers mounted routes and the configurations that actually publish them', async () => {
  const { routes, probes } = await inventoryImRoutes([
    { method: 'POST', path: '/im/v1/company/members/test-member/approve' },
    { method: 'POST', path: '/im/v1/company/typo' },
  ]);
  const lookup = (method: string, path: string) => routes.find(r => r.method === method && r.path === path);
  expect(compareImRoutes(routes)).toEqual({ missingFromServer: [], missingFromContract: [] });

  expect(lookup('POST', '/im/v1/company/join')?.profiles, 'POST /im/v1/company/join').toEqual(['default', 'downloads', 'release', 'published', 'solo']);
  expect(lookup('GET', '/downloads/*')?.profiles).toEqual(['downloads', 'published']);
  expect(lookup('GET', '/install/candidates/:id/manifest.desktop-win32-x64.json')?.profiles).toEqual(['release', 'published']);
  expect(lookup('POST', '/im/v1/auth/solo-bootstrap')?.profiles).toEqual(['solo']);
  expect(lookup('GET', '/im/ws/user')?.websocket).toBe(true);
  expect(lookup('POST', '/im/v1/device-binding/accept')).toBeDefined();
  expect(lookup('GET', '/im/v1/company/join')).toBeUndefined();
  expect(probes[0]?.profiles).toHaveLength(5);
  expect(probes[1]?.profiles).toEqual([]);
});

it('resolves the same path template as the IM listener before domain handlers run', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'nano-route-match-'));
  const initializing = channel('fastify.initialization');
  const capture = (message: unknown) => {
    const { fastify } = message as { fastify: FastifyInstance };
    fastify.addHook('onRequest', async (req, reply) => {
      if (req.routeOptions.url) reply.header('x-matched-im-route', req.routeOptions.url);
      return reply.code(204).send();
    });
  };
  const requests = [
    ['GET', '/im/v1/task-graphs/focus'],
    ['GET', '/im/v1/task-graphs/f%6Fcus'],
    ['GET', '/im/v1/task-graphs/f%256Fcus'],
    ['DELETE', '/im/v1/task-graphs/focus'],
    ['GET', '/im/v1/task-graphs/focus/runtime'],
    ['POST', '/im/v1/company/members/a%2Fb/approve?ignored=1'],
    ['GET', '/im/v1/task-graphs/'],
    ['GET', '/im/v1/task-graphs/' + 'x'.repeat(101)],
    ['GET', '/im/v1/task-graphs/' + '%2F'.repeat(100)],
    ['HEAD', '/health'],
    ['GET', '/health/'],
    ['GET', '/trajectory/'],
    ['GET', '/trajectory/ui/assets/icon.svg'],
    ['GET', '/trajectory'],
    ['GET', '/downloads/install/crewden.zip'],
    ['GET', '/install/candidates/version/manifest.desktop-win32-x64.json'],
    ['OPTIONS', '/im/v1/elsewhere'],
    ['POST', '/im/v1/company/typo'],
    ['POST', '/im/v1/company/members/not%valid/approve'],
  ] as const;
  try {
    initializing.subscribe(capture);
    let opening;
    try {
      opening = createServer({ publicUrl: 'http://127.0.0.1', dbPath: join(directory, 'im.db'),
        uploadDir: directory, downloadDir: directory, releaseBaseUrl: 'https://publisher.invalid' });
    } finally {
      initializing.unsubscribe(capture);
    }
    const app = await opening;
    try {
      for (const [method, url] of requests) {
        const response = await app.inject({ method, url });
        expect(matchImHttpRoute(method, url), method + ' ' + url).toBe(response.headers['x-matched-im-route']);
      }
    } finally {
      await app.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
