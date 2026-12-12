import { registerActiveUser } from './helpers/team-fixture.js';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect, it, vi} from 'vitest';
import {createServer} from '../src/server.js';
import {digest} from '../src/identity.js';
import type {ImContext} from '../src/context.js';
import {reportUpdate} from '../../node/src/node-updater.js';
import {settingsHttp} from '@nano/product-contracts/im-settings-http';
import {useAuthStore} from '../../../src/IM/frontend/src/features/auth/auth-store.js';
import {sendImJson} from '../../../src/IM/frontend/src/features/auth/auth-fetch.js';
import {getAccount,updateAccount,getPolicies,updatePolicies,updateNode,listNodes,cancelNodeUpdate} from '../../../src/IM/frontend/src/features/settings/im-settings-api.js';

it('round-trips account, policy, lifecycle and the authenticated updater with the same IM listener',async()=>{
  const directory = await mkdtemp(join(tmpdir(),'settings-http-'));
  const app = await createServer({publicUrl:'http://127.0.0.1',dbPath:join(directory,'im.db'),uploadDir:join(directory,'uploads'),jwtSecret:'settings-fixture'});
  try {
    const {identity,db} = app.getDecorator<ImContext>('im');
    const person = await registerActiveUser(identity, 'manager','isolated-test-password','Manager');
    identity.initializeCompany(person.user.id);
    const owner = person.user.owner_id, node = 'home-pc', agent = 'test-agent', runtimeToken = 'isolated-node-token';
    db.prepare('INSERT INTO nodes(node_id,owner_id,node_name,status) VALUES(?,?,?,?)').run(node,owner,'Home','offline');
    db.prepare('INSERT INTO node_binding_state(node_id,owner_id,node_epoch,runtime_token_hash) VALUES(?,?,1,?)').run(node,owner,digest(runtimeToken));
    db.prepare('INSERT INTO agent_profiles(agent_id,node_id,owner_id,display_name,created_at,updated_at) VALUES(?,?,?,?,?,?)')
      .run(agent,node,owner,'Test Agent','now','now');
    db.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES(?,?,?,?,?,'active')")
      .run('agent-user','agent:'+agent,'Test Agent',owner,'now');
    const origin = await app.listen({host:'127.0.0.1',port:0});
    const realFetch = globalThis.fetch;
    vi.stubGlobal('document',{getElementById:()=>null});
    vi.stubGlobal('fetch',(url:string|URL,init:RequestInit)=>realFetch(new URL(url,origin),init));
    useAuthStore.setState({accessToken:person.access_token});

    expect(await getAccount()).toMatchObject({user_id:person.user.id,default_entry_node_id:node});
    expect(await updateAccount({display_name:'New name',default_entry_node_id:node,locale:'en'})).toMatchObject({display_name:'New name',default_entry_node_id:node});
    expect(await updateAccount({display_name:'New name',default_entry_node_id:null})).toHaveProperty('default_entry_node_id',node);
    expect(db.prepare('SELECT default_entry_node_id FROM users WHERE id=?').get(person.user.id)?.default_entry_node_id).toBeNull();
    const policies = await getPolicies();
    expect(await updatePolicies({...policies,retention_days:34})).toHaveProperty('retention_days',34);
    expect(await updateNode(node,{alias:'Studio',relay_enabled:false,reporting_enabled:true})).toHaveProperty('relay_enabled',false);
    expect(await listNodes()).toContainEqual(expect.objectContaining({node_id:node,update:expect.objectContaining({operation:null})}));
    const params = {agent_id:agent};
    const state = await sendImJson(settingsHttp.lifecycle.request({params}));
    const changed = await sendImJson(settingsHttp.changeLifecycle.request({params,body:{request_id:'disable',enabled:false,expected_revision:state.revision}}));
    expect(changed.desired).toBe('disabled');
    expect(await sendImJson(settingsHttp.deletion.request({params}))).toMatchObject({agent_id:agent,eligible:false});

    // Seed a previously accepted update so polling and cancellation exercise the production worker protocol without installing software.
    const target = {version:'1.2.3',sha256:'a'.repeat(64),package:'nano-node.tgz',source_commit:'a'.repeat(40),
      download_url:'https://github.com/Mrchen116/nano-multiagent/releases/download/v1.2.3/nano-node.tgz',node_major:24,pnpm_version:'11.7.0'};
    db.prepare("INSERT INTO node_update_operations(id,request_id,node_id,owner_id,node_epoch,target_json,previous_json,state,created_at,updated_at) VALUES('upgrade','click',?,?,1,?,'{}','requested','now','now')")
      .run(node,owner,JSON.stringify(target));
    const config = {node:{node_id:node,user_id:person.user.id},im_service:{url:origin,token:runtimeToken}};
    expect(await reportUpdate(config,'upgrade',{action:'poll'})).toMatchObject({registered:{online:false,release:null},operation:{state:'requested',target}});
    expect(await cancelNodeUpdate(node,'upgrade')).toMatchObject({id:'upgrade',cancel_requested:true});
    expect(await reportUpdate(config,'upgrade',{action:'terminal',state:'cancelled'})).toMatchObject({operation:{state:'cancelled'}});
    await expect(reportUpdate({...config,im_service:{url:origin,token:person.access_token}},'upgrade',{action:'poll'})).rejects.toThrow('401');
    db.prepare("UPDATE node_update_operations SET target_json='{}' WHERE id='upgrade'").run();
    await expect(reportUpdate(config,'upgrade',{action:'poll'})).rejects.toThrow('500');
  }finally{
    useAuthStore.getState().clear();
    vi.unstubAllGlobals();
    try { await app.close(); } finally { await rm(directory,{recursive:true,force:true}); }
  }
});
