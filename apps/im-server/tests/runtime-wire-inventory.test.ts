import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {expect,it} from 'vitest';
import {discoverTypeScript} from '../../../scripts/contract-inventory/typescript.js';
import {compareRuntimeWireSources} from '../../../scripts/contract-inventory/runtime-wire.js';

it('reports a renamed runtime notice and the missing receiving handler from actual call sites',()=>{
  const dir=mkdtempSync(join(tmpdir(),'nano-runtime-wire-'));
  try {
    const source=join(dir,'peer.ts');
    writeFileSync(source,`
      import type {RpcPeer} from ${JSON.stringify(resolve('packages/dsh-integration/src/rpc.ts'))};
      declare const peer:RpcPeer;
      peer.notify('runtime.workers.models.observeed',{runtime:'codex',models:[],defaultModel:null});
      peer.onNotification((method, params)=>{if(method==='runtime.workers.models.observed') console.log(params)});
      peer.request('model.setup.sync',{providers:{},records:{}});
    `);
    const rows=discoverTypeScript(process.cwd(),[source]);
    const errors=compareRuntimeWireSources(rows);
    expect(errors.some(x=>x.includes('unknown runtime-notification runtime.workers.models.observeed'))).toBe(true);
    expect(errors).toContain('missing runtime-notification consumer runtime.workers.models.observed');
    expect(errors).not.toContain('missing runtime-notification provider runtime.workers.models.observed');
    expect(errors).toContain('missing runtime-rpc provider model.setup.sync');
    expect(errors).not.toContain('missing runtime-rpc consumer model.setup.sync');
  } finally {rmSync(dir,{recursive:true,force:true});}
});
