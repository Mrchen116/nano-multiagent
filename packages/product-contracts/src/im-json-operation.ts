import type { z } from 'zod';
import type { imHttpRoutes, ImHttpRouteTemplate } from './im-http-routes.js';

type Params<P extends string> = P extends `${string}/:${infer Key}/${infer Tail}` ? Key | Params<`/${Tail}`>
  : P extends `${string}/:${infer Key}` ? Key : never;
export type PathArgs<P extends string> = [Params<P>] extends [never] ? { params?: never } : { params: Record<Params<P>, string> };
type BodyArgs<B> = B extends z.ZodType ? { body: z.input<B> } : { body?: never };
type Bodies<P extends ImHttpRouteTemplate> = (typeof imHttpRoutes)[P]['requestBodies'];
type SchemaArgs<Mode, B> = Mode extends 'json' ? [bodySchema: B & z.ZodType]
  : Mode extends 'none' ? [] : Mode extends 'optional-json' ? [bodySchema?: B] : [unsupported: never];

export function imRequestPath<P extends ImHttpRouteTemplate>(url: P, options: PathArgs<P> & { query?: URLSearchParams }): string {
  const params: Record<string, string> = options.params ?? {};
  const path = url.replace(/:([A-Za-z_][A-Za-z_0-9]*)/g, (_, name: string) => encodeURIComponent(params[name]));
  const query = options.query?.toString();
  return query ? path + '?' + query : path;
}

/** Bind a domain's request encoder and success decoder to one registered HTTP operation. */
export function imJsonOperation<
  const P extends ImHttpRouteTemplate, const M extends (typeof imHttpRoutes)[NoInfer<P>]['methods'][number],
  R extends z.ZodType, B extends z.ZodType | undefined = undefined,
>(url: P, method: M, response: R, ...schemas: SchemaArgs<Bodies<P>[M & keyof Bodies<P>], B>) {
  const bodySchema = schemas[0] as B;
  return {
    route: { method, url }, response, bodySchema,
    request(options: PathArgs<P> & BodyArgs<B> & { query?: URLSearchParams }) {
      const init: RequestInit = { method };
      if (bodySchema) {
        init.body = JSON.stringify(bodySchema.parse(options.body));
        init.headers = { 'Content-Type': 'application/json' };
      }
      return { path: imRequestPath(url, options), init, decode: (value: unknown): z.output<R> => response.parse(value) };
    },
  };
}
