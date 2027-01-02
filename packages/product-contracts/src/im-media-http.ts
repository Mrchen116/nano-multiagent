import {encodeImQuery, readImQuery, type ImQueryArgs} from './im-http-query.js';
import { z } from 'zod';
import { accountProfile } from './im-settings-http.js';
import {matchImHttpRoute, type imHttpRoutes, type ImHttpRouteTemplate} from './im-http-routes.js';
import { imJsonOperation, imRequestPath, type PathArgs } from './im-json-operation.js';
export {
  DENIED_HTML_PREVIEW_EXTENSIONS,
  DENIED_HTML_PREVIEW_MIMES,
  MAX_CONCURRENT_ATTACHMENT_UPLOADS,
  MAX_FILE_BYTES,
  MAX_IMAGE_BYTES,
  MAX_MESSAGE_ATTACHMENTS,
  PLAYABLE_VIDEO_EXTENSIONS,
  PLAYABLE_VIDEO_MIME_TYPES,
  isHtmlAttachment,
  isVideoAttachment,
  normalizeUploadedAttachmentMime,
  resolveAttachmentUploadByteLimit,
  resolvePlayableVideoMime,
} from './attachment-media.js';

type Routes = typeof imHttpRoutes;
type BinaryPath = { [P in ImHttpRouteTemplate]: 'binary' extends Routes[P]['requestBodies'][keyof Routes[P]['requestBodies']] ? P : never }[ImHttpRouteTemplate];
type BinaryMethod<P extends BinaryPath> = { [M in keyof Routes[P]['requestBodies']]: Routes[P]['requestBodies'][M] extends 'binary' ? M : never }[keyof Routes[P]['requestBodies']];

export function imUpload<P extends BinaryPath, M extends BinaryMethod<NoInfer<P>> & string, S extends z.ZodType>(
  url: P, method: M, response: S,
) {
  return {
    route: { method, url }, response,
    request(options: PathArgs<P> & ImQueryArgs<M,P> & { body: Blob | Uint8Array<ArrayBuffer>; contentType: string; idempotencyKey?: string }) {
      const headers: Record<string,string> = { 'Content-Type': options.contentType };
      if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;
      return { path: imRequestPath(url, method, options), init: { method, headers, body: options.body }, decode: (value: unknown) => response.parse(value) };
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
  transcribeAudio: imUpload('/im/v1/audio/transcriptions','POST',z.object({ text })),
  uploadImage: imUpload(images,'POST',uploaded),
  uploadFile: imUpload(files,'POST',uploaded),
  readImage: { method:'GET', url:`${images}/:image_id` },
  readFile: { method:'GET', url:`${files}/:resource_id` },
  htmlPreviewUrl: imJsonOperation(`${files}/:resource_id/html-preview-url`,'GET',z.object({
    url: text,
    expires_at: text,
    byte_size: z.number().int().nonnegative(),
  })),
  htmlPreview: { method:'GET', url:`${files}/:resource_id/html-preview` },
  videoStreamUrl: imJsonOperation(`${files}/:resource_id/video-stream-url`,'GET',z.object({
    url: text,
    expires_at: text,
    byte_size: z.number().int().nonnegative(),
    content_type: text,
  })),
  videoStream: { method:'GET', url:`${files}/:resource_id/video-stream` },
  setAvatar: imUpload('/im/v1/me/avatar','PUT',accountProfile),
  deleteAvatar: imJsonOperation('/im/v1/me/avatar','DELETE',accountProfile),
  readAvatar: { method:'GET', url:avatar },
} as const;

export function userAvatarPath(userId: string, version: string) {
  return imRequestPath(avatar,'GET',{params:{user_id:userId},query:{v:version}});
}

/** Carry the gateway identity on a protected media URL supplied by IM. */
export function setMediaDownloadAgent(target: URL, agentId: string) {
  const template = matchImHttpRoute('GET',target.pathname);
  const route = [mediaHttp.readFile, mediaHttp.readImage].find(op => op.url === template);
  if (!route) throw new TypeError('Expected an IM attachment or image URL');
  const query = readImQuery(route, target.searchParams);
  target.search = encodeImQuery(route.method, route.url, {...query, agent_id:agentId}).toString();
}
