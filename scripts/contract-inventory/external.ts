import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { matchImHttpRoute } from '@nano/product-contracts/im-http-routes';
import type { SourceFinding } from './source.js';

const wechat = 'packages/channels/src/wechat/';
const gmailDriver = 'packages/personal-assistant/src/gmail-event-source.ts';
const gmailCallback = 'apps/im-server/src/gmail-authorization.ts';
const gmailNode = 'apps/node/src/gmail-authorization.ts';
const resource = 'apps/im-server/src/open-intelligent-resources/';
const web = 'packages/dsh-integration/src/web.ts';
const feishu = 'packages/channels/src/feishu.ts';
const install = 'apps/im-server/assets/install.sh';
const nodeRelease = 'scripts/publish-node-release.mjs';
const officialRelease = 'apps/im-server/src/official-release.ts';
const desktopRelease = 'scripts/publish-desktop-release.py';
const privateRelease = 'scripts/publish-private-release.py';
const archives = 'scripts/build-desktop-archives.py';
const privateGitBundle = 'scripts/private_git_bundle.py';
const headlessArchives = 'scripts/build-headless-archives.py';
const windows = 'scripts/build-desktop-windows.ps1';
const tunnel = 'scripts/prod_tunnel.py';

// Independent operations of the upstream protocols. URLs provided by the caller or signed
// by the peer have a named slot; their concrete values are observed only in wire tests.
const contracts: Record<string, string[]> = {
  'evals/pa_disclosure_review/run.ts': ['fetch POST {}/v1/messages'],
  [gmailDriver]: [
    'fetch POST this.tokenUrl', 'fetch GET {}{}', 'GET /users/me/profile',
    'GET /users/me/history?startHistoryId={}&historyTypes=messageAdded',
    'GET /users/me/messages/{}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date',
  ],
  [gmailCallback]: ['fetch POST tokenUrl','fetch GET {}/users/me/profile'],
  [gmailNode]: ['fetch POST tokenEndpoint','fetch GET {}/users/me/profile'],
  'apps/im-server/src/audio-transcriptions.ts': ['fetch POST https://api.openai.com/v1/audio/transcriptions'],
  'apps/im-server/src/mailer.ts': ['fetch POST https://api.resend.com/emails'],
  'apps/im-server/src/oauth.ts': ['fetch GET https://api.github.com/user', 'fetch GET https://api.github.com/user/emails'],
  [officialRelease]: ['fetch GET url'],
  [wechat + 'ilink.ts']: [
    'fetch GET url', 'fetch POST url', 'POST ilink/bot/get_bot_qrcode?bot_type={}',
    'GET ilink/bot/get_qrcode_status?qrcode={}', 'POST ilink/bot/getupdates',
    'POST ilink/bot/getconfig', 'POST ilink/bot/sendtyping', 'POST ilink/bot/sendmessage', 'POST ilink/bot/getuploadurl',
  ],
  [wechat + 'inbound.ts']: ['fetch GET safeUrl'],
  [wechat + 'outbound.ts']: ['fetch POST uploadUrl'],
  [feishu]: [
    'GET /open-apis/bot/v3/info', 'im.v1.chat.get', 'im.v1.message.get', 'im.v1.message.list',
    'im.v1.file.create', 'im.v1.image.create', 'im.v1.message.create', 'im.v1.message.patch', 'im.v1.messageReaction.create',
    'im.v1.messageReaction.delete', 'im.v1.messageResource.get', 'event im.message.receive_v1', 'event card.action.trigger',
    'socket.start', 'socket.close',
  ],
  [web]: [
    'fetch GET url', 'proxyFetch GET url', 'fetch POST url', 'proxyFetch POST url',
    'GET search', 'GET https://api.search.brave.com/res/v1/web/search',
    'POST deepSeekEndpoint', 'GET https://html.duckduckgo.com/html/',
    'DSH applyWebFetchTool template.ctx', 'DSH registry.get web_fetch', 'DSH native.execute args exec',
  ],
  [resource + 'wiki.ts']: ['fetch GET url', 'GET https://en.wikipedia.org/api/rest_v1/page/summary/{}', 'GET https://en.wikipedia.org/api/rest_v1/page/media-list/{}'],
  [resource + 'image-search.ts']: ['fetch GET https://{}/w/api.php?{}', 'MediaWiki en.wikipedia.org', 'MediaWiki commons.wikimedia.org'],
  [resource + 'street-route.ts']: ['fetch GET https://router.project-osrm.org/route/v1/driving/{}?overview=full&geometries=geojson&steps=false'],
  [install]: [
    'curl GET <dynamic: "$1">',
    'fetch GET /install/manifest.json',
    'fetch_package GET <dynamic: "$1">',
    'fetch_private_http GET <dynamic: "$1">',
    'fetch_package GET <dynamic: "$NANO_DOWNLOAD_URL">',
    'fetch GET https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt', 'fetch GET https://nodejs.org/dist/latest-v24.x/{param}',
    'fetch_package GET https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.87.0/_install-rust.sh',
    'fetch_package GET https://raw.githubusercontent.com/trycua/cua/cua-driver-rs-v0.87.0/libs/cua-driver/scripts/_install-common.sh',
    'node pair --im-service-url "$NANO_ORIGIN" --pairing-code "$PAIRING_CODE"',
    'node setup --im-service-url "$NANO_ORIGIN"',
  ],
  [desktopRelease]: [],
  [privateRelease]: ['GET entry["download_url"]', 'GET {im_origin}/install/candidates/{token}/{manifest_name}'],
  [headlessArchives]: [],
  [nodeRelease]: [
    'gh repo view repository --json visibility --jq .visibility',
    'gh release create tag archive ...assets --repo repository --target revision --title Nano Node v{} --notes notes',
    'gh release upload tag ...assets --repo repository',
    'curl GET asset.url',
  ],
  [archives]: [
    'curl GET url',
    'GET {NODE_DIST_BASE}/SHASUMS256.txt',
    'GET {NODE_DIST_BASE}/{archive_name}',
    'GET https://registry.npmjs.org/pnpm/-/pnpm-11.7.0.tgz',
    'GET https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.87.0/cua-driver-rs-0.87.0-darwin-arm64.tar.gz',
    'GET https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.87.0/cua-driver-rs-0.87.0-windows-x86_64-cli.zip',
  ],
  [privateGitBundle]: [
    'curl GET url',
    'GET https://github.com/git-for-windows/git/releases/download/{WINDOWS_MINGIT_TAG}/{WINDOWS_MINGIT_ARCHIVE}',
    'GET https://mirrors.edge.kernel.org/pub/software/scm/git/{MACOS_GIT_ARCHIVE}',
  ],
  [tunnel]: ['httpx.get GET <dynamic: PUBLIC_URL>', 'httpx.get GET <dynamic: METRICS + "/ready">', 'httpx.get GET <dynamic: METRICS + "/metrics">'],
  [windows]: [
    'GET https://raw.githubusercontent.com/jrsoftware/issrc/cfdf48923178df4b4f040e038b423aa555a61ffc/Files/Languages/Unofficial/ChineseSimplified.isl',
    'GET https://go.microsoft.com/fwlink/p/?LinkId=2124703',
  ],
};
type Report = (line: number, operation: string) => void;

function binding(name: ts.Identifier): ts.Expression | undefined {
  for (let parent: ts.Node | undefined = name.parent; parent; parent = parent.parent) {
    if (ts.isFunctionLike(parent) && parent.parameters.some(p => p.name.getText() === name.text)) return;
    if (!ts.isBlock(parent) && !ts.isSourceFile(parent)) continue;
    for (const statement of parent.statements) {
      if (statement.pos >= name.pos || !ts.isVariableStatement(statement)) continue;
      for (const decl of statement.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.name.text === name.text) return decl.initializer;
      }
    }
  }
}

function value(arg?: ts.Expression): string {
  if (!arg) return '<missing>';
  if (ts.isStringLiteralLike(arg)) return arg.text;
  if (ts.isTemplateExpression(arg)) return arg.head.text + arg.templateSpans.map(span => '{}' + span.literal.text).join('');
  if (ts.isNewExpression(arg) && arg.expression.getText() === 'URL') return value(arg.arguments?.[0]);
  return arg.getText();
}

function prop(obj: ts.Expression | undefined, key: string): ts.Expression | undefined {
  if (!obj || !ts.isObjectLiteralExpression(obj)) return;
  for (const p of [...obj.properties].reverse()) {
    if (ts.isSpreadAssignment(p) && ts.isIdentifier(p.expression)) {
      const inherited = prop(binding(p.expression), key);
      if (inherited) return inherited;
    }
    if (p.name?.getText() !== key) continue;
    if (ts.isPropertyAssignment(p)) return p.initializer;
    if (ts.isShorthandPropertyAssignment(p)) return p.name;
  }
}

function endpoint(arg?: ts.Expression): string {
  if (arg && ts.isIdentifier(arg)) {
    const init = binding(arg);
    if (init && (ts.isStringLiteralLike(init) || ts.isTemplateExpression(init) || ts.isNewExpression(init))) return value(init);
  }
  return value(arg);
}

function fetchMethods(method?: ts.Expression): string[] {
  const bound = method && ts.isIdentifier(method) ? binding(method) : method;
  if (bound && ts.isConditionalExpression(bound)) return [value(bound.whenTrue), value(bound.whenFalse)];
  return [method ? value(bound ?? method) : 'GET'];
}

function inspectAdapter(file: string, source: string, report: Report) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const botPost = file === wechat + 'ilink.ts' && tree.statements.find(
    (n): n is ts.FunctionDeclaration => ts.isFunctionDeclaration(n) && n.name?.text === 'botPost',
  );
  const botCalls: {line: number; name: string}[] = [];
  const botRoutes: {method: string; prefix: string; suffix: string}[] = [];
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node)) {
      const op = node.expression.getText();
      const [arg, options] = node.arguments;
      const add = (s: string) => report(tree.getLineAndCharacterOfPosition(node.getStart()).line + 1, s);
      if (/^(?:(?:globalThis|window)\.)?fetch$|^proxyFetch$/.test(op)) {
        for (const method of fetchMethods(prop(options, 'method'))) add(op + ' ' + method + ' ' + endpoint(arg));
      } else if ((file === gmailDriver || file === officialRelease) && op === 'this.fetchImpl') {
        for (const method of fetchMethods(prop(options, 'method'))) add('fetch ' + method + ' ' + endpoint(arg));
      } else if (file === gmailDriver && op === 'this.gmailGet') {
        add('GET ' + endpoint(arg));
      } else if (botPost && op === 'botPost') {
        botCalls.push({line: tree.getLineAndCharacterOfPosition(node.getStart()).line + 1, name: endpoint(options)});
      } else if (/^wechat(?:Post|Get)$/.test(op)) {
        const method = op === 'wechatGet' ? 'GET' : 'POST';
        const path = prop(arg, 'endpoint');
        if (botPost && node.pos > botPost.pos && node.end <= botPost.end && path && ts.isTemplateExpression(path)
            && path.templateSpans.length === 1 && path.templateSpans[0].expression.getText() === botPost.parameters[1]?.name.getText()) {
          botRoutes.push({method, prefix:path.head.text, suffix:path.templateSpans[0].literal.text});
        } else add(method + ' ' + endpoint(path));
      } else if ((file === web && ['get', 'postJson'].includes(op)) || (file === resource + 'wiki.ts' && op === 'get')) {
        add((op === 'postJson' ? 'POST ' : 'GET ') + endpoint(arg));
      } else if (file === resource + 'image-search.ts' && op === 'query') {
        add('MediaWiki ' + value(arg));
      } else if (file === web && ['applyWebFetchTool', 'registry.get', 'template.ctx.tools.get'].includes(op)) {
        add('DSH ' + op + ' ' + value(arg));
      } else if (file === web && op.startsWith('native.')) {
        add('DSH ' + op + ' ' + node.arguments.map(a => value(a)).join(' '));
      } else if (op === 'this.client.request') {
        add(value(prop(arg, 'method')) + ' ' + value(prop(arg, 'url')));
      } else if (op.startsWith('this.client.')) {
        add(op.slice('this.client.'.length));
      } else if (op === 'this.dispatcher.register' && arg && ts.isObjectLiteralExpression(arg)) {
        for (const event of arg.properties) add('event ' + (event.name ? value(event.name as ts.Expression) : '<dynamic>'));
      } else if (op.startsWith('this.socket.') && op !== 'this.socket.getConnectionStatus') {
        add(op.slice('this.'.length));
      } else if (op === 'execFileSync' && options && ts.isArrayLiteralExpression(options)) {
        const args = options.elements.map(e => ts.isSpreadElement(e) ? '...assets' : value(e));
        if (value(arg) === 'gh') add('gh ' + args.join(' '));
        if (value(arg) === 'curl') add('curl ' + curlMethod(args) + ' ' + args[args.indexOf('-o') - 1]);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  // Each concrete bot call must still match the upstream catalog after expanding the adapter's actual URL.
  for (const call of botCalls) {
    if (!botRoutes.length) report(call.line, 'unresolved botPost ' + call.name);
    for (const route of botRoutes) report(call.line, route.method + ' ' + route.prefix + call.name + route.suffix);
  }
}

function curlMethod(args: string[]) {
  const idx = args.findIndex(a => a === '-X' || a === '--request');
  if (idx !== -1) return args[idx + 1];
  const attached = args.find(a => /^-X.+|^--request=/.test(a));
  if (attached) return attached.replace(/^-X|^--request=/, '');
  if (args.some(a => /^--(data|form|json)|^-[dF]/.test(a))) return 'POST';
  return args.some(a => a === '--head' || a === '-I') ? 'HEAD' : 'GET';
}

function inspectScript(file: string, source: string, native: readonly SourceFinding[], report: Report) {
  const lines = source.split(/\r?\n/);
  if (file === install) {
    const methods = new Map<string, string>();
    for (const row of native) {
      const helper = /^(\w+)\(\)\s*\{\s*curl\s/.exec(lines[row.line - 1]);
      if (helper && row.symbol === 'curl') methods.set(helper[1], row.operation.split(' ')[0]);
    }
    for (const row of native) {
      const method = methods.get(row.symbol);
      report(row.line, row.symbol + ' ' + (method ? row.operation.replace(/^\w+/, method) : row.operation));
    }
    for (const [i, line] of lines.entries()) {
      const cli = /^\s*"\$NANO_NODE"\s+"[^"]*\/cli\.js"\s+(.+)/.exec(line);
      if (cli) report(i + 1, 'node ' + cli[1].trim());
    }
  } else if (file === windows || file === archives || file === privateGitBundle) {
    for (const row of native) {
      const snippet = lines.slice(row.line - 1).join('\n').split(file === windows ? ')' : ']')[0];
      const args = [...snippet.matchAll(/["']([^"']+)["']/g)].map(m => m[1]);
      const target = file === windows ? args.find(a => /^https?:/.test(a)) : /\n\s*(\w+)\s*,\s*\n\s*["']-o/.exec(snippet)?.[1];
      report(row.line, (file === archives || file === privateGitBundle ? 'curl ' : '') + curlMethod(args) + ' ' + (target ?? '<dynamic>'));
    }
    if (file === archives) for (const [i, line] of lines.entries()) {
      const download = /^\s*download_url_to_file\(f?"([^"]+)"/.exec(line);
      if (download) report(i + 1, 'GET ' + download[1]);
      else if (/^\s*download_url_to_file\(/.test(line)) report(i + 1, '<dynamic> ' + line.trim());
    }
    if (file === privateGitBundle) for (const [i, line] of lines.entries()) {
      const urlConst = /(?:^\s*|=\s*)f?"(https:\/\/[^"]+)"/.exec(line);
      if (urlConst) report(i + 1, 'GET ' + urlConst[1]);
    }
  } else if (file === desktopRelease || file === privateRelease) {
    for (const row of native) {
      const args = /opener\.open\(([^,]+)/.exec(lines[row.line - 1])?.[1];
      const assignment = args === 'url' ? lines.slice(0, row.line - 1).findLast(l => /^\s*url = /.test(l)) : undefined;
      const rhs = assignment?.split(' = ')[1]?.replace(/^f"(.*)"$/, '$1');
      report(row.line, row.symbol === 'opener.open' && rhs ? 'GET ' + rhs : row.symbol + ' ' + row.operation);
    }
  } else {
    for (const row of native) report(row.line, row.symbol + ' ' + row.operation);
  }
}

/** Compare discovered upstream SDK/HTTP operations and shipped release scripts with their expected peers. */
export function compareExternalBoundaries(root: string, files: readonly string[], findings: readonly SourceFinding[]) {
  const operations: { file: string; line: number; operation: string }[] = [];
  const missing: string[] = [], unmapped: string[] = [];
  const present = new Set(files);
  const releaseScript = /^(?:scripts\/(?:build|publish)[-_].*(?:release|archive|desktop|windows)|apps\/im-server\/assets\/install)/;
  const candidates = new Set([...Object.keys(contracts), ...files.filter(file => releaseScript.test(file))]);
  for (const file of candidates) {
    const expected = new Set(contracts[file] ?? []);
    if (!present.has(file)) { missing.push(file + ' upstream adapter missing'); continue; }
    const source = readFileSync(resolve(root, file), 'utf8');
    const seen = new Set<string>();
    const report: Report = (line, operation) => {
      operations.push({ file, line, operation });
      seen.add(operation);
      if (!expected.has(operation)) unmapped.push(file + ':' + line + ' ' + operation);
    };
    if (/\.[cm]?[jt]sx?$/.test(file)) inspectAdapter(file, source, report);
    else inspectScript(file, source, findings.filter(f => f.file === file && /http$/.test(f.boundary)), report);
    for (const op of expected) if (!seen.has(op)) missing.push(file + ' ' + op);
  }
  for (const { file, line, operation } of operations) {
    const path = file === install ? /^fetch(?:_strict)? (\w+) (\/install\/\S+)$/.exec(operation)
      : (file === desktopRelease || file === privateRelease) ? /^(\w+) \{im_origin\}(\/install\/\S+)$/.exec(operation) : undefined;
    if (path && !matchImHttpRoute(path[1], path[2].replace('{token}', 'fixture').replace('{MANIFEST}', 'manifest.desktop-win32-x64.json').replace('{manifest_name}', 'manifest.headless-linux-x64.json'))) {
      unmapped.push(file + ':' + line + ' unmounted IM route ' + operation);
    }
  }
  // The all-source TS discovery resolves aliases to their actual fetch symbol. It can
  // expose a second request in an otherwise approved adapter which the syntax pass missed.
  for (const row of findings) {
    if (row.boundary === 'raw-fetch' && Object.hasOwn(contracts, row.file) &&
        !operations.some(op => op.file === row.file && op.line === row.line)) {
      unmapped.push(row.file + ':' + row.line + ' unmapped transport ' + row.symbol + ' ' + row.operation);
    }
  }
  for (const file of files) {
    if (candidates.has(file) || !/^(?:(?:apps|packages)\/[^/]+\/src|src\/IM\/frontend\/src)\/.+\.[cm]?[jt]sx?$/.test(file)) continue;
    const source = readFileSync(resolve(root, file), 'utf8');
    const sdk = /(?:from\s*|import\s*\()(['"])@larksuiteoapi\/node-sdk\1/.exec(source);
    const net = /import\s*\{([^}]+)\}\s*from\s*['"]undici['"]/.exec(source);
    const imported = sdk ?? (net && /\b(fetch|request|stream|pipeline|connect|upgrade|Client|Pool|Agent)\b/.test(net[1]) ? net : undefined);
    if (imported) unmapped.push(file + ':' + source.slice(0, imported.index).split('\n').length + ' unowned upstream transport import');
  }
  return { operations, unmapped, missing };
}
