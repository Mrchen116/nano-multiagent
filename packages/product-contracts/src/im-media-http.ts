import { z } from 'zod';
import { accountProfile } from './im-settings-http.js';
import type { imHttpRoutes, ImHttpRouteTemplate } from './im-http-routes.js';
import { imJsonOperation, imRequestPath, type PathArgs } from './im-json-operation.js';

type Routes = typeof imHttpRoutes;
type BinaryPath = { [P in ImHttpRouteTemplate]: 'binary' extends Routes[P]['requestBodies'][keyof Routes[P]['requestBodies']] ? P : never }[ImHttpRouteTemplate];
type BinaryMethod<P extends BinaryPath> = { [M in keyof Routes[P]['requestBodies']]: Routes[P]['requestBodies'][M] extends 'binary' ? M : never }[keyof Routes[P]['requestBodies']];

export function imUpload<P extends BinaryPath, M extends BinaryMethod<NoInfer<P>> & string, S extends z.ZodType>(
  url: P, method: M, response: S,
) {
  return {
    route: { method, url }, response,
    request(options: PathArgs<P> & { body: Blob | Uint8Array<ArrayBuffer>; contentType: string; query?: URLSearchParams; idempotencyKey?: string }) {
      const headers: Record<string,string> = { 'Content-Type': options.contentType };
      if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;
      return { path: imRequestPath(url, options), init: { method, headers, body: options.body }, decode: (value: unknown) => response.parse(value) };
    },
  };
}

const text = z.string();
const usage = z.object({used_bytes:z.number(), reserved_bytes:z.number(), limit_bytes:z.number(), full:z.boolean()});
const uploaded = z.object({url:text, file_name:text, content_type:text});
const receipt = z.object({ attachment: uploaded.nullable() });
const files = '/im/v1/conversations/:conversation_id/attachments';
const images = '/im/v1/conversations/:conversation_id/images';
const avatar = '/im/v1/users/:user_id/avatar';

export const mediaHttp = {
  capacity: imJsonOperation('/im/v1/attachments/capacity','GET',z.object({
    service:usage, owners:z.array(usage.extend({owner_id:text, username:text.nullable(), display_name:text.nullable()})),
  })),
  target: imJsonOperation('/im/v1/image-delivery/target','POST',z.object({conversation_id:text}),
    z.object({agent_id:text, target:text, lifecycle_revision:z.number()})),
  fileReceipt: imJsonOperation(files,'GET',receipt),
  imageReceipt: imJsonOperation(images,'GET',receipt),
  upload: imUpload('/im/v1/uploads','POST',uploaded),
  uploadImage: imUpload(images,'POST',uploaded),
  uploadFile: imUpload(files,'POST',uploaded),
  readImage: { method:'GET', url:`${images}/:image_id` },
  readFile: { method:'GET', url:`${files}/:resource_id` },
  setAvatar: imUpload('/im/v1/me/avatar','PUT',accountProfile),
  deleteAvatar: imJsonOperation('/im/v1/me/avatar','DELETE',accountProfile),
  readAvatar: { method:'GET', url:avatar },
} as const;

export function userAvatarPath(userId: string, version: string) {
  return imRequestPath(avatar,{params:{user_id:userId},query:new URLSearchParams({v:version})});
}
