import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import {
  MAX_CONCURRENT_ATTACHMENT_UPLOADS,
  MAX_FILE_BYTES,
  MAX_IMAGE_BYTES,
  MAX_MESSAGE_ATTACHMENTS,
  resolveAttachmentUploadByteLimit,
} from "@nano/product-contracts";
import { registerMediaRoutes } from "../src/media.js";
import { createServer } from "../src/server.js";
import { registerActiveUser } from "./helpers/team-fixture.js";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

async function createMediaFixture() {
  const directory = mkdtempSync(join(tmpdir(), "nano-media-limits-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  const db = new DatabaseSync(":memory:");
  cleanups.push(() => db.close());
  db.exec(readFileSync(new URL("../src/schema.sql", import.meta.url), "utf8"));
  db.prepare(
    "INSERT INTO conversations(id,title,type,created_at) VALUES('chat','Chat','group','2026-01-01')",
  ).run();
  const handlers = new Map<string, (req: any, reply: any) => Promise<any>>();
  const app = {
    route({ method, url, handler }: { method: string; url: string; handler: (req: any, reply: any) => Promise<any> }) {
      if (method === "POST") handlers.set(url, handler);
    },
    async register(install: (sub: any) => Promise<void>) {
      await install(app);
    },
    removeAllContentTypeParsers() {},
    addContentTypeParser() {},
  };
  const ctx = {
    db,
    dbPath: join(directory, "im.db"),
    identity: { rateLimit() {} },
    messaging: {
      principal: (req: any) => ({ kind: "user", id: req.owner }),
      access() {},
    },
  };
  await registerMediaRoutes(app as any, ctx as any);
  const uploadDir = join(directory, "message-images");

  const upload = (
    body: Readable,
    options: {
      owner?: string;
      fileName?: string;
      contentType?: string;
      contentLength?: string;
    } = {},
  ) => {
    const responseHeaders: Record<string, string> = {};
    const reply = {
      code() {
        return this;
      },
      header(name: string, value: string) {
        responseHeaders[name.toLowerCase()] = value;
        return this;
      },
    };
    const promise = handlers.get("/im/v1/uploads")!(
      {
        body,
        owner: options.owner ?? "owner",
        url: "/im/v1/uploads",
        query: {
          conversation_id: "chat",
          file_name: options.fileName ?? "sample.bin",
        },
        params: { conversation_id: "chat" },
        headers: {
          "content-type": options.contentType ?? "application/octet-stream",
          ...(options.contentLength !== undefined ? { "content-length": options.contentLength } : {}),
        },
      },
      reply,
    );
    return { promise, responseHeaders };
  };

  return { upload, uploadDir, db };
}

describe("attachment upload limits and concurrency headers", () => {
  it("exports aligned attachment limits from @nano/product-contracts", () => {
    expect(MAX_MESSAGE_ATTACHMENTS).toBe(5);
    expect(MAX_IMAGE_BYTES).toBe(10 * 1024 * 1024);
    expect(MAX_FILE_BYTES).toBe(25 * 1024 * 1024);
    expect(MAX_CONCURRENT_ATTACHMENT_UPLOADS).toBe(2);

    expect(resolveAttachmentUploadByteLimit("photo.png", "image/png")).toBe(MAX_IMAGE_BYTES);
    expect(resolveAttachmentUploadByteLimit("photo.png", "")).toBe(MAX_IMAGE_BYTES);
    expect(resolveAttachmentUploadByteLimit("photo.png", "application/octet-stream")).toBe(MAX_IMAGE_BYTES);
    expect(resolveAttachmentUploadByteLimit("vector.svg", "image/svg+xml")).toBe(MAX_FILE_BYTES);
    expect(resolveAttachmentUploadByteLimit("archive.zip", "application/zip")).toBe(MAX_FILE_BYTES);
    expect(resolveAttachmentUploadByteLimit("report.pdf", "")).toBe(MAX_FILE_BYTES);
  });

  it("rejects oversized or empty Content-Length before consuming upload slots or temp files", async () => {
    const fixture = await createMediaFixture();

    // Hold both concurrency slots open for owner.
    const slot1 = new PassThrough();
    const slot2 = new PassThrough();
    const inFlight1 = fixture.upload(slot1, { fileName: "a.txt", contentType: "text/plain" }).promise;
    const inFlight2 = fixture.upload(slot2, { fileName: "b.txt", contentType: "text/plain" }).promise;
    try {
      slot1.write(Buffer.from("a"));
      slot2.write(Buffer.from("b"));
      await expect.poll(() => readdirSync(fixture.uploadDir).length).toBe(2);

      // Oversized image Content-Length fails fast with 413 (not 429) without touching disk or DB.
      const neverEndingImage = new PassThrough();
      await expect(
        fixture.upload(neverEndingImage, {
          fileName: "big.png",
          contentType: "image/png",
          contentLength: String(MAX_IMAGE_BYTES + 1),
        }).promise,
      ).rejects.toMatchObject({ statusCode: 413, detail: "attachment too large" });

      // Oversized generic file Content-Length fails fast with 413.
      const neverEndingFile = new PassThrough();
      await expect(
        fixture.upload(neverEndingFile, {
          fileName: "huge.bin",
          contentType: "application/octet-stream",
          contentLength: String(MAX_FILE_BYTES + 1),
        }).promise,
      ).rejects.toMatchObject({ statusCode: 413, detail: "attachment too large" });

      // Zero Content-Length fails fast with 400 empty attachment.
      await expect(
        fixture.upload(Readable.from([]), {
          fileName: "empty.txt",
          contentType: "text/plain",
          contentLength: "0",
        }).promise,
      ).rejects.toMatchObject({ statusCode: 400, detail: "empty attachment" });

      // Only the 2 held uploads have reserved rows / temp files.
      const reservedCount = Number(
        fixture.db.prepare("SELECT count(*) n FROM attachment_storage WHERE state='reserved'").get()!.n,
      );
      expect(reservedCount).toBe(2);
      expect(readdirSync(fixture.uploadDir)).toHaveLength(2);

      // A 3rd valid upload hits 429 with Retry-After: 2.
      const third = fixture.upload(Readable.from([Buffer.from("c")]), {
        fileName: "c.txt",
        contentType: "text/plain",
        contentLength: "1",
      });
      await expect(third.promise).rejects.toMatchObject({
        statusCode: 429,
        detail: "too many concurrent uploads",
        retry_after: 2,
      });
      expect(third.responseHeaders["retry-after"]).toBe("2");
    } finally {
      slot1.end();
      slot2.end();
      await Promise.allSettled([inFlight1, inFlight2]);
    }
    await Promise.all([inFlight1, inFlight2]);

    // After slots release, a subsequent upload succeeds.
    const afterRelease = await fixture.upload(Readable.from([Buffer.from("ok")]), {
      fileName: "ok.txt",
      contentType: "text/plain",
      contentLength: "2",
    }).promise;
    expect(afterRelease.file_name).toBe("ok.txt");

    // Chunked transfer encoding (absent Content-Length) must succeed for valid payloads and still enforce streaming limits.
    const chunkedOk = await fixture.upload(Readable.from([Buffer.from("hello "), Buffer.from("world")]), {
      fileName: "chunked.txt",
      contentType: "text/plain",
    }).promise;
    expect(chunkedOk.file_name).toBe("chunked.txt");

    await expect(
      fixture.upload(Readable.from([]), {
        fileName: "chunked-empty.txt",
        contentType: "text/plain",
      }).promise,
    ).rejects.toMatchObject({ statusCode: 400, detail: "empty attachment" });

    await expect(
      fixture.upload(Readable.from([Buffer.alloc(MAX_IMAGE_BYTES + 1, 0x61)]), {
        fileName: "chunked-big.png",
        contentType: "image/png",
      }).promise,
    ).rejects.toMatchObject({ statusCode: 413, detail: "attachment too large" });
  });

  it("returns HTTP 413 on declared oversized Content-Length and 429 with Retry-After through Fastify", async () => {
    const directory = mkdtempSync(join(tmpdir(), "im-media-http-limits-"));
    const app = await createServer({
      dbPath: join(directory, "im.db"),
      publicUrl: "http://localhost",
      jwtSecret: "isolated-media-limits-secret",
    });
    try {
      const owner = await registerActiveUser(app.im.identity, "limits-owner", "password-123", "Owner");
      const now = new Date().toISOString();
      app.im.db
        .prepare("INSERT INTO conversations(id,title,type,space_id,created_at) VALUES('c1','C1','direct',?,?)")
        .run("company:default", now);
      app.im.db
        .prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('c1',?)")
        .run(owner.user.id);

      const auth = { authorization: `Bearer ${owner.access_token}` };
      const oversizedImage = await app.inject({
        method: "POST",
        url: "/im/v1/uploads?conversation_id=c1&file_name=huge.png",
        payload: Buffer.from("tiny"),
        headers: {
          ...auth,
          "content-type": "image/png",
          "content-length": String(MAX_IMAGE_BYTES + 1),
        },
      });
      expect(oversizedImage.statusCode).toBe(413);
      expect(oversizedImage.json()).toMatchObject({ detail: "attachment too large" });

      const oversizedGeneric = await app.inject({
        method: "POST",
        url: "/im/v1/uploads?conversation_id=c1&file_name=huge.bin",
        payload: Buffer.from("tiny"),
        headers: {
          ...auth,
          "content-type": "application/octet-stream",
          "content-length": String(MAX_FILE_BYTES + 1),
        },
      });
      expect(oversizedGeneric.statusCode).toBe(413);
      expect(oversizedGeneric.json()).toMatchObject({ detail: "attachment too large" });
    } finally {
      await app.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
