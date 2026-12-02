import type { ImHttpRequestBodies } from '../src/im-http-routes.js';
import { imHttpRoutes } from '../src/im-http-routes.js';

const reads = imHttpRoutes['/health'].requestBodies;
reads satisfies ImHttpRequestBodies<'GET' | 'HEAD'>;
// @ts-expect-error adding a POST without defining its encoding leaves a missing operation
reads satisfies ImHttpRequestBodies<'GET' | 'HEAD' | 'POST'>;
// @ts-expect-error PUT and PATCH each require their own body declaration
({ PUT: 'json' } satisfies ImHttpRequestBodies<'PUT' | 'PATCH'>);
// @ts-expect-error GET cannot carry JSON
({ GET: 'json' } satisfies ImHttpRequestBodies<'GET'>);
// @ts-expect-error a write method cannot omit its encoding
({ POST: undefined } satisfies ImHttpRequestBodies<'POST'>);
// @ts-expect-error unknown media encoding
({ PUT: 'form' } satisfies ImHttpRequestBodies<'PUT'>);

imHttpRoutes['/im/v1/uploads'].requestBodies.POST satisfies 'binary';
imHttpRoutes['/im/v1/company/join'].requestBodies.POST satisfies 'json';
