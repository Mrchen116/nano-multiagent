import { mediaHttp } from '@nano/product-contracts/im-media-http';
import { jsonRouteOptions } from './json-response.js';
import { requireLifecycle } from './agent-lifecycle.js';
import { requireCompanyAdmin } from "./identity.js";
import { createHash, randomUUID } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  mkdirSync,
  existsSync,
  unlinkSync,
  renameSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { decodePersonalImages } from "./personal-images.js";
import { basename, dirname, extname, join } from "node:path";
import { once } from "node:events";
import type { Readable } from "node:stream";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { isRasterImageMime, RASTER_IMAGE_MIME_TYPES } from "@nano/product-contracts";
import { all, one, fail, params, query, body, type Row, type ImContext } from "./context.js";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024,
  MAX_FILE_BYTES = 25 * 1024 * 1024,
  OWNER_LIMIT = 1024 ** 3,
  SERVICE_LIMIT = 10 * 1024 ** 3;
const IMAGES = RASTER_IMAGE_MIME_TYPES;
const MIME_TYPE_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;
const EXTENSION_MIME_MAP: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".log": "text/plain",
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".json": "application/json",
  ".csv": "text/csv",
  ".tsv": "text/tab-separated-values",
  ".yaml": "text/yaml",
  ".yml": "text/yaml",
  ".xml": "application/xml",
  ".html": "text/html",
  ".htm": "text/html",
  ".zip": "application/zip",
  ".gz": "application/gzip",
  ".tgz": "application/gzip",
  ".tar": "application/x-tar",
  ".patch": "text/plain",
  ".diff": "text/plain",
  ".py": "text/plain",
  ".ts": "text/plain",
  ".tsx": "text/plain",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".sh": "text/plain",
  ".sql": "text/plain",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};
function screenshotKey(agent: string, key: string): string {
  return `screenshot:${agent}:${key}`;
}
function fileKey(agent: string, key: string): string {
  return `file:${agent}:${key}`;
}
function normalizeUploadedMime(fileName: string, rawHeader: string | undefined): string {
  const declared = (rawHeader ?? "").split(";")[0]!.trim().toLowerCase();
  const validDeclared = declared && MIME_TYPE_RE.test(declared) ? declared : "";
  if (validDeclared && validDeclared !== "application/octet-stream") return validDeclared;
  return EXTENSION_MIME_MAP[extname(fileName).toLowerCase()] ?? "application/octet-stream";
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
  const db = ctx.db,
    directory = join(dirname(ctx.dbPath), "message-images");
  mkdirSync(directory, { recursive: true });
  const slots = new Map<string, number>();
  // Interrupted reservations never become committed resources after a process restart.
  for (const r of all(db, "SELECT storage_name FROM attachment_storage WHERE state='reserved'")) {
    for (const path of [join(directory, r.storage_name), join(directory, `.${r.storage_name}.tmp`)])
      if (existsSync(path)) unlinkSync(path);
  }
  db.prepare("DELETE FROM attachment_storage WHERE state='reserved'").run();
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
  const read = (req: FastifyRequest, reply: FastifyReply) => {
    const p = ctx.messaging.principal(req),
      r = params(req);
    ctx.messaging.access(p, r.conversation_id, query(req).agent_id);
    const resource = one(
      db,
      "SELECT * FROM message_images WHERE conversation_id=? AND image_id=?",
      r.conversation_id,
      r.image_id ?? r.resource_id,
    );
    if (!resource || !existsSync(join(directory, resource.storage_name)))
      fail(404, "attachment not found");
    reply
      .header("Cache-Control", "private, no-store")
      .header("X-Content-Type-Options", "nosniff")
      .type(resource.content_type);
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
  app.route({ ...jsonRouteOptions(mediaHttp.capacity), handler: (req) => {
    const p = ctx.identity.authenticateRequest(req);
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
      const member = r.owner_id ? one(db, "SELECT membership_status,personal_space_enabled FROM users WHERE id=?", r.owner_id) : undefined;
      if (r.owner_id && (r.owner_id === p.owner_id || (member?.membership_status !== "none" && !member?.personal_space_enabled))) {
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
    const principal = ctx.messaging.principal(req), q = query(req), id = params(req).conversation_id;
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
    const principal = ctx.messaging.principal(req), q = query(req), id = params(req).conversation_id;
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
        q = query(req),
        cId = params(req)?.conversation_id ?? q.conversation_id,
        routePath = req.url.split("?")[0]!,
        isImage = routePath.endsWith("/images"),
        isFileRoute = routePath.endsWith("/attachments");
      if(q.external_incoming==='1')ctx.messaging.incomingExternalSource(p,cId,q.agent_id);
      else {ctx.messaging.access(p, cId, q.agent_id, "write");if(p.kind==='gateway')requireLifecycle(db,q.agent_id,q.lifecycle_revision==null?undefined:Number(q.lifecycle_revision));}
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
      const key = screenshot ? screenshotKey(q.agent_id, suppliedKey) : gatewayFile ? fileKey(q.agent_id, suppliedKey) : suppliedKey;
      let mime = isImage
        ? (req.headers["content-type"] ?? "application/octet-stream").split(";")[0]!.trim().toLowerCase()
        : normalizeUploadedMime(fileName, req.headers["content-type"]);
      if (isImage && !IMAGES.has(mime)) fail(415, "unsupported content_type");
      const maxBytes = isImage || IMAGES.has(mime) ? MAX_IMAGE_BYTES : MAX_FILE_BYTES;
      const owner = p.kind === "gateway" ? p.owner_id : p.id;
      ctx.identity.rateLimit(`upload:${owner}`, 30, 60);
      if ((slots.get(owner) ?? 0) >= 2) fail(429, "too many concurrent uploads");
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
      try {
        const timeout = setTimeout(() => {
          (req.body as Readable).destroy(new Error("upload timed out"));
        }, 60000);
        try {
          for await (const chunk of req.body as Readable) {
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
            if (!output.write(bytes)) await once(output, "drain");
          }
        } finally {
          clearTimeout(timeout);
        }
        output.end();
        await once(output, "finish");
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
        if(q.external_incoming==='1')ctx.messaging.incomingExternalSource(fresh,cId,q.agent_id);
        else {ctx.messaging.access(fresh, cId, q.agent_id, "write");if(fresh.kind==='gateway')requireLifecycle(db,q.agent_id,q.lifecycle_revision==null?undefined:Number(q.lifecycle_revision));}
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
        renameSync(temporary, destination);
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
          // Wait for asynchronous open/close before removing an unfinished file.
          if (!output.closed) { const closed = once(output, "close"); output.destroy(); await closed; }
          for (const path of [temporary, destination]) if (existsSync(path)) unlinkSync(path);
          db.prepare("DELETE FROM attachment_storage WHERE storage_name=?").run(storage);
          usedBytes! -= reservedBytes;
          ownerBytes.set(owner, (ownerBytes.get(owner) ?? 0) - reservedBytes);
        }
      }
    };
    uploads.route({...jsonRouteOptions(mediaHttp.upload), handler: upload});
    uploads.route({...jsonRouteOptions(mediaHttp.uploadImage), handler: upload});
    uploads.route({...jsonRouteOptions(mediaHttp.uploadFile), handler: upload});
  });
}
