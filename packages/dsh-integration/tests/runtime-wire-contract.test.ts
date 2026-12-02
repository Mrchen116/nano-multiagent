import {PassThrough} from 'node:stream';
import {expect,it,vi} from 'vitest';
import {RpcPeer} from '../src/rpc.js';

it('rejects invalid catalog items on the receiving stdio peer before invoking the handler',async()=>{
  const up=new PassThrough(), down=new PassThrough();
  const node=RpcPeer.open('stdio',down,up), host=RpcPeer.open('stdio',up,down);
  const handle=vi.fn(()=>({ok:true}));
  try {
    host.handle('runtime.workers.catalog.updated',handle);
    await expect(node.request('runtime.workers.catalog.updated',{workerCatalog:[{runtime:'invented'}]})).rejects.toMatchObject({code:-32602});
    expect(handle).not.toHaveBeenCalled();
    await expect(node.request('runtime.workers.catalog.updated',{workerCatalog:[]})).resolves.toEqual({ok:true});
    expect(handle).toHaveBeenCalledTimes(1);
  } finally {node.close();host.close();up.destroy();down.destroy();}
});

it('validates a private response and rejects methods belonging to the other carrier',async()=>{
  const up=new PassThrough(),down=new PassThrough();
  const node=RpcPeer.open('stdio',down,up),host=RpcPeer.open('stdio',up,down);
  try {
    host.handle('runtime.health',()=>({healthy:'yes'}));
    await expect(node.request('runtime.health',{})).rejects.toMatchObject({code:-32603,message:expect.stringContaining('healthy')});
    expect(()=>host.handle('beginTurn',()=>({}))).toThrow('Unknown stdio method');
  } finally {node.close();host.close();up.destroy();down.destroy();}
});

it.each([
  ['runtime.workers.models.observeed',{runtime:'codex',models:[],defaultModel:null}],
  ['runtime.workers.models.observed',{runtime:'codex',models:[{id:42}],defaultModel:null}],
])('rejects the malformed notification %s before product dispatch',(method,params)=>{
  const input=new PassThrough(),output=new PassThrough(),failed=vi.fn(),received=vi.fn();
  const node=RpcPeer.open('stdio',input,output,failed);
  try {
    node.onNotification(received);
    input.write(JSON.stringify({jsonrpc:'2.0',method,params})+'\n');
    expect(failed).toHaveBeenCalledWith(expect.any(Error),'protocol');
    expect(received).not.toHaveBeenCalled();
  } finally {node.close();input.destroy();output.destroy();}
});

it('preserves the private PA authorization operation when addressed over the product port',async()=>{
  const up=new PassThrough(),down=new PassThrough();
  const runtime=RpcPeer.open('stdio',down,up),node=RpcPeer.open('stdio',up,down);
  try {
    node.handle('product.call',()=>({owner_messages:[]}));
    await expect(runtime.request('product.call',{sessionId:'pa',rootSessionId:'pa',agentId:'agent',ownerId:'owner',
      operationId:'op',callId:'call',method:'pa.authorization',args:{}})).resolves.toEqual({owner_messages:[]});
  } finally {runtime.close();node.close();up.destroy();down.destroy();}
});

it('admits partial approval overrides and rejects mistyped supplied fields',async()=>{
  const up=new PassThrough(),down=new PassThrough();
  const node=RpcPeer.open('stdio',down,up),host=RpcPeer.open('stdio',up,down);
  const agent={agentId:'agent',revision:'1',provider:'fixture',model:'main'};
  try {
    host.handle('initialize',()=>({protocol:1,runtime:'test',version:'1',agentDeletion:false}));
    for (const approval of [{enabled:false},{dangerouslySkipPermissions:true}]) {
      await expect(node.request('initialize',{protocol:1,agents:[{...agent,approval}],bindings:[]})).resolves.toMatchObject({protocol:1});
    }
    // @ts-expect-error A native client sending the wrong wire type must receive a protocol error.
    const rejected=node.request('initialize',{protocol:1,agents:[{...agent,approval:{enabled:'false'}}],bindings:[]});
    await expect(rejected).rejects.toMatchObject({code:-32602,message:expect.stringContaining('approval.enabled')});
  } finally {node.close();host.close();up.destroy();down.destroy();}
});
