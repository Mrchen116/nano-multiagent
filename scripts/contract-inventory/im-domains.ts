import { domains } from '../../packages/product-contracts/src/im-operation-domains.js';
import type { ImRequest } from './im-routes.js';

export { domains };

/** Compare actual non-derived routes with independently owned operations, including streams and public files. */
export function compareImDomains(routes: readonly ImRequest[]) {
  const owners = new Map<string,string[]>();
  for (const [domain, operations] of Object.entries(domains)) {
    for (const [name, operation] of Object.entries(operations)) {
      const route = 'route' in operation ? operation.route : operation;
      const key = route.method + ' ' + route.url;
      owners.set(key,[...(owners.get(key) ?? []), domain + '.' + name]);
    }
  }
  const mounted = new Set(routes.map(route => route.method + ' ' + route.path));
  const application = [...mounted].filter(key => !key.startsWith('HEAD ') && key !== 'OPTIONS /*');
  return {
    operations:application.length, mapped:application.filter(key => owners.has(key)).length,
    missing:application.filter(key => !owners.has(key)).sort(),
    unmounted:[...owners.keys()].filter(key => !mounted.has(key)).sort(),
  };
}
