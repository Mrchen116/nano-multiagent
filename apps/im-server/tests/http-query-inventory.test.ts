import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {expect,it} from 'vitest';
import {discoverNative} from '../../../scripts/contract-inventory/native.js';
import {discoverTypeScript} from '../../../scripts/contract-inventory/typescript.js';
import {compareHttpQuerySources} from '../../../scripts/contract-inventory/http-query.js';

it('rejects new unbound provider reads, native query decoders and missing or misspelled scripted query fields', () => {
  const root = mkdtempSync(join(tmpdir(),'nano-query-sites-'));
  try {
    const files = {
      'apps/im-server/src/new.ts': [
        'interface FastifyRequest {query: unknown}',
        'function handler(req:FastifyRequest) {return req["query"];}',
        'function destructured({query}:FastifyRequest) {return query;}',
        'function resource(req:Request) {return new URL(req.url).searchParams.get("coord");}',
      ].join('\n'),
      'src/IM/frontend/src/new.ts': [
        'const send = (path: string) => fetch(path);',
        'send("/im/v1/intelligent-ui/api/street-route?coord=x");',
      ].join('\n'),
      'apps/desktop/src/new.rs':'fn check(Query(input): Query<OtherQuery>) {}',
      'src/IM/ios/NanoIM/New.swift':[
        'func load() async throws {',
        '  let bad = try await client.get("/im/v1/intelligent-ui/api/street-route?coord=x")',
        '  let missing = try await client.get("/im/v1/intelligent-ui/api/street-route")',
        '}',
      ].join('\n'),
      'scripts/run.sh':[
        'curl "$IM/im/v1/intelligent-ui/api/street-route?coord=x"',
        'curl "$IM/im/v1/intelligent-ui/api/street-route"',
        'curl "$IM/im/v1/intelligent-ui/api/street-route?coords=x"',
      ].join('\n'),
    };
    for (const [file, source] of Object.entries(files)) {
      mkdirSync(dirname(join(root,file)),{recursive:true});
      writeFileSync(join(root,file),source);
    }
    const paths = Object.keys(files);
    const errors = compareHttpQuerySources([...discoverTypeScript(root,paths),...discoverNative(root,paths)]);
    expect(errors.map(error=>error.split(' ')[0])).toEqual([
      'apps/desktop/src/new.rs:1','apps/im-server/src/new.ts:2','apps/im-server/src/new.ts:3','apps/im-server/src/new.ts:4',
      'scripts/run.sh:1','scripts/run.sh:2','src/IM/frontend/src/new.ts:2','src/IM/ios/NanoIM/New.swift:2','src/IM/ios/NanoIM/New.swift:3',
    ]);
    expect(compareHttpQuerySources([{file:'route.rs',line:12,boundary:'desktop-http',role:'provider',
      operation:'GET /desktop/bootstrap',symbol:'bootstrap'}])).toEqual([expect.stringContaining('uses the wrong query declaration')]);
    expect(errors).toContainEqual(expect.stringContaining('run.sh:1 GET /im/v1/intelligent-ui/api/street-route: unknown query parameter coord'));
    expect(errors).toContainEqual(expect.stringContaining('run.sh:2 GET /im/v1/intelligent-ui/api/street-route: missing query parameter coords'));
  } finally { rmSync(root,{recursive:true,force:true}); }
});
