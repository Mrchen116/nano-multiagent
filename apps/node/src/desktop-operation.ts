import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {readFile,readdir,lstat} from 'node:fs/promises';
import {join} from 'node:path';
import type {NodeParams} from '@nano/product-contracts/node-rpc';

/** Compare the current Desktop host generation and its local receipt. Only a verdict leaves the node. */
export async function verifyDesktopResult(input:NodeParams<'node.desktop.verify'>,providers:string[]):Promise<boolean> {
  const generation=process.env.CREWDEN_DESKTOP_PROXY_GENERATION;
  const home=process.env.CREWDEN_DESKTOP_HOME;
  if (!generation || !home || process.env.CREWDEN_DESKTOP_MANAGED!=='1') return false;
  const proof=Buffer.from(input.proof,'hex');
  const expected=createHmac('sha256',generation).update(input.challenge).digest();
  if (proof.length!==expected.length || !timingSafeEqual(proof,expected)) return false;
  const {receipt,operation}=input;
  if (receipt?.kind==='unconfirmed') return true;
  if (operation==='desktop.manage_workspaces') {
    if (!input.workspace) return false;
    const {tag,keep}=input.workspace;
    const config=JSON.parse(await readFile(join(home,'host-config.json'),'utf8'));
    const target=config.saved_workspaces.find((w:{storage_key:string})=>
      createHmac('sha256',generation).update('workspace:'+w.storage_key).digest('hex')===tag);
    if (!receipt) return !!target && (keep===null ? target.mode==='remote' : target.keep_alive_in_background!==keep);
    return receipt.kind==='managed' && (keep===null ? !target : target?.keep_alive_in_background===keep);
  }
  if (!receipt) return true;
  const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
  switch (receipt.kind) {
    case 'managed': return false;
    case 'cloned': return operation==='desktop.clone_agent'; // IM checks the created profile's owner and node.
    case 'imported': {
      const existing=new Set(providers.map(digest));
      return operation==='desktop.import_models' && receipt.providers.every(p=>existing.has(p));
    }
    case 'exported': {
      if (operation!=='desktop.export' || !input.claimed_at) return false;
      const dir=join(home,'exports');
      const file=(await readdir(dir)).find(name=>name.endsWith('.tar.gz') && digest(name)===receipt.file_digest);
      if (!file) return false;
      const info=await lstat(join(dir,file));
      return info.isFile() && info.size===receipt.bytes && info.mtimeMs>=input.claimed_at;
    }
    case 'network': {
      const field=operation.endsWith('_lan')?'solo_lan_enabled':'solo_tailscale_enabled';
      const config=JSON.parse(await readFile(join(home,'host-config.json'),'utf8'));
      return operation.startsWith('desktop.enable_')===receipt.enabled && config[field]===receipt.enabled;
    }
    case 'retried': return operation==='desktop.retry_lan';
  }
}
