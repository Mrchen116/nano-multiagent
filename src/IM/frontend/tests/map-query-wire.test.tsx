import {resolve} from 'node:path';
import {createRequire} from 'node:module';
import {renderHook, waitFor} from '@testing-library/react';
import {expect, it, vi} from 'vitest';
import {useStreetRoute} from '../src/features/chat/interactive/open-intelligent-ui/components/map/use-street-route';
import {registerIntelligentUIResources} from '../../../../apps/im-server/src/intelligent-ui-resources';

it('draws the points from the actual IM map endpoint and rejects a misspelled query at the listener', async () => {
  const requireServer = createRequire(resolve('../../../apps/im-server/package.json'));
  const app = requireServer('fastify')();
  registerIntelligentUIResources(app, {
    publicUrl: 'http://localhost', messaging: {principal: () => ({id:'map-viewer'})},
    identity: {rateLimit: () => {}},
  });
  const origin = await app.listen({port:0,host:'127.0.0.1'});
  const network = globalThis.fetch;
  const upstream = vi.fn(() => Response.json({code:'Ok',routes:[{geometry:{coordinates:[[2,48],[3,49]]}}]}));
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), origin);
    if (url.origin === 'https://router.project-osrm.org') return upstream();
    if (url.origin !== origin) throw new Error('Unexpected network request to ' + url.origin);
    return network(url, init);
  });
  try {
    const hook = renderHook(() => useStreetRoute('2,48;3,49', true));
    await waitFor(() => expect(hook.result.current).toEqual([[48,2],[49,3]]), {timeout:5000});
    expect(upstream).toHaveBeenCalledTimes(1);
    hook.unmount();
    const wrong = await network(origin + '/im/v1/intelligent-ui/api/street-route?coord=2,48;3,49');
    expect(wrong.status).toBe(400);
    expect((await network(origin + '/im/v1/intelligent-ui/api/street-route')).status).toBe(400);
    expect(upstream).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
    await app.close();
  }
});
