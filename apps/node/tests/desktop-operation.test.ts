import {createHash,createHmac} from 'node:crypto';
import {mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it,vi} from 'vitest';
import {verifyDesktopResult} from '../src/desktop-operation.js';

it('matches only this host and newly exported files or imported providers on this machine',async()=>{
  const home=await mkdtemp(join(tmpdir(),'desktop-receipt-'));
  vi.stubEnv('CREWDEN_DESKTOP_HOME',home);
  vi.stubEnv('CREWDEN_DESKTOP_MANAGED','1');
  vi.stubEnv('CREWDEN_DESKTOP_PROXY_GENERATION','local');
  try {
    const proof=createHmac('sha256','local').update('challenge').digest('hex');
    const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
    const input={owner_id:'o',node_epoch:1,proof,operation:'desktop.export' as const,challenge:'challenge',claimed_at:Date.now()-1000};
    const receipt={kind:'exported' as const,file_digest:digest('file.tar.gz'),bytes:3};
    await mkdir(join(home,'exports'));
    await writeFile(join(home,'exports','file.tar.gz'),'abc');
    expect(await verifyDesktopResult({...input,receipt},[])).toBe(true);
    expect(await verifyDesktopResult({...input,receipt,claimed_at:Date.now()+1000},[])).toBe(false);
    expect(await verifyDesktopResult({...input,receipt,proof:digest('other')},[])).toBe(false);
    const models={...input,operation:'desktop.import_models' as const,receipt:{kind:'imported' as const,providers:[digest('provider')]}};
    expect(await verifyDesktopResult(models,['provider'])).toBe(true);
    expect(await verifyDesktopResult(models,['wrong'])).toBe(false);
    await writeFile(join(home,'host-config.json'),JSON.stringify({solo_lan_enabled:true}));
    expect(await verifyDesktopResult({...input,operation:'desktop.enable_lan',receipt:{kind:'network',enabled:true}},[])).toBe(true);
    const workspace={tag:createHmac('sha256','local').update('workspace:team').digest('hex'),keep:null};
    const manage={...input,operation:'desktop.manage_workspaces' as const,workspace};
    await writeFile(join(home,'host-config.json'),JSON.stringify({saved_workspaces:[{mode:'remote',storage_key:'team'}]}));
    expect(await verifyDesktopResult(manage,[])).toBe(true);
    expect(await verifyDesktopResult({...manage,receipt:{kind:'managed'}},[])).toBe(false);
    await writeFile(join(home,'host-config.json'),JSON.stringify({saved_workspaces:[]}));
    expect(await verifyDesktopResult({...manage,receipt:{kind:'managed'}},[])).toBe(true);
  } finally {vi.unstubAllEnvs();await rm(home,{recursive:true,force:true});}
});
