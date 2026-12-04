import { createServer } from 'node:http';
import { once } from 'node:events';
import { expect, it, vi } from 'vitest';
import { GET as wiki } from '../src/open-intelligent-resources/wiki.js';
import { GET as imageSearch } from '../src/open-intelligent-resources/image-search.js';
import { GET as streetRoute } from '../src/open-intelligent-resources/street-route.js';

it('sends the encoded Wikipedia, Commons and OSRM requests to local HTTP peers and decodes their replies', async () => {
  const seen: URL[] = [];
  const peer = createServer((req, res) => {
    const u = new URL(req.url!, 'http://fixture.invalid');
    seen.push(u);
    res.setHeader('content-type', 'application/json');
    if (req.method !== 'GET' || !req.headers['user-agent']?.includes('open-intelligent-ui')) {
      res.writeHead(400); res.end('{}'); return;
    }
    if (u.pathname.includes('/page/summary/')) res.end(JSON.stringify({ coordinates: { lat: 1, lon: 2 } }));
    else if (u.pathname.includes('/page/media-list/')) res.end(JSON.stringify({ items: [{ type: 'image', srcset: [{ src: '//example.invalid/photo.png' }] }] }));
    else if (u.pathname === '/en.wikipedia.org/w/api.php') res.end(JSON.stringify({ query: { pages: [] } }));
    else if (u.pathname === '/commons.wikimedia.org/w/api.php') res.end(JSON.stringify({ query: { pages: [{ imageinfo: [{ mime: 'image/png', url: 'https://example.invalid/food.png' }] }] } }));
    else if (u.pathname.startsWith('/router.project-osrm.org/route/v1/driving/')) res.end(JSON.stringify({ code: 'Ok', routes: [{ geometry: { coordinates: [[1,2],[3,4]] } }] }));
    else { res.writeHead(404); res.end('{}'); }
  });
  peer.listen(0, '127.0.0.1'); await once(peer, 'listening');
  const localFetch = globalThis.fetch;
  try {
    const address = peer.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture address');
    // Preserve the requested origin as a path segment. No DNS or request can leave loopback.
    vi.stubGlobal('fetch', (target: string, init: RequestInit) => {
      const u = new URL(target);
      return localFetch('http://127.0.0.1:' + address.port + '/' + u.host + u.pathname + u.search, init);
    });
    const fixture = 'http://fixture.invalid/';
    expect(await (await wiki(new Request(fixture + '?title=Fixture%20%26%20%E6%B0%B4'))).json()).toEqual({ lat: 1, lng: 2, photos: ['https://example.invalid/photo.png'] });
    expect(await (await imageSearch(new Request(fixture + '?q=local%20food'))).json()).toEqual({ images: ['https://example.invalid/food.png'] });
    expect(await (await streetRoute(new Request(fixture + '?coords=1,2;3,4'))).json()).toEqual({ points: [[2,1],[4,3]] });
    expect(seen.map(u => u.pathname).sort()).toEqual([
      '/en.wikipedia.org/api/rest_v1/page/summary/Fixture_%26_%E6%B0%B4', '/en.wikipedia.org/api/rest_v1/page/media-list/Fixture_%26_%E6%B0%B4',
      '/commons.wikimedia.org/w/api.php', '/en.wikipedia.org/w/api.php', '/router.project-osrm.org/route/v1/driving/1,2;3,4',
    ].sort());
    const query = (host: string) => Object.fromEntries(seen.find(u => u.pathname === '/' + host + '/w/api.php')!.searchParams);
    expect(query('en.wikipedia.org')).toMatchObject({ action: 'query', format: 'json', generator: 'search', gsrsearch: 'local food', prop: 'pageimages' });
    expect(query('commons.wikimedia.org')).toMatchObject({ action: 'query', format: 'json', gsrsearch: 'local food filetype:bitmap', prop: 'imageinfo', gsrlimit: '6' });
    expect(Object.fromEntries(seen.find(u => u.pathname.includes('project-osrm'))!.searchParams)).toEqual({ overview: 'full', geometries: 'geojson', steps: 'false' });
  } finally {
    vi.unstubAllGlobals(); peer.closeAllConnections(); await new Promise<void>(resolve => peer.close(() => resolve()));
  }
});
