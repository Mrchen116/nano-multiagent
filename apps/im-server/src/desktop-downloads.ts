import { OFFICIAL_RELEASE_BASE } from './official-release.js';
import { serviceHttp } from '@nano/product-contracts/im-service-http';
import type { FastifyInstance } from 'fastify';
import { openSafeFile, sendStaticRangeFile } from './static-range.js';

const versionTag = /^(?:v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)|node-[a-f0-9]{40})$/;
const desktopFiles = new Set([
  'Crewden-Desktop-Setup-x64.exe', 'desktop-win32-x64.json',
  'desktop-runtime-win32-x64.tar.gz', 'desktop-app-win32-x64.tar.gz',
  'Crewden-Desktop-arm64.dmg', 'desktop-darwin-arm64.json',
  'desktop-runtime-darwin-arm64.tar.gz', 'desktop-app-darwin-arm64.tar.gz',
  'headless-linux-x64.json', 'headless-runtime-linux-x64.tar.gz', 'headless-app-linux-x64.tar.gz',
  'headless-linux-arm64.json', 'headless-runtime-linux-arm64.tar.gz', 'headless-app-linux-arm64.tar.gz',
  'headless-darwin-arm64.json', 'headless-runtime-darwin-arm64.tar.gz', 'headless-app-darwin-arm64.tar.gz',
  'headless-darwin-x64.json', 'headless-runtime-darwin-x64.tar.gz', 'headless-app-darwin-x64.tar.gz',
]);

const installers = new Set(['Crewden-Desktop-arm64.dmg', 'Crewden-Desktop-Setup-x64.exe']);

/** Only wrap official Desktop links. Private artifacts retain their original download route. */
export function installerLink(origin: string, url: string, track = false): string {
  if (!track || !url.startsWith(OFFICIAL_RELEASE_BASE)) return url;
  const parts = url.slice(OFFICIAL_RELEASE_BASE.length).split('/');
  if (parts.length !== 2 || !versionTag.test(parts[0]!) || !installers.has(parts[1]!)) return url;
  return origin + '/downloads/github/' + parts.join('/');
}

/** Serve published Desktop artifacts from the administrator's dedicated directory. */
export function registerDesktopDownloads(app: FastifyInstance, directory: string | undefined, onDownload?: (version:string, platform:string)=>void, official = false) {
  const missing = { detail: 'Download not found' };
  app.get(serviceHttp.downloads.url, (_req, reply) => reply.code(404).send(missing));
  app.route({
    method: ['GET', 'HEAD'],
    url: serviceHttp.artifact.url,
    exposeHeadRoute: false,
    onResponse: async (req,reply) => {
      if(req.method!=='GET'||![200,206,302].includes(reply.statusCode))return;
      if(reply.statusCode===302 && req.headers.range && !/^bytes=0-/.test(req.headers.range))return;
      const [tag,name]=(req.params as {'*':string})['*'].split('/').slice(-2);
      if(!name?.endsWith('.dmg')&&!name?.endsWith('.exe'))return;
      if(reply.statusCode===206&&!String(reply.getHeader('content-range')).startsWith('bytes 0-'))return;
      try{onDownload?.(tag,name.endsWith('.dmg')?'macos':'windows');}catch{/* Optional statistics never fail artifact delivery. */}
    },
    async handler(req, reply) {
      const parts = (req.params as { '*': string })['*'].split('/');
      if (official && parts.length === 3 && parts[0] === 'github' && versionTag.test(parts[1]!) && installers.has(parts[2]!)) {
        return reply.header('Cache-Control','no-store').redirect(OFFICIAL_RELEASE_BASE + parts[1] + '/' + parts[2], 302);
      }
      if (!directory) return reply.code(404).send(missing);
      const [tag, name] = parts;
      if (parts.length !== 2 || !tag || !versionTag.test(tag) || !name || !desktopFiles.has(name)) {
        return reply.code(404).send(missing);
      }
      const file = await openSafeFile(directory, [tag, name]);
      if (!file) return reply.code(404).send(missing);
      return sendStaticRangeFile(req, reply, file, {
        contentType: name.endsWith('.json') ? 'application/json' : 'application/octet-stream',
        cacheControl: 'public, max-age=31536000, immutable',
        missingDetail: missing.detail,
      });
    },
  });
}
