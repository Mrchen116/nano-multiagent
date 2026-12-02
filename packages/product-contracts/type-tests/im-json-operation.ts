import { z } from 'zod';
import { imJsonOperation } from '../src/im-json-operation.js';
import { personalHttp } from '../src/im-personal-http.js';

// @ts-expect-error A JSON operation must specify its request payload.
imJsonOperation('/im/v1/company/join', 'POST', z.object({}));
// @ts-expect-error A read cannot acquire a body by adding an input schema.
imJsonOperation('/im/v1/personal-agent', 'GET', z.object({}), z.object({}));
// @ts-expect-error Raw uploads use their binary transport.
imJsonOperation('/im/v1/uploads', 'POST', z.object({}), z.object({}));
// @ts-expect-error The path includes an incident ID.
personalHttp.decide.request({body:{action:'block'}});
// @ts-expect-error The action payload is mandatory.
personalHttp.decide.request({params:{id:'one'}});
