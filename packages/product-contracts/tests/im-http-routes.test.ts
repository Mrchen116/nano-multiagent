import { expect, it } from 'vitest';
import { imHttpRequestBody, imHttpRoutes, matchImHttpRoute } from '../src/im-http-routes.js';

it('declares the wire encodings used by membership, authentication and channel actions', () => {
  expect(imHttpRequestBody('POST', '/im/v1/company/join')).toBe('json');
  expect(imHttpRequestBody('POST', '/im/v1/company/members/:user_id/:action')).toBe('json');
  expect(imHttpRequestBody('POST', '/im/v1/auth/refresh')).toBe('json');
  expect(imHttpRequestBody('POST', '/im/v1/auth/logout')).toBe('json');
  expect(imHttpRequestBody('POST', '/im/v1/auth/ws-ticket')).toBe('json');
  expect(imHttpRequestBody('POST', '/im/v1/conversations/:conversation_id/join')).toBe('json');
  expect(imHttpRequestBody('POST', '/im/v1/agents/:agent_id/channels/:channel_id/actions/reconnect')).toBe('json');
  expect(imHttpRequestBody('POST', '/im/v1/agents/:agent_id/channel-removals/:channel_id/actions/retry')).toBe('json');
  expect(imHttpRequestBody('POST', '/im/v1/nodes/:node_id/workers/refresh')).toBe('json');
});

it('distinguishes binary uploads, JSON work-sync parts, and the two DELETE encodings', () => {
  expect(imHttpRequestBody('PUT', '/im/v1/me/avatar')).toBe('binary');
  expect(imHttpRequestBody('DELETE', '/im/v1/me/avatar')).toBe('none');
  expect(imHttpRequestBody('POST', '/im/v1/uploads')).toBe('binary');
  expect(imHttpRequestBody('POST', '/im/v1/conversations/:conversation_id/attachments')).toBe('binary');
  expect(imHttpRequestBody('POST', '/im/v1/conversations/:conversation_id/images')).toBe('binary');
  expect(imHttpRequestBody('PUT', '/im/v1/gateway/work-sync/journals/:journal_id/events/:seq/parts/:part')).toBe('json');
  expect(imHttpRequestBody('DELETE', '/im/v1/task-graphs/:graph_id')).toBe('json');
  expect(() => imHttpRequestBody('PATCH', '/im/v1/me/avatar')).toThrow(/Undeclared IM method/);
});

it('resolves a concrete URL and encoding for every declared method', () => {
  for (const template of Object.keys(imHttpRoutes) as (keyof typeof imHttpRoutes)[]) {
    const path = template.replace(/:[^/]+/g, 'id%2Fvalue').replace('*', 'a/b');
    for (const method of imHttpRoutes[template].methods) {
      expect(matchImHttpRoute(method, path), method + ' ' + path).toBe(template);
      const body = imHttpRequestBody(method, template);
      if (['GET', 'HEAD', 'OPTIONS'].includes(method)) expect(body).toBe('none');
      else expect(['json', 'binary', 'none']).toContain(body);
    }
  }
});
