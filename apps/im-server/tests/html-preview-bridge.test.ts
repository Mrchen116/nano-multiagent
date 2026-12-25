import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { htmlPreviewBridgeScript } from '@nano/product-contracts/window-bridge';
import {
  createHtmlPreviewBridgeTransform,
  findEarlyBridgeInsertIndex,
  HTML_PREVIEW_BRIDGE_SCRIPT,
} from '../src/html-preview-bridge.js';

async function runTransform(chunks: (string | Buffer)[]): Promise<Buffer> {
  const input = Readable.from(chunks.map(chunk => (Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8'))));
  const transformed = input.pipe(createHtmlPreviewBridgeTransform());
  const out: Buffer[] = [];
  for await (const chunk of transformed) {
    out.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(out);
}

describe('HTML preview bridge early-head injection and script escaping', () => {
  it('injects before the first <script> tag while keeping <meta charset> intact', async () => {
    const html = '<!doctype html><html><head><meta charset="utf-8"><script>window.attachShadow=null;</script></head><body>Hi</body></html>';
    const out = (await runTransform([html])).toString('utf8');
    const charsetPos = out.indexOf('<meta charset="utf-8">');
    const bridgePos = out.indexOf(HTML_PREVIEW_BRIDGE_SCRIPT);
    const pageScriptPos = out.indexOf('window.attachShadow=null;');
    expect(charsetPos).toBeGreaterThan(-1);
    expect(bridgePos).toBeGreaterThan(charsetPos);
    expect(bridgePos).toBeLessThan(pageScriptPos);
  });

  it('injects before <meta http-equiv="Content-Security-Policy"> even when preceded by comments', async () => {
    const html = '<!doctype html><html><head><!-- <script>ignored</script> --><meta http-equiv="Content-Security-Policy" content="default-src \'none\'"><script>run()</script></head><body></body></html>';
    const out = (await runTransform([html])).toString('utf8');
    const bridgePos = out.indexOf(HTML_PREVIEW_BRIDGE_SCRIPT);
    const cspPos = out.indexOf('http-equiv="Content-Security-Policy"');
    expect(bridgePos).toBeGreaterThan(-1);
    expect(bridgePos).toBeLessThan(cspPos);
  });

  it('injects before first <script> when a script appears before meta CSP', () => {
    const html = '<script>early()</script><meta http-equiv="Content-Security-Policy" content="default-src \'none\'">';
    expect(findEarlyBridgeInsertIndex(html)).toBe(0);
  });

  it('injects before </head> when head has no scripts, and works across chunk boundaries', async () => {
    const chunks = ['<!doctype html><html><head><meta cha', 'rset="utf-8"><title>Demo</title></he', 'ad><body><script>bodyRun()</script></body></html>'];
    const out = (await runTransform(chunks)).toString('utf8');
    const bridgePos = out.indexOf(HTML_PREVIEW_BRIDGE_SCRIPT);
    const headClosePos = out.indexOf('</head>');
    const bodyScriptPos = out.indexOf('bodyRun()');
    expect(bridgePos).toBeGreaterThan(-1);
    expect(bridgePos).toBeLessThan(headClosePos);
    expect(bridgePos).toBeLessThan(bodyScriptPos);
  });

  it('preserves UTF-8 BOM and skips UTF-16 BOM streams', async () => {
    const utf8Bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('<div>plain</div>', 'utf8')]);
    const outUtf8 = await runTransform([utf8Bom]);
    expect(outUtf8[0]).toBe(0xef);
    expect(outUtf8[1]).toBe(0xbb);
    expect(outUtf8[2]).toBe(0xbf);
    expect(outUtf8.subarray(3).toString('utf8').startsWith(HTML_PREVIEW_BRIDGE_SCRIPT)).toBe(true);

    const utf16Le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('<p>hi</p>', 'utf16le')]);
    const outUtf16 = await runTransform([utf16Le]);
    expect(outUtf16.equals(utf16Le)).toBe(true);
  });

  it('escapes closing script sequences in interpolated frame parameters', () => {
    const script = htmlPreviewBridgeScript({
      nonce: '</script><script>alert(1)</script>',
      parentOrigin: 'https://example.com',
    });
    const inner = script.slice('<script>'.length, -'</script>'.length);
    expect(inner.toLowerCase()).not.toContain('</script');
  });
});
