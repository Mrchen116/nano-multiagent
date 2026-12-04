import { serviceHttp } from '@nano/product-contracts/im-service-http';
import type { FastifyInstance } from 'fastify';
import { open, realpath } from 'node:fs/promises';
import { join } from 'node:path';

const versionTag = /^(?:v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)|node-[a-f0-9]{40})$/;
const desktopFiles = new Set([
  'Crewden-Desktop-Setup-x64.exe', 'desktop-win32-x64.json',
  'desktop-runtime-win32-x64.tar.gz', 'desktop-app-win32-x64.tar.gz',
  'Crewden-Desktop-arm64.dmg', 'desktop-darwin-arm64.json',
  'desktop-runtime-darwin-arm64.tar.gz', 'desktop-app-darwin-arm64.tar.gz',
]);

function byteRange(header: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2]) || !size) return;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (!Number.isSafeInteger(start) || start < 0 || start > end || start >= size) return;
  return { start, end };
}

async function openDownload(directory: string, tag: string, name: string) {
  try {
    const path = join(await realpath(directory), tag, name);
    if (await realpath(path) === path) return await open(path, 'r');
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  }
}

/** Serve published Desktop artifacts from the administrator's dedicated directory. */
export function registerDesktopDownloads(app: FastifyInstance, directory: string) {
  const missing = {detail: 'Download not found'};
  app.get(serviceHttp.downloads.url, (_req, reply) => reply.code(404).send(missing));
  app.route({
    method: ['GET', 'HEAD'],
    url: serviceHttp.artifact.url,
    exposeHeadRoute: false,
    async handler(req, reply) {
      const parts = (req.params as {'*': string})['*'].split('/');
      const [tag, name] = parts;
      if (parts.length !== 2 || !tag || !versionTag.test(tag) || !name || !desktopFiles.has(name)) {
        return reply.code(404).send(missing);
      }
      const file = await openDownload(directory, tag, name);
      if (!file) return reply.code(404).send(missing);
      let streaming = false;
      try {
        const stat = await file.stat({bigint: true});
        if (!stat.isFile()) return reply.code(404).send(missing);
        const size = Number(stat.size);
        // Published versions are immutable. File replacement must invalidate If-Range.
        const etag = '"' + [stat.dev, stat.ino, stat.size, stat.mtimeNs].join('-') + '"';
        const modified = new Date(Number(stat.mtimeMs)).toUTCString();
        reply.header('Accept-Ranges', 'bytes').header('ETag', etag).header('Last-Modified', modified);
        const rangeHeader = req.headers.range;
        const ifRange = req.headers['if-range'];
        let range;
        if (rangeHeader && (!ifRange || ifRange === etag || ifRange === modified)) {
          range = byteRange(rangeHeader, size);
          if (!range) return reply.code(416).header('Content-Range', 'bytes */' + size).send();
          reply.code(206).header('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
        }
        reply.type(name.endsWith('.json') ? 'application/json' : 'application/octet-stream')
          .header('Content-Length', range ? range.end - range.start + 1 : size)
          .header('Cache-Control', 'public, max-age=31536000, immutable');
        if (req.method === 'HEAD') return reply.send();
        const stream = file.createReadStream(range);
        streaming = true;
        return reply.send(stream);
      } finally {
        if (!streaming) await file.close();
      }
    },
  });
}
