import sharp from 'sharp';
import { mediaHttp } from '@nano/product-contracts/im-media-http';
import { jsonRouteOptions } from './json-response.js';
import { requireLifecycle } from './agent-lifecycle.js';
import { accountEnabled, bearer, requireCompanyAdmin, type User } from "./identity.js";
import {
  buildHtmlPreviewCsp,
  createHtmlPreviewBridgeTransform,
  HTML_PREVIEW_MAX_BYTES,
  HTML_PREVIEW_TOKEN_TTL_SECONDS,
  signHtmlPreviewToken,
  verifyHtmlPreviewToken,
} from "./html-preview-bridge.js";
import { openSafeFile, sendStaticRangeFile } from "./static-range.js";
import {
  signVideoStreamToken,
  verifyVideoStreamToken,
  VIDEO_STREAM_TOKEN_TTL_SECONDS,
} from "./video-stream.js";
import { createHash, randomUUID } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  mkdirSync,
  existsSync,
  readdirSync,
  unlinkSync,
} from "node:fs";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { renameWithRetry, unlinkWithRetry } from "./windows-private.js";
import { decodePersonalImages } from "./personal-images.js";
import { basename, dirname, join } from "node:path";
import { once } from "node:events";
import type { Readable } from "node:stream";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import {
  isHtmlAttachment,
  isRasterImageMime,
  MAX_CONCURRENT_ATTACHMENT_UPLOADS,
  MAX_IMAGE_BYTES,
  normalizeUploadedAttachmentMime,
  RASTER_IMAGE_MIME_TYPES,
  resolveAttachmentUploadByteLimit,
  resolvePlayableVideoMime,
} from "@nano/product-contracts";
import { all, one, fail, params, query, body, type Row, type ImContext } from "./context.js";

const OWNER_LIMIT = 1024 ** 3,
  SERVICE_LIMIT = 10 * 1024 ** 3,
  CONCURRENT_UPLOAD_RETRY_AFTER_SECONDS = 2;
const IMAGES = RASTER_IMAGE_MIME_TYPES;
const THUMBNAIL_SUFFIX = ".thumb480.webp";
const THUMBNAIL_TMP_RE = /^\..+\.thumb480\.webp\.[^/\\]+\.tmp$/;

// Prevent libvips from caching open file descriptors by path on Windows.
sharp.cache({ files: 0 });

/** Return the disk path of the cached 480px WebP thumbnail for a stored media blob. */
export function thumbnailStoragePath(directory: string, storageName: string): string {
  return join(directory, `${storageName}${THUMBNAIL_SUFFIX}`);
}

/** Remove a cached `.thumb480.webp` file when underlying media is deleted or rolled back. */
export function removeCachedThumbnail(directory: string, storageName: string): void {
  if (!storageName) return;
  const thumbPath = thumbnailStoragePath(directory, storageName);
  try {
    if (existsSync(thumbPath)) unlinkSync(thumbPath);
  } catch {
    // Ignore ENOENT races during concurrent cleanup.
  }
}
function screenshotKey(agent: string, key: string): string {
  return `screenshot:${agent}:${key}`;
}
function fileKey(agent: string, key: string): string {
  return `file:${agent}:${key}`;
}
function parseDeclaredContentLength(rawHeader: string | string[] | undefined): number | null {
  const value = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : Number.MAX_SAFE_INTEGER;
}
function asciiFallbackFilename(fileName: string): string {
  const safe = fileName
    .replace(/[\r\n]/g, " ")
    .replace(/["\\]/g, "_")
    .replace(/[^\x20-\x7E]/g, "_")
    .trim();
  return safe || "download";
}
function buildContentDisposition(fileName: string, disposition: "inline" | "attachment"): string {
  const safeName = fileName.replace(/[\r\n]+/g, " ").trim() || "download";
  const encoded = encodeURIComponent(safeName).replace(/['()*]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${disposition}; filename="${asciiFallbackFilename(safeName)}"; filename*=UTF-8''${encoded}`;
}
function imageType(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    return "image/png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (["GIF87a", "GIF89a"].includes(bytes.subarray(0, 6).toString())) return "image/gif";
  if (bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP")
    return "image/webp";
  return null;
}
export async function registerMediaRoutes(app: FastifyInstance, ctx: ImContext) {
  sharp.cache({ files: 0 });
  const db = ctx.db,
    directory = join(dirname(ctx.dbPath), "message-images");
  mkdirSync(directory, { recursive: true });
  const slots = new Map<string, number>();
  const inflightThumbnails = new Map<string, Promise<Buffer>>();
  // Interrupted reservations never become committed resources after a process restart.
  for (const r of all(db, "SELECT storage_name FROM attachment_storage WHERE state='reserved'")) {
    for (const path of [
      join(directory, r.storage_name),
      join(directory, `.${r.storage_name}.tmp`),
      thumbnailStoragePath(directory, r.storage_name),
    ]) {
      if (existsSync(path)) {
        try { unlinkSync(path); } catch { /* Best-effort startup cleanup under transient Windows locks. */ }
      }
    }
  }
  db.prepare("DELETE FROM attachment_storage WHERE state='reserved'").run();
  for (const entry of readdirSync(directory)) {
    if (THUMBNAIL_TMP_RE.test(entry)) {
      try { unlinkSync(join(directory, entry)); } catch { /* Ignore concurrent removal. */ }
      continue;
    }
    if (entry.endsWith(THUMBNAIL_SUFFIX)) {
      const baseStorage = entry.slice(0, -THUMBNAIL_SUFFIX.length);
      if (!baseStorage || !existsSync(join(directory, baseStorage))) {
        try { unlinkSync(join(directory, entry)); } catch { /* Ignore concurrent removal. */ }
      }
    }
  }
  // This route owns all storage writes; derive quota totals once after crash cleanup.
  const ownerBytes = new Map<string, number>();
  let usedBytes: number | undefined;
  const loadUsage = () => {
    if (usedBytes !== undefined) return;
    usedBytes = 0;
    for (const row of all(db, "SELECT owner_id,SUM(byte_size) n FROM attachment_storage GROUP BY owner_id")) {
      usedBytes += row.n;
      ownerBytes.set(row.owner_id, row.n);
    }
  };
  const read = async (req: FastifyRequest, reply: FastifyReply) => {
    const p = ctx.messaging.principal(req),
      r = params(req);
    const q = query(req, mediaHttp.readImage, mediaHttp.readFile);
    ctx.messaging.access(p, r.conversation_id, q.agent_id);
    const resource = one(
      db,
      "SELECT * FROM message_images WHERE conversation_id=? AND image_id=?",
      r.conversation_id,
      r.image_id ?? r.resource_id,
    );
    const sourcePath = resource ? join(directory, resource.storage_name) : "";
    if (!resource || !existsSync(sourcePath)) {
      if (resource) removeCachedThumbnail(directory, resource.storage_name);
      fail(404, "attachment not found");
    }
    reply
      .header("Cache-Control", "private, no-store")
      .header("X-Content-Type-Options", "nosniff")
      .type(resource.content_type);
    if (q.view !== undefined) {
      if (q.view !== 'thumbnail' || !isRasterImageMime(resource.content_type)) fail(400, 'invalid image view');
      const thumbPath = thumbnailStoragePath(directory, resource.storage_name);
      try {
        const cachedThumb = await readFile(thumbPath);
        return reply.type('image/webp').send(cachedThumb);
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
          removeCachedThumbnail(directory, resource.storage_name);
        }
      }
      let pending = inflightThumbnails.get(resource.storage_name);
      if (!pending) {
        pending = (async () => {
          const encoded = await sharp(sourcePath)
            .rotate()
            .resize({ width: 480, height: 480, fit: 'inside', withoutEnlargement: true })
            .webp({ quality: 76 })
            .toBuffer();
          if (existsSync(sourcePath)) {
            const tmpThumb = join(directory, `.${resource.storage_name}${THUMBNAIL_SUFFIX}.${randomUUID()}.tmp`);
            try {
              await writeFile(tmpThumb, encoded, { mode: 0o600 });
              if (existsSync(sourcePath)) {
                await rename(tmpThumb, thumbPath);
              } else {
                await unlink(tmpThumb).catch(() => {});
              }
            } catch {
              await unlink(tmpThumb).catch(() => {});
            }
          }
          return encoded;
        })().finally(() => {
          inflightThumbnails.delete(resource.storage_name);
        });
        inflightThumbnails.set(resource.storage_name, pending);
      }
      const thumbnail = await pending;
      return reply.type('image/webp').send(thumbnail);
    }
    if (isRasterImageMime(resource.content_type)) {
      reply.header("Content-Disposition", buildContentDisposition(resource.file_name, "inline"));
    } else {
      reply
        .header("Content-Disposition", buildContentDisposition(resource.file_name, "attachment"))
        .header("Content-Security-Policy", "default-src 'none'; sandbox");
    }
    return reply.send(createReadStream(join(directory, resource.storage_name)));
  };
  app.route({...mediaHttp.readImage, handler: read});
  app.route({...mediaHttp.readFile, handler: read});
  app.route({ ...jsonRouteOptions(mediaHttp.htmlPreviewUrl), handler: (req) => {
    const user = ctx.identity.authenticateRequest(req);
    const session = ctx.identity.accessSession(bearer(req));
    const r = params(req);
    ctx.messaging.access(user, r.conversation_id);
    const resource = one(
      db,
      "SELECT * FROM message_images WHERE conversation_id=? AND image_id=?",
      r.conversation_id,
      r.resource_id,
    );
    if (!resource || !existsSync(join(directory, resource.storage_name)))
      fail(404, "attachment not found");
    if (!isHtmlAttachment(resource.file_name, resource.content_type))
      fail(415, "attachment is not previewable html");
    const byteSize = Number(resource.byte_size ?? 0);
    if (byteSize > HTML_PREVIEW_MAX_BYTES)
      fail(413, "html preview too large");
    const nowSec = Math.floor((ctx.now?.() ?? Date.now()) / 1000);
    const exp = nowSec + HTML_PREVIEW_TOKEN_TTL_SECONDS;
    const token = signHtmlPreviewToken(ctx.jwtSecret, {
      c: r.conversation_id,
      r: r.resource_id,
      sub: user.id,
      sid: String(session.sid),
      epoch: Number(session.epoch),
      exp,
    });
    return {
      url: `/im/v1/conversations/${encodeURIComponent(r.conversation_id)}/attachments/${encodeURIComponent(r.resource_id)}/html-preview?preview_token=${encodeURIComponent(token)}`,
      expires_at: new Date(exp * 1000).toISOString(),
      byte_size: byteSize,
    };
  } });
  app.route({
    ...mediaHttp.htmlPreview,
    config: { selfManagedAuth: true },
    handler: (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const r = params(req);
      const q = query(req, mediaHttp.htmlPreview);
      const nowSec = Math.floor((ctx.now?.() ?? Date.now()) / 1000);
      const claims = verifyHtmlPreviewToken(
        ctx.jwtSecret,
        String(q.preview_token ?? ""),
        r.conversation_id,
        r.resource_id,
        nowSec,
      );
      if (!claims) fail(401, "invalid html preview token");
      const liveSession = ctx.identity.validSession(claims.sid);
      if (!liveSession || liveSession.user_id !== claims.sub || liveSession.epoch !== claims.epoch)
        fail(401, "session revoked or expired");
      const user = ctx.identity.user(claims.sub);
      if (!user) fail(401, "session revoked or expired");
      if (!accountEnabled(user))
        fail(403, { code: "company_membership_required", membership_status: user.membership_status });
      ctx.messaging.access(user, r.conversation_id);
      const resource = one(
        db,
        "SELECT * FROM message_images WHERE conversation_id=? AND image_id=?",
        r.conversation_id,
        r.resource_id,
      );
      if (!resource || !existsSync(join(directory, resource.storage_name)))
        fail(404, "attachment not found");
      if (!isHtmlAttachment(resource.file_name, resource.content_type))
        fail(415, "attachment is not previewable html");
      if (Number(resource.byte_size ?? 0) > HTML_PREVIEW_MAX_BYTES)
        fail(413, "html preview too large");
      reply
        .header("Cache-Control", "private, no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header("Referrer-Policy", "no-referrer")
        .header("X-Frame-Options", "SAMEORIGIN")
        .header("Content-Disposition", buildContentDisposition(resource.file_name, "inline"))
        .header("Content-Security-Policy", buildHtmlPreviewCsp())
        .type("text/html; charset=utf-8");
      const source = createReadStream(join(directory, resource.storage_name));
      const transform = createHtmlPreviewBridgeTransform();
      source.on("error", err => transform.destroy(err));
      transform.once("close", () => { if (!source.destroyed) source.destroy(); });
      return reply.send(source.pipe(transform));
    },
  });
  app.route({ ...jsonRouteOptions(mediaHttp.videoStreamUrl), handler: (req) => {
    const user = ctx.identity.authenticateRequest(req);
    const session = ctx.identity.accessSession(bearer(req));
    const r = params(req);
    ctx.messaging.access(user, r.conversation_id);
    const resource = one(
      db,
      "SELECT * FROM message_images WHERE conversation_id=? AND image_id=?",
      r.conversation_id,
      r.resource_id,
    );
    if (!resource || !existsSync(join(directory, resource.storage_name)))
      fail(404, "attachment not found");
    const playableMime = resolvePlayableVideoMime(resource.file_name, resource.content_type);
    if (!playableMime)
      fail(415, "attachment is not a playable video");
    const byteSize = Number(resource.byte_size ?? 0);
    const nowSec = Math.floor((ctx.now?.() ?? Date.now()) / 1000);
    const exp = nowSec + VIDEO_STREAM_TOKEN_TTL_SECONDS;
    const token = signVideoStreamToken(ctx.jwtSecret, {
      c: r.conversation_id,
      r: r.resource_id,
      sub: user.id,
      sid: String(session.sid),
      epoch: Number(session.epoch),
      exp,
    });
    return {
      url: `/im/v1/conversations/${encodeURIComponent(r.conversation_id)}/attachments/${encodeURIComponent(r.resource_id)}/video-stream?media_token=${encodeURIComponent(token)}`,
      expires_at: new Date(exp * 1000).toISOString(),
      byte_size: byteSize,
      content_type: playableMime,
    };
  } });
  app.route({
    method: ["GET", "HEAD"],
    url: mediaHttp.videoStream.url,
    exposeHeadRoute: false,
    config: { selfManagedAuth: true },
    handler: async (req, reply) => {
      reply
        .header("Cache-Control", "private, no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header("Referrer-Policy", "no-referrer")
        .header("Content-Security-Policy", "default-src 'none'; sandbox");
      const r = params(req);
      const q = query(req, mediaHttp.videoStream);
      const nowSec = Math.floor((ctx.now?.() ?? Date.now()) / 1000);
      const claims = verifyVideoStreamToken(
        ctx.jwtSecret,
        String(q.media_token ?? ""),
        r.conversation_id,
        r.resource_id,
        nowSec,
      );
      if (!claims) fail(401, "invalid video stream token");
      const liveSession = ctx.identity.validSession(claims.sid);
      if (!liveSession || liveSession.user_id !== claims.sub || liveSession.epoch !== claims.epoch)
        fail(401, "session revoked or expired");
      const user = ctx.identity.user(claims.sub);
      if (!user) fail(401, "session revoked or expired");
      if (!accountEnabled(user))
        fail(403, { code: "company_membership_required", membership_status: user.membership_status });
      ctx.messaging.access(user, r.conversation_id);
      const resource = one(
        db,
        "SELECT * FROM message_images WHERE conversation_id=? AND image_id=?",
        r.conversation_id,
        r.resource_id,
      );
      if (!resource) fail(404, "attachment not found");
      const playableMime = resolvePlayableVideoMime(resource.file_name, resource.content_type);
      if (!playableMime) fail(415, "attachment is not a playable video");
      const file = await openSafeFile(directory, [resource.storage_name]);
      if (!file) fail(404, "attachment not found");
      reply.header("Content-Disposition", buildContentDisposition(resource.file_name, "inline"));
      return sendStaticRangeFile(req, reply, file, {
        contentType: playableMime,
        cacheControl: "private, no-store",
        missingDetail: "attachment not found",
      });
    },
  });
  app.route({ ...jsonRouteOptions(mediaHttp.capacity), handler: (req) => {
    const p = ctx.identity.authenticateRequest(req);
    return teamStorage(ctx, p);
  } });
  app.route({ ...jsonRouteOptions(mediaHttp.target), handler: (req) => {
    const p = ctx.messaging.principal(req),
      b = body(req);
    if (p.kind !== "gateway") fail(401, "gateway credential required");
    const a = one(
      db,
      "SELECT * FROM agent_profiles WHERE agent_id=? AND node_id=? AND owner_id=? AND is_stale=0",
      b.agent_id,
      p.node_id,
      p.owner_id,
    );
    if (!a) fail(404, "target not accessible");
    requireLifecycle(db,b.agent_id,b.lifecycle_revision);
    return {
      conversation_id: ctx.messaging.resolveTarget(b.agent_id, b.target),
    };
  } });
  app.route({ ...jsonRouteOptions(mediaHttp.imageReceipt), handler: (req) => {
    const principal = ctx.messaging.principal(req), q = query(req, mediaHttp.imageReceipt.route), id = params(req).conversation_id;
    if (principal.kind !== "gateway") fail(401, "gateway credential required");
    ctx.messaging.access(principal, id, q.agent_id, "write");
    requireLifecycle(db, q.agent_id, Number(q.lifecycle_revision));
    if (typeof q.upload_key !== "string" || !q.upload_key) fail(400, "upload_key required");
    const resource = one(db, "SELECT * FROM message_images WHERE conversation_id=? AND source_key=?",
      id, screenshotKey(q.agent_id, q.upload_key));
    return {attachment: resource ? {
      url: `/im/v1/conversations/${id}/images/${resource.image_id}`,
      file_name: resource.file_name, content_type: resource.content_type,
    } : null};
  } });
  app.route({ ...jsonRouteOptions(mediaHttp.fileReceipt), handler: (req) => {
    const principal = ctx.messaging.principal(req), q = query(req, mediaHttp.fileReceipt.route), id = params(req).conversation_id;
    if (principal.kind !== "gateway") fail(401, "gateway credential required");
    ctx.messaging.access(principal, id, q.agent_id, "write");
    requireLifecycle(db, q.agent_id, Number(q.lifecycle_revision));
    if (typeof q.upload_key !== "string" || !q.upload_key) fail(400, "upload_key required");
    const resource = one(db, "SELECT * FROM message_images WHERE conversation_id=? AND source_key=?",
      id, fileKey(q.agent_id, q.upload_key));
    return {attachment: resource ? {
      url: `/im/v1/conversations/${id}/attachments/${resource.image_id}`,
      file_name: resource.file_name, content_type: resource.content_type,
    } : null};
  } });
  await app.register(async (uploads) => {
    uploads.removeAllContentTypeParsers();
    uploads.addContentTypeParser("*", (req, payload, done) => done(null, payload));
    const upload = async (req: FastifyRequest, reply: FastifyReply) => {
      const p = ctx.messaging.principal(req),
        q = query(req, mediaHttp.upload.route, mediaHttp.uploadImage.route, mediaHttp.uploadFile.route),
        cId = params(req)?.conversation_id ?? q.conversation_id,
        routePath = req.url.split("?")[0]!,
        isImage = routePath.endsWith("/images"),
        isFileRoute = routePath.endsWith("/attachments");
      const gatewayAgent = () => q.agent_id || fail(400, "agent_id required");
      if(q.external_incoming==='1')ctx.messaging.incomingExternalSource(p,cId,gatewayAgent());
      else {ctx.messaging.access(p, cId, q.agent_id, "write");if(p.kind==='gateway')requireLifecycle(db,gatewayAgent(),q.lifecycle_revision==null?undefined:Number(q.lifecycle_revision));}
      let fileName = basename(String(q.file_name ?? "").trim());
      const screenshot = q.screenshot === "1";
      const gatewayFile = q.file === "1";
      if (screenshot && (p.kind !== "gateway" || !isImage || q.external_incoming === "1")) fail(403, "invalid screenshot upload");
      if (isFileRoute && (p.kind !== "gateway" || !gatewayFile || q.external_incoming === "1")) fail(403, "invalid file upload");
      if (gatewayFile && (p.kind !== "gateway" || !isFileRoute || q.external_incoming === "1")) fail(403, "invalid file upload");
      const suppliedKey = isImage || isFileRoute
          ? String(req.headers["idempotency-key"] ?? "").trim()
          : `upload:${randomUUID()}`;
      if (!fileName || !suppliedKey) fail(400, "file_name and Idempotency-Key required");
      if (!screenshot && suppliedKey.startsWith("screenshot:")) fail(400, "reserved upload key");
      if (!gatewayFile && suppliedKey.startsWith("file:")) fail(400, "reserved upload key");
      const key = screenshot ? screenshotKey(gatewayAgent(), suppliedKey) : gatewayFile ? fileKey(gatewayAgent(), suppliedKey) : suppliedKey;
      let mime = isImage
        ? (req.headers["content-type"] ?? "application/octet-stream").split(";")[0]!.trim().toLowerCase()
        : normalizeUploadedAttachmentMime(fileName, req.headers["content-type"]);
      if (isImage && !IMAGES.has(mime)) fail(415, "unsupported content_type");
      const maxBytes = isImage ? MAX_IMAGE_BYTES : resolveAttachmentUploadByteLimit(fileName, mime);
      const declaredBytes = parseDeclaredContentLength(req.headers["content-length"]);
      if (declaredBytes !== null) {
        if (declaredBytes > maxBytes) fail(413, "attachment too large");
        if (declaredBytes === 0) fail(400, "empty attachment");
      }
      const owner = p.kind === "gateway" ? p.owner_id : p.id;
      ctx.identity.rateLimit(`upload:${owner}`, 30, 60);
      if ((slots.get(owner) ?? 0) >= MAX_CONCURRENT_ATTACHMENT_UPLOADS) {
        reply.header?.("Retry-After", String(CONCURRENT_UPLOAD_RETRY_AFTER_SECONDS));
        throw Object.assign(new Error("too many concurrent uploads"), {
          statusCode: 429,
          detail: "too many concurrent uploads",
          retry_after: CONCURRENT_UPLOAD_RETRY_AFTER_SECONDS,
        });
      }
      slots.set(owner, (slots.get(owner) ?? 0) + 1);
      const storage = randomUUID().replaceAll("-", ""),
        temporary = join(directory, `.${storage}.tmp`),
        destination = join(directory, storage);
      loadUsage();
      let reservedBytes = 0;
      let size = 0,
        head = Buffer.alloc(0),
        committed = false;
      const hash = createHash("sha256");
      db.prepare(
        "INSERT INTO attachment_storage(storage_name,owner_id,byte_size,state) VALUES(?,?,0,'reserved')",
      ).run(storage, owner);
      const output = createWriteStream(temporary, { flags: "wx", mode: 0o600 });
      let writeError: Error | null = null;
      let rejectWrite!: (error: Error) => void;
      const writeFailed = new Promise<never>((_resolve, reject) => { rejectWrite = reject; });
      writeFailed.catch(() => {});
      output.on("error", (error: Error) => {
        if (!writeError) {
          writeError = error;
          rejectWrite(error);
          (req.body as Readable).destroy(error);
        }
      });
      const closedPromise = new Promise<void>((resolveClose) => {
        if (output.closed) resolveClose();
        else output.once("close", () => resolveClose());
      });
      try {
        const timeout = setTimeout(() => {
          (req.body as Readable).destroy(new Error("upload timed out"));
        }, 60000);
        try {
          for await (const chunk of req.body as Readable) {
            if (writeError) throw writeError;
            const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            size += bytes.length;
            if (size > maxBytes) fail(413, "attachment too large");
            if (usedBytes! + bytes.length > SERVICE_LIMIT || (ownerBytes.get(owner) ?? 0) + bytes.length > OWNER_LIMIT)
              fail(507, "attachment storage unavailable");
            db.prepare("UPDATE attachment_storage SET byte_size=? WHERE storage_name=?").run(
              size,
              storage,
            );
            usedBytes! += bytes.length;
            ownerBytes.set(owner, (ownerBytes.get(owner) ?? 0) + bytes.length);
            reservedBytes += bytes.length;
            if (head.length < 12) head = Buffer.concat([head, bytes]).subarray(0, 12);
            hash.update(bytes);
            if (!output.write(bytes)) {
              await Promise.race([once(output, "drain"), writeFailed]);
            }
          }
        } finally {
          clearTimeout(timeout);
        }
        if (writeError) throw writeError;
        const finished = once(output, "finish");
        output.end();
        await Promise.race([finished, writeFailed]);
        await closedPromise;
        if (writeError) throw writeError;
        if (!size) fail(400, "empty attachment");
        if (IMAGES.has(mime)) {
          const detected = imageType(head);
          if (!detected) fail(415, "image content does not match content type");
          // Clipboard images may carry a PNG name/type while containing JPEG bytes.
          // Store the detected encoding so previews and downloads agree with the bytes.
          if (detected !== mime) {
            mime = detected;
            const extension = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" }[detected];
            fileName = `${fileName.replace(/\.[^.]+$/, "")}.${extension}`;
          }
        }
        if (screenshot) {
          if (mime === "image/gif") fail(415, "unsupported screenshot type");
          await decodePersonalImages([{bytes: await readFile(temporary), byte_size: size, content_type: mime}]);
        }
        const fresh = ctx.messaging.principal(req);
        if(q.external_incoming==='1')ctx.messaging.incomingExternalSource(fresh,cId,gatewayAgent());
        else {ctx.messaging.access(fresh, cId, q.agent_id, "write");if(fresh.kind==='gateway')requireLifecycle(db,gatewayAgent(),q.lifecycle_revision==null?undefined:Number(q.lifecycle_revision));}
        const digest = hash.digest("hex"),
          old = one(
            db,
            "SELECT * FROM message_images WHERE conversation_id=? AND source_key=?",
            cId,
            key,
          );
        if (old) {
          if (old.sha256 !== digest || old.content_type !== mime)
            fail(409, "idempotency key conflicts with existing image");
          reply.code(200);
          return {
            url: `/im/v1/conversations/${cId}/${isImage ? "images" : "attachments"}/${old.image_id}`,
            content_type: old.content_type,
            file_name: old.file_name,
          };
        }
        const id = randomUUID().replaceAll("-", "");
        await renameWithRetry(temporary, destination);
        db.prepare("INSERT INTO message_images VALUES(?,?,?,?,?,?,?,?)").run(
          id,
          cId,
          key,
          digest,
          mime,
          fileName,
          size,
          storage,
        );
        db.prepare("UPDATE attachment_storage SET state='stored' WHERE storage_name=?").run(
          storage,
        );
        committed = true;
        reply.code(201);
        return {
          url: `/im/v1/conversations/${cId}/${isImage ? "images" : "attachments"}/${id}`,
          content_type: mime,
          file_name: fileName,
        };
      } finally {
        slots.set(owner, (slots.get(owner) ?? 1) - 1);
        if (!committed) {
          try {
            // Wait for asynchronous open/close before removing an unfinished file.
            if (!output.closed) {
              output.destroy();
            }
            await closedPromise;
            for (const path of [temporary, destination, thumbnailStoragePath(directory, storage)]) {
              if (existsSync(path)) {
                await unlinkWithRetry(path).catch(() => { /* Best-effort cleanup so quota rollback always runs. */ });
              }
            }
          } finally {
            db.prepare("DELETE FROM attachment_storage WHERE storage_name=?").run(storage);
            usedBytes! -= reservedBytes;
            ownerBytes.set(owner, (ownerBytes.get(owner) ?? 0) - reservedBytes);
          }
        }
      }
    };
    uploads.route({...jsonRouteOptions(mediaHttp.upload), handler: upload});
    uploads.route({...jsonRouteOptions(mediaHttp.uploadImage), handler: upload});
    uploads.route({...jsonRouteOptions(mediaHttp.uploadFile), handler: upload});
  });
}

/** Project service and active member capacity for an authenticated team administrator. */
export function teamStorage(ctx: ImContext, p: User) {
    const {db} = ctx;
    requireCompanyAdmin(p);
    ctx.identity.requireSpace(p, "company:default");
    const service: Row = {
        used_bytes: 0,
        reserved_bytes: 0,
        limit_bytes: SERVICE_LIMIT,
      },
      owners = new Map<string, Row>();
    for (const r of all(
      db,
      "SELECT a.owner_id,a.state,SUM(a.byte_size) size,u.username,u.display_name FROM attachment_storage a LEFT JOIN users u ON u.id=a.owner_id GROUP BY a.owner_id,a.state",
    )) {
      const key = r.state === "stored" ? "used_bytes" : "reserved_bytes";
      service[key] += r.size;
      const member = r.owner_id ? one(db, "SELECT membership_status FROM users WHERE id=?", r.owner_id) : undefined;
      if (r.owner_id && (r.owner_id === p.owner_id || member?.membership_status === "active")) {
        const owner = owners.get(r.owner_id) ?? {
          owner_id: r.owner_id,
          username: r.username,
          display_name: r.display_name,
          used_bytes: 0,
          reserved_bytes: 0,
          limit_bytes: OWNER_LIMIT,
        };
        owner[key] += r.size;
        owners.set(r.owner_id, owner);
      }
    }
    for (const item of [service, ...owners.values()])
      item.full = item.used_bytes + item.reserved_bytes >= item.limit_bytes;
    return { service, owners: [...owners.values()] };
}
