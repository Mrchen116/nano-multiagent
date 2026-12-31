import Fastify from 'fastify';
import {createHmac,createHash} from 'node:crypto';
import {afterEach,expect,it,vi} from 'vitest';
import {desktopProofInput} from '@nano/product-contracts/im-personal-http';
import {personalFixture} from './personal-fixture.js';
import {connectFixtureGateway} from './control-fixture.js';
import {Gateway} from '../src/gateway.js';
import {PaOperations} from '../src/pa-operations.js';
import {registerDesktopOperations} from '../src/pa-desktop-operations.js';

const apps:ReturnType<typeof Fastify>[]=[];
afterEach(async()=>{for(const app of apps.splice(0))await app.close();});
function setup(operation='desktop.clone_agent') {
  const f=personalFixture(),{ctx,db,service,principal,args}=f;
  ctx.gateway=new Gateway(ctx);
  connectFixtureGateway(f);
  db.exec(`UPDATE agent_profiles SET tool_allowlist_json='["crewden","node_management"]';
    UPDATE nodes SET node_name='Windows' WHERE node_id='n'`);
  const source=ctx.messaging.insertMessage('chat','u1','user','帮我把本机助手克隆到当前团队');
  const request=(input:Record<string,unknown>)=>service.handle(principal,'pa.operation',{
    ...args,action:'request',operation,source_message_id:source.id,request_key:'one',args:input,
  });
  const user=ctx.identity.user('u1')!;
  const ops=new PaOperations(service);
  const sign=(challenge:string)=>createHmac('sha256','host-generation').update(challenge).digest('hex');
  vi.spyOn(ctx.identity,'accessSession').mockImplementation(sid=>({sid}));
  vi.spyOn(ctx.gateway,'request').mockImplementation(async(node,type,input)=>{
    if (type!=='node.desktop.verify') throw Error('unexpected command');
    return {verified:node==='n'&&input.proof===sign(input.challenge)};
  });
  const app=Fastify(); apps.push(app); registerDesktopOperations(app,ctx);
  const send=(op:string,action:string,payload:object,session='owner')=>app.inject({
    url:'/im/v1/pa/operations/'+op+'/desktop/'+action,method:'POST',payload,headers:{authorization:'Bearer '+session},
  });
  const claim=(op:string)=>{
    const input={operation:'desktop.clone_agent' as const,node_id:'n',revision:1,context_epoch:4};
    return {...input,proof:sign(desktopProofInput(op,input))};
  };
  return {...f,request,user,ops,sign,claim,send};
}

it('checks the authenticated node, original login and cloned profile before recording a desktop result',async()=>{
  const {request,user,ops,db,claim,send,sign}=setup();
  await expect(request({path:'/tmp/source'})).rejects.toThrow();
  await expect(request({node_id:'other'})).rejects.toThrow();
  const receipt=await request({});
  expect(receipt.status).toBe('needs_owner');
  const op=receipt.operation_ref;
  const input=claim(op);
  expect((await send(op,'claim',{...input,proof:'b'.repeat(64)})).statusCode).toBe(403);
  expect((await send(op,'claim',{...input,operation:'desktop.import_models'})).statusCode).toBe(409);
  const claimed=await send(op,'claim',input);
  expect(claimed.statusCode).toBe(200);
  expect(claimed.headers['cache-control']).toBe('no-store');
  const {ticket,revision}=claimed.json();
  expect((await send(op,'claim',input)).statusCode).toBe(409);
  const receiptInput={...input,ticket,revision,receipt:{kind:'cloned',agent_id:'copy'},
    proof:sign(desktopProofInput(op,{...input,revision},createHash('sha256').update(ticket).digest('hex')))};
  expect((await send(op,'finish',receiptInput,'another-login')).statusCode).toBe(409);
  expect((await send(op,'finish',{...receiptInput,receipt:{ok:true}})).statusCode).toBe(422);
  expect((await send(op,'finish',receiptInput)).statusCode).toBe(409);
  expect(ops.view(user,op).status).toBe('running');
  const at=new Date().toISOString();
  db.prepare(`INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,created_at,updated_at) VALUES('copy','o1','n','copy',?,?)`).run(at,at);
  expect((await send(op,'finish',receiptInput)).json().status).toBe('completed');
  expect((await send(op,'finish',receiptInput)).statusCode).toBe(409);
  const row=db.prepare('SELECT * FROM pa_delegated_operations WHERE id=?').get(op);
  expect(JSON.stringify(row)).not.toContain(ticket);
  expect(JSON.stringify(await request({}))).not.toContain(ticket);
});

it('cannot claim a cancelled desktop operation',async()=>{
  const {request,user,ops,claim,send}=setup();
  const {operation_ref}=await request({});
  await ops.decide(user,operation_ref,{decision:'cancel',revision:1});
  expect((await send(operation_ref,'claim',claim(operation_ref))).statusCode).toBe(409);
});


it.each([
  [true, '已开启所选团队的后台在线。'],
  [false, '已关闭所选团队的后台在线。'],
  [null, '已从这台电脑移除所选团队。'],
] as const)('reports the verified workspace change for keep=%s without exposing the workspace',async(keep,expected)=>{
  const {request,send,sign,ops,user,db}=setup('desktop.manage_workspaces');
  const {operation_ref:ref}=await request({});
  const input={operation:'desktop.manage_workspaces' as const,node_id:'n',revision:1,context_epoch:7,
    workspace:{tag:'a'.repeat(64),keep}};
  const claimed=await send(ref,'claim',{...input,proof:sign(desktopProofInput(ref,input))});
  expect(claimed.statusCode).toBe(200);
  const {ticket,revision}=claimed.json();
  const proof=sign(desktopProofInput(ref,{...input,revision},createHash('sha256').update(ticket).digest('hex')));
  const finished=await send(ref,'finish',{...input,revision,ticket,proof,receipt:{kind:'managed'}});
  expect(finished.json()).toMatchObject({status:'completed',impact:expected,summary:'Windows'});
  expect(ops.view(user,ref).impact).toBe(expected);
  const message=db.prepare('SELECT content FROM messages m JOIN pa_delegated_operations d ON d.message_id=m.id WHERE d.id=?').get(ref);
  expect(message?.content).toBe('电脑操作进度');
  expect(JSON.stringify(await request({}))).not.toContain(input.workspace.tag);
});
