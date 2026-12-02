import Fastify from 'fastify';
import {expect, it} from 'vitest';
import {imHttpError, readWireError} from '@nano/product-contracts/im-http-error';
import {resourceHttp} from '@nano/product-contracts/im-service-http';
import {checkErrorResponse, jsonRouteOptions} from '../src/json-response.js';

it('rejects a changed 409 wire field while preserving a genuine revision conflict', async () => {
  const app=Fastify();
  app.addHook('onSend', async (request,reply,payload)=>{ checkErrorResponse(request,reply,payload); return payload; });
  app.setErrorHandler((_error,_request,reply)=>reply.code(500).send({detail:'invalid response'}));
  let body: unknown = {detail:{code:'revision_conflict',current_revision:2}};
  app.route({...jsonRouteOptions(resourceHttp.wiki),handler:(_request,reply)=>reply.code(409).send(body)});
  try {
    const send=()=>app.inject('/im/v1/intelligent-ui/api/wiki?title=Paris');
    const good=await send();
    expect(good.statusCode).toBe(409);
    expect(readWireError(good.json())?.code).toBe('revision_conflict');
    for (body of [{renamed_error_key:'busy'}, {detail:{renamed_code:'busy'}}, {detail:{code:'revision_conflict',current_revision:'2'}}]) {
      const changed=await send();
      expect(changed.statusCode).toBe(500);
      expect(imHttpError.parse(changed.json()).detail).toBe('invalid response');
    }
  } finally {await app.close();}
});
