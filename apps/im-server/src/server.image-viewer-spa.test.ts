import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createServer } from "./server.js";

describe("im-server SPA fallback for /image-viewer", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const d of dirs.splice(0)) {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it("serves index.html with private no-store cache headers for /image-viewer routes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "im-1154-spa-"));
    dirs.push(dir);
    const distDir = join(dir, "dist");
    mkdirSync(distDir, { recursive: true });
    writeFileSync(
      join(distDir, "index.html"),
      "<!doctype html><html><head><title>Crewden</title></head><body><div id='root'></div></body></html>",
      "utf8",
    );

    const prevDist = process.env.IM_FRONTEND_DIST_DIR;
    process.env.IM_FRONTEND_DIST_DIR = distDir;
    const app = await createServer({
      dbPath: join(dir, "im.sqlite3"),
      publicUrl: "http://127.0.0.1:0",
    });
    try {
      const res = await app.inject({
        method: "GET",
        url: "/image-viewer?viewer=abc123&cid=conv_1&source=chat",
      });
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toContain("text/html");
      expect(res.headers["cache-control"]).toBe("private, no-store");
      expect(res.body).toContain("<div id='root'>");

      const unknown = await app.inject({
        method: "GET",
        url: "/nonexistent-route-1154",
      });
      expect(unknown.statusCode).toBe(404);
    } finally {
      await app.close();
      if (prevDist === undefined) delete process.env.IM_FRONTEND_DIST_DIR;
      else process.env.IM_FRONTEND_DIST_DIR = prevDist;
    }
  });
});
