import { expect, it } from 'vitest';
import { compareImRoutes, inventoryImRoutes } from '../../../scripts/contract-inventory/im-routes.js';

it('discovers mounted routes and the configurations that actually publish them', async () => {
  const { routes, probes } = await inventoryImRoutes([
    { method: 'POST', path: '/im/v1/company/members/test-member/approve' },
    { method: 'POST', path: '/im/v1/company/typo' },
  ]);
  const lookup = (method: string, path: string) => routes.find(r => r.method === method && r.path === path);
  expect(compareImRoutes(routes)).toEqual({ missingFromServer: [], missingFromContract: [] });

  expect(lookup('POST', '/im/v1/company/join')?.profiles, 'POST /im/v1/company/join').toEqual(['default', 'downloads', 'release', 'published']);
  expect(lookup('GET', '/downloads/*')?.profiles).toEqual(['downloads', 'published']);
  expect(lookup('GET', '/install/candidates/:id/manifest.desktop-win32-x64.json')?.profiles).toEqual(['release', 'published']);
  expect(lookup('GET', '/im/ws/user')?.websocket).toBe(true);
  expect(lookup('POST', '/im/v1/device-binding/accept')).toBeDefined();
  expect(lookup('GET', '/im/v1/company/join')).toBeUndefined();
  expect(probes[0]?.profiles).toHaveLength(4);
  expect(probes[1]?.profiles).toEqual([]);
});
